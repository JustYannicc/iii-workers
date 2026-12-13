/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Approvals: offered by the prepare function and kept until they lapse. The function that would run
// one, aws::script::run, administers (`onBehalf: "administers"`) and refuses every call for now, so
// nothing uses them yet; what a person would read is still worked out here (its describe line).
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { KeyValueStore } from "effect/persistence";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import type { Json, JsonObject } from "effect/Schema";

import { Approval } from "./approval-contracts.ts";
import { isFields, isList } from "./credentials.ts";
import { settings } from "./settings.ts";
import { ServiceUnavailable } from "./shapes.ts";
import type { Ran } from "./shapes.ts";

/** An approval as kept: which function may use it, and whether it was used. */
const Kept = Schema.Struct({
  approval: Approval,
  function: Schema.String,
  /** Who the sign-in was at AWS when it was prepared; another sign-in under the name is refused. */
  identity: Schema.String,
  used: Schema.Boolean,
});
const codec = Schema.fromJsonString(Schema.toCodecJson(Kept));
const decode = Schema.decodeUnknownOption(codec);
const encode = Schema.encodeSync(codec);

export const PREFIX = "approval/";
const keyOf = (quote: string) => `${PREFIX}${quote}`;

const unavailable = (error: { readonly message: string }) =>
  new ServiceUnavailable({
    reason: `iii's state worker did not answer: ${error.message}`,
    service: "aws",
  });

/** `value` with every object's keys sorted by code unit, under any locale. */
const sorted = (value: Json): Json => {
  if (isList(value)) {
    return value.map(sorted);
  }
  if (isFields(value)) {
    return Object.fromEntries(
      Object.entries(value)
        .toSorted(([a], [b]) => (a > b ? 1 : -1))
        .map(([key, item]) => [key, sorted(item)])
    );
  }
  return value;
};

/** JSON with object keys sorted, so two equal values compare equal whatever order they came in. */
const canonical = (value: Json): string => JSON.stringify(sorted(value));

/**
 * The line approval-gate shows a person with a held run (its describe function): where, as whom
 * and in which Region first, so a cut never hides them; then the script itself (AWS's `code`, at
 * most 256 characters, NotShownWhole), the names of any other arguments, and where the output
 * goes.
 */
export const summaryOf = (approval: Approval) => {
  const where = `In AWS account ${approval.account_name} (${approval.aws_account_id}, ${approval.production ? "marked as PRODUCTION" : "not marked as production"}) as role ${approval.role}, Region ${approval.region}, through the sign-in ${approval.account}`;
  const { code } = approval.arguments;
  const others = Object.keys(approval.arguments).filter(
    (key) => key !== "code"
  );
  const run = Predicate.isString(code)
    ? `run ${code}`
    : "run the script in the arguments shown";
  const also =
    others.length === 0 ? "" : `, with the arguments ${others.join(", ")}`;
  return `${where}: ${run}${also}. Its output returns to the caller.`;
};

/**
 * A character a person approving cannot see, or one that reorders what they read: every format
 * character (bidirectional controls, zero-width marks, interlinear annotation), every
 * default-ignorable one (fillers, variation selectors, tags), controls, line and paragraph
 * separators, unassigned code points, and the blank braille cell. JSON already writes the C0
 * controls as escapes.
 */
const HIDDEN =
  /[\p{Default_Ignorable_Code_Point}\p{Cf}\p{Cc}\p{Cn}\p{Zl}\p{Zp}\u2800]/u;

/** The first hidden character in the script as shown, as `U+XXXX`, if any. */
export const hiddenIn = (args: JsonObject) => {
  const point = HIDDEN.exec(canonical(args))?.[0].codePointAt(0);
  return point === undefined
    ? undefined
    : `U+${point.toString(16).toUpperCase().padStart(4, "0")}`;
};

/** Offer an approval for `functionId` to use once; it goes back to the caller as it is kept. */
export const offer = (input: {
  readonly arguments: JsonObject;
  readonly functionId: string;
  readonly identity: string;
  readonly ran: Ran;
  readonly region: string;
}) =>
  Effect.gen(function* offering() {
    const { approval_minutes: minutes } = yield* settings.get;
    const now = yield* DateTime.now;
    const approval: Approval = {
      account: input.ran.sign_in,
      account_name: input.ran.account_name,
      arguments: input.arguments,
      aws_account_id: input.ran.account_id,
      expires: DateTime.formatIso(
        DateTime.addDuration(now, Duration.minutes(minutes))
      ),
      production: input.ran.production,
      quote: crypto.randomUUID(),
      region: input.region,
      role: input.ran.role,
    };
    const kv = yield* KeyValueStore.KeyValueStore;
    yield* kv
      .set(
        keyOf(approval.quote),
        encode({
          approval,
          function: input.functionId,
          identity: input.identity,
          used: false,
        })
      )
      .pipe(Effect.mapError(unavailable));
    return { approval, summary: summaryOf(approval) };
  });

/** Drop the approvals past their time; a person cannot allow those any more. */
export const sweep = Effect.gen(function* sweeping() {
  const kv = yield* KeyValueStore.KeyValueStore;
  const keys = yield* kv.keys.pipe(Effect.mapError(unavailable));
  const now = DateTime.toEpochMillis(yield* DateTime.now);
  let dropped = 0;
  for (const key of keys.filter((each) => each.startsWith(PREFIX))) {
    const text = yield* kv.get(key).pipe(Effect.mapError(unavailable));
    const kept = text === undefined ? Option.none() : decode(text);
    if (Option.isNone(kept) || Date.parse(kept.value.approval.expires) < now) {
      yield* kv.remove(key).pipe(Effect.mapError(unavailable));
      dropped += 1;
    }
  }
  return dropped;
});
