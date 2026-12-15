/* oxlint-disable max-classes-per-file -- the two failures a step function shares, one tagged class each. */
// A sign-in a worker drives step by step for connect (`auth.type: "worker_steps"`): a network
// connect cannot reach itself, such as a chat bridge on the machine, whose session stays with the
// bridge. Connect owns the contract, so every such worker answers the same steps and connect's page
// draws them: a QR code or a code to show, a few fields to ask, done, or refused. The worker
// implements `workerSteps(<its name>)` and starts each handler with `yield* fromConnect`. Connect
// keeps the account's name, identity and state, and no secret; what a person types in an asked
// field goes into one `step` call and nowhere else.
import { Effect } from "effect";
import * as Schema from "effect/Schema";
import { CurrentInvocation } from "iii-effect";
import { defineFunction } from "iii-effect/contract";

import { AccountLabel, slug } from "./service-contract.ts";

/** The worker that calls every step function. */
export const CONNECT = "connect";

/** The most fields one step asks for. */
export const MOST_ASKED = 4;
/** The longest answer a person gives to one asked field. */
export const MOST_ANSWER = 512;
/** The longest QR payload a step shows. */
export const MOST_QR = 2048;
/** The longest code a step shows. */
export const MOST_CODE = 16;
/** The longest label, name or reason a step gives. */
export const MOST_TEXT = 200;
/** The longest refusal a step gives, as plain words. */
export const MOST_WHY = 300;

const Text = (most: number, description: string) =>
  Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(most)).annotate(
    { description }
  );

/**
 * The service whose row the sign-in is for: one worker may register several (one per network), and
 * an account is that service's, so (service, account) names it. Connect passes the row's own
 * service, never one a page or a caller chose.
 */
const RowService = slug(
  "The service whose row it is, such as messages-matrix-whatsapp."
);

/** The id connect and the worker name one sign-in in progress by. */
export const SignInId = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9_-]{1,64}$/u)
).annotate({ description: "The sign-in in progress, as the worker named it." });

/** When what a step shows stops working, as ISO 8601. */
const ExpiresAt = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/u)
).annotate({ description: "When it stops working, ISO 8601 in UTC." });

/** One field a step asks the person for. */
export const AskedField = Schema.Struct({
  kind: Schema.Literals(["text", "password", "phone", "code"]).annotate({
    description:
      "How the page asks: a password is never shown again or logged; a phone number and a code get their own keyboards.",
  }),
  label: Text(MOST_TEXT, "What the person is asked, such as Phone number."),
  name: slug("What the answer comes back under, such as phone."),
});

/** What one step answers: something to show, fields to ask, done, or refused. */
export const StepAnswer = Schema.Union([
  Schema.Struct({
    data: Text(MOST_QR, "What the QR code holds."),
    expires_at: ExpiresAt,
    show: Schema.Literal("qr"),
    sign_in_id: SignInId,
  }),
  Schema.Struct({
    code: Text(MOST_CODE, "The code the person types at the network."),
    expires_at: ExpiresAt,
    link: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "Where the person types it: https, at an origin the service's description lists. Shown only then.",
      })
    ),
    show: Schema.Literal("code"),
    sign_in_id: SignInId,
  }),
  Schema.Struct({
    ask: Schema.Array(AskedField).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(MOST_ASKED)
    ),
    sign_in_id: SignInId,
  }),
  Schema.Struct({
    done: Schema.Struct({
      id: Text(MOST_TEXT, "Who signed in, as the network names them for good."),
      name: Text(MOST_TEXT, "Who signed in, as the person knows them."),
    }),
  }),
  Schema.Struct({
    refused: Schema.Struct({
      why: Text(
        MOST_WHY,
        "Why, in plain words; connect shows it only when it names no address."
      ),
    }),
  }),
]);

/** The network or its bridge could not be reached: nothing was decided, ask again later. */
export class StepUnavailable extends Schema.TaggedError<StepUnavailable>()(
  "StepUnavailable",
  { reason: Text(MOST_WHY, "Why, in plain words.") }
) {}

/** A step function was called by someone other than connect. */
export class NotConnect extends Schema.TaggedError<NotConnect>()("NotConnect", {
  caller: Schema.String,
}) {
  override get message() {
    return `only connect calls a sign-in's steps, and this call came from ${this.caller}`;
  }
}

/**
 * A worker's step functions: `<worker>::sign-in::step` takes the next step (with the answers to
 * the last one's asked fields), `::cancel` stops one in progress, `::forget` signs the account out
 * where it is kept. Connect alone calls them; none is offered to agents, and none may be observed,
 * since a step's input can hold a password.
 */
export const workerSteps = (worker: string) => ({
  cancel: defineFunction({
    description:
      "Stops a sign-in in progress, for connect alone; nothing is kept of it.",
    error: Schema.Union([NotConnect, StepUnavailable]),
    id: `${worker}::sign-in::cancel`,
    input: Schema.Struct({
      account: AccountLabel,
      service: RowService,
      sign_in_id: SignInId,
    }),
    internal: true,
    observable: false,
    onBehalf: "nobody_else",
    output: Schema.Struct({ cancelled: Schema.Boolean }),
  }),
  forget: defineFunction({
    description:
      "Signs an account out where it is kept, for connect alone, as the person removes it. Connect forgets the account whatever this answers.",
    error: Schema.Union([NotConnect, StepUnavailable]),
    id: `${worker}::sign-in::forget`,
    input: Schema.Struct({ account: AccountLabel, service: RowService }),
    internal: true,
    observable: false,
    onBehalf: "nobody_else",
    output: Schema.Struct({ forgotten: Schema.Boolean }),
  }),
  step: defineFunction({
    description:
      "The next step of signing an account in, for connect alone: something to show, fields to ask, done or refused. The answers to asked fields come back in input.",
    error: Schema.Union([NotConnect, StepUnavailable]),
    id: `${worker}::sign-in::step`,
    input: Schema.Struct({
      account: AccountLabel,
      service: RowService,
      input: Schema.optionalKey(
        Schema.Record(
          slug("An asked field's name."),
          Schema.String.check(Schema.isMaxLength(MOST_ANSWER))
        ).check(
          Schema.makeFilter(
            (answers) => Object.keys(answers).length <= MOST_ASKED,
            { description: `At most ${MOST_ASKED} answers.` }
          )
        )
      ),
      sign_in_id: Schema.optionalKey(SignInId),
    }),
    internal: true,
    observable: false,
    onBehalf: "nobody_else",
    output: StepAnswer,
  }),
});

/** Refuses every caller but connect: the first line of each step function's handler. */
export const fromConnect = Effect.gen(function* fromConnectCheck() {
  const caller = (yield* CurrentInvocation)?.caller?.worker;
  return caller === CONNECT
    ? undefined
    : yield* new NotConnect({ caller: caller ?? "no worker" });
});

/**
 * A code's link as connect may draw it: only an https address at one of the origins the service's
 * description lists, checked before anything shows it. Anything else is shown as no link at all.
 */
export const shownLink = (
  link: string | undefined,
  origins: readonly string[]
): string | undefined => {
  if (link === undefined || !URL.canParse(link)) {
    return undefined;
  }
  const url = new URL(link);
  return url.protocol === "https:" &&
    url.username === "" &&
    url.password === "" &&
    origins.includes(url.origin)
    ? url.href
    : undefined;
};
