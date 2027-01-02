// What a conference leaves behind: recordings in Drive, transcripts and smart notes in Docs, and
// the transcript's spoken entries. All read. The files themselves are read elsewhere: a
// transcript or smart note with google-drive::files::read, a recording's bytes not at all yet (see the
// README, "Not here").
import { Schema } from "effect";
import { reads } from "google-suite";
import { defineFunction } from "iii-effect/contract";

import {
  account,
  ConferenceId,
  DocArtifact,
  Failure,
  IdOf,
  Limit,
  NextPage,
  PageToken,
  Recording,
  TranscriptEntry,
} from "./shared.ts";

const TranscriptId = IdOf(
  "A transcript's id, as google-meet::transcripts::list answers it."
);

export const listRecordings = defineFunction({
  title: "List recordings",
  ...reads,
  description:
    "Lists the recordings of a conference, oldest first, each with its MP4 file in Google Drive.",
  error: Failure,
  id: "google-meet::recordings::list",
  input: Schema.Struct({
    account,
    conference_id: ConferenceId,
    limit: Limit(100),
    page_token: PageToken,
  }),
  output: Schema.Struct({
    next_page_token: NextPage,
    recordings: Schema.Array(Recording),
  }),
});

export const getRecording = defineFunction({
  title: "Show a recording",
  ...reads,
  description: "Reads one recording of a conference and where its file is.",
  error: Failure,
  id: "google-meet::recordings::get",
  input: Schema.Struct({
    account,
    conference_id: ConferenceId,
    recording_id: IdOf(
      "A recording's id, as google-meet::recordings::list answers it."
    ),
  }),
  output: Recording,
});

export const listTranscripts = defineFunction({
  title: "List transcripts",
  ...reads,
  description:
    "Lists the transcripts of a conference, oldest first, each with its Google Doc. Read the words with google-meet::transcript-entries::list, or the Doc with google-drive::files::read.",
  error: Failure,
  id: "google-meet::transcripts::list",
  input: Schema.Struct({
    account,
    conference_id: ConferenceId,
    limit: Limit(100),
    page_token: PageToken,
  }),
  output: Schema.Struct({
    next_page_token: NextPage,
    transcripts: Schema.Array(DocArtifact),
  }),
});

export const getTranscript = defineFunction({
  title: "Show a transcript's details",
  ...reads,
  description: "Reads one transcript of a conference and where its Doc is.",
  error: Failure,
  id: "google-meet::transcripts::get",
  input: Schema.Struct({
    account,
    conference_id: ConferenceId,
    transcript_id: TranscriptId,
  }),
  output: DocArtifact,
});

export const listTranscriptEntries = defineFunction({
  title: "Read what was said",
  ...reads,
  description:
    "Reads what was said in a transcript, in order: each entry is one person speaking, with when and in which language. Each entry's text is cut at the entryTextLimit setting.",
  error: Failure,
  id: "google-meet::transcript-entries::list",
  input: Schema.Struct({
    account,
    conference_id: ConferenceId,
    limit: Limit(100),
    page_token: PageToken,
    transcript_id: TranscriptId,
  }),
  output: Schema.Struct({
    entries: Schema.Array(TranscriptEntry),
    next_page_token: NextPage,
  }),
});

export const getTranscriptEntry = defineFunction({
  title: "Read one thing that was said",
  ...reads,
  description: "Reads one entry of a transcript: who spoke, when, and what.",
  error: Failure,
  id: "google-meet::transcript-entries::get",
  input: Schema.Struct({
    account,
    conference_id: ConferenceId,
    entry_id: IdOf(
      "An entry's id, as google-meet::transcript-entries::list answers it."
    ),
    transcript_id: TranscriptId,
  }),
  output: TranscriptEntry,
});

export const listSmartNotes = defineFunction({
  title: "List Gemini's notes",
  ...reads,
  description:
    "Lists the notes Gemini took in a conference, oldest first, each with its Google Doc for google-drive::files::read.",
  error: Failure,
  id: "google-meet::smart-notes::list",
  input: Schema.Struct({
    account,
    conference_id: ConferenceId,
    limit: Limit(100),
    page_token: PageToken,
  }),
  output: Schema.Struct({
    next_page_token: NextPage,
    smart_notes: Schema.Array(DocArtifact),
  }),
});

export const getSmartNote = defineFunction({
  title: "Show Gemini's notes of a meeting",
  ...reads,
  description:
    "Reads one of Gemini's notes of a conference and where its Doc is.",
  error: Failure,
  id: "google-meet::smart-notes::get",
  input: Schema.Struct({
    account,
    conference_id: ConferenceId,
    smart_note_id: IdOf(
      "A smart note's id, as google-meet::smart-notes::list answers it."
    ),
  }),
  output: DocArtifact,
});
