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
import {
  batchUpdateMembersLive,
  createMemberLive,
  deleteMemberLive,
  describeMembersLive,
  getMemberLive,
  listMembersLive,
  updateMemberLive,
} from "./members.ts";
import { plannedLive } from "./planned.ts";
import {
  createAnySpaceLive,
  createSpaceLive,
  describeSpacesLive,
  endConferenceLive,
  getSpaceLive,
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
  createAnySpaceLive,
  ...describeSpacesLive,
  ...describeMembersLive,
  ...plannedLive
);
