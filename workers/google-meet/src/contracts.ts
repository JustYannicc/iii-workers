// What the worker offers: ids, typed input and output, typed failures. Every function takes
// `account`, the name of a connected Google account; without it the default account is used,
// except google-meet::conferences::list, which then asks every account.
export {
  getSmartNote,
  getRecording,
  getTranscript,
  getTranscriptEntry,
  listRecordings,
  listSmartNotes,
  listTranscriptEntries,
  listTranscripts,
} from "./artifact-contracts.ts";
export {
  getConference,
  getParticipant,
  getParticipantSession,
  listConferences,
  listParticipants,
  listParticipantSessions,
  PageNeedsAccount,
} from "./conference-contracts.ts";
export {
  Conference,
  DocArtifact,
  Failure,
  Member,
  Participant,
  ParticipantSession,
  Recording,
  Space,
  SpaceConfig,
  TranscriptEntry,
} from "./shared.ts";
export {
  AsksFirst,
  FieldNotTaken,
  NotWhatWasApproved,
  RecordsByItself,
} from "./asks.ts";
export { NeedsPersonApproval } from "person-approval/contract";
export {
  createAnySpace,
  describeCreateAnySpace,
  describeEndConference,
  describeUpdateSpace,
  createSpace,
  endConference,
  getSpace,
  updateSpace,
} from "./space-contracts.ts";
export {
  batchUpdateMembers,
  describeBatchUpdateMembers,
  describeCreateMember,
  describeDeleteMember,
  describeUpdateMember,
  createMember,
  deleteMember,
  getMember,
  listMembers,
  updateMember,
} from "./member-contracts.ts";
export { ServiceRefused, UnexpectedAnswer } from "connect/service";
export {
  admitParticipant,
  createPoll,
  describeAdmitParticipant,
  describeCreatePoll,
  describeJoinConference,
  describeMuteParticipant,
  describeRemoveParticipant,
  describeSendChat,
  describeSetBreakoutRooms,
  describeStartLiveStream,
  describeStartRecording,
  describeStopRecording,
  downloadRecording,
  joinConference,
  leaveConference,
  listChat,
  listWaiting,
  muteParticipant,
  NotOffered,
  removeParticipant,
  sendChat,
  setBreakoutRooms,
  startLiveStream,
  startRecording,
  stopRecording,
} from "./planned-contracts.ts";
