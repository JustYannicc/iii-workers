// What an automation can start from: a scheduled mail that did not go out.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

const NotSent = Schema.Struct({
  account: Schema.String,
  draft_id: Schema.String,
  event_id: Schema.String.annotate({
    description:
      "The scheduled send's id: the same when the event comes twice, so drop one seen before.",
  }),
  may_have_gone_out: Schema.Boolean.annotate({
    description:
      "true when nobody knows, since Gmail's answer was lost or an error of its own: gmail::drafts::get fails with DraftNotFound if it did.",
  }),
  reason: Schema.Literals(["changed", "failed"]).annotate({
    description:
      "changed: the draft is not the one the person approved. failed: anything else, such as Gmail refusing it, the account having to be signed in again, Gmail being turned off for it, or its name being gone or another Google account's by now.",
  }),
  send_at: Schema.String,
});

export const onScheduledNotSent = defineFunction({
  description:
    "Called by gmail when a scheduled mail did not go out at its time, because its draft was changed, Gmail refused it, the account was signed out or removed or its name is another account's now, or when nobody knows whether it did. Carries no subject, text or address. Observe it; only gmail calls it.",
  id: "gmail::on-scheduled-not-sent",
  input: NotSent,
  output: NotSent,
  private: true,
});
