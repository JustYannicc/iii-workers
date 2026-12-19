// What only connect's page in the console can do for a declared service: a sign-in that ends in
// writing its copy, a paste over a key kept elsewhere, and the consent that says replace for one
// copy's name.
import { Effect, Option } from "effect";

import { accountFor, suiteOf } from "./accounts.ts";
import type { Service } from "./contracts.ts";
import { DeclaredAttempts } from "./declared-attempts.ts";
import { keptElsewhere } from "./declared-copies.ts";
import { nameFor } from "./declared-copy-records.ts";
import { acceptedFor, perAccountCopy } from "./declared-entries.ts";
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
 * Whether a service's sign-in ends in writing a declared copy: such a sign-in begins only from
 * connect's own page (declared-attempts.ts), never from a link or a form alone.
 */
export const writesDeclaredCopy = Effect.fn("connect.declared.writes")(
  function* writesDeclaredCopy(service: Service) {
    const declared = yield* acceptedFor(service.id);
    return (
      declared?.handover !== undefined &&
      (declared.entry.kind ?? "key") === "key" &&
      service.auth.type === "oauth2"
    );
  }
);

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
