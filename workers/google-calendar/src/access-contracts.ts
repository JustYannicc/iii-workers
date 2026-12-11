// Who a calendar is shared with (its access rules), and the account's colours and settings.
import { Schema } from "effect";
import { reads, writes } from "google-suite";
import { defineFunction } from "iii-effect/contract";

import { AclRule, Color, Role, RuleId, Setting } from "./calendar-shapes.ts";
import { account, calendarId, Failure } from "./common.ts";

const notify = Schema.optionalKey(
  Schema.Boolean.annotate({
    description:
      "Email the person about the change; Google's default, true, unless given.",
  })
);

export const listRules = defineFunction({
  ...reads,
  description:
    "Lists who a calendar is shared with and how: each rule's role and the person, group or domain it is for. Needs owner access to the calendar.",
  error: Failure,
  id: "google-calendar::acl::list",
  input: Schema.Struct({
    account,
    calendar_id: calendarId,
    limit: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ maximum: 250, minimum: 1 }))
    ),
    page_token: Schema.optionalKey(Schema.String),
  }),
  output: Schema.Struct({
    next_page_token: Schema.NullOr(Schema.String),
    rules: Schema.Array(AclRule),
  }),
});

export const getRule = defineFunction({
  ...reads,
  description: "Reads one sharing rule of a calendar.",
  error: Failure,
  id: "google-calendar::acl::get",
  input: Schema.Struct({ account, calendar_id: calendarId, rule_id: RuleId }),
  output: AclRule,
});

export const shareCalendar = defineFunction({
  ...writes,
  description:
    "Shares a calendar: gives a person, a group, a whole domain or everyone (default, which makes it public) a role on it. Needs owner access.",
  error: Failure,
  id: "google-calendar::acl::create",
  input: Schema.Struct({
    account,
    calendar_id: calendarId,
    notify,
    role: Role,
    scope_type: Schema.Literals(["default", "user", "group", "domain"]),
    scope_value: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "The person's or group's address, or the domain; left out for default.",
      })
    ),
  }),
  output: AclRule,
});

export const updateRule = defineFunction({
  ...writes,
  description: "Changes the role a sharing rule gives.",
  error: Failure,
  id: "google-calendar::acl::update",
  input: Schema.Struct({
    account,
    calendar_id: calendarId,
    notify,
    role: Role,
    rule_id: RuleId,
  }),
  output: AclRule,
});

export const deleteRule = defineFunction({
  ...writes,
  description:
    "Stops sharing a calendar with the person, group or domain a rule is for.",
  error: Failure,
  id: "google-calendar::acl::delete",
  input: Schema.Struct({ account, calendar_id: calendarId, rule_id: RuleId }),
  output: Schema.Struct({ rule_id: Schema.String }),
});

export const getColors = defineFunction({
  ...reads,
  description:
    "The colours Google Calendar offers for calendars and events, by colour id.",
  error: Failure,
  id: "google-calendar::colors::get",
  input: Schema.Struct({ account }),
  output: Schema.Struct({
    calendar: Schema.Array(Color),
    event: Schema.Array(Color),
  }),
});

export const listSettings = defineFunction({
  ...reads,
  description:
    "The account's Google Calendar settings: its time zone, locale, first day of the week, 24-hour clock, default event length and the rest.",
  error: Failure,
  id: "google-calendar::settings::list",
  input: Schema.Struct({ account }),
  output: Schema.Struct({ settings: Schema.Array(Setting) }),
});

export const getSetting = defineFunction({
  ...reads,
  description: "One of the account's Google Calendar settings, by its id.",
  error: Failure,
  id: "google-calendar::settings::get",
  input: Schema.Struct({
    account,
    id: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_]+$/u)).annotate({
      description: "Such as timezone, locale or weekStart.",
    }),
  }),
  output: Setting,
});
