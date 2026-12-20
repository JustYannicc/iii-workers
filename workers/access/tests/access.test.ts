import { readFileSync } from "node:fs";
import { getCACertificates, setDefaultCACertificates } from "node:tls";

import { expect, it, vi } from "vitest";

import { devices } from "../src/device.ts";
import { scim } from "../src/directory.ts";
import type { Directory } from "../src/directory.ts";
import { DeniedError } from "../src/error.ts";
import {
  consumeTools,
  counts,
  invalidate,
  issue,
  login,
  logout,
  manage,
  verify,
} from "../src/keys.ts";
import type { Transaction } from "../src/keys.ts";
import { provision } from "../src/provision.ts";
import { issuer } from "../src/testing.ts";

const scope = {
  provider: "lab",
  organization: "org",
  workspace: "workspace",
  project: "project",
  product: "product",
  group: "staff",
  expiresAt: 120_000,
};
const fixture = (): Transaction => ({
  state: {
    users: [
      { userName: "One", externalId: "subject", id: "one", active: true },
    ],
    groups: [
      { displayName: "Staff", externalId: "staff", id: "a", members: ["one"] },
    ],
    credentials: [],
    counters: [],
    revision: 1,
  },
  audit: [],
  now: 60_000,
  policy: {
    issuer: "https://example.org",
    deviceEndpoint: "https://example.org/device",
    tokenEndpoint: "https://example.org/token",
    jwksUri: "https://example.org/keys",
    verificationOrigin: "https://example.org",
    clientId: "test",
    acr: "mfa",
    teams: [
      { group: "staff", team: "alpha" },
      { group: "other", team: "beta" },
      { group: "also", team: "alpha" },
    ],
    admins: ["staff"],
    toolsOnly: ["tools"],
    maxConcurrent: 2,
    staticPerMinute: 1,
    entitlements: [
      scope,
      { ...scope, group: "other" },
      { ...scope, expiresAt: 60_000 },
    ],
  },
});

it("rechecks membership, role, scopes, session age and expiry independently", () => {
  const tx = fixture();
  const { session } = login(tx, "subject", 1);
  const { key, expiresAt } = issue(tx, session, "short", false);
  const principal = verify(tx, key, "verify");
  expect(principal).toMatchObject({
    team: "alpha",
    maxConcurrent: 2,
    admin: false,
    entitlements: [scope],
  });
  // A device session is never an administrator, even for an admin group.
  expect(verify(tx, session, "session")).toMatchObject({
    admin: false,
    entitlements: [],
  });
  const { session: admin } = login(tx, "subject", 1, "admin");
  expect(verify(tx, admin, "session")).toMatchObject({
    admin: true,
    entitlements: [scope],
  });
  expect(() => verify(tx, session, "verify")).toThrow(DeniedError);
  expect(() => verify(tx, admin, "verify")).toThrow(DeniedError);
  expect(() => manage(tx, key, principal.credential)).toThrow(DeniedError);
  tx.now = scope.expiresAt;
  expect(verify(tx, key, "verify").entitlements).toEqual([]);
  expect(verify(tx, admin, "session")).toMatchObject({
    admin: true,
    entitlements: [],
  });
  tx.now = expiresAt;
  expect(() => verify(tx, key, "verify")).toThrow(DeniedError);
  expect(() => manage(tx, admin)).toThrow(DeniedError);
  expect(JSON.stringify(tx)).not.toContain(admin);
  expect(JSON.stringify(tx)).not.toContain(session);
  expect(JSON.stringify(tx)).not.toContain(key);
});

it("limits restricted model administration to fresh administrators with a matching grant", () => {
  const tx = fixture();
  const grant = { ...scope, expiresAt: tx.now + 3_600_000 };
  tx.policy = { ...tx.policy, entitlements: [grant] };
  const { session } = login(tx, "subject", 1);
  const { session: admin } = login(tx, "subject", 1, "admin");
  const inspect = () => verify(tx, admin, "session");
  const tools = issue(tx, session, "tools", false);
  expect(verify(tx, tools.key, "tools").entitlements).toEqual([]);
  expect(inspect()).toMatchObject({ admin: true, entitlements: [grant] });
  tx.policy = { ...tx.policy, admins: [] };
  expect(inspect()).toMatchObject({ admin: false, entitlements: [] });
  tx.policy = {
    ...tx.policy,
    admins: ["staff"],
    entitlements: [{ ...grant, group: "other" }],
  };
  expect(inspect()).toMatchObject({ admin: true, entitlements: [] });
  tx.policy = { ...tx.policy, entitlements: [grant] };
  // An administrator session ends with its 15-minute window.
  tx.now += 900_000;
  expect(inspect).toThrow(DeniedError);
  expect(verify(tx, session, "session")).toMatchObject({ admin: false });
});

it("rotation and logout revoke descendants without resetting the owner's static rate limit", () => {
  const tx = fixture();
  const first = login(tx, "subject", 1);
  const second = login(tx, "subject", 1);
  const old = issue(tx, first.session, "static", false);
  const another = issue(tx, second.session, "short", false);
  expect(old.expiresAt).toBe(first.expiresAt);
  const actor = verify(tx, old.key, "verify");
  const rotated = issue(tx, first.session, "static", true);
  expect(() => verify(tx, rotated.key, "verify")).toThrow(
    expect.objectContaining({ status: 429 })
  );
  tx.now += 60_000;
  expect(() => verify(tx, old.key, "verify")).toThrow(DeniedError);
  expect(verify(tx, rotated.key, "verify").caller).toBe(actor.caller);
  logout(tx, first.session);
  expect(logout(tx, first.session)).toEqual({ revoked: true });
  expect(() => issue(tx, first.session, "short", false)).toThrow(DeniedError);
  expect(() => verify(tx, rotated.key, "verify")).toThrow(DeniedError);
  expect(verify(tx, another.key, "verify").caller).toBe(actor.caller);
});

it("denies inference, console and administrative access to a tools-only user", () => {
  const tx = fixture();
  tx.state.groups = [
    { id: "a", externalId: "tools", displayName: "Tools", members: ["one"] },
  ];
  const { session } = login(tx, "subject", 1);
  const { key } = issue(tx, session, "tools", false);
  expect(verify(tx, key, "tools")).toMatchObject({
    team: "",
    admin: false,
    entitlements: [],
  });
  expect(() => issue(tx, session, "short", false)).toThrow(DeniedError);
  expect(() => verify(tx, key, "verify")).toThrow(DeniedError);
  expect(() => verify(tx, session, "session")).toThrow(DeniedError);
  expect(() => manage(tx, session)).toThrow(DeniedError);
});

it("consumes only the selected tools grant and refuses reuse, expiry and revocation", () => {
  const tx = fixture();
  const { session } = login(tx, "subject", 1);
  const first = issue(tx, session, "tools", false);
  const later = issue(tx, session, "tools", false);
  const model = issue(tx, session, "short", false);
  const principal = verify(tx, first.key, "tools");
  expect(() => consumeTools(tx, session)).toThrow(DeniedError);
  expect(() => consumeTools(tx, model.key)).toThrow(DeniedError);
  expect(verify(tx, model.key, "verify").caller).toBe(principal.caller);
  const before = structuredClone(tx.audit);
  expect(consumeTools(tx, first.key)).toEqual(principal);
  expect(tx.audit).toEqual(before);
  expect(() => consumeTools(tx, first.key)).toThrow(DeniedError);
  expect(() => verify(tx, first.key, "tools")).toThrow(DeniedError);
  expect(verify(tx, later.key, "tools").caller).toBe(principal.caller);
  const revoked = issue(tx, session, "tools", false);
  const { session: admin } = login(tx, "subject", 1, "admin");
  manage(tx, admin, verify(tx, revoked.key, "tools").credential);
  expect(() => consumeTools(tx, revoked.key)).toThrow(DeniedError);
  tx.now = later.expiresAt;
  expect(() => consumeTools(tx, later.key)).toThrow(DeniedError);
  const rotated = issue(tx, session, "tools", false);
  const fresh = issue(tx, session, "tools", true);
  expect(() => consumeTools(tx, rotated.key)).toThrow(DeniedError);
  logout(tx, session);
  expect(() => consumeTools(tx, fresh.key)).toThrow(DeniedError);
});

// The directory change itself, pushed through the provisioning path between two
// calls, is what refuses the second one: every credential involved is unexpired.
const scimRoute = (resource: string) =>
  new URL(`https://example.org/scim/v2/${resource}`);
const patchOps = ["urn:ietf:params:scim:api:messages:2.0:PatchOp"];
const provisioned = () => {
  const tx = fixture();
  // SCIM resource ids are hexadecimal.
  tx.state.users = [
    { userName: "One", externalId: "subject", id: "0e", active: true },
  ];
  tx.state.groups = [
    { displayName: "Staff", externalId: "staff", id: "a", members: ["0e"] },
    { displayName: "Other", externalId: "other", id: "b", members: [] },
  ];
  return tx;
};
const push = (tx: Transaction, method: string, resource: string, body = {}) =>
  provision(tx, method, scimRoute(resource), body);

it("refuses a removed member on the next call while every credential is unexpired", () => {
  const removals: ((tx: Transaction) => void)[] = [
    (tx) => {
      push(tx, "PATCH", "Groups/a", {
        schemas: patchOps,
        Operations: [{ op: "remove", path: 'members[value eq "0e"]' }],
      });
    },
    (tx) => {
      push(tx, "PATCH", "Users/0e", {
        schemas: patchOps,
        Operations: [{ op: "replace", path: "active", value: false }],
      });
    },
    (tx) => {
      push(tx, "DELETE", "Users/0e");
    },
  ];
  for (const remove of removals) {
    const tx = provisioned();
    const { session, expiresAt: sessionExpires } = login(tx, "subject", 1);
    const { key, expiresAt } = issue(tx, session, "static", false);
    expect(verify(tx, key, "verify").team).toBe("alpha");
    remove(tx);
    expect(() => verify(tx, key, "verify")).toThrow(
      expect.objectContaining({ status: 401 })
    );
    expect(() => verify(tx, session, "session")).toThrow(DeniedError);
    expect(tx.now).toBeLessThan(Math.min(expiresAt, sessionExpires));
  }
});

it("after a transfer requires a fresh sign-in and then attributes only the new team", () => {
  const tx = provisioned();
  const old = login(tx, "subject", 1);
  const { key } = issue(tx, old.session, "short", false);
  expect(verify(tx, key, "verify").team).toBe("alpha");
  // As a directory pushes a transfer: added to the new group, then removed
  // from the old one, both groups already provisioned.
  push(tx, "PATCH", "Groups/b", {
    schemas: patchOps,
    Operations: [{ op: "add", path: "members", value: [{ value: "0e" }] }],
  });
  push(tx, "PATCH", "Groups/a", {
    schemas: patchOps,
    Operations: [{ op: "remove", path: 'members[value eq "0e"]' }],
  });
  expect(() => verify(tx, key, "verify")).toThrow(DeniedError);
  expect(() => issue(tx, old.session, "short", false)).toThrow(DeniedError);
  expect(tx.now).toBeLessThan(old.expiresAt);
  // A sign-in started before the change cannot finish after it.
  expect(() => login(tx, "subject", 1)).toThrow(DeniedError);
  const fresh = login(tx, "subject", tx.state.revision);
  const next = issue(tx, fresh.session, "short", false);
  expect(verify(tx, next.key, "verify")).toMatchObject({
    team: "beta",
    entitlements: [{ ...scope, group: "other" }],
  });
  // The old administrator group's rights do not follow the person.
  expect(verify(tx, fresh.session, "session")).toMatchObject({
    team: "beta",
    admin: false,
  });
  expect(tx.audit.map(({ action }) => action)).toContain("scim.PATCH");
});

it("deduplicates team membership and revokes permanently when assignments conflict", () => {
  const tx = fixture();
  tx.state.groups.push({
    id: "b",
    externalId: "also",
    displayName: "Also",
    members: ["one"],
  });
  const { session } = login(tx, "subject", 1);
  const before = structuredClone(tx.state);
  expect(counts(tx.state, tx.policy).get("alpha")).toBe(1);
  tx.state.groups.push({
    id: "c",
    externalId: "other",
    displayName: "Other",
    members: ["one"],
  });
  invalidate(tx, before);
  expect([...counts(tx.state, tx.policy).values()]).toEqual([0, 0]);
  expect(() => login(tx, "subject", 2)).toThrow(DeniedError);
  tx.state.groups.pop();
  expect(() => login(tx, "subject", 1)).toThrow(DeniedError);
  expect(() => issue(tx, session, "short", false)).toThrow(DeniedError);
});

const route = (path: string) => new URL(`https://example.org/scim/v2/${path}`);
const core = "urn:ietf:params:scim:schemas:core:2.0:";
const patch = ["urn:ietf:params:scim:api:messages:2.0:PatchOp"];
it("creates, filters, updates and deletes Users and Groups without transferring identity", () => {
  const directory: Directory = { users: [], groups: [] };
  const user = {
    schemas: [`${core}User`],
    externalId: "subject",
    userName: "One",
    active: true,
  };
  const { target: id } = scim(directory, "POST", route("Users"), user);
  if (id === undefined) {
    throw new Error("Missing user");
  }
  expect(() => scim(directory, "POST", route("Users"), user)).toThrow(
    DeniedError
  );
  expect(() =>
    scim(directory, "PUT", route(`Users/${id}`), { ...user, externalId: "two" })
  ).toThrow(DeniedError);
  const changed = scim(directory, "PUT", route(`Users/${id}`), {
    ...user,
    userName: "Changed",
  });
  expect(changed.reply.body).toMatchObject({ userName: "Changed", id });
  const result = scim(
    directory,
    "GET",
    route('Users?filter=userName eq "changed"&count=0'),
    {}
  );
  expect(result.reply.body).toMatchObject({ totalResults: 1, Resources: [] });
  expect(() =>
    scim(directory, "GET", route('Users?filter=userName eq "a\\q"'), {})
  ).toThrow(expect.objectContaining({ code: "invalidFilter" }));
  const group = {
    schemas: [`${core}Group`],
    displayName: "Group",
    externalId: "group",
  };
  const created = scim(directory, "POST", route("Groups"), group);
  const url = route(`Groups/${created.target}`);
  const members = [{ value: id }];
  scim(directory, "PATCH", url, {
    schemas: patch,
    Operations: [{ op: "add", path: "members", value: members }],
  });
  expect(directory.groups[0]?.members).toEqual([id]);
  scim(directory, "PATCH", url, {
    schemas: patch,
    Operations: [{ op: "Remove", path: `members[value eq "${id}"]` }],
  });
  expect(directory.groups[0]?.members).toEqual([]);
  scim(directory, "PUT", url, { ...group, members });
  scim(directory, "DELETE", route(`Users/${id}`), {});
  expect(directory.groups[0]?.members).toEqual([]);
  scim(directory, "DELETE", url, {});
  expect(directory).toEqual({ users: [], groups: [] });
});

const advance = (seconds: number) =>
  vi.setSystemTime(Date.now() + seconds * 1000);

it("accepts only a fresh signed device grant for this issuer, client, nonce and authentication context", async () => {
  const idp = await issuer();
  const roots = getCACertificates();
  setDefaultCACertificates([readFileSync(idp.caFile)]);
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    const policy = { ...fixture().policy, ...idp.oidc };
    const service = devices(policy);
    const grant = await service.start(1);
    await expect(service.poll(grant.deviceCode)).rejects.toMatchObject({
      code: "slow_down",
    });
    advance(grant.interval + 5);
    await expect(service.poll(grant.deviceCode)).rejects.toMatchObject({
      code: "authorization_pending",
    });
    idp.approve(grant.userCode, "subject");
    advance(grant.interval + 5);
    await expect(service.poll(grant.deviceCode)).resolves.toEqual({
      subject: "subject",
      revision: 1,
    });
    await expect(service.poll(grant.deviceCode)).rejects.toMatchObject({
      code: "expired_token",
    });
    const retry = devices(policy);
    const pending = await retry.start(1);
    idp.approve(pending.userCode, "subject");
    advance(pending.interval);
    idp.setUnavailable(true);
    await expect(retry.poll(pending.deviceCode)).rejects.toMatchObject({
      code: "slow_down",
    });
    idp.setUnavailable(false);
    advance(pending.interval + 5);
    await expect(retry.poll(pending.deviceCode)).resolves.toEqual({
      subject: "subject",
      revision: 1,
    });
    const wrongKeys = devices({ ...policy, jwksUri: idp.otherJwksUri });
    const challenge = await wrongKeys.start(1);
    idp.approve(challenge.userCode, "subject");
    advance(challenge.interval);
    await expect(wrongKeys.poll(challenge.deviceCode)).rejects.toMatchObject({
      code: "access_denied",
    });
    const invalid = [
      { iss: "other" },
      { aud: "other" },
      { aud: [policy.clientId, "other"] },
      { azp: "other" },
      { exp: 0 },
      { iat: 0 },
      { auth_time: 0 },
      { nonce: "other" },
      { acr: "other" },
    ];
    const grants = await Promise.all(
      invalid.map(async () => await service.start(2))
    );
    advance(2);
    await Promise.all(
      grants.map(async (item, i) => {
        idp.approve(item.userCode, "subject", invalid[i]);
        await expect(service.poll(item.deviceCode)).rejects.toMatchObject({
          code: "access_denied",
        });
      })
    );
  } finally {
    vi.useRealTimers();
    setDefaultCACertificates(roots);
    idp.close();
  }
});

it("returns a key reference only on request and revokes the matching key among peers", () => {
  const tx = fixture();
  const { session } = login(tx, "subject", 1);
  const legacy = issue(tx, session, "short", false);
  const first = issue(tx, session, "short", false, true);
  const second = issue(tx, session, "short", false, true);
  expect(Object.keys(legacy).toSorted()).toEqual(["expiresAt", "key"]);
  const a = verify(tx, first.key, "verify");
  const b = verify(tx, second.key, "verify");
  expect(first).toMatchObject({
    credential: a.credential,
    expiresAt: second.expiresAt,
  });
  expect(second).toMatchObject({ credential: b.credential });
  expect(a.credential).not.toBe(b.credential);
  const { session: admin } = login(tx, "subject", 1, "admin");
  expect(manage(tx, admin, a.credential)).toEqual({ revoked: true });
  expect(() => verify(tx, first.key, "verify")).toThrow(DeniedError);
  expect(verify(tx, second.key, "verify")).toEqual(b);
  expect(() =>
    manage(tx, admin, verify(tx, session, "session").credential)
  ).toThrow(DeniedError);
  expect(() =>
    manage(tx, admin, verify(tx, admin, "session").credential)
  ).toThrow(DeniedError);
  const rotated = issue(tx, session, "short", true, true);
  expect(rotated).toMatchObject({
    credential: verify(tx, rotated.key, "verify").credential,
  });
  expect(() => verify(tx, second.key, "verify")).toThrow(DeniedError);
  expect(Object.keys(issue(tx, session, "short", true)).toSorted()).toEqual([
    "expiresAt",
    "key",
  ]);
});

it("requires a current administrator for every list and revoke, without recording rejected changes", () => {
  const tx = fixture();
  const { session } = login(tx, "subject", 1);
  const { session: admin } = login(tx, "subject", 1, "admin");
  const { key } = issue(tx, session, "static", false);
  const { credential } = verify(tx, key, "verify");
  const before = structuredClone(tx.audit);
  const forbidden = (bearer: string) => {
    expect(() => manage(tx, bearer)).toThrow(DeniedError);
    expect(() => manage(tx, bearer, credential)).toThrow(DeniedError);
  };
  // A fresh device session of an administrator is refused like anyone else's.
  forbidden(session);
  const { policy } = tx;
  tx.policy = { ...policy, admins: [] };
  forbidden(admin);
  tx.policy = policy;
  tx.now += 900_000;
  forbidden(admin);
  expect(tx.audit).toEqual(before);
  expect(verify(tx, key, "verify").credential).toBe(credential);
  logout(tx, session);
  expect(tx.audit.at(-1)?.action).toBe("logout");
});

it("keeps every grant when only the optional evidence would exceed the reply limit", () => {
  const tx = fixture();
  const { session } = login(tx, "subject", 1);
  const { key } = issue(tx, session, "short", false);
  const { directoryHistory, directoryRevision, ...principal } = verify(
    tx,
    key,
    "verify"
  );
  expect(directoryHistory).toBeDefined();
  expect(directoryRevision).toBeDefined();
  const grants = Array.from({ length: 128 }, () => ({ ...scope }));
  const bytes = () =>
    Buffer.byteLength(JSON.stringify({ ...principal, entitlements: grants }));
  while (bytes() > 16_384) {
    grants.pop();
  }
  const padding = 16_384 - bytes();
  for (const grant of grants.slice(0, Math.ceil(padding / 100))) {
    grant.organization += "x".repeat(Math.min(100, 16_384 - bytes()));
  }
  expect(bytes()).toBe(16_384);
  tx.policy = { ...tx.policy, entitlements: grants };
  expect(verify(tx, key, "verify")).toStrictEqual({
    ...principal,
    entitlements: grants,
  });
  tx.policy = { ...tx.policy, entitlements: [...grants, scope] };
  expect(() => verify(tx, key, "verify")).toThrow(
    expect.objectContaining({ status: 503 })
  );
});

it("refuses an oversized stored identifier before removing a tools grant", () => {
  const tx = fixture();
  const { session } = login(tx, "subject", 1);
  const { key } = issue(tx, session, "tools", false);
  const grant = tx.state.credentials.find((entry) => entry.kind === "tools");
  if (!grant) {
    throw new Error("Expected tools grant");
  }
  grant.id = "a".repeat(16_384);
  const before = structuredClone(tx.state.credentials);
  expect(() => consumeTools(tx, key)).toThrow(
    expect.objectContaining({ status: 503 })
  );
  expect(tx.state.credentials).toEqual(before);
});
