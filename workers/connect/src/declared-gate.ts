// What only connect's page in the console can do for a declared service: a sign-in that ends in
// writing its copy, a paste over a key kept elsewhere, and the consent that says replace for one
// copy's name.
import { Context, Effect, Option } from "effect";

import { accountFor, suiteOf } from "./accounts.ts";
import type { DeclaredEntry, Service } from "./contracts.ts";
import { DeclaredAttempts } from "./declared-attempts.ts";
import { keptElsewhere } from "./declared-copies.ts";
import { nameFor } from "./declared-copy-records.ts";
import {
  acceptedEntries,
  acceptedFor,
  perAccountCopy,
} from "./declared-entries.ts";
import { deliveryKey } from "./delivery-rules.ts";

/**
 * Whether a key connect did not write is kept where this account's declared copy would go: a
 * store that cannot say counts as not, and the sign-in is judged again when it finishes.
 */
export const keptElsewhereFor = Effect.fn("connect.declared.keptElsewhereFor")(
  function* keptElsewhereFor(service: Service, account: string) {
    const handover = (yield* acceptedFor(service.id))?.handover;
    if (handover === undefined) {
      return false;
    }
    return yield* keptElsewhere(
      deliveryKey(service.id, account, perAccountCopy(handover)),
      nameFor(handover, account)
    ).pipe(Effect.catchTag("TokenStoreFailed", () => Effect.succeed(false)));
  }
);

/**
 * Before a pasted key is kept: refused when its copy's one name holds a secret connect did not
 * write and the person did not confirm replacing it. A copy per account is judged once the
 * account is named, after the key's check.
 */
export const mayPaste = Effect.fn("connect.declared.mayPaste")(
  function* mayPaste(service: Service, consent: string | undefined) {
    const declared = yield* acceptedFor(service.id);
    const handover = declared?.handover;
    if (handover === undefined || perAccountCopy(handover)) {
      return true;
    }
    if (!(yield* keptElsewhere(service.id, handover.secret))) {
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

/**
 * Whether a suite holds a declared service that keeps a copy: then every sign-in or key of the
 * suite begins only from connect's own page (declared-attempts.ts), never from a link or a form
 * alone, whichever of its services it names, turns on or already has on.
 */
export const suiteKeepsCopy = Effect.fn("connect.declared.suiteKeepsCopy")(
  function* suiteKeepsCopy(suite: string) {
    return (yield* acceptedEntries()).some(
      ({ entry, handover }) =>
        handover !== undefined && suiteOf(entry.description) === suite
    );
  }
);

/** Whether a start for this service may begin only on connect's page: its suite keeps a copy. */
export const startsOnPageOnly = (service: Service) =>
  suiteKeepsCopy(suiteOf(service));

/**
 * Whether the sign-in being begun now was begun on connect's page: by a live attempt's id or by
 * connect::accounts::sign-in-here. Set only by those two; a start anywhere else is not.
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
      account ?? (yield* accountFor(suiteOf(service), handover.account));
    return Option.some(nameFor(handover, whose));
  }
);

/**
 * Uses a consent for an account's copy: whether `consent` was given for exactly the name that
 * account's copy goes under. Once, whatever it answers.
 */
export const consented = Effect.fn("connect.declared.consented")(
  function* consented(
    service: Service,
    account: string,
    consent: string | undefined
  ) {
    if (consent === undefined) {
      return false;
    }
    const name = yield* copyNameOf(service, account);
    const attempts = yield* DeclaredAttempts;
    return Option.isSome(name)
      ? yield* attempts.takeConsent(consent, service.id, name.value)
      : yield* attempts.takeConsent(consent, service.id, "");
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
