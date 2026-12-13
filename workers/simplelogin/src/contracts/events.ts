/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// The events: functions only simplelogin calls (`private`) and others observe, as iii's own are.
// Each carries ids and what happened, never an address or a mail's words; a subscriber reads the
// rest through the worker's functions, so nothing from the account reaches every observer.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

const account = Schema.String.annotate({
  description: "The connected SimpleLogin account it happened in.",
});
const at = Schema.String.annotate({
  description: "When SimpleLogin recorded it (RFC 3339).",
});
const event_id = Schema.String.annotate({
  description:
    "The same for the same change: an event can come twice, so act once per event_id.",
});
const alias_id = Schema.Int.annotate({
  description: "Read it with simplelogin::aliases::get.",
});

export const AliasActivity = Schema.Struct({
  account,
  alias_id,
  at,
  event_id,
  kind: Schema.Literals(["forwarded", "replied", "blocked", "bounced"]),
});
export type AliasActivity = typeof AliasActivity.Type;

export const onAliasActivity = defineFunction({
  description:
    "Called by simplelogin once per mail forwarded to, replied from, blocked or bounced at an alias. Observe it and filter on input.kind; read the alias with simplelogin::aliases::get and what happened with simplelogin::aliases::activity. Only simplelogin calls it.",
  id: "simplelogin::on-alias-activity",
  input: AliasActivity,
  output: AliasActivity,
  private: true,
});

export const AliasCreated = Schema.Struct({ account, alias_id, at, event_id });
export type AliasCreated = typeof AliasCreated.Type;

export const onAliasCreated = defineFunction({
  description:
    "Called by simplelogin once per alias made, by anyone: a person in SimpleLogin, its browser extension, or a function here. Read it with simplelogin::aliases::get. Only simplelogin calls it.",
  id: "simplelogin::on-alias-created",
  input: AliasCreated,
  output: AliasCreated,
  private: true,
});

export const ContactCreated = Schema.Struct({
  account,
  alias_id,
  at,
  contact_id: Schema.Int.annotate({
    description: "Find it with simplelogin::contacts::list for the alias.",
  }),
  event_id,
});
export type ContactCreated = typeof ContactCreated.Type;

export const onContactCreated = defineFunction({
  description:
    "Called by simplelogin when someone writes to an alias for the first time, which makes them a contact of it. Read the contact with simplelogin::contacts::list. Only simplelogin calls it.",
  id: "simplelogin::on-contact-created",
  input: ContactCreated,
  output: ContactCreated,
  private: true,
});

export const NotificationPosted = Schema.Struct({
  account,
  event_id,
  notification_id: Schema.Int.annotate({
    description: "Read it with simplelogin::notifications::list.",
  }),
});
export type NotificationPosted = typeof NotificationPosted.Type;

export const onNotification = defineFunction({
  description:
    "Called by simplelogin once per notification SimpleLogin posts to the account. Read it with simplelogin::notifications::list. Only simplelogin calls it.",
  id: "simplelogin::on-notification",
  input: NotificationPosted,
  output: NotificationPosted,
  private: true,
});
