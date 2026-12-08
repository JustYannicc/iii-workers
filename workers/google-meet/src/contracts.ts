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
  batchUpdateMembers,
  createMember,
  createSpace,
  deleteMember,
  endConference,
  getMember,
  getSpace,
  listMembers,
  updateMember,
  updateSpace,
} from "./space-contracts.ts";
export { ServiceRefused, UnexpectedAnswer } from "signalbox-connect/service";
export {
  admitParticipant,
  createPoll,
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
