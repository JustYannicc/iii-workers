/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What every Meet contract shares: the account field, the failures, ids, and how a page is asked
// for and answered.
import { Id } from "connect/service";
import { Schema } from "effect";

import { service } from "./service.ts";

/** What any Meet function can fail with. The first two say what a person has to do. */
export const { Failure } = service;
export const { account } = service;

/** An id that goes into the address, described for the caller. */
export const IdOf = (description: string) => Id.annotate({ description });

export const ConferenceId = IdOf(
  "A conference's id, as google-meet::conferences::list answers it."
);
/** A meeting's code, which its link ends with. It is enough to join, so it is never logged. */
const CODE = /^[a-z]+-[a-z]+-[a-z]+$/iu;
export const SpaceId = Id.check(
  Schema.makeFilter((id) =>
    CODE.test(id)
      ? "that is a meeting's code: give the id google-meet::spaces::get answers for it"
      : true
  )
).annotate({
  description:
    "A meeting space's id, as google-meet::spaces::create and google-meet::spaces::get answer it; not its meeting code.",
});
/** Google takes a meeting code in place of the id only to read a space. */
export const SpaceIdOrCode = IdOf(
  "A meeting space's id, or its meeting code such as abc-mnop-xyz."
);

/** How many items a list answers at most, up to `most`. Google's own default applies otherwise. */
export const Limit = (most: number) =>
  Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ maximum: most, minimum: 1 })).annotate({
      description: `Most items to return, up to ${most}. Google's own page size unless given.`,
    })
  );

export const PageToken = Schema.optionalKey(
  Schema.String.annotate({
    description: "next_page_token of the page before, to read the next one.",
  })
);

export const NextPage = Schema.NullOr(Schema.String).annotate({
  description:
    "Pass as page_token to read the next page; null on the last page.",
});

const When = Schema.NullOr(Schema.String).annotate({
  description: "An RFC 3339 time, or null when not set yet.",
});

export const Conference = Schema.Struct({
  ended_at: When,
  expires_at: When.annotate({
    description:
      "When Google deletes the record, 30 days after the conference ended.",
  }),
  id: Schema.String,
  space_id: Schema.NullOr(Schema.String),
  started_at: Schema.String,
});

export const Participant = Schema.Struct({
  display_name: Schema.NullOr(Schema.String).annotate({
    description:
      "The name shown in the call; for a phone, a partly hidden number.",
  }),
  first_joined_at: When,
  id: Schema.String,
  kind: Schema.Literals(["signed_in", "anonymous", "phone"]),
  last_left_at: When.annotate({ description: "null while still in the call." }),
  user_id: Schema.NullOr(Schema.String).annotate({
    description:
      "The Google user's id, the same as in the People and Admin APIs; only for signed_in.",
  }),
});

export const ParticipantSession = Schema.Struct({
  ended_at: When,
  id: Schema.String,
  started_at: When,
});

const State = Schema.String.annotate({
  description:
    "STARTED, ENDED, or FILE_GENERATED once the file is there to read.",
});

export const Recording = Schema.Struct({
  drive_file_id: Schema.NullOr(Schema.String).annotate({
    description:
      "The MP4 file in Google Drive, once state is FILE_GENERATED. google-drive::files::get describes it.",
  }),
  ended_at: When,
  id: Schema.String,
  play_link: Schema.NullOr(Schema.String).annotate({
    description:
      "Where a person plays it in the browser, signed in to the account.",
  }),
  started_at: When,
  state: State,
});

/** A transcript or a smart note: a Google Doc Meet writes. */
export const DocArtifact = Schema.Struct({
  doc_link: Schema.NullOr(Schema.String).annotate({
    description:
      "Where a person reads it in the browser, signed in to the account.",
  }),
  document_id: Schema.NullOr(Schema.String).annotate({
    description:
      "The Google Doc, once state is FILE_GENERATED. google-drive::files::read reads it as text.",
  }),
  ended_at: When,
  id: Schema.String,
  started_at: When,
  state: State,
});

export const TranscriptEntry = Schema.Struct({
  ended_at: When,
  id: Schema.String,
  language: Schema.NullOr(Schema.String).annotate({
    description: "The language spoken, such as en-US.",
  }),
  participant_id: Schema.NullOr(Schema.String).annotate({
    description:
      "Who spoke: a participant of the conference, for google-meet::participants::get.",
  }),
  started_at: When,
  text: Schema.String,
  truncated: Schema.Boolean.annotate({
    description:
      "The text was longer than the entryTextLimit setting and was cut there.",
  }),
});

const Setting = (values: readonly [string, ...string[]], description: string) =>
  Schema.NullOr(Schema.String).annotate({
    description: `${description} One of ${values.join(", ")}, or null when Google does not say.`,
  });

const ON_OFF = ["ON", "OFF"] as const;
const RESTRICTION = ["HOSTS_ONLY", "NO_RESTRICTION"] as const;
const ACCESS = ["OPEN", "TRUSTED", "RESTRICTED"] as const;
const ENTRY = ["ALL", "CREATOR_APP_ONLY"] as const;
const REPORT = ["GENERATE_REPORT", "DO_NOT_GENERATE"] as const;

const ABOUT = {
  access_type:
    "Who joins without knocking: anyone with the link or phone number, people of the organisation, or only those invited.",
  attendance_report: "Whether an attendance report is made.",
  auto_recording:
    "Whether the meeting is recorded by itself, from when a host or co-host joins on the web.",
  auto_smart_notes:
    "Whether Gemini takes notes by itself, from when a host or co-host joins on the web.",
  auto_transcription:
    "Whether the meeting is transcribed by itself, from when a host or co-host joins on the web.",
  chat_restriction: "Who may chat while moderation is ON.",
  default_join_as_viewer:
    "Whether people join as viewers while moderation is ON.",
  entry_point_access:
    "Whether people join from anywhere or only from this app.",
  moderation:
    "Whether hosts control who may chat, present and react. While OFF, anyone in the organisation may record, transcribe, have notes taken, mute and remove people, and in Meet nobody can end the call for everyone or mute all at once.",
  present_restriction: "Who may share their screen while moderation is ON.",
  reaction_restriction: "Who may react while moderation is ON.",
} as const;

/** A space's settings as Meet answers them. */
export const SpaceConfig = Schema.Struct({
  access_type: Setting(ACCESS, ABOUT.access_type),
  attendance_report: Setting(REPORT, ABOUT.attendance_report),
  auto_recording: Setting(ON_OFF, ABOUT.auto_recording),
  auto_smart_notes: Setting(ON_OFF, ABOUT.auto_smart_notes),
  auto_transcription: Setting(ON_OFF, ABOUT.auto_transcription),
  chat_restriction: Setting(RESTRICTION, ABOUT.chat_restriction),
  default_join_as_viewer: Setting(ON_OFF, ABOUT.default_join_as_viewer),
  entry_point_access: Setting(ENTRY, ABOUT.entry_point_access),
  moderation: Setting(ON_OFF, ABOUT.moderation),
  present_restriction: Setting(RESTRICTION, ABOUT.present_restriction),
  reaction_restriction: Setting(RESTRICTION, ABOUT.reaction_restriction),
});

const Pick = <const Values extends readonly [string, ...string[]]>(
  values: Values,
  description: string
) => Schema.optionalKey(Schema.Literals(values).annotate({ description }));

/** The settings a caller sets; only those given are sent, and the rest stay as they are. */
export const SpaceConfigInput = Schema.Struct({
  access_type: Pick(ACCESS, ABOUT.access_type),
  attendance_report: Pick(REPORT, ABOUT.attendance_report),
  auto_recording: Pick(ON_OFF, ABOUT.auto_recording),
  auto_smart_notes: Pick(ON_OFF, ABOUT.auto_smart_notes),
  auto_transcription: Pick(ON_OFF, ABOUT.auto_transcription),
  chat_restriction: Pick(RESTRICTION, ABOUT.chat_restriction),
  default_join_as_viewer: Pick(ON_OFF, ABOUT.default_join_as_viewer),
  entry_point_access: Pick(ENTRY, ABOUT.entry_point_access),
  moderation: Pick(ON_OFF, ABOUT.moderation),
  present_restriction: Pick(RESTRICTION, ABOUT.present_restriction),
  reaction_restriction: Pick(RESTRICTION, ABOUT.reaction_restriction),
});
export type SpaceConfigInput = typeof SpaceConfigInput.Type;

/** The settings that record what is said without anybody starting it. */
export const BY_ITSELF = [
  "auto_recording",
  "auto_smart_notes",
  "auto_transcription",
] as const satisfies readonly (keyof SpaceConfigInput)[];

/**
 * What a new meeting is made with: those three off unless given, since the account's or its
 * organisation's own default could turn one on.
 */
export const madeWith = (given: SpaceConfigInput = {}): SpaceConfigInput => ({
  auto_recording: "OFF",
  auto_smart_notes: "OFF",
  auto_transcription: "OFF",
  ...given,
});

export const Space = Schema.Struct({
  active_conference_id: Schema.NullOr(Schema.String).annotate({
    description: "The conference going on in the space now, if any.",
  }),
  config: SpaceConfig,
  id: Schema.String,
  meeting_code: Schema.NullOr(Schema.String),
  meeting_link: Schema.NullOr(Schema.String).annotate({
    description: "The link people open to join.",
  }),
  phone_access: Schema.Array(
    Schema.Struct({
      language: Schema.NullOr(Schema.String),
      number: Schema.NullOr(Schema.String).annotate({
        description: "The number to dial, such as +12025550123.",
      }),
      pin: Schema.NullOr(Schema.String).annotate({
        description: "The PIN to enter after dialling.",
      }),
      region: Schema.NullOr(Schema.String),
    })
  ).annotate({ description: "How people join by phone; empty when none." }),
  sip_access: Schema.Array(
    Schema.Struct({
      access_code: Schema.NullOr(Schema.String),
      uri: Schema.NullOr(Schema.String),
    })
  ).annotate({
    description: "How a room system joins by SIP; empty when none.",
  }),
});

export const Role = Schema.Literals(["COHOST", "ROLE_UNSPECIFIED"]).annotate({
  description:
    "COHOST makes the member a co-host; ROLE_UNSPECIFIED takes that away and keeps them a member.",
});

/** The role a member has before a change: Google names only one, or none. */
export const RoleNow = Schema.NullOr(Schema.Literals(["COHOST"]));
export type RoleNow = typeof RoleNow.Type;

export const Member = Schema.Struct({
  email: Schema.NullOr(Schema.String),
  id: Schema.String,
  role: Schema.NullOr(Schema.String).annotate({
    description:
      "COHOST for a co-host; null when Google names no role for them, as with a plain member.",
  }),
  user_id: Schema.NullOr(Schema.String),
});
