// How a declared service reads, for the page and the status: whether the worker it belongs to
// runs now, and where its copy stands (kept elsewhere, or when a key given once was given). It
// never names a worker or a secret.
import { Effect, Option } from "effect";
import { call } from "iii-effect";
import { SERVICES } from "service-logos/services";

import { workersList } from "./callees.ts";
import type { listServices, Service } from "./contracts.ts";
import {
  accountsFor,
  givenAt,
  keptElsewhere,
  keptUnreadable,
  mayCopy,
} from "./declared-copies.ts";
import { nameFor } from "./declared-copy-records.ts";
import { perAccountCopy } from "./declared-entries.ts";
import type { Taken } from "./declared-entries.ts";
import { deliveryKey } from "./delivery-rules.ts";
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
 * Whether a key connect did not write is kept under a copy's name. A store that cannot say draws
 * the row as it would be with nothing kept elsewhere: a paste or a sign-in is judged again when it
 * is sent.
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
 * What the row's one name holds before any account exists: a secret connect did not write
 * (blocked), or one connect may not read, said as that since no paste can replace it.
 */
const oneName = Effect.fn("connect.declared.oneName")(function* oneName(
  key: string,
  secret: string
) {
  if (yield* keptUnreadable(key, secret)) {
    return { blocked: false, unreadable: true };
  }
  return { blocked: yield* held(key, secret), unreadable: false };
});

/** How a declared service's row is drawn: never a worker's or a secret's name. */
export const declaredRow = Effect.fn("connect.declaredRow")(
  function* declaredRow(
    service: Service,
    declared: Taken,
    owner: "running" | "not_running" | "unknown"
  ) {
    const { entry, handover } = declared;
    const kind = entry.kind ?? "key";
    // A logo the page has a mark for, else none: the row shows its initials.
    const logo =
      entry.logo !== undefined && Object.hasOwn(SERVICES, entry.logo)
        ? { logo: entry.logo }
        : {};
    if (handover === undefined) {
      return { kind, owner, readers: "no_copy" as const, ...logo };
    }
    const readers =
      handover.readers.length === 0 ? ("none" as const) : ("owner" as const);
    const perAccount = perAccountCopy(handover);
    const { blocked, unreadable } = perAccount
      ? { blocked: false, unreadable: false }
      : yield* oneName(service.id, handover.secret);
    // Each account whose copy waits on a key connect did not write: it is not in use yet. And
    // each whose credential did not begin on connect's page: it writes no copy until it does.
    const waiting: string[] = [];
    const again: string[] = [];
    if (kind === "key") {
      for (const record of yield* accountsFor(service, handover)) {
        const key = deliveryKey(service.id, record.account, perAccount);
        const name = nameFor(handover, record.account);
        if (!(yield* mayCopy(service, handover, record))) {
          again.push(record.account);
        } else if (perAccount ? yield* held(key, name) : blocked) {
          waiting.push(record.account);
        }
      }
    }
    const given =
      kind === "one_time" ? yield* givenAt(service.id) : Option.none();
    const row: DeclaredShown = { kind, owner, readers, ...logo };
    if (kind === "key" && !perAccount) {
      row.one_copy = true;
    }
    if (blocked) {
      row.kept_elsewhere = true;
    }
    if (unreadable) {
      row.kept_unreadable = true;
    }
    if (waiting.length > 0) {
      row.kept_elsewhere_accounts = waiting;
    }
    if (again.length > 0) {
      row.sign_in_again_accounts = again;
    }
    if (Option.isSome(given)) {
      row.given_at = given.value;
    }
    return row;
  }
);
