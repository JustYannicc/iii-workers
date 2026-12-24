// Meeting spaces, where people meet. Reading changes nothing. Making one runs, since nobody has its
// link yet; changing one and ending its call ask the person: nobody can tell who has the link, and a
// space does not say whose it is. Google lets an app end a call only in spaces it made itself.
import { Schema } from "effect";
import { reads, writes } from "google-suite";
import { defineFunction } from "iii-effect/contract";
import { describeContract, describeId } from "person-approval/contract";

import {
  ASKS,
  AsksFirst,
  RecordsByItself,
  SendFailure,
  showsWhole,
  WriteFailure,
} from "./asks.ts";
import {
  account,
  ConferenceId,
  Failure,
  Space,
  SpaceConfigInput,
  SpaceId,
  SpaceIdOrCode,
} from "./shared.ts";
import {
  createSpaceLine,
  endConferenceLine,
  LIMITS,
  updateSpaceLine,
} from "./space-lines.ts";

const MAKES =
  "Makes a new Meet space with its own link, ready to join, with the settings given. It does not record, transcribe or take notes by itself unless the call says so, whatever the account's default is; for the other settings the account's defaults hold. If Google keeps one of the three on all the same, it fails with RecordsByItself, which has the id of the meeting made.";

export const createSpace = defineFunction({
  ...writes,
  description: `${MAKES} Nobody has the link until it is given to them. auto_recording, auto_transcription or auto_smart_notes ON fail with AsksFirst, making nothing: google-meet::spaces::create-any does those, once the person approved it.`,
  error: Schema.Union([WriteFailure, AsksFirst, RecordsByItself]),
  id: "google-meet::spaces::create",
  input: Schema.Struct({
    account,
    config: Schema.optionalKey(SpaceConfigInput),
  }),
  onBehalf: "nobody_else",
  output: Space,
});

const someSetting = Schema.isMinProperties(1, {
  description: "At least one setting.",
});

const CREATE = { id: "google-meet::spaces::create-any" };
const CreateInput = Schema.Struct({
  account,
  config: SpaceConfigInput.check(someSetting),
});
export const createAnySpace = defineFunction({
  ...writes,
  ...CREATE,
  approvalDescribe: describeId(CREATE),
  description: `${MAKES} It may record, transcribe or take notes by itself, which google-meet::spaces::create refuses: it captures everyone who joins, and invited people may get the files without another question. ${ASKS}`,
  error: Schema.Union([SendFailure, RecordsByItself]),
  input: CreateInput.check(showsWhole(createSpaceLine)),
  onBehalf: "sends",
  output: Space,
});

export const getSpace = defineFunction({
  ...reads,
  description:
    "Reads a Meet space by its id or meeting code: its link, settings and the conference going on in it.",
  error: Failure,
  id: "google-meet::spaces::get",
  input: Schema.Struct({ account, space_id: SpaceIdOrCode }),
  output: Space,
});

const meeting_code_now = Schema.String.check(
  Schema.isPattern(/^[a-z]+-[a-z]+-[a-z]+$/u)
).annotate({
  description:
    "The meeting's code, which its link ends with: meeting_code of google-meet::spaces::get. The person knows the meeting by it, and nothing changes when it has another.",
});

export const READ =
  "The person reads it when approving, and nothing changes when it is otherwise, or when Google does not say.";

export const onMeeting = { account, meeting_code_now, space_id: SpaceId };

const UPDATE = { id: "google-meet::spaces::update" };
const UpdateInput = Schema.Struct({
  ...onMeeting,
  config: SpaceConfigInput.check(someSetting),
  config_now: SpaceConfigInput.annotate({
    description: `The same settings as they are now, from google-meet::spaces::get; and with moderation OFF also chat_restriction, default_join_as_viewer, present_restriction and reaction_restriction, which that resets. With moderation ON those of the four that config does not change, left out where google-meet::spaces::get gives null: they hold from then on. ${READ}`,
  }),
});

const FIELDS = [
  "access_type",
  "attendance_report",
  "auto_recording",
  "auto_smart_notes",
  "auto_transcription",
  "chat_restriction",
  "default_join_as_viewer",
  "entry_point_access",
  "moderation",
  "present_restriction",
  "reaction_restriction",
] as const satisfies readonly (keyof SpaceConfigInput)[];
const LIMITED: ReadonlySet<string> = new Set(LIMITS);

export const updateSpace = defineFunction({
  ...writes,
  ...UPDATE,
  approvalDescribe: describeId(UPDATE),
  description: `Changes the settings of a Meet space, such as who may join without knocking or whether it records itself, for everyone who has its link. Only the settings given change. ${ASKS}`,
  error: SendFailure,
  input: UpdateInput.check(
    showsWhole(updateSpaceLine),
    Schema.makeFilter(({ config, config_now }) =>
      FIELDS.every((field) => {
        const isGiven = config_now[field] !== undefined;
        if (config[field] === undefined && LIMITED.has(field)) {
          // Turning host controls on may meet limits Google does not say: the worker holds those.
          return (
            config.moderation === "ON" ||
            isGiven === (config.moderation === "OFF")
          );
        }
        return isGiven === (config[field] !== undefined);
      })
        ? true
        : "give config_now for exactly the settings config changes, and with moderation OFF for those it resets, with ON for the limits Google says"
    ),
    Schema.makeFilter(({ config, config_now }) =>
      FIELDS.every(
        (field) =>
          config[field] === undefined || config[field] !== config_now[field]
      )
        ? true
        : "leave out a setting that stays as it is"
    ),
    Schema.makeFilter(({ config }) =>
      config.moderation === "OFF" &&
      LIMITS.some((field) => config[field] !== undefined)
        ? "moderation OFF resets those settings: change them in a call of their own"
        : true
    )
  ),
  onBehalf: "sends",
  output: Space,
});

const END = { id: "google-meet::spaces::end-conference" };
const EndInput = Schema.Struct({
  ...onMeeting,
  conference_id: ConferenceId.annotate({
    description:
      "The call going on: active_conference_id of google-meet::spaces::get. A later one is not ended.",
  }),
  started_now: Schema.String.check(
    Schema.isPattern(/^[0-9T:.Z+-]+$/u)
  ).annotate({
    description: `When it began: started_at of google-meet::conferences::get, as it says it. ${READ}`,
  }),
});
export const endConference = defineFunction({
  ...writes,
  ...END,
  approvalDescribe: describeId(END),
  description: `Ends the call going on in a Meet space, removing everyone from it. Only for spaces this app made; with no call going on it fails with NotWhatWasApproved. ${ASKS}`,
  error: SendFailure,
  input: EndInput.check(showsWhole(endConferenceLine)),
  onBehalf: "sends",
  output: Schema.Struct({ space_id: Schema.String }),
});

/** What the person approving each reads; approval-gate calls them. They change nothing. */
export const describeCreateAnySpace = describeContract({
  ...createAnySpace,
  input: CreateInput,
});
export const describeUpdateSpace = describeContract({
  ...updateSpace,
  input: UpdateInput,
});
export const describeEndConference = describeContract({
  ...endConference,
  input: EndInput,
});
