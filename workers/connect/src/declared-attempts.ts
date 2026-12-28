// What only connect's own page in the console can begin for a declared service, kept in memory and
// never logged: a person's consent to replace a key kept where one copy goes, and a sign-in that
// opens on the start page in a tab of its own.
//
// - A consent is asked for by the page (connect::accounts::replace-consent) for one copy's name,
//   the service and the account, and is usable once, within five minutes, for that name alone:
//   the paste or the sign-in that presents it. Presenting it is the person's yes on the page.
// - A sign-in whose end writes a declared copy begins only from the page (connect::accounts::sign-
//   in, called by the page), which keeps the service and the account here under an id nobody can
//   guess. The tab opens on /connect/start with that id alone; the start page takes no other
//   start for such a service, and an id once, within five minutes.
//
// Neither is anything a header vouches for. A page in iii's console calls under the tab's one
// browser: name, so another worker's page can call these functions too (iii-hq/iii#2783).
import { randomBytes } from "node:crypto";

import { Clock, Context, Effect, Layer, Option } from "effect";

/** How long a consent or a start lasts. */
const LIFE_MS = 5 * 60_000;

/** At most this many of each are kept; the oldest go first. */
const MOST = 50;

/** A sign-in the page began for the start page to open. */
export interface PendingStart {
  readonly service: string;
  readonly account: string;
  readonly named: boolean;
  readonly renew: boolean;
  readonly clientRef?: string | undefined;
  /** The copy's name its page asked about replacing a key under: a yes there is for that one. */
  readonly asksFor?: string | undefined;
  readonly expiresAt: number;
}

interface Consent {
  readonly service: string;
  /** The one secret's name it lets be replaced. */
  readonly name: string;
  readonly expiresAt: number;
}

export interface DeclaredAttemptsKeeper {
  /** A consent to replace the key kept under `name` for `service`: its id. */
  readonly consent: (service: string, name: string) => Effect.Effect<string>;
  /**
   * Uses a consent: whether `id` is live and was given for exactly this service and name. Once:
   * a consent used, run out or for another name is forgotten and never counts again.
   */
  readonly takeConsent: (
    id: string,
    service: string,
    name: string
  ) => Effect.Effect<boolean>;
  /** A consent's name, while it is live, without using it. */
  readonly consentFor: (
    id: string,
    service: string
  ) => Effect.Effect<Option.Option<string>>;
  /** A sign-in for the start page: its id. */
  readonly begin: (
    start: Omit<PendingStart, "expiresAt">
  ) => Effect.Effect<string>;
  /** Its page asks whether the key kept under `name` may be replaced; none when it asks nothing. */
  readonly asks: (id: string, name: string | undefined) => Effect.Effect<void>;
  /** A start's sign-in while it is live, without using it. */
  readonly peek: (id: string) => Effect.Effect<Option.Option<PendingStart>>;
  /** Uses a start: its sign-in, once, while it is live. */
  readonly take: (id: string) => Effect.Effect<Option.Option<PendingStart>>;
}

export class DeclaredAttempts extends Context.Service<
  DeclaredAttempts,
  DeclaredAttemptsKeeper
>()("connect/DeclaredAttempts") {}

const newId = () => randomBytes(24).toString("base64url");

/** Forgets what ran out, and the oldest beyond the cap. */
const tidy = <A extends { readonly expiresAt: number }>(
  kept: Map<string, A>,
  at: number
) => {
  for (const [id, each] of kept) {
    if (each.expiresAt <= at) {
      kept.delete(id);
    }
  }
  for (const id of [...kept.keys()].slice(0, Math.max(0, kept.size - MOST))) {
    kept.delete(id);
  }
};

/** One kept thing by its id while it is live, the rest tidied first. */
const live = <A extends { readonly expiresAt: number }>(
  kept: Map<string, A>,
  id: string
) =>
  Clock.currentTimeMillis.pipe(
    Effect.map((at) => {
      tidy(kept, at);
      return Option.fromNullishOr(kept.get(id));
    })
  );

export const declaredAttemptsLive = Layer.sync(DeclaredAttempts, () => {
  const consents = new Map<string, Consent>();
  const starts = new Map<string, PendingStart>();
  return DeclaredAttempts.of({
    asks: (id, name) =>
      live(starts, id).pipe(
        Effect.flatMap(
          Option.match({
            onNone: () => Effect.void,
            onSome: (start) =>
              Effect.sync(() => {
                // A page opened again that would ask about another name leaves a yes to neither.
                const isOther = "asksFor" in start && start.asksFor !== name;
                starts.set(id, {
                  ...start,
                  asksFor: isOther ? undefined : name,
                });
              }),
          })
        )
      ),
    begin: (start) =>
      Clock.currentTimeMillis.pipe(
        Effect.map((at) => {
          tidy(starts, at);
          const id = newId();
          starts.set(id, { ...start, expiresAt: at + LIFE_MS });
          return id;
        })
      ),
    consent: (service, name) =>
      Clock.currentTimeMillis.pipe(
        Effect.map((at) => {
          tidy(consents, at);
          const id = newId();
          consents.set(id, { expiresAt: at + LIFE_MS, name, service });
          return id;
        })
      ),
    consentFor: (id, service) =>
      live(consents, id).pipe(
        Effect.map(
          Option.flatMap((consent) =>
            consent.service === service
              ? Option.some(consent.name)
              : Option.none()
          )
        )
      ),
    peek: (id) => live(starts, id),
    take: (id) =>
      live(starts, id).pipe(
        Effect.tap(() =>
          Effect.sync(() => {
            starts.delete(id);
          })
        )
      ),
    takeConsent: (id, service, name) =>
      live(consents, id).pipe(
        Effect.map((found) => {
          consents.delete(id);
          return Option.exists(
            found,
            (consent) => consent.service === service && consent.name === name
          );
        })
      ),
  });
});
