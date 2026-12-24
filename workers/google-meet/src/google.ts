// The parts of Meet's answers this worker reads, and how each becomes the function's output.
// Google leaves out a field that is not set, so nearly every field is optional here. Resource
// names (conferenceRecords/abc/participants/123) become the last id, which the functions take.
import { Schema } from "effect";

const Text = Schema.optionalKey(Schema.String);

/** The last part of a resource name: `conferenceRecords/abc/transcripts/t1` is `t1`. */
export const idOf = (name: string) => name.slice(name.lastIndexOf("/") + 1);
const idOrNull = (name: string | undefined) =>
  name === undefined ? null : idOf(name);

// https://developers.google.com/workspace/meet/api/reference/rest/v2/conferenceRecords
export const GoogleConference = Schema.Struct({
  endTime: Text,
  expireTime: Text,
  name: Schema.String,
  space: Text,
  startTime: Schema.String,
});
export const conferenceOf = (record: typeof GoogleConference.Type) => ({
  ended_at: record.endTime ?? null,
  expires_at: record.expireTime ?? null,
  id: idOf(record.name),
  space_id: idOrNull(record.space),
  started_at: record.startTime,
});

// https://developers.google.com/workspace/meet/api/reference/rest/v2/conferenceRecords.participants
const DisplayName = Schema.Struct({ displayName: Text });
export const GoogleParticipant = Schema.Struct({
  anonymousUser: Schema.optionalKey(DisplayName),
  earliestStartTime: Text,
  latestEndTime: Text,
  name: Schema.String,
  phoneUser: Schema.optionalKey(DisplayName),
  signedinUser: Schema.optionalKey(
    Schema.Struct({ displayName: Text, user: Text })
  ),
});
// Google sets one of the three, for how the participant joined.
const kindOf = ({
  anonymousUser,
  phoneUser,
  signedinUser,
}: typeof GoogleParticipant.Type) => {
  if (signedinUser !== undefined) {
    return ["signed_in", signedinUser.displayName] as const;
  }
  if (phoneUser !== undefined) {
    return ["phone", phoneUser.displayName] as const;
  }
  return ["anonymous", anonymousUser?.displayName] as const;
};

export const participantOf = (participant: typeof GoogleParticipant.Type) => {
  const { signedinUser } = participant;
  const [kind, display] = kindOf(participant);
  return {
    display_name: display ?? null,
    first_joined_at: participant.earliestStartTime ?? null,
    id: idOf(participant.name),
    kind,
    last_left_at: participant.latestEndTime ?? null,
    user_id: idOrNull(signedinUser?.user),
  };
};

// https://developers.google.com/workspace/meet/api/reference/rest/v2/conferenceRecords.participants.participantSessions
export const GoogleParticipantSession = Schema.Struct({
  endTime: Text,
  name: Schema.String,
  startTime: Text,
});
export const participantSessionOf = (
  session: typeof GoogleParticipantSession.Type
) => ({
  ended_at: session.endTime ?? null,
  id: idOf(session.name),
  started_at: session.startTime ?? null,
});

// https://developers.google.com/workspace/meet/api/reference/rest/v2/conferenceRecords.recordings
export const GoogleRecording = Schema.Struct({
  driveDestination: Schema.optionalKey(
    Schema.Struct({ exportUri: Text, file: Text })
  ),
  endTime: Text,
  name: Schema.String,
  startTime: Text,
  state: Schema.String,
});
export const recordingOf = (recording: typeof GoogleRecording.Type) => ({
  drive_file_id: recording.driveDestination?.file ?? null,
  ended_at: recording.endTime ?? null,
  id: idOf(recording.name),
  play_link: recording.driveDestination?.exportUri ?? null,
  started_at: recording.startTime ?? null,
  state: recording.state,
});

// https://developers.google.com/workspace/meet/api/reference/rest/v2/conferenceRecords.transcripts
// https://developers.google.com/workspace/meet/api/reference/rest/v2/conferenceRecords.smartNotes
// Transcripts and smart notes have the same shape: a Google Doc and when it was written.
export const GoogleDocArtifact = Schema.Struct({
  docsDestination: Schema.optionalKey(
    Schema.Struct({ document: Text, exportUri: Text })
  ),
  endTime: Text,
  name: Schema.String,
  startTime: Text,
  state: Schema.String,
});
export const docArtifactOf = (artifact: typeof GoogleDocArtifact.Type) => ({
  doc_link: artifact.docsDestination?.exportUri ?? null,
  document_id: artifact.docsDestination?.document ?? null,
  ended_at: artifact.endTime ?? null,
  id: idOf(artifact.name),
  started_at: artifact.startTime ?? null,
  state: artifact.state,
});

// https://developers.google.com/workspace/meet/api/reference/rest/v2/conferenceRecords.transcripts.entries
export const GoogleTranscriptEntry = Schema.Struct({
  endTime: Text,
  languageCode: Text,
  name: Schema.String,
  participant: Text,
  startTime: Text,
  text: Text,
});
export const transcriptEntryOf =
  (limit: number) => (entry: typeof GoogleTranscriptEntry.Type) => {
    const text = entry.text ?? "";
    // Not between the two halves of a character outside the BMP, such as an emoji.
    const end =
      limit < text.length && /[\uD800-\uDBFF]/u.test(text.charAt(limit - 1))
        ? limit - 1
        : limit;
    return {
      ended_at: entry.endTime ?? null,
      id: idOf(entry.name),
      language: entry.languageCode ?? null,
      participant_id: idOrNull(entry.participant),
      started_at: entry.startTime ?? null,
      text: text.slice(0, end),
      truncated: text.length > limit,
    };
  };

// https://developers.google.com/workspace/meet/api/reference/rest/v2/spaces#SpaceConfig
const Restrictions = Schema.Struct({
  chatRestriction: Text,
  defaultJoinAsViewerType: Text,
  presentRestriction: Text,
  reactionRestriction: Text,
});
export const GoogleSpaceConfig = Schema.Struct({
  accessType: Text,
  artifactConfig: Schema.optionalKey(
    Schema.Struct({
      recordingConfig: Schema.optionalKey(
        Schema.Struct({ autoRecordingGeneration: Text })
      ),
      smartNotesConfig: Schema.optionalKey(
        Schema.Struct({ autoSmartNotesGeneration: Text })
      ),
      transcriptionConfig: Schema.optionalKey(
        Schema.Struct({ autoTranscriptionGeneration: Text })
      ),
    })
  ),
  attendanceReportGenerationType: Text,
  entryPointAccess: Text,
  moderation: Text,
  moderationRestrictions: Schema.optionalKey(Restrictions),
});

// https://developers.google.com/workspace/meet/api/reference/rest/v2/spaces
export const GoogleSpace = Schema.Struct({
  activeConference: Schema.optionalKey(
    Schema.Struct({ conferenceRecord: Text })
  ),
  config: Schema.optionalKey(GoogleSpaceConfig),
  gatewaySipAccess: Schema.optionalKey(
    Schema.Array(Schema.Struct({ sipAccessCode: Text, uri: Text }))
  ),
  meetingCode: Text,
  meetingUri: Text,
  name: Schema.String,
  phoneAccess: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        languageCode: Text,
        phoneNumber: Text,
        pin: Text,
        regionCode: Text,
      })
    )
  ),
});

type Config = typeof GoogleSpaceConfig.Type;

const artifactsOf = (artifacts: Config["artifactConfig"]) => ({
  auto_recording: artifacts?.recordingConfig?.autoRecordingGeneration ?? null,
  auto_smart_notes:
    artifacts?.smartNotesConfig?.autoSmartNotesGeneration ?? null,
  auto_transcription:
    artifacts?.transcriptionConfig?.autoTranscriptionGeneration ?? null,
});

const restrictionsOf = (restrictions: Config["moderationRestrictions"]) => ({
  chat_restriction: restrictions?.chatRestriction ?? null,
  default_join_as_viewer: restrictions?.defaultJoinAsViewerType ?? null,
  present_restriction: restrictions?.presentRestriction ?? null,
  reaction_restriction: restrictions?.reactionRestriction ?? null,
});

const configOf = (config: Config) => ({
  access_type: config.accessType ?? null,
  attendance_report: config.attendanceReportGenerationType ?? null,
  entry_point_access: config.entryPointAccess ?? null,
  moderation: config.moderation ?? null,
  ...artifactsOf(config.artifactConfig),
  ...restrictionsOf(config.moderationRestrictions),
});

export const spaceOf = (space: typeof GoogleSpace.Type) => ({
  active_conference_id: idOrNull(space.activeConference?.conferenceRecord),
  config: configOf(space.config ?? {}),
  id: idOf(space.name),
  meeting_code: space.meetingCode ?? null,
  meeting_link: space.meetingUri ?? null,
  phone_access: (space.phoneAccess ?? []).map((phone) => ({
    language: phone.languageCode ?? null,
    number: phone.phoneNumber ?? null,
    pin: phone.pin ?? null,
    region: phone.regionCode ?? null,
  })),
  sip_access: (space.gatewaySipAccess ?? []).map((sip) => ({
    access_code: sip.sipAccessCode ?? null,
    uri: sip.uri ?? null,
  })),
});

// https://developers.google.com/workspace/meet/api/reference/rest/v2/spaces.members
export const GoogleMember = Schema.Struct({
  email: Text,
  name: Schema.String,
  role: Text,
  user: Text,
});
/** The id of the space a member is in: `spaces/<id>/members/<id>`. */
export const spaceOfMember = (member: typeof GoogleMember.Type) =>
  member.name.split("/")[1];
export const memberOf = (member: typeof GoogleMember.Type) => ({
  email: member.email ?? null,
  id: idOf(member.name),
  // The default role, which Google may answer or leave out: the same either way.
  role: member.role === "ROLE_UNSPECIFIED" ? null : (member.role ?? null),
  user_id: idOrNull(member.user),
});
