// How a declared service reads, for the page and the status: whether the worker it belongs to
// runs now, and where its copy stands (kept elsewhere, or when a key given once was given). It
// never names a worker or a secret.
import { Effect, Option, Predicate } from "effect";
import { call } from "iii-effect";
import { SERVICES } from "service-logos/services";

import { accountsOf, suiteOf } from "./accounts.ts";
import { workersList } from "./callees.ts";
import { isGitHubCli } from "./contracts.ts";
import type { listServices, Service } from "./contracts.ts";
import {
  accountsFor,
  givenAt,
  keptAccess,
  keptElsewhere,
  keptThere,
} from "./declared-copies.ts";
import { copies, isFor } from "./declared-copy-records.ts";
import { perAccountCopy } from "./declared-entries.ts";
import type { Handover, Taken } from "./declared-entries.ts";
import { fitsValue, keyInTheWay } from "./declared-gate.ts";
import { mayBeCopied, permissionFor } from "./declared-permission.ts";
import { nameFor } from "./declared-places.ts";
import { InUse, useKey } from "./declared-use.ts";
import { deliveryKey } from "./delivery-rules.ts";
import { allowPlace } from "./place.ts";
import { RUNNING } from "./service-owners.ts";

/** The workers engine::workers::list answers. */
type Listed = (typeof workersList.output.Type)["workers"];

/** What engine::workers::list says of the workers running now; none when it could not answer. */
export const listedWorkers = call(workersList, {}).pipe(
  Effect.map(({ workers }) => Option.some<Listed>(workers)),
  Effect.catchCause((cause) =>
    Effect.logWarning(
      "engine::workers::list did not answer; declared owners can't be checked",
      cause
    ).pipe(Effect.as(Option.none<Listed>()))
  )
);

/**
 * Whether a declared entry's owner runs: the engine lists a running worker of that name, at the
 * declared version when the entry gives one and the engine says one.
 */
export const ownerState = (
  { entry, owner }: Taken,
  listed: Option.Option<Listed>
): "running" | "not_running" | "unknown" => {
  if (Option.isNone(listed)) {
    return "unknown";
  }
  return listed.value.some(
    (worker) =>
      worker.name === owner &&
      RUNNING.has(worker.status) &&
      (entry.version === undefined ||
        worker.version === undefined ||
        worker.version === null ||
        worker.version === entry.version)
  )
    ? "running"
    : "not_running";
};

/** A declared row as connect::services::list answers it, filled one field at a time. */
type Shown = NonNullable<
  (typeof listServices.output.Type)["services"][number]["declared"]
>;
type DeclaredShown = { -readonly [K in keyof Shown]: Shown[K] };

/**
 * Whether a key connect did not write is kept under an account's own copy's name. A store that
 * cannot say draws the account as it would be with nothing kept elsewhere: a paste or a sign-in is
 * judged again when it is sent.
 */
const held = (key: string, name: string) =>
  keptElsewhere(key, name).pipe(
    Effect.catchTag("TokenStoreFailed", () => Effect.succeed(false))
  );

/**
 * The row of a declared service connect cannot keep current now: its entry refused, or the file
 * did not read. Its accounts and copies stay; the row says it can't check.
 */
export const heldRow = (
  owner: "running" | "not_running" | "unknown"
): DeclaredShown => ({
  held: true,
  kind: "key",
  owner,
  readers: "no_copy",
});

/** Whether a worker of this name runs, as engine::workers::list says. */
export const nameRunning = (
  name: string | undefined,
  listed: Option.Option<Listed>
): "running" | "not_running" | "unknown" => {
  if (Option.isNone(listed) || name === undefined) {
    return "unknown";
  }
  return listed.value.some(
    (worker) => worker.name === name && RUNNING.has(worker.status)
  )
    ? "running"
    : "not_running";
};

/**
 * What the row says of its one name: a secret connect did not write (kept_elsewhere), with, for a
 * key given once, that it cannot be that key (kept_unlike); one connect may not read
 * (kept_unreadable), since no paste can replace it; or nothing the store could say (kept_unknown),
 * its value not read included, and a paste is tried as usual.
 */
const oneName = Effect.fn("connect.declared.oneName")(function* oneName(
  key: string,
  secret: string,
  entry: Taken["entry"]
) {
  const shown: Pick<
    DeclaredShown,
    "kept_elsewhere" | "kept_unknown" | "kept_unlike" | "kept_unreadable"
  > = {};
  const access = yield* keptAccess(secret);
  if (access === "forbidden") {
    shown.kept_unreadable = true;
    return shown;
  }
  const kept =
    access === "unknown"
      ? access
      : yield* keptThere(key, secret, (value) =>
          fitsValue(entry.value, value)
        ).pipe(
          Effect.catchTag("TokenStoreFailed", () =>
            Effect.succeed("unknown" as const)
          )
        );
  if (kept === "unknown") {
    shown.kept_unknown = true;
  } else if (kept !== "nothing") {
    shown.kept_elsewhere = true;
  }
  if (kept === "unlike" && entry.kind === "one_time") {
    shown.kept_unlike = true;
  }
  return shown;
});

/**
 * oneName, as the row can act on it: one with a code on it has no way to say replace, so there a key
 * connect did not write is one that whoever runs the server removes first.
 */
const nameShown = Effect.fnUntraced(function* nameShown(
  service: Service,
  secret: string,
  entry: Taken["entry"]
) {
  const shown = yield* oneName(service.id, secret, entry);
  return isGitHubCli(service) && shown.kept_elsewhere === true
    ? { kept_unreadable: true as const }
    : shown;
});

/**
 * Where each account waiting for the person's allow is reviewed: the Allow page for exactly that
 * account, on connect's tailnet address; none where connect has no address on a tailnet, the only
 * place a person's allow is taken from.
 */
const reviewsOf = Effect.fn("connect.declared.reviewsOf")(function* reviewsOf(
  service: string,
  accounts: readonly string[]
) {
  const { base, onTailnet } = yield* allowPlace;
  return accounts.map((account) => {
    if (!onTailnet) {
      return { account };
    }
    const url = new URL(`${base}/connect/deliver`);
    url.searchParams.set("service", service);
    url.searchParams.set("account", account);
    return { account, url: url.href };
  });
});

/**
 * Where each account of a declared key's copy stands: its sign-in is refused, since it is one with
 * a code and a key connect did not write is kept at its own copy's name (unreadable, as nameShown
 * has it for a copy of one name); its copy waits on a key connect did not write (waiting: not in
 * use yet); its credential did not begin on connect's page (again: it writes no copy until it
 * does); or, for a copy kept only on the person's allow, it was signed in on the page and waits for
 * that allow (review).
 */
const accountStates = Effect.fn("connect.declared.accountStates")(
  function* accountStates(
    service: Service,
    handover: Handover,
    blocked: boolean
  ) {
    const perAccount = perAccountCopy(handover);
    const { missed } = yield* InUse;
    const waiting: string[] = [];
    const again: string[] = [];
    const review: string[] = [];
    const unchecked: string[] = [];
    const unreadable: string[] = [];
    for (const record of yield* accountsFor(service, handover)) {
      const key = deliveryKey(service.id, record.account, perAccount);
      const name = yield* nameFor(service, handover, record.account);
      // A key kept there that connect may read is replaced by a paste, but not by a code. One it may
      // not read stays: asked only where connect's own copy could not be written.
      const isInTheWay = isGitHubCli(service)
        ? yield* keyInTheWay(service, record.account)
        : missed.has(useKey(service.id, record)) &&
          (yield* keptAccess(name)) === "forbidden";
      if (perAccount && isInTheWay) {
        unreadable.push(record.account);
        continue;
      }
      const permission = yield* permissionFor(service, handover, record).pipe(
        Effect.catchTag("ServiceUnavailable", () =>
          Effect.succeed("unavailable" as const)
        )
      );
      if (permission === "unavailable") {
        unchecked.push(record.account);
      } else if (permission !== undefined) {
        if (perAccount ? yield* held(key, name) : blocked) {
          waiting.push(record.account);
        }
      } else if (handover.onAllow !== true || record.begun_on_page !== true) {
        again.push(record.account);
      } else if (record.status === "connected") {
        review.push(record.account);
      }
    }
    return { again, review, unchecked, unreadable, waiting };
  }
);

/**
 * The account the copy of a one-name service belongs to, as it is called now. It is found by its id:
 * a renamed account keeps its copy, and another may have its name since.
 */
const holderOfCopy = Effect.fnUntraced(function* holderOfCopy(
  service: Service
) {
  const copy = Option.getOrUndefined(yield* copies.get(service.id));
  if (copy === undefined) {
    return;
  }
  return (yield* accountsOf(suiteOf(service))).find((record) =>
    isFor(copy, record)
  )?.account;
});

/**
 * The accounts beside the one a copy of one name follows whose credential would not be copied if one
 * of them were chosen: each is signed in on connect's page first.
 */
const signInToSwitch = Effect.fnUntraced(function* signInToSwitch(
  service: Service,
  handover: Handover
) {
  const followed = new Set(
    (yield* accountsFor(service, handover)).map(({ account }) => account)
  );
  const first: string[] = [];
  for (const record of yield* accountsOf(suiteOf(service))) {
    if (followed.has(record.account) || mayBeCopied(handover, record)) {
      continue;
    }
    // One whose own copy still carries a person's allow, from before the declaration, keeps it.
    const covered =
      handover.onAllow === true
        ? undefined
        : yield* permissionFor(service, handover, record).pipe(
            Effect.catchTag("ServiceUnavailable", () => Effect.undefined)
          );
    if (covered === undefined) {
      first.push(record.account);
    }
  }
  return first;
});

/** What connect's own records say of a declared service: nothing is asked of the secret store. */
const recordedRow = Effect.fnUntraced(function* recordedRow(
  service: Service,
  { entry, handover }: Taken,
  owner: "running" | "not_running" | "unknown"
) {
  const kind = entry.kind ?? "key";
  if (handover === undefined) {
    const row: DeclaredShown = { kind, owner, readers: "no_copy" };
    return row;
  }
  const readers = handover.readers.length === 0 ? "none" : "owner";
  const row: DeclaredShown = { kind, owner, readers };
  if (kind === "key" && !perAccountCopy(handover)) {
    if (handover.account === undefined) {
      row.one_copy = true;
      const holder = yield* holderOfCopy(service);
      if (holder !== undefined) {
        row.kept_for = holder;
      }
      const elsewhere = yield* signInToSwitch(service, handover);
      if (elsewhere.length > 0) {
        row.sign_in_to_switch_accounts = elsewhere;
      }
    } else {
      row.copy_account = handover.account;
    }
  }
  if (handover.onAllow === true) {
    row.on_allow = true;
  }
  return row;
});

/** What the secret store says of a declared service's copies. */
const storedRow = Effect.fnUntraced(function* storedRow(
  service: Service,
  entry: Taken["entry"],
  handover: Handover
) {
  const row: Partial<DeclaredShown> = perAccountCopy(handover)
    ? {}
    : { ...(yield* nameShown(service, handover.secret, entry)) };
  if (entry.kind === "one_time") {
    const given = yield* givenAt(service.id);
    if (Option.isSome(given)) {
      row.given_at = given.value;
    }
    return row;
  }
  const { again, review, unchecked, unreadable, waiting } =
    yield* accountStates(service, handover, row.kept_elsewhere === true);
  const lists = {
    kept_elsewhere_accounts: waiting,
    kept_unreadable_accounts: unreadable,
    review_unknown_accounts: unchecked,
    sign_in_again_accounts: again,
  };
  for (const [name, accounts] of Object.entries(lists)) {
    if (accounts.length > 0) {
      Object.assign(row, { [name]: accounts });
    }
  }
  if (review.length > 0) {
    row.review_accounts = yield* reviewsOf(service.id, review);
  }
  return row;
});

/**
 * How a declared service's row is drawn: never a worker's or a secret's name. Without `stored` it
 * says only what connect's own records do, and asks the secret store nothing.
 */
export const declaredRow = Effect.fn("connect.declaredRow")(
  function* declaredRow(
    service: Service,
    declared: Taken,
    owner: "running" | "not_running" | "unknown",
    stored: boolean
  ) {
    const { entry, handover } = declared;
    const row = yield* recordedRow(service, declared, owner);
    // A logo service-logos knows, else none: the row wears its own id's.
    if (Predicate.isString(entry.logo) && Object.hasOwn(SERVICES, entry.logo)) {
      row.logo = entry.logo;
    }
    if (entry.setup_only === true) {
      row.setup_only = entry.setup_only;
    }
    return handover === undefined || !stored
      ? row
      : { ...row, ...(yield* storedRow(service, entry, handover)) };
  }
);
