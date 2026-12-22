// How a declared service reads, for the page and the status: whether the worker it belongs to
// runs now, and where its copy stands (kept elsewhere, or when a key given once was given). It
// never names a worker or a secret.
import { Effect, Option, Predicate } from "effect";
import { call } from "iii-effect";
import { SERVICES } from "service-logos/services";

import { accountFor, accountsOf, suiteOf } from "./accounts.ts";
import { workersList } from "./callees.ts";
import type { listServices, Service } from "./contracts.ts";
import {
  accountsFor,
  givenAt,
  keptAccess,
  keptElsewhere,
} from "./declared-copies.ts";
import { copies, isFor, nameFor } from "./declared-copy-records.ts";
import { perAccountCopy } from "./declared-entries.ts";
import type { Handover, Taken } from "./declared-entries.ts";
import { permissionFor } from "./declared-permission.ts";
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
 * (blocked); one connect may not read (unreadable), said as that since no paste can replace it;
 * or nothing the store could say (unknown), said as that, and a paste is tried as usual.
 */
const oneName = Effect.fn("connect.declared.oneName")(function* oneName(
  key: string,
  secret: string
) {
  const access = yield* keptAccess(secret);
  if (access !== "open") {
    return {
      blocked: false,
      unknown: access === "unknown",
      unreadable: access === "forbidden",
    };
  }
  return {
    blocked: yield* held(key, secret),
    unknown: false,
    unreadable: false,
  };
});

/** What the row says of its one name: only the marks that hold. */
const oneNameShown = ({
  blocked,
  unknown,
  unreadable,
}: {
  readonly blocked: boolean;
  readonly unknown: boolean;
  readonly unreadable: boolean;
}): Pick<
  DeclaredShown,
  "kept_elsewhere" | "kept_unknown" | "kept_unreadable"
> => {
  const shown: Pick<
    DeclaredShown,
    "kept_elsewhere" | "kept_unknown" | "kept_unreadable"
  > = {};
  if (blocked) {
    shown.kept_elsewhere = true;
  }
  if (unreadable) {
    shown.kept_unreadable = true;
  }
  if (unknown) {
    shown.kept_unknown = true;
  }
  return shown;
};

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

/** The accounts beside a suite's default that no copy may be written from as they are signed in. */
const unmarkedBeside = Effect.fnUntraced(function* unmarkedBeside(
  suite: string
) {
  const followed = yield* accountFor(suite, undefined);
  return (yield* accountsOf(suite)).flatMap((record) =>
    record.account === followed || record.begun_on_page === true
      ? []
      : [record.account]
  );
});

/**
 * Where each account of a declared key's copy stands: its copy waits on a key connect did not
 * write (waiting: not in use yet); its credential did not begin on connect's page (again: it writes
 * no copy until it does); or, for a copy kept only on the person's allow, it was signed in on the
 * page and waits for that allow (review).
 */
const accountStates = Effect.fn("connect.declared.accountStates")(
  function* accountStates(
    service: Service,
    handover: Handover,
    blocked: boolean
  ) {
    const perAccount = perAccountCopy(handover);
    const waiting: string[] = [];
    const again: string[] = [];
    const review: string[] = [];
    const unchecked: string[] = [];
    for (const record of yield* accountsFor(service, handover)) {
      const key = deliveryKey(service.id, record.account, perAccount);
      const name = nameFor(handover, record.account);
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
    return { again, review, unchecked, waiting };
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
      Predicate.isString(entry.logo) && Object.hasOwn(SERVICES, entry.logo)
        ? { logo: entry.logo }
        : {};
    if (handover === undefined) {
      return { kind, owner, readers: "no_copy" as const, ...logo };
    }
    const readers =
      handover.readers.length === 0 ? ("none" as const) : ("owner" as const);
    const perAccount = perAccountCopy(handover);
    const { blocked, unknown, unreadable } = perAccount
      ? { blocked: false, unknown: false, unreadable: false }
      : yield* oneName(service.id, handover.secret);
    const { again, review, unchecked, waiting } =
      kind === "key"
        ? yield* accountStates(service, handover, blocked)
        : { again: [], review: [], unchecked: [], waiting: [] };
    const given =
      kind === "one_time" ? yield* givenAt(service.id) : Option.none();
    const row: DeclaredShown = { kind, owner, readers, ...logo };
    if (kind === "key" && !perAccount) {
      if (handover.account === undefined) {
        row.one_copy = true;
        const holder = yield* holderOfCopy(service);
        if (holder !== undefined) {
          row.kept_for = holder;
        }
        const unmarked = yield* unmarkedBeside(suiteOf(service));
        if (unmarked.length > 0) {
          row.sign_in_before_switch_accounts = unmarked;
        }
      } else {
        row.copy_account = handover.account;
      }
    }
    if (handover.onAllow === true) {
      row.on_allow = true;
    }
    Object.assign(row, oneNameShown({ blocked, unknown, unreadable }));
    if (waiting.length > 0) {
      row.kept_elsewhere_accounts = waiting;
    }
    if (again.length > 0) {
      row.sign_in_again_accounts = again;
    }
    if (unchecked.length > 0) {
      row.review_unknown_accounts = unchecked;
    }
    if (review.length > 0) {
      row.review_accounts = yield* reviewsOf(service.id, review);
    }
    if (Option.isSome(given)) {
      row.given_at = given.value;
    }
    return row;
  }
);
