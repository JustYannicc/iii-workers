/* oxlint-disable max-classes-per-file -- the two failures a step function shares, one tagged class each. */
// A sign-in a worker drives step by step for connect (`auth.type: "worker_steps"`): a network
// connect cannot reach itself, such as a chat bridge on the machine, whose session stays with the
// bridge. Connect owns the contract, so every such worker answers the same steps and connect's page
// draws them: a QR code or a code to show, a few fields to ask, done, or refused. The worker
// implements `workerSteps(<its name>)` and starts each handler with `yield* fromConnect`. Connect
// keeps the account's name, identity and state, and no secret; what a person types in an asked
// field goes into one `step` call and nowhere else. A worker registers its service with
// `auth: { type: "worker_steps", kept: "on_machine", accounts? }`: `accounts: "one"` for a network
// that keeps one login on the machine (connect then starts no other while one is there), else
// "several", which leaving it out means.
import { Effect } from "effect";
import * as Schema from "effect/Schema";
import { callerName } from "iii-effect";
import { defineFunction } from "iii-effect/contract";

import { AccountLabel, slug } from "./service-contract.ts";
import {
  Answers,
  AskedField,
  ExpiresAt,
  Instead,
  MOST_ASKED,
  MOST_CODE,
  MOST_QR,
  MOST_QR_BYTES,
  MOST_TEXT,
  MOST_WHY,
  SignInId,
  TabId,
  Text,
} from "./step-shapes.ts";

/** The worker that calls every step function. */
export const CONNECT = "connect";

export {
  AskedField,
  MOST_ANSWER,
  MOST_ASKED,
  MOST_CODE,
  MOST_QR,
  MOST_QR_BYTES,
  MOST_TEXT,
  MOST_WHY,
  SignInId,
} from "./step-shapes.ts";

/**
 * The service whose row the sign-in is for: one worker may register several (one per network), and
 * an account is that service's, so (service, account) names it. Connect passes the row's own
 * service, never one a page or a caller chose.
 */
const RowService = slug(
  "The service whose row it is, such as messages-bridges-whatsapp."
);

const Done = Schema.Struct({
  done: Schema.Struct({
    id: Text(MOST_TEXT, "Who signed in, as the network names them for good."),
    name: Text(
      MOST_TEXT,
      "Who signed in, as the person knows them, such as a phone number. Shown only when it says nothing of how the sign-in is built or where; else the account is shown without a name."
    ),
  }),
}).annotate({
  description:
    "The sign-in finished. For a name whose login needed the person, the worker ends that old login here and records the new one. If connect then refuses who signed in, it calls forget for the name, which ends the new login, and the account stays as connect kept it, needing a sign-in again.",
});

const Refused = Schema.Struct({
  refused: Schema.Struct({
    why: Text(
      MOST_WHY,
      "Why, in plain words; connect shows it only when it names no address."
    ),
  }),
});

/** More than any site sets. */
const MOST_COOKIES = 400;

/** What one step answers: something to show, fields to ask, a tab to sign in in, whose it is, done, or refused. */
export const StepAnswer = Schema.Union([
  Schema.Struct({
    data: Text(
      MOST_QR,
      `What the QR code holds. Connect's page draws at most ${MOST_QR_BYTES} bytes of UTF-8, the most a phone still scans in its box: a longer one is not drawn, and the person is offered \`instead\` when the step gives it, or told the sign-in stopped.`
    ),
    expires_at: ExpiresAt,
    instead: Schema.optionalKey(Instead),
    show: Schema.Literal("qr"),
    sign_in_id: SignInId,
  }),
  Schema.Struct({
    code: Text(MOST_CODE, "The code the person types at the network."),
    expires_at: ExpiresAt,
    instead: Schema.optionalKey(Instead),
    link: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "Where the person types it. Connect's page never draws it: the person goes there themselves, and nothing the step shows travels in an address.",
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
    browser: Schema.Struct({ tab: TabId }),
    sign_in_id: SignInId,
  }).annotate({
    description:
      "The person signs in on the network's own page, in a tab of iii's browser the worker opened: connect's page opens that tab in iii's Browser panel and asks for the next step until it answers something else.",
  }),
  Done,
  Schema.Struct({
    whose: Schema.Struct({
      name: Text(MOST_TEXT, "Whose account it is, as the network says it."),
    }),
  }).annotate({
    description:
      "The network took a sign-in from the person's own browser. Nobody uses the account before the person says that it is theirs (::confirm); without an answer it stays so, listed by ::available as unconfirmed.",
  }),
  Refused,
]);

/** What removing an account does beyond this machine, on either answer of `available`. */
const removing = Schema.optionalKey(
  Text(
    MOST_WHY,
    "What removing one of its accounts does beyond this machine, in one sentence for the person; connect's page says it before an account is removed. Left out when it does nothing more."
  )
);

/** Something the person should know of the service now, on either answer of `available`. */
const note = Schema.optionalKey(
  Text(
    MOST_WHY,
    "One sentence for the person that connect's page shows on the row for as long as the worker says it, such as that a sign-in which did not finish may have left a session at the service, and where to end it. Left out when there is nothing to say."
  )
);

/** Which sign-in from the person's own browser an answer of theirs is to. */
const BroughtId = Text(
  MOST_TEXT,
  "Which one it is: made anew for each, so that an answer never counts for another."
);

/** What a sign-in from the person's own browser is of, on either answer of `available`. */
const own = {
  brings: Schema.optionalKey(
    Schema.Array(Schema.String).annotate({
      description:
        "The hosts whose cookies ::bring takes. Left out where a sign-in from the person's own browser cannot be taken over.",
    })
  ),
  unconfirmed: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        account: AccountLabel,
        name: Text(MOST_TEXT, "Whose account it is, as the network says it."),
        sign_in: BroughtId,
      })
    ).annotate({
      description:
        "The accounts signed in from the person's own browser that wait for their yes (::confirm).",
    })
  ),
};

/** The network or its bridge could not be reached: nothing was decided, ask again later. */
export class StepUnavailable extends Schema.TaggedError<StepUnavailable>()(
  "StepUnavailable",
  { reason: Text(MOST_WHY, "Why, in plain words.") }
) {}

/** A function a worker serves for connect alone was called by someone else. */
export class NotConnect extends Schema.TaggedError<NotConnect>()("NotConnect", {
  caller: Schema.String,
}) {
  override get message() {
    return `only connect may ask this, and the call came from ${this.caller}`;
  }
}

/**
 * A worker's step functions: `<worker>::sign-in::step` takes the next step (with the answers to
 * the last one's asked fields), `::cancel` stops one in progress, `::forget` signs the account out
 * where it is kept. Connect alone calls them; none is offered to agents, and none may be observed,
 * since a step's input can hold a password. A live login is never replaced (a first step for a
 * name whose login is connected or connecting is refused before anything is touched); a dead one
 * is replaced at `done`; `forget` ends only its name's login; and no login is left that no name
 * keeps.
 */
export const workerSteps = (worker: string) => ({
  available: defineFunction({
    callerBound: true,
    description:
      "Whether a sign-in of the service can start on this machine now, for connect alone, asked when its page reads the list: available, or why not in a sentence for the person (no address, no name of the worker or of how it is built). Quick, and reaching nothing outside the machine; connect waits 3 seconds and treats no answer as available. Optional: a worker that serves none is always available.",
    error: Schema.Union([NotConnect, StepUnavailable]),
    id: `${worker}::sign-in::available`,
    input: Schema.Struct({ service: RowService }),
    internal: true,
    observable: false,
    output: Schema.Union([
      Schema.Struct({
        available: Schema.Literal(true),
        note,
        removing,
        ...own,
      }),
      Schema.Struct({
        available: Schema.Literal(false),
        note,
        removing,
        ...own,
        why: Text(MOST_WHY, "Why it cannot start now, for the person."),
      }),
    ]),
    readOnly: true,
  }),
  bring: defineFunction({
    callerBound: true,
    description:
      "Takes the cookies of a sign-in the person has in their own browser, for connect alone: the next first step uses them in place of a new sign-in. Only a network that says brings in ::available takes them. Optional.",
    error: Schema.Union([NotConnect, StepUnavailable]),
    id: `${worker}::sign-in::bring`,
    input: Schema.Struct({
      // Blanked by iii's SDK wherever it does record inputs, for the `secret` in its name.
      secret_cookies: Schema.Array(
        Schema.Struct({ name: Schema.String, value: Schema.String })
      ).check(Schema.isMaxLength(MOST_COOKIES)),
      service: RowService,
    }),
    internal: true,
    observable: false,
    onBehalf: "nobody_else",
    output: Schema.Union([
      Schema.Struct({
        brought: Schema.Literal(true),
        mark: Schema.optionalKey(
          Text(
            MOST_TEXT,
            "Which one it is, for ::drop-brought: nothing of the cookies can be read from it."
          )
        ),
      }),
      Refused,
    ]),
  }),
  dropBrought: defineFunction({
    callerBound: true,
    description:
      "Forgets the cookies ::bring took, for connect alone, when the person left before a sign-in used them: exactly the one with that mark, never a newer one. Optional, for a worker that serves bring.",
    error: Schema.Union([NotConnect, StepUnavailable]),
    id: `${worker}::sign-in::drop-brought`,
    input: Schema.Struct({ mark: Schema.NonEmptyString, service: RowService }),
    internal: true,
    keeps:
      "Only this machine's unused copy goes: the person's own browser stays signed in, and they can hand it over again.",
    observable: false,
    onBehalf: "nobody_else",
    output: Schema.Struct({ dropped: Schema.Boolean }),
  }),
  confirm: defineFunction({
    callerBound: true,
    description:
      "The person's answer to whose account a sign-in from their own browser is, for connect alone. A yes keeps it: only then is the account used. A no signs it out at the network, in the browser it came from too. An answer to another one than waits now is over and changes nothing. Optional, for a worker that serves bring.",
    error: Schema.Union([NotConnect, StepUnavailable]),
    id: `${worker}::sign-in::confirm`,
    input: Schema.Struct({
      account: AccountLabel,
      service: RowService,
      sign_in: BroughtId,
      yes: Schema.Boolean,
    }),
    internal: true,
    observable: false,
    onBehalf: "nobody_else",
    output: Schema.Union([
      Done,
      Schema.Struct({
        over: Schema.Literal(true).annotate({
          description: "It waits no more: ended by the no, or gone before it.",
        }),
      }),
      Refused,
    ]),
  }),
  check: defineFunction({
    callerBound: true,
    description:
      "Whether an account still works, for connect alone, asked when the person presses Check now: the network or its bridge is asked for the state of exactly that account's login, and works says whether it is signed in. An answer nobody gave is StepUnavailable, never works: false. Optional: a worker that serves none tells connect by itself, with connect::accounts::report.",
    error: Schema.Union([NotConnect, StepUnavailable]),
    id: `${worker}::sign-in::check`,
    input: Schema.Struct({ account: AccountLabel, service: RowService }),
    internal: true,
    observable: false,
    output: Schema.Struct({ works: Schema.Boolean }),
    readOnly: true,
  }),
  cancel: defineFunction({
    callerBound: true,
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
    callerBound: true,
    description:
      "Signs an account out where it is kept, for connect alone: as the person removes it, or when connect refuses who a finished sign-in was. It ends only that name's login, never one another name also keeps, and a worker never leaves a login that no name keeps. A sign-out that got no answer is not a sign-out: connect keeps the account, saying the sign-in may still be on, until this answers.",
    error: Schema.Union([NotConnect, StepUnavailable]),
    id: `${worker}::sign-in::forget`,
    input: Schema.Struct({ account: AccountLabel, service: RowService }),
    internal: true,
    observable: false,
    calledBy:
      "Connect, once the person removed the account on its page or a sign-in was refused; agents are denied it",
    onBehalf: "deletes_for_good",
    output: Schema.Struct({ forgotten: Schema.Boolean }),
  }),
  step: defineFunction({
    callerBound: true,
    description:
      "The next step of signing an account in, for connect alone: something to show, fields to ask, done or refused. The answers to asked fields come back in input. A live login is never replaced: a first step (no sign_in_id) for a name whose login the worker has connected or connecting is refused at once, before the worker touches the network or its stored login, unless the worker reported when the network ends that login (ends_at), which the same person may then sign in again; changing who an account is means forget, then a new sign-in.",
    error: Schema.Union([NotConnect, StepUnavailable]),
    id: `${worker}::sign-in::step`,
    input: Schema.Struct({
      account: AccountLabel,
      service: RowService,
      input: Schema.optionalKey(Answers),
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
  const caller = yield* callerName;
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
