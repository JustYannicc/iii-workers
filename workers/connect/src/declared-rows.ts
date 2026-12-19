// How a declared service reads, for the page and the status: whether the worker it belongs to
// runs now, and where its copy stands (kept elsewhere, or when a key given once was given). It
// never names a worker or a secret.
import { Effect, Option } from "effect";
import { call } from "iii-effect";

import { workersList } from "./callees.ts";
import type { listServices, Service } from "./contracts.ts";
import {
  accountsFor,
  givenAt,
  keptElsewhere,
  nameFor,
} from "./declared-copies.ts";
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

/** How a declared service's row is drawn: never a worker's or a secret's name. */
export const declaredRow = Effect.fn("connect.declaredRow")(
  function* declaredRow(
    service: Service,
    declared: Taken,
    owner: "running" | "not_running" | "unknown"
  ) {
    const { entry, handover } = declared;
    const kind = entry.kind ?? "key";
    if (handover === undefined) {
      return { kind, owner, readers: "no_copy" as const };
    }
    const readers =
      handover.readers.length === 0 ? ("none" as const) : ("owner" as const);
    const names =
      kind === "key" && perAccountCopy(handover)
        ? (yield* accountsFor(service, handover)).map((record) => ({
            key: deliveryKey(service.id, record.account, true),
            name: nameFor(handover, record.account),
          }))
        : [{ key: service.id, name: handover.secret }];
    // A store that cannot say draws the row as it would be with nothing kept elsewhere: a paste
    // is judged again when it is sent.
    let blocked = false;
    for (const { key, name } of names) {
      blocked ||= yield* keptElsewhere(key, name).pipe(
        Effect.catchTag("TokenStoreFailed", () => Effect.succeed(false))
      );
    }
    const given =
      kind === "one_time" ? yield* givenAt(service.id) : Option.none();
    const row: DeclaredShown = { kind, owner, readers };
    if (blocked) {
      row.kept_elsewhere = true;
    }
    if (Option.isSome(given)) {
      row.given_at = given.value;
    }
    return row;
  }
);
