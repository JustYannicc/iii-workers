// A sign-in the person already has in a browser of their own, taken over instead of a new one: the
// cookies the bridge's cookies step asks for wait in iii's secrets as
// `MESSAGES_BRIDGES_<NETWORK>_SIGN_IN`, a JSON object by cookie name, with this worker as the only
// reader. A sign-in that finds one submits it straight to the bridge and opens no page of the
// network's. It is used once: taken by the network or refused as no longer good, it is deleted, so
// no copy of a live session is left lying here. One the network held back for now, or a bridge that
// did not answer, leaves it for the next try.
// The secret's name is fixed by the network, never a setting: a setting could point it at another
// secret, and send that to a bridge.
import { Effect, Option, Redacted, Schema } from "effect";
import { call, defineFunction } from "iii-effect";
import { resolveSecret } from "iii-effect-adapters/secrets";

import manifest from "../package.json" with { type: "json" };
import { cookieOf } from "./bridges.ts";
import type { Step } from "./bridges.ts";
import { note } from "./shared.ts";

/** The secret a network's waiting sign-in is kept under. */
export const waitingName = (network: string) =>
  `MESSAGES_BRIDGES_${network.toUpperCase().replaceAll("-", "_")}_SIGN_IN`;

const Cookies = Schema.fromJsonString(
  Schema.Record(Schema.String, Schema.String)
);

const secretDelete = defineFunction({
  description: "Delete a secret.",
  id: "secrets::delete",
  input: Schema.Struct({ name: Schema.String }),
  output: Schema.Struct({ deleted: Schema.Boolean }),
});

/** What iii's secrets says of a name without its value: who may read it, or null for no such name. */
export const secretGet = defineFunction({
  description: "A secret's metadata, never its value.",
  id: "secrets::get",
  input: Schema.Struct({ name: Schema.String }),
  output: Schema.NullOr(
    Schema.Struct({ consumers: Schema.Array(Schema.String) })
  ),
});

/** Whether a sign-in waits for `network`, asked without reading it. */
export const isWaiting = (network: string) =>
  call(secretGet, { name: waitingName(network) }).pipe(
    Effect.map((found) => found?.consumers.includes(manifest.name) === true)
  );

/** What waits for a network: nothing, a secret that did not answer, or its text. */
export type Waiting =
  | { readonly kind: "none" }
  | { readonly kind: "unread" }
  | { readonly kind: "held"; readonly value: Redacted.Redacted };

/** Reads what waits for `network`. Only "there is none" counts as none. */
export const waitingFor = (network: string) =>
  resolveSecret(`secret://${waitingName(network)}`).pipe(
    Effect.map((value): Waiting => ({ kind: "held", value })),
    Effect.catch(({ code }) =>
      code === "SECRET_NOT_FOUND"
        ? Effect.succeed<Waiting>({ kind: "none" })
        : note({ waiting_sign_in: "unread", waiting_sign_in_code: code }).pipe(
            Effect.as<Waiting>({ kind: "unread" })
          )
    )
  );

/**
 * The bridge's fields filled from the waiting cookies; none when one it needs is missing, empty or
 * no cookie. A field it can do without is left out. Pure.
 */
export const answersFrom = (
  step: Step,
  value: Redacted.Redacted
): Readonly<Record<string, string>> | undefined => {
  const cookies = Option.getOrUndefined(
    Schema.decodeUnknownOption(Cookies)(Redacted.value(value))
  );
  const fields = step.cookies?.fields ?? [];
  if (cookies === undefined || fields.length === 0) {
    return;
  }
  const answers: Record<string, string> = {};
  for (const field of fields) {
    const name = cookieOf(field)?.name;
    const held = name === undefined ? undefined : cookies[name];
    if (held !== undefined && held !== "") {
      answers[field.id] = held;
    } else if (field.required === true) {
      return;
    }
  }
  return answers;
};

/** Deletes what waited, once it was used. One that stays is said: it is a live session. */
export const dropWaiting = (network: string) =>
  call(secretDelete, { name: waitingName(network) }).pipe(
    Effect.asVoid,
    Effect.catch(({ code }) =>
      note({ waiting_sign_in_left: code }).pipe(
        Effect.andThen(
          Effect.logWarning(
            "A sign-in taken over from the person's own browser was used and could not be deleted from iii's secrets"
          )
        )
      )
    )
  );
