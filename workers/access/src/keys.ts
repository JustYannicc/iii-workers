import { createHash, randomBytes, randomUUID } from "node:crypto";

import { Predicate } from "effect";

import type { Principal } from "./client.ts";
import type { Directory, Group, User } from "./directory.ts";
import { DeniedError, requireValue } from "./error.ts";
import type { AccessKey } from "./key-page.ts";
import { pageSize } from "./key-page.ts";
import type { GroupRef, Policy } from "./trust.ts";

export const privateReplyLimit = 16_384;
const minute = 60_000;
const short = 15 * minute;
const lifetime = 90 * 24 * 60 * minute;
type Kind = AccessKey["kind"];
interface Credential {
  id: string;
  owner: string;
  parent: string | null;
  // An "admin" session comes only from administrator sign-in. It lasts 15
  // minutes, issues no keys and is the only kind that can be an administrator.
  kind: Kind | "session" | "admin";
  digest: string;
  issued: number;
  expiresAt: number;
}
interface Counter {
  owner: string;
  minute: number;
  count: number;
}
export interface State extends Directory {
  credentials: Credential[];
  counters: Counter[];
  revision: number;
}
export interface Audit {
  actor: string;
  action: string;
  target: string;
}
export interface Transaction {
  state: State;
  policy: Policy;
  now: number;
  audit: Audit[];
  readonly directoryInstance?: object;
}
export const digest = (value: string) =>
  createHash("sha256").update(value).digest("hex");
export const secret = () => randomBytes(32).toString("base64url");

// An external ID and a display name never stand for each other, whatever they
// contain: a group named like another group's external ID gets nothing from it.
const keyOf = (ref: GroupRef) =>
  Predicate.isString(ref) ? `id:${ref}` : `name:${ref.displayName}`;
const identity = ({ externalId, displayName }: Group) =>
  keyOf(externalId ?? { displayName });
const groupsOf = (directory: Directory, user: User) =>
  directory.groups.filter((group) => group.members.includes(user.id));

const membership = (directory: Directory, user: User, policy: Policy) => {
  const groups = new Set(groupsOf(directory, user).map(identity));
  const holds = (ref: GroupRef) => groups.has(keyOf(ref));
  const teams = new Set(
    policy.teams.filter((rule) => holds(rule.group)).map((rule) => rule.team)
  );
  const team = user.active && teams.size === 1 ? [...teams][0] : undefined;
  const toolsOnly =
    user.active && teams.size === 0 && policy.toolsOnly.some(holds);
  return { holds, team, toolsOnly };
};

export const counts = (directory: Directory, policy: Policy) => {
  const result = new Map(policy.teams.map(({ team }) => [team, 0]));
  for (const user of directory.users) {
    const { team } = membership(directory, user, policy);
    if (team !== undefined) {
      result.set(team, (result.get(team) ?? 0) + 1);
    }
  }
  return result;
};

const referredGroups = (policy: Policy) =>
  new Set(
    [
      ...policy.teams.map(({ group }) => group),
      ...policy.admins,
      ...policy.toolsOnly,
      ...policy.entitlements.map(({ group }) => group),
    ].map(keyOf)
  );
// What a person's keys rest on: the groups they are in and, where the policy
// refers to a group, what it calls it. Renaming any other group ends no key.
const standing = (
  directory: Directory,
  user: User,
  referred: ReadonlySet<string>
) =>
  new Set(
    groupsOf(directory, user).map((group) => {
      const key = identity(group);
      return referred.has(key) ? `${group.id} ${key}` : group.id;
    })
  );

// Invalidate rather than restoring old credentials if a person is added again.
export const invalidate = (tx: Transaction, before: Directory) => {
  const changed = new Set<string>();
  const referred = referredGroups(tx.policy);
  for (const old of before.users) {
    const current = tx.state.users.find((user) => user.id === old.id);
    const previous = standing(before, old, referred);
    const next = current && standing(tx.state, current, referred);
    if (
      !current ||
      !current.active ||
      !next ||
      previous.size !== next.size ||
      [...previous].some((group) => !next.has(group))
    ) {
      changed.add(old.id);
    }
  }
  tx.state.credentials = tx.state.credentials.filter(
    (key) => !changed.has(key.owner)
  );
  tx.state.revision += 1;
};

const mint = (
  tx: Transaction,
  owner: string,
  kind: Credential["kind"],
  parent?: Credential
) => {
  const key = secret();
  const id = randomUUID();
  const expiresAt = Math.min(
    tx.now + (kind === "static" || kind === "session" ? lifetime : short),
    parent?.expiresAt ?? Number.MAX_SAFE_INTEGER
  );
  if (
    tx.state.credentials.filter(
      (entry) => entry.owner === owner && entry.kind === kind
    ).length >= 128
  ) {
    throw new DeniedError(429, "too_many_keys");
  }
  tx.state.credentials.push({
    id,
    kind,
    owner,
    digest: digest(key),
    parent: parent?.id ?? null,
    issued: tx.now,
    expiresAt,
  });
  tx.audit.push({ action: `issue.${kind}`, actor: owner, target: id });
  return { key, expiresAt, credential: id };
};
export const login = (
  tx: Transaction,
  subject: string,
  revision: number,
  kind: "session" | "admin" = "session"
) => {
  const user = requireValue(
    tx.state.users.find((item) => item.externalId === subject),
    400,
    "access_denied"
  );
  const { team, toolsOnly, holds } = membership(tx.state, user, tx.policy);
  if ((team === undefined && !toolsOnly) || revision !== tx.state.revision) {
    throw new DeniedError(400);
  }
  if (
    kind === "admin" &&
    (team === undefined || !tx.policy.admins.some(holds))
  ) {
    throw new DeniedError(400, "access_denied");
  }
  const { key, expiresAt } = mint(tx, user.id, kind);
  return { session: key, expiresAt };
};

const find = (tx: Transaction, bearer: string) => {
  const hash = digest(bearer);
  return tx.state.credentials.find(
    (item) => item.digest === hash && item.expiresAt > tx.now
  );
};
const authenticate = (tx: Transaction, bearer: string) => {
  const key = requireValue(find(tx, bearer), 401, "access_denied");
  const user = requireValue(
    tx.state.users.find((item) => item.id === key.owner),
    401,
    "access_denied"
  );
  const access = membership(tx.state, user, tx.policy);
  if (access.team === undefined && !access.toolsOnly) {
    throw new DeniedError();
  }
  return { ...access, key };
};
const checkLimit = (tx: Transaction, owner: string) => {
  const bucket = Math.floor(tx.now / minute);
  tx.state.counters = tx.state.counters.filter(
    (counter) => counter.minute >= bucket
  );
  const entry = tx.state.counters.find((counter) => counter.owner === owner);
  if (!entry) {
    tx.state.counters.push({ owner, minute: bucket, count: 1 });
  } else if (entry.count >= tx.policy.staticPerMinute) {
    throw new DeniedError(429, "rate_limited");
  } else {
    entry.count += 1;
  }
};
// Only the current directory snapshot can share an in-memory witness.
// Standalone callers have no continuity across separate state objects.
const snapshots = new WeakMap<object, { digest: string; nonce: string }>();
export const directoryEvidence = (
  tx: Pick<Transaction, "state" | "directoryInstance">
) => {
  const { revision, users, groups } = tx.state;
  if (!Number.isSafeInteger(revision) || revision < 0) {
    throw new DeniedError(503, "unavailable");
  }
  const instance = tx.directoryInstance ?? tx.state;
  // Exclude credentials and counters. The digest never leaves this process.
  const snapshot = digest(JSON.stringify([revision, users, groups]));
  let current = snapshots.get(instance);
  if (current?.digest !== snapshot) {
    current = { digest: snapshot, nonce: randomBytes(32).toString("hex") };
    snapshots.set(instance, current);
  }
  return { directoryRevision: revision, directoryHistory: current.nonce };
};

const purposeOf = {
  short: "verify",
  static: "verify",
  tools: "tools",
  session: "session",
  admin: "session",
} as const satisfies Record<Credential["kind"], string>;

export const verify = (
  tx: Transaction,
  bearer: string,
  purpose: "session" | "tools" | "verify"
): Principal => {
  const { team, holds, key } = authenticate(tx, bearer);
  const expected = purposeOf[key.kind];
  if (purpose !== expected || (team === undefined && purpose !== "tools")) {
    throw new DeniedError();
  }
  if (key.kind === "static") {
    checkLimit(tx, key.owner);
  }
  const admin =
    purpose === "session" &&
    key.kind === "admin" &&
    tx.now < key.issued + short &&
    tx.policy.admins.some(holds);
  const principal = {
    admin,
    caller: key.owner,
    credential: key.id,
    team: team ?? "",
    expiresAt: admin ? key.issued + short : key.expiresAt,
    maxConcurrent: tx.policy.maxConcurrent,
    entitlements:
      purpose === "verify" || admin
        ? tx.policy.entitlements
            .filter(
              ({ group, expiresAt }) => holds(group) && expiresAt > tx.now
            )
            .map((scope) => ({
              ...scope,
              group: Predicate.isString(scope.group)
                ? scope.group
                : scope.group.label,
            }))
        : [],
  };
  if (purpose === "session") {
    return principal;
  }
  const paired = { ...principal, ...directoryEvidence(tx) };
  if (Buffer.byteLength(JSON.stringify(paired)) <= privateReplyLimit) {
    return paired;
  }
  // Preserve the complete grant list when only the optional evidence would
  // overflow. Without the pair, reporting must withhold the interval.
  if (
    purpose === "verify" &&
    Buffer.byteLength(JSON.stringify(principal)) <= privateReplyLimit
  ) {
    return principal;
  }
  // Fail inside the transaction, before consuming a tools key.
  throw new DeniedError(503, "unavailable");
};
// Verify and remove under the same directory row lock. Only the committed
// transaction returns a principal. No consumption record or replay log is needed.
export const consumeTools = (tx: Transaction, bearer: string): Principal => {
  const principal = verify(tx, bearer, "tools");
  tx.state.credentials = tx.state.credentials.filter(
    (key) => key.id !== principal.credential
  );
  return principal;
};

export const issue = (
  tx: Transaction,
  bearer: string,
  kind: Kind,
  rotate: boolean,
  includeCredential = false
) => {
  const { key, team } = authenticate(tx, bearer);
  if (key.kind !== "session" || (team === undefined && kind !== "tools")) {
    throw new DeniedError();
  }
  if (rotate) {
    tx.state.credentials = tx.state.credentials.filter(
      (other) => other.parent !== key.id || other.kind !== kind
    );
    tx.audit.push({
      action: `rotate.${kind}`,
      actor: key.owner,
      target: key.id,
    });
  }
  const issued = mint(tx, key.owner, kind, key);
  return includeCredential
    ? issued
    : { key: issued.key, expiresAt: issued.expiresAt };
};
const revoke = (
  tx: Transaction,
  actor: string,
  target: string,
  action: "logout" | "revoke"
) => {
  tx.state.credentials = tx.state.credentials.filter(
    (item) => item.id !== target && item.parent !== target
  );
  tx.audit.push({ action, actor, target });
  return { revoked: true };
};
export const logout = (tx: Transaction, bearer: string) => {
  const key = find(tx, bearer);
  if (!key) {
    return { revoked: true };
  }
  if (key.kind !== "session" && key.kind !== "admin") {
    throw new DeniedError();
  }
  return revoke(tx, key.owner, key.id, "logout");
};
export const manage = (
  tx: Transaction,
  bearer: string,
  target?: string,
  offset = 0
) => {
  const actor = verify(tx, bearer, "session");
  if (!actor.admin) {
    throw new DeniedError(403);
  }
  const active = tx.state.credentials.filter(
    (entry) =>
      entry.kind !== "session" &&
      entry.kind !== "admin" &&
      entry.expiresAt > tx.now
  );
  if (target !== undefined) {
    const key = requireValue(
      active.find((entry) => entry.id === target),
      404,
      "key_missing"
    );
    return revoke(tx, actor.caller, key.id, "revoke");
  }
  tx.audit.push({ actor: actor.caller, action: "list", target: "keys" });
  const end = offset + pageSize;
  return {
    next: end < active.length ? end : null,
    keys: active.slice(offset, end).map(({ id, expiresAt, kind }) => ({
      credential: id,
      expiresAt,
      kind,
    })),
  };
};
