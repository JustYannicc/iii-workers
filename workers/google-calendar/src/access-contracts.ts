// Who a calendar is shared with (its access rules), and the account's colours and settings.
import { Schema } from "effect";
import { reads, writes } from "google-suite";
import { defineFunction } from "iii-effect/contract";
import { describeId } from "person-approval/contract";
import { asked } from "person-approval/line";

import { ASKS, describedBy, onCalendar, SendFailure } from "./asks.ts";
import { AclRule, Color, Role, RuleId, Setting } from "./calendar-shapes.ts";
import { account, calendarId, Failure } from "./common.ts";
import {
  deleteRuleLine,
  lessHasNoRoom,
  shareLine,
  updateRuleLine,
} from "./sharing-lines.ts";

const notify = Schema.optionalKey(
  Schema.Boolean.annotate({
    description:
      "Email the person about the change; Google's default, true, unless given.",
  })
);

export const listRules = defineFunction({
  title: "List who a calendar is shared with",
  ...reads,
  description:
    "Lists who a calendar is shared with and how: each rule's role and the person, group or domain it is for. Needs write access to the calendar.",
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
  title: "Show someone's access to a calendar",
  ...reads,
  description: "Reads one sharing rule of a calendar.",
  error: Failure,
  id: "google-calendar::acl::get",
  input: Schema.Struct({ account, calendar_id: calendarId, rule_id: RuleId }),
  output: AclRule,
});

const SHARE = { id: "google-calendar::acl::create" };
const ShareInput = Schema.Struct({
  ...onCalendar,
  notify,
  role: Role,
  scope_type: Schema.Literals(["default", "user", "group", "domain"]),
  scope_value: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "The person's or group's address, or the domain; left out for default.",
    })
  ),
});
const share = asked(ShareInput, shareLine);
export const shareCalendar = defineFunction({
  title: "Share a calendar",
  ...writes,
  ...SHARE,
  approvalDescribe: describeId(SHARE),
  description: `Shares a calendar: gives a person, a group, a whole domain or everyone (default, which makes it public) a role on it. Needs owner access. ${ASKS}`,
  error: SendFailure,
  input: share.input.check(
    Schema.makeFilter(({ scope_type, scope_value }) =>
      (scope_type === "default") === (scope_value === undefined)
        ? true
        : "give scope_value for a user, group or domain, and none for default"
    )
  ),
  onBehalf: "sends",
  output: AclRule,
});

const UPDATE = { id: "google-calendar::acl::update" };
const UpdateInput = Schema.Struct({
  ...onCalendar,
  notify,
  role: Role,
  role_now: Role.annotate({
    description:
      "The role the rule gives now, from google-calendar::acl::list. The person reads it when approving, and nothing changes when it is another.",
  }),
  rule_id: RuleId,
});
const update = asked(UpdateInput, updateRuleLine, lessHasNoRoom);
export const updateRule = defineFunction({
  title: "Change what someone may do in a calendar",
  ...writes,
  ...UPDATE,
  approvalDescribe: describeId(UPDATE),
  description: `Changes the role a sharing rule gives. ${ASKS}`,
  error: SendFailure,
  input: update.input,
  onBehalf: "sends",
  output: AclRule,
});

const DELETE = { id: "google-calendar::acl::delete" };
const DeleteInput = Schema.Struct({ ...onCalendar, rule_id: RuleId });
const remove = asked(DeleteInput, deleteRuleLine);
export const deleteRule = defineFunction({
  title: "Stop sharing a calendar",
  ...writes,
  ...DELETE,
  approvalDescribe: describeId(DELETE),
  description: `Stops sharing a calendar with the person, group or domain a rule is for. ${ASKS}`,
  error: SendFailure,
  input: remove.input,
  onBehalf: "sends",
  output: Schema.Struct({ rule_id: Schema.String }),
});

/** What the person approving each reads; approval-gate calls them. They change nothing. */
export const describeShare = describedBy(shareCalendar, share);
export const describeUpdateRule = describedBy(updateRule, update);
export const describeDeleteRule = describedBy(deleteRule, remove);

export const getColors = defineFunction({
  title: "List the colours on offer",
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
  title: "Show calendar settings",
  ...reads,
  description:
    "The account's Google Calendar settings: its time zone, locale, first day of the week, 24-hour clock, default event length and the rest.",
  error: Failure,
  id: "google-calendar::settings::list",
  input: Schema.Struct({ account }),
  output: Schema.Struct({ settings: Schema.Array(Setting) }),
});

export const getSetting = defineFunction({
  title: "Show one calendar setting",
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
