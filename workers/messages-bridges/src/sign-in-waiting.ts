// A sign-in the person already has in a browser of their own, taken over instead of a new one: the
// cookies the bridge's cookies step asks for wait in iii's secrets as
// `MESSAGES_BRIDGES_<NETWORK>_SIGN_IN`, a JSON object by cookie name, with this worker as the only
// reader. A sign-in that finds one submits it straight to the bridge and opens no page of the
// network's. It is a live session, so it goes as soon as that sign-in is over, however it ended, and
// one nobody uses goes within a quarter of an hour.
// The secret's name is fixed by the network, never a setting: a setting could point it at another
// secret, and send that to a bridge.
import { Effect, Option, Redacted, Schema } from "effect";
import { call, defineFunction, saidOnce } from "iii-effect";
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

const secretSwap = defineFunction({
  description:
    "Replace a secret if its value matches expected; null expects absence.",
  id: "secrets::compare-and-set",
  input: Schema.Struct({
    consumers: Schema.Array(Schema.String),
    expected: Schema.NullOr(Schema.String),
    name: Schema.String,
    value: Schema.String,
  }),
  output: Schema.Struct({ swapped: Schema.Boolean }),
});

/** Another one was written in the same moment. */
class NotKept extends Schema.TaggedError<NotKept>()("NotKept", {}) {}

/**
 * What iii's secrets says of a name without its value, or null for no such name: who may read it,
 * a keyed fingerprint of the value, and when it was last written.
 */
export const secretGet = defineFunction({
  description: "A secret's metadata, never its value.",
  id: "secrets::get",
  input: Schema.Struct({ name: Schema.String }),
  output: Schema.NullOr(
    Schema.Struct({
      consumers: Schema.Array(Schema.String),
      fingerprint: Schema.optionalKey(Schema.String),
      updated_at: Schema.optionalKey(Schema.String),
    })
  ),
});

/**
 * Which one waits: its value's fingerprint and when it was written, so that the same cookies handed
 * over again are another one. Nothing of the cookies can be read from it.
 */
const markOf = (found: typeof secretGet.output.Type) =>
  found?.fingerprint === undefined
    ? undefined
    : `${found.fingerprint}@${found.updated_at ?? ""}`;

const about = (network: string) =>
  call(secretGet, { name: waitingName(network) });

/** Whether a sign-in waits for `network`, asked without reading it. */
export const isWaiting = (network: string) =>
  about(network).pipe(
    Effect.map((found) => found?.consumers.includes(manifest.name) === true)
  );

/** What waits for a network: nothing, one this worker may not or could not read, or its text. */
export type Waiting =
  | { readonly kind: "none" }
  | { readonly kind: "forbidden" }
  | { readonly kind: "unread" }
  | {
      readonly kind: "held";
      /** Which one it is, so that only this one is deleted later. */
      readonly mark: string | undefined;
      readonly value: Redacted.Redacted;
    };

const KIND_OF = new Map<string, "none" | "forbidden">([
  ["SECRET_FORBIDDEN", "forbidden"],
  ["SECRET_NOT_FOUND", "none"],
]);

/** Reads what waits for `network`. Only "there is none" counts as none. */
export const waitingFor = (network: string) =>
  Effect.gen(function* reading() {
    // Marked before it is read: one sent again in between has another mark, and is kept.
    // Swallowed on purpose: without a mark it is still used, and the sweep deletes it later.
    const found = yield* about(network).pipe(Effect.option);
    const mark = markOf(Option.getOrNull(found));
    const value = yield* resolveSecret(`secret://${waitingName(network)}`);
    const held: Waiting = { kind: "held", mark, value };
    return held;
  }).pipe(
    Effect.catch(({ code }) =>
      Effect.gen(function* notHeld() {
        const waiting: Waiting = { kind: KIND_OF.get(code) ?? "unread" };
        if (waiting.kind !== "none") {
          yield* note({
            waiting_sign_in: waiting.kind,
            waiting_sign_in_code: code,
          });
        }
        return waiting;
      })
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

/**
 * Keeps one for the sign-in started next, in the place of one that waits, and gives its mark. A
 * worker stores only what is its own, and only against what it read (`secrets::compare-and-set`):
 * iii's secrets worker takes a plain `set` from no worker.
 */
export const keepWaiting = (network: string, value: string) =>
  Effect.gen(function* keeping() {
    const name = waitingName(network);
    const before = yield* resolveSecret(`secret://${name}`).pipe(
      Effect.map((held): string | null => Redacted.value(held)),
      Effect.catchIf(
        ({ code }) => code === "SECRET_NOT_FOUND",
        () => Effect.succeed(null)
      )
    );
    const { swapped } = yield* call(secretSwap, {
      consumers: [manifest.name],
      expected: before,
      name,
      value,
    });
    if (!swapped) {
      return yield* new NotKept();
    }
    // Swallowed on purpose: without its mark it is used all the same, and gone soon after.
    const found = yield* about(network).pipe(Effect.option);
    return markOf(Option.getOrNull(found));
  });

/**
 * The page starts the sign-in right after the hand-over, so one that waits this long is nobody's.
 * Looked at every five minutes (sign-in-registry.ts): none is there for longer than fifteen.
 */
const UNUSED_MS = 10 * 60_000;

/**
 * Deletes what waits while `gone` says so of it: a live session. A look or a delete that failed is
 * said, and the sweep deletes it once it is old enough.
 */
const dropWhile = (
  network: string,
  when: string,
  gone: (found: NonNullable<typeof secretGet.output.Type>) => boolean
) =>
  Effect.gen(function* dropping() {
    const found = yield* about(network).pipe(
      saidOnce(
        `messages-bridges looking ${when} for a waiting ${network} sign-in to delete`,
        { say: "kind" }
      ),
      Effect.map(Option.getOrNull)
    );
    if (found === null || !gone(found)) {
      return false;
    }
    return yield* call(secretDelete, { name: waitingName(network) }).pipe(
      Effect.map(({ deleted }) => deleted),
      Effect.catch(() =>
        Effect.logWarning(
          "A sign-in from the person's own browser is no longer needed and could not be deleted from iii's secrets"
        ).pipe(Effect.as(false))
      )
    );
  });

/** Deletes the one with that mark, used or no longer wanted: one sent again meanwhile stays. */
export const dropWaiting = (network: string, mark: string | undefined) =>
  dropWhile(
    network,
    "after a sign-in",
    (found) => mark !== undefined && markOf(found) === mark
  );

/** Deletes whichever waits: the sign-in it was brought for does not start. */
export const dropUnasked = (network: string) =>
  dropWhile(network, "beside a question", (found) =>
    found.consumers.includes(manifest.name)
  );

/** Deletes one of this worker's that nobody used for ten minutes. */
export const dropStale = (network: string, now: number) =>
  dropWhile(
    network,
    "for its age",
    (found) =>
      found.consumers.includes(manifest.name) &&
      now - Date.parse(found.updated_at ?? "") > UNUSED_MS
  );
