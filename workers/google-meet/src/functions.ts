// Every function the worker serves, in one layer the worker and its tests share.
import { serve } from "iii-effect";

import {
  getRecordingLive,
  getSmartNoteLive,
  getTranscriptEntryLive,
  getTranscriptLive,
  listRecordingsLive,
  listSmartNotesLive,
  listTranscriptEntriesLive,
  listTranscriptsLive,
} from "./artifacts.ts";
import {
  getConferenceLive,
  getParticipantLive,
  getParticipantSessionLive,
  listConferencesLive,
  listParticipantSessionsLive,
  listParticipantsLive,
} from "./conferences.ts";
import { plannedLive } from "./planned.ts";
import {
  batchUpdateMembersLive,
  createMemberLive,
  createSpaceLive,
  deleteMemberLive,
  endConferenceLive,
  getMemberLive,
  getSpaceLive,
  listMembersLive,
  updateMemberLive,
  updateSpaceLive,
} from "./spaces.ts";

export const functions = serve(
  listConferencesLive,
  getConferenceLive,
  listParticipantsLive,
  getParticipantLive,
  listParticipantSessionsLive,
  getParticipantSessionLive,
  listRecordingsLive,
  getRecordingLive,
  listTranscriptsLive,
  getTranscriptLive,
  listTranscriptEntriesLive,
  getTranscriptEntryLive,
  listSmartNotesLive,
  getSmartNoteLive,
  createSpaceLive,
  getSpaceLive,
  updateSpaceLive,
  endConferenceLive,
  listMembersLive,
  getMemberLive,
  createMemberLive,
  updateMemberLive,
  batchUpdateMembersLive,
  deleteMemberLive,
  ...plannedLive
);
