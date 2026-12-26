// The lines about meeting spaces and their members, as the person approving reads them. A meeting
// has no title in Meet, so it comes by its code, which its link ends with. Whom a call lets in,
// takes off or makes co-host is named whole.
import { between, inWords } from "google-suite/words";
import {
  address,
  approvalLine,
  exact,
  line,
  nothing,
  joined,
  moment,
} from "person-approval/line";
import type { Said } from "person-approval/line";

import { BY_ITSELF, madeWith } from "./shared.ts";
import type { Role, RoleNow, SpaceConfigInput } from "./shared.ts";

/** Each setting's value as a person reads it: with room for it, and in short. */
const SAID = {
  access_type: {
    // "Anyone with the join information (for example, the URL or phone access information)":
    // https://developers.google.com/workspace/meet/api/reference/rest/v2/spaces#accesstype
    OPEN: [
      line`ANYONE with link or phone number joins without knocking`,
      line`ANYONE joins`,
    ],
    RESTRICTED: [
      line`only invited people join without knocking`,
      line`only invited join`,
    ],
    TRUSTED: [
      line`the organisation, invited people and phones join without knocking`,
      line`organisation/invited/phones join`,
    ],
  },
  attendance_report: {
    DO_NOT_GENERATE: [line`no attendance report`, line`no attendance report`],
    GENERATE_REPORT: [
      line`an attendance report for the organizer`,
      line`attendance report`,
    ],
  },
  auto_recording: {
    OFF: [line`not recorded by itself`, line`no auto recording`],
    ON: [line`RECORDED by itself`, line`RECORDED`],
  },
  auto_smart_notes: {
    OFF: [line`no Gemini notes by itself`, line`no auto notes`],
    ON: [line`Gemini takes NOTES by itself`, line`Gemini NOTES`],
  },
  auto_transcription: {
    OFF: [line`not transcribed by itself`, line`no auto transcript`],
    ON: [line`TRANSCRIBED by itself`, line`TRANSCRIBED`],
  },
  chat_restriction: {
    HOSTS_ONLY: [line`only hosts chat`, line`only hosts chat`],
    NO_RESTRICTION: [line`everyone may chat`, line`all chat`],
  },
  default_join_as_viewer: {
    OFF: [line`people join as contributors`, line`join as contributors`],
    ON: [line`people join as viewers`, line`join as viewers`],
  },
  entry_point_access: {
    ALL: [line`joined from any app`, line`any app`],
    CREATOR_APP_ONLY: [
      line`joined only through the app that made it`,
      line`only its own app`,
    ],
  },
  moderation: {
    // "anyone inside your organization can record a meeting" with them off, and may transcribe it, have
    // notes taken, mute and remove:
    // https://support.google.com/meet/answer/10885841
    // https://support.google.com/meet/answer/7501121
    // https://support.google.com/meet/answer/9303164
    // https://support.google.com/meet/answer/12849897
    // https://support.google.com/meet/answer/14754931
    OFF: [
      line`host controls OFF (anyone in the organisation may record, transcribe, take notes, mute and remove)`,
      line`host controls OFF (organisation may record/mute/remove)`,
    ],
    ON: [line`host controls on`, line`host controls on`],
  },
  present_restriction: {
    HOSTS_ONLY: [line`only hosts show their screen`, line`only hosts present`],
    NO_RESTRICTION: [line`everyone may show their screen`, line`all present`],
  },
  reaction_restriction: {
    HOSTS_ONLY: [line`only hosts react`, line`only hosts react`],
    NO_RESTRICTION: [line`everyone may react`, line`all react`],
  },
} as const satisfies {
  readonly [Field in keyof SpaceConfigInput]-?: Readonly<
    Record<
      NonNullable<SpaceConfigInput[Field]>,
      readonly [full: Said, short: Said]
    >
  >;
};

/** One setting's value in words, or undefined when the call does not give it. */
const wordsOf = <Value extends string>(
  words: Readonly<Record<Value, readonly [Said, Said]>>,
  value: Value | undefined,
  isAmple: boolean
) => {
  if (value === undefined) {
    return;
  }
  const [full, short] = words[value];
  return isAmple ? full : short;
};

type Settings = {
  readonly [Field in keyof SpaceConfigInput]-?: Said | undefined;
};

/** Every setting of a config in words, by its name. */
const settingsSaid = (
  config: SpaceConfigInput,
  isAmple: boolean
): Settings => ({
  access_type: wordsOf(SAID.access_type, config.access_type, isAmple),
  attendance_report: wordsOf(
    SAID.attendance_report,
    config.attendance_report,
    isAmple
  ),
  auto_recording: wordsOf(SAID.auto_recording, config.auto_recording, isAmple),
  auto_smart_notes: wordsOf(
    SAID.auto_smart_notes,
    config.auto_smart_notes,
    isAmple
  ),
  auto_transcription: wordsOf(
    SAID.auto_transcription,
    config.auto_transcription,
    isAmple
  ),
  chat_restriction: wordsOf(
    SAID.chat_restriction,
    config.chat_restriction,
    isAmple
  ),
  default_join_as_viewer: wordsOf(
    SAID.default_join_as_viewer,
    config.default_join_as_viewer,
    isAmple
  ),
  entry_point_access: wordsOf(
    SAID.entry_point_access,
    config.entry_point_access,
    isAmple
  ),
  moderation: wordsOf(SAID.moderation, config.moderation, isAmple),
  present_restriction: wordsOf(
    SAID.present_restriction,
    config.present_restriction,
    isAmple
  ),
  reaction_restriction: wordsOf(
    SAID.reaction_restriction,
    config.reaction_restriction,
    isAmple
  ),
});

const given = (parts: readonly (Said | undefined)[]) =>
  joined(parts.filter((part) => part !== undefined));

/** What host controls limit: it holds only while they are on, and turning them off resets it. */
export const LIMITS = [
  "chat_restriction",
  "default_join_as_viewer",
  "present_restriction",
  "reaction_restriction",
] as const;

/** What only hosts may do, or everyone: together where room is short. */
const together = (config: SpaceConfigInput) => {
  const doing = [
    [line`chat`, config.chat_restriction],
    [line`present`, config.present_restriction],
    [line`react`, config.reaction_restriction],
  ] as const;
  const whoMay = (who: Said, value: "HOSTS_ONLY" | "NO_RESTRICTION") => {
    const may = doing.flatMap(([what, set]) => (set === value ? [what] : []));
    return may.length === 0 ? undefined : line`${who} ${between(may, line`/`)}`;
  };
  return [
    whoMay(line`only hosts`, "HOSTS_ONLY"),
    whoMay(line`all`, "NO_RESTRICTION"),
  ];
};

/** The limits a config gives. */
const limitsSaid = (config: SpaceConfigInput, isAmple: boolean) => {
  const words = settingsSaid(config, isAmple);
  return isAmple
    ? LIMITS.map((field) => words[field])
    : [...together(config), words.default_join_as_viewer];
};

/** Everything a config gives but who joins, which each line says in its own way. */
const othersSaid = (config: SpaceConfigInput, isAmple: boolean) => {
  const {
    access_type: _access,
    chat_restriction: _chat,
    default_join_as_viewer: _viewer,
    present_restriction: _present,
    reaction_restriction: _reaction,
    ...others
  } = settingsSaid(config, isAmple);
  return [...Object.values(others), ...limitsSaid(config, isAmple)];
};

/** Whether the meeting would record, transcribe or take notes without anybody starting it. */
export const recordsItself = (config: SpaceConfigInput = {}) =>
  BY_ITSELF.some((field) => config[field] === "ON");

/** What is kept of whoever joins, as a person reads it: with room for it, and in short. */
const captured = (config: SpaceConfigInput): readonly [Said, Said] => {
  if (config.auto_recording === "ON") {
    return [line`Whoever joins is recorded`, line`Records ALL`];
  }
  return config.auto_transcription === "ON"
    ? [line`What anyone says is written down`, line`Captures ALL`]
    : [line`Notes are taken of what anyone says`, line`Captures ALL`];
};

/**
 * What that means for whoever joins, and who may get the files without another question. "Each
 * feature is independent": notes or a transcript alone make no recording.
 * https://developers.google.com/workspace/meet/api/guides/meeting-spaces-configuration
 */
const recorded = (config: SpaceConfigInput, isAmple: boolean) => {
  if (!recordsItself(config)) {
    return nothing;
  }
  const [full, short] = captured(config);
  return isAmple
    ? line`. ${full}, and invited people may get the files by themselves`
    : line`. ${short}; guests may get files`;
};

interface Whose {
  readonly account?: string | undefined;
}

interface OnMeeting extends Whose {
  readonly meeting_code_now: string;
}

/** That a limit the call sets does nothing by itself, unless it turns the host controls on too. */
const needsControls = (config: SpaceConfigInput, isAmple: boolean) => {
  const isLimited = LIMITS.some((field) =>
    ["HOSTS_ONLY", "ON"].includes(config[field] ?? "")
  );
  if (!isLimited || config.moderation === "ON") {
    return nothing;
  }
  return isAmple
    ? line`. Such limits hold only while host controls are on`
    : line`. Limits need host controls`;
};

export const createSpaceLine = (
  input: Whose & { readonly config: SpaceConfigInput }
) =>
  inWords(
    (isAmple) => {
      const { config } = input;
      const made = madeWith(config);
      const {
        access_type = isAmple
          ? line`who joins: as the account has it`
          : line`who joins: as account has it`,
      } = settingsSaid(made, isAmple);
      const isLeftOpen =
        config.moderation === "ON" &&
        LIMITS.some((field) => config[field] === undefined);
      const rest = isAmple
        ? line`, other limits as the account has them`
        : line`, other limits as account has`;
      const limits = isLeftOpen ? rest : nothing;
      return line`Make a ${isAmple ? line`Google Meet` : line`Meet`} meeting: ${given([access_type, ...othersSaid(made, isAmple)])}${limits}${needsControls(config, isAmple)}${recorded(config, isAmple)}`;
    },
    { account: input.account }
  );

const NAMED = {
  chat_restriction: line`chat`,
  default_join_as_viewer: line`viewers`,
  present_restriction: line`screens`,
  reaction_restriction: line`reactions`,
} as const satisfies Record<(typeof LIMITS)[number], Said>;

/** What turning host controls off loses, or which limits hold beside the call's once they are on. */
const limitsThen = (
  config: SpaceConfigInput,
  config_now: SpaceConfigInput,
  isAmple: boolean
) => {
  if (config.moderation === "OFF") {
    return line`. That resets ${given(limitsSaid(config_now, isAmple))}`;
  }
  const others = LIMITS.filter((field) => config[field] === undefined);
  if (config.moderation === undefined || others.length === 0) {
    return nothing;
  }
  const unsaid = others.filter((field) => config_now[field] === undefined);
  // Those the call changes are said as they become.
  const kept = Object.fromEntries(
    others.map((field) => [field, config_now[field]])
  );
  return line`. Then${isAmple ? line` also` : nothing}: ${given([
    ...limitsSaid(kept, isAmple),
    unsaid.length === 0
      ? undefined
      : line`limits on ${joined(unsaid.map((field) => NAMED[field]))} Google does not say`,
  ])}`;
};

/** Who joins now, beside who joins then. */
const NOW_IN_SHORT = {
  OPEN: line`ANYONE joins`,
  RESTRICTED: line`only invited`,
  TRUSTED: line`organisation/invited/phones`,
} as const;

export const updateSpaceLine = (
  input: OnMeeting & {
    readonly config: SpaceConfigInput;
    readonly config_now: SpaceConfigInput;
  }
) =>
  inWords(
    (isAmple) => {
      const { config, config_now } = input;
      const [then, now] = [
        settingsSaid(config, isAmple),
        settingsSaid(config_now, isAmple),
      ];
      const access =
        then.access_type === undefined
          ? undefined
          : line`${then.access_type} (now ${now.access_type === undefined || config_now.access_type === undefined || isAmple ? (now.access_type ?? line`unsaid`) : NOW_IN_SHORT[config_now.access_type]})`;
      const which = isAmple
        ? line`the meeting ${exact(input.meeting_code_now)} for everyone who has its link`
        : line`Meet ${exact(input.meeting_code_now)}`;
      return line`Change ${which}: ${given([access, ...othersSaid(config, isAmple)])}${limitsThen(config, config_now, isAmple)}${needsControls(config, isAmple)}${recorded(config, isAmple)}`;
    },
    { account: input.account }
  );

export const endConferenceLine = (
  input: OnMeeting & { readonly started_now: string }
) =>
  approvalLine(
    line`END the call in the meeting ${exact(input.meeting_code_now)}, going on since ${moment(input.started_now)}, for everyone in it`,
    { account: input.account }
  );

type AnyRole = typeof Role.Type;

// "only the main host and promoted co-hosts can record a meeting", "Co-hosts can turn Host
// Management off": https://support.google.com/meet/answer/10885841
const COHOST = line`may record, mute and remove people, turn host controls off and end the call, and may get its recordings, transcripts and notes`;
const COHOST_SHORT = line`may record/mute/remove/end the call/turn controls off/get its files`;
const cohost = (isAmple: boolean) => (isAmple ? COHOST : COHOST_SHORT);

/**
 * Whoever stops being co-host during a call "still get[s] Meeting Artifacts" of it:
 * https://support.google.com/meet/answer/10885841
 */
const stillGets = (who: Said, isAmple: boolean) =>
  isAmple
    ? line`. ${who} may still get the files of a call going on now`
    : line`. ${who} may still get files`;

export const createMemberLine = (
  input: OnMeeting & { readonly email: string; readonly role?: AnyRole }
) =>
  inWords(
    (isAmple) =>
      input.role === "COHOST"
        ? line`Make ${address(input.email)} CO-HOST of the meeting ${exact(input.meeting_code_now)}: they join without knocking, ${cohost(isAmple)}`
        : line`Let ${address(input.email)} join the meeting ${exact(input.meeting_code_now)} without knocking${input.role === undefined ? nothing : line`, as a plain member`}`,
    { account: input.account }
  );

export interface MemberChange {
  readonly email_now: string;
  readonly member_id: string;
  readonly role: AnyRole;
  readonly role_now: RoleNow;
}

/** Whether a change leaves the member's role as it is. */
export const isUnchanged = ({ role, role_now }: MemberChange) =>
  (role_now ?? "ROLE_UNSPECIFIED") === role;

/** Each member with what is done to them, in the order the call gives. */
const changeOf = (member: MemberChange) => {
  const { email_now, role } = member;
  const then =
    role === "COHOST"
      ? line`make ${address(email_now)} CO-HOST`
      : line`take co-host from ${address(email_now)}`;
  return isUnchanged(member) ? line`${then} (as now)` : then;
};

/** That Google names no role for some of the members, or for all of them; empty for none. */
const unnamed = (
  members: readonly Pick<MemberChange, "role_now">[],
  isAmple: boolean
) => {
  const count = members.filter(({ role_now }) => role_now === null).length;
  if (count === 0) {
    return nothing;
  }
  if (count === members.length) {
    return line`. Google names no role for them now`;
  }
  return isAmple
    ? line`. Google names no role now for whom this makes co-host`
    : line`. Google names no role for some now`;
};

export const updateMembersLine = (
  input: OnMeeting & { readonly members: readonly MemberChange[] }
) =>
  inWords(
    (isAmple) => {
      const isGiven = input.members.some(({ role }) => role === "COHOST");
      const isTaken = input.members.some(({ role }) => role !== "COHOST");
      return line`${isAmple ? line`In the meeting` : line`Meeting`} ${exact(input.meeting_code_now)}: ${joined(input.members.map(changeOf))}${unnamed(input.members, isAmple)}${isGiven ? line`. A co-host ${cohost(isAmple)}` : nothing}${isTaken ? stillGets(isAmple ? line`Whoever loses it` : line`Former ones`, isAmple) : nothing}`;
    },
    { account: input.account }
  );

export const updateMemberLine = ({
  account,
  meeting_code_now,
  ...member
}: OnMeeting & MemberChange) =>
  updateMembersLine({ account, meeting_code_now, members: [member] });

export const deleteMemberLine = (
  input: OnMeeting & Omit<MemberChange, "role">
) =>
  inWords(
    (isAmple) =>
      line`Take ${address(input.email_now)}${input.role_now === null ? nothing : line`, CO-HOST,`} off the meeting ${exact(input.meeting_code_now)}: they have to knock from then on, unless its settings let them in${input.role_now === null ? unnamed([input], isAmple) : stillGets(line`They`, isAmple)}`,
    { account: input.account }
  );
