// A one-time, private browser sign-in whose cookies go directly to an operator-listed bridge.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import { CallFailure, NotAllowed } from "./failures.ts";
import { AccountName } from "./fields.ts";
import { SiteId } from "./site-shape.ts";

const Field = Schema.Struct({
  domain: Schema.optionalKey(Schema.String),
  from: Schema.Literals(["cookie", "local_storage", "request_header"]),
  key: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
});

const StepType = Schema.String.check(
  Schema.isPattern(/^[a-z][a-z0-9_.-]{0,63}$(?![\s\S])/u)
);
const StepId = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9_.:@-]{1,200}$(?![\s\S])/u)
);
const ErrorCode = Schema.String.check(
  Schema.isPattern(/^[A-Z][A-Z0-9_]{0,63}$(?![\s\S])/u)
);

export const NextStep = Schema.Struct({
  complete: Schema.optionalKey(Schema.Struct({ user_login_id: StepId })),
  step_id: Schema.optionalKey(StepId),
  type: StepType,
  user_login_id: Schema.optionalKey(StepId),
});
export type HandOverNext = typeof NextStep.Type;

const State = Schema.Literals([
  "waiting",
  "submitted",
  "refused",
  "cancelled",
  "expired",
]);

const Result = Schema.Struct({
  errcode: Schema.optionalKey(ErrorCode),
  id: Schema.String,
  next: Schema.optionalKey(NextStep),
  reason: Schema.optionalKey(Schema.String),
  state: State,
  status: Schema.optionalKey(Schema.Int),
});

const Event = Schema.Struct({
  ...Result.fields,
});
export type HandOverEvent = typeof Event.Type;

export const handOverStart = defineFunction({
  title: "Open a tab for the person to sign in",
  callerBound: true,
  // Connects the person's own account to its operator-listed bridge, like the existing sign-in flow.
  onBehalf: "nobody_else",
  description:
    "Opens a private site tab for its owner to sign in. When the tab reaches done, sends only the named cookies to that worker's operator-listed bridge origin, then closes the tab. Cookie values are never returned or stored by web-sessions.",
  error: CallFailure,
  guard: {
    facts: ({ account }) =>
      account === undefined
        ? { effect: "write" }
        : { account, effect: "write" },
  },
  id: "web-sessions::hand-over::start",
  input: Schema.Struct({
    account: Schema.optionalKey(AccountName),
    auth: Schema.String.annotate({
      description: "The bridge bearer secret reference, secret://NAME",
    }),
    fields: Schema.Array(Field).check(Schema.isMinLength(1)),
    sign_in: Schema.Struct({ done: Schema.String, url: Schema.String }),
    site: SiteId,
    to: Schema.Struct({
      origin: Schema.String,
      path: Schema.String,
      query: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
    }),
  }),
  output: Schema.Struct({ id: Schema.String, tab: Schema.String }),
});

export const handOverStatus = defineFunction({
  title: "Check a tab handed to the person",
  callerBound: true,
  description:
    "Reads the state of a hand-over started by this worker, including a constrained bridge error code or decoded next step after submission; free-text bridge errors are discarded.",
  error: NotAllowed,
  guard: { facts: () => ({ effect: "read" }) },
  id: "web-sessions::hand-over::status",
  input: Schema.Struct({ id: Schema.String }),
  output: Result,
  readOnly: true,
});

export const handOverCancel = defineFunction({
  title: "Close a tab handed to the person",
  callerBound: true,
  // Cancels the person's own waiting sign-in; no bridge is contacted.
  onBehalf: "nobody_else",
  description:
    "Cancels a waiting hand-over started by this worker and closes its tab.",
  error: NotAllowed,
  guard: { facts: () => ({ effect: "write" }) },
  id: "web-sessions::hand-over::cancel",
  input: Schema.Struct({ id: Schema.String }),
  output: Schema.Struct({ cancelled: Schema.Boolean }),
});

export const handOverOnDone = defineFunction({
  description:
    "Event: a browser session hand-over submitted, was refused, was cancelled, or expired. Observe it; never call it.",
  error: NotAllowed,
  id: "web-sessions::hand-over::on-done",
  input: Event,
  output: Event,
  private: true,
});
