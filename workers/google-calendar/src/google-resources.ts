// What Google Calendar answers about calendars themselves, their sharing rules, colours and
// settings: the parts this worker reads.
import { Schema } from "effect";

// https://developers.google.com/workspace/calendar/api/v3/reference/calendars#resource
export const GoogleCalendar = Schema.Struct({
  dataOwner: Schema.optionalKey(Schema.String),
  description: Schema.optionalKey(Schema.String),
  id: Schema.String,
  location: Schema.optionalKey(Schema.String),
  summary: Schema.optionalKey(Schema.String),
  timeZone: Schema.optionalKey(Schema.String),
});

// https://developers.google.com/workspace/calendar/api/v3/reference/acl#resource
export const GoogleRule = Schema.Struct({
  id: Schema.String,
  role: Schema.String,
  scope: Schema.Struct({
    type: Schema.String,
    value: Schema.optionalKey(Schema.String),
  }),
});

// https://developers.google.com/workspace/calendar/api/v3/reference/acl/list#response
export const RuleList = Schema.Struct({
  items: Schema.optionalKey(Schema.Array(GoogleRule)),
  nextPageToken: Schema.optionalKey(Schema.String),
});

const ColorMap = Schema.Record(
  Schema.String,
  Schema.Struct({ background: Schema.String, foreground: Schema.String })
);

// https://developers.google.com/workspace/calendar/api/v3/reference/colors#resource
export const Colors = Schema.Struct({
  calendar: Schema.optionalKey(ColorMap),
  event: Schema.optionalKey(ColorMap),
});

// https://developers.google.com/workspace/calendar/api/v3/reference/settings#resource
export const GoogleSetting = Schema.Struct({
  id: Schema.String,
  value: Schema.String,
});

// https://developers.google.com/workspace/calendar/api/v3/reference/settings/list#response
export const SettingList = Schema.Struct({
  items: Schema.optionalKey(Schema.Array(GoogleSetting)),
  nextPageToken: Schema.optionalKey(Schema.String),
});
