// What only connect's page in the console can do for a declared service: a sign-in that ends in
// writing its copy, a paste over a key kept elsewhere, and the consent that says replace for one
// copy's name.
import { Context, Effect, Option } from "effect";
import { sayOnChange } from "iii-effect";

import { followedAccount, accountsOf, services, suiteOf } from "./accounts.ts";
import type { DeclaredEntry, Service } from "./contracts.ts";
import { DeclaredAttempts } from "./declared-attempts.ts";
import { keptAccess, keptElsewhere } from "./declared-copies.ts";
import { copies } from "./declared-copy-records.ts";
import {
  acceptedFor,
  Declared,
  declaredOwners,
  perAccountCopy,
} from "./declared-entries.ts";
import type { Handover } from "./declared-entries.ts";
import { nameFor } from "./declared-places.ts";
import { deliveryKey } from "./delivery-rules.ts";

/**
 * Whether a sign-in or key for this account would be written to the service's copy: always for a
 * copy per account, and for one of one name only when it is for the account the declaration names
 * or the suite's default. One given for nobody named may be that account's while it is not there,
 * and is another's once it is. With no default yet, any account may become it.
 */
const goesToCopy = Effect.fnUntraced(function* goesToCopy(
  service: Service,
  handover: Handover,
  account: string | undefined
) {
  if (perAccountCopy(handover)) {
    return true;
  }
  const suite = suiteOf(service);
  const followed = yield* followedAccount(suite, handover.account);
  if (account !== undefined && handover.account !== undefined) {
    return account === followed;
  }
  return (
    account === followed ||
    !(yield* accountsOf(suite)).some((record) => record.account === followed)
  );
});

/**
 * Whether a key connect did not write is kept where this account's declared copy would go: a
 * store that cannot say counts as not, and the sign-in is judged again when it finishes.
 */
export const keptElsewhereFor = Effect.fn("connect.declared.keptElsewhereFor")(
  function* keptElsewhereFor(service: Service, account: string) {
    const handover = (yield* acceptedFor(service.id))?.handover;
    if (
      handover === undefined ||
      !(yield* goesToCopy(service, handover, account))
    ) {
      return false;
    }
    return yield* keptElsewhere(
      deliveryKey(service.id, account, perAccountCopy(handover)),
      yield* nameFor(service, handover, account)
    ).pipe(Effect.catchTag("TokenStoreFailed", () => Effect.succeed(false)));
  }
);

/**
 * Whether a secret connect did not write is kept where this account's copy would go, one the store
 * lets only other workers read included: for a sign-in that has no way to ask about replacing it.
 */
export const keyInTheWay = Effect.fn("connect.declared.keyInTheWay")(
  function* keyInTheWay(service: Service, account: string) {
    const handover = (yield* acceptedFor(service.id))?.handover;
    if (
      handover === undefined ||
      !(yield* goesToCopy(service, handover, account))
    ) {
      return false;
    }
    return (
      (yield* keptAccess(yield* nameFor(service, handover, account))) ===
        "forbidden" || (yield* keptElsewhereFor(service, account))
    );
  }
);

/**
 * Before a pasted key is kept: refused when its copy's one name holds a secret connect did not
 * write and the person did not confirm replacing it. A key for another account than the one that
 * name follows replaces nothing, so it is kept unasked. A copy per account is judged once the
 * account is named, after the key's check.
 */
export const mayPaste = Effect.fn("connect.declared.mayPaste")(
  function* mayPaste(
    service: Service,
    account: string | undefined,
    consent: string | undefined
  ) {
    const declared = yield* acceptedFor(service.id);
    const handover = declared?.handover;
    if (handover === undefined || perAccountCopy(handover)) {
      return true;
    }
    if (
      !(yield* goesToCopy(service, handover, account)) ||
      !(yield* keptElsewhere(service.id, handover.secret))
    ) {
      return true;
    }
    // Only a live consent for exactly this name; it is used when the copy is written.
    const name =
      consent === undefined
        ? Option.none<string>()
        : yield* (yield* DeclaredAttempts).consentFor(consent, service.id);
    return Option.contains(name, handover.secret);
  }
);

/** Who closed a suite: a declared id, or null when what connect keeps could not be read. */
export interface Closed {
  readonly by: string | null;
}

/**
 * Whether a suite is closed, and by which declaration: an entry the file names in it, taken,
 * refused or not registered yet; an id a declaration took before, as connect remembers it; or a
 * service connect keeps a declared copy of. A closed suite takes no worker's service, and every
 * sign-in or key of it begins only on connect's page, whichever of its services it names, turns
 * on or already has on. Nothing here waits on connect's own registration of the file, and a read
 * that fails closes the suite.
 */
export const closedSuite = Effect.fn("connect.declared.closedSuite")(
  function* closedSuite(suite: string) {
    const { entries } = yield* Declared;
    // Whatever stops the read, a failure or a defect, closes the suite: nothing is said to be open
    // that connect could not look at.
    const read = yield* Effect.all([
      services.list,
      declaredOwners.list,
      copies.list,
    ]).pipe(
      Effect.map(Option.some),
      Effect.catchCause(() => Effect.succeed(Option.none()))
    );
    // Said once while it lasts, and once when it reads again: a registration retried every few
    // seconds meanwhile does not say it each time.
    yield* sayOnChange(
      "Reading which suites a declaration closes",
      Option.isNone(read) ? "unreadable" : undefined
    );
    if (Option.isNone(read)) {
      return { by: null } satisfies Closed;
    }
    const [known, owners, kept] = read.value;
    const suiteOfId = (id: string) => {
      const service = known.find((each) => each.id === id);
      return service === undefined ? id : suiteOf(service);
    };
    for (const judged of entries) {
      if (judged.entry !== undefined) {
        if (suiteOf(judged.entry.description) === suite) {
          return { by: judged.entry.description.id } satisfies Closed;
        }
      } else if (judged.id !== null && suiteOfId(judged.id) === suite) {
        return { by: judged.id } satisfies Closed;
      }
    }
    const remembered = [
      ...owners.map(({ service }) => service),
      ...kept.map(({ service }) => service),
    ];
    const by = remembered.find((id) => suiteOfId(id) === suite);
    return by === undefined ? undefined : ({ by } satisfies Closed);
  }
);

/** Whether a start for this service may begin only on connect's page: its suite is closed. */
export const startsOnPageOnly = (service: Service) =>
  closedSuite(suiteOf(service)).pipe(
    Effect.map((closed) => closed !== undefined)
  );

/**
 * Whether the sign-in being begun now was begun on connect's page: by a live attempt's id or by
 * a page-only sign-in in either browser; a start anywhere else is not.
 */
export const BegunOnPage = Context.Reference<boolean>("connect/BegunOnPage", {
  defaultValue: () => false,
});

/** The name an account's copy of a declared service goes under, when it keeps one. */
export const copyNameOf = Effect.fn("connect.declared.copyNameOf")(
  function* copyNameOf(service: Service, account: string | undefined) {
    const handover = (yield* acceptedFor(service.id))?.handover;
    if (handover === undefined) {
      return Option.none<string>();
    }
    const whose =
      account ?? (yield* followedAccount(suiteOf(service), handover.account));
    return Option.some(yield* nameFor(service, handover, whose));
  }
);

/**
 * Uses a consent for an account's copy: whether `consent` was given for exactly the name that
 * account's copy goes under, and that name: the copy may replace what is kept there and nowhere else.
 * Once, whatever it answers.
 */
export const consented = Effect.fn("connect.declared.consented")(
  function* consented(
    service: Service,
    account: string,
    consent: string | undefined
  ) {
    if (consent === undefined) {
      return;
    }
    const name = Option.getOrElse(
      yield* copyNameOf(service, account),
      () => ""
    );
    const attempts = yield* DeclaredAttempts;
    return (yield* attempts.takeConsent(consent, service.id, name))
      ? name
      : undefined;
  }
);

/** What the rest of a key may hold, past its prefix. */
const CHARACTERS = {
  alphanumeric: /^[A-Za-z0-9]+$/u,
  alphanumeric_dash: /^[A-Za-z0-9_-]+$/u,
  hex: /^[0-9A-Fa-f]+$/u,
} as const;

/**
 * Whether a pasted key has the shape its declaration states: its prefix, and past it only the
 * characters named, never nothing. A declaration that states none takes any key. It catches a
 * wrong paste; a caller that means to send a key of that shape is not stopped by it.
 */
export const fitsValue = (
  declaredValue: DeclaredEntry["value"],
  key: string
): boolean => {
  if (declaredValue === undefined) {
    return true;
  }
  const prefix = declaredValue.prefix ?? "";
  if (!key.startsWith(prefix)) {
    return false;
  }
  const rest = key.slice(prefix.length);
  return declaredValue.characters === undefined
    ? rest.length > 0
    : CHARACTERS[declaredValue.characters].test(rest);
};
