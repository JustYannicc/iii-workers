// Recordings, transcripts, transcript entries and smart notes: one GET each. Entries are the only
// place this worker returns what was said; each is cut at the entryTextLimit setting.
import { Effect } from "effect";
import { implement } from "iii-effect";

import {
  getRecording,
  getSmartNote,
  getTranscript,
  getTranscriptEntry,
  listRecordings,
  listSmartNotes,
  listTranscriptEntries,
  listTranscripts,
} from "./contracts.ts";
import {
  docArtifactOf,
  GoogleDocArtifact,
  GoogleRecording,
  GoogleTranscriptEntry,
  recordingOf,
  transcriptEntryOf,
} from "./google.ts";
import { below, getOne, getPage, note, paths } from "./request.ts";
import { settings } from "./settings.ts";

export const listRecordingsLive = implement(listRecordings, (input) =>
  note({ conference: input.conference_id }).pipe(
    Effect.andThen(
      getPage(
        input,
        below(paths.conference(input.conference_id), "/recordings"),
        "recordings",
        GoogleRecording
      )
    ),
    Effect.map(({ items, next_page_token }) => ({
      next_page_token,
      recordings: items.map(recordingOf),
    }))
  )
);

export const getRecordingLive = implement(
  getRecording,
  ({ account, conference_id, recording_id }) =>
    note({ conference: conference_id, recording: recording_id }).pipe(
      Effect.andThen(
        getOne(
          account,
          below(paths.conference(conference_id), "/recordings/{recording_id}", {
            recording_id,
          }),
          GoogleRecording
        )
      ),
      Effect.map(recordingOf)
    )
);

export const listTranscriptsLive = implement(listTranscripts, (input) =>
  note({ conference: input.conference_id }).pipe(
    Effect.andThen(
      getPage(
        input,
        below(paths.conference(input.conference_id), "/transcripts"),
        "transcripts",
        GoogleDocArtifact
      )
    ),
    Effect.map(({ items, next_page_token }) => ({
      next_page_token,
      transcripts: items.map(docArtifactOf),
    }))
  )
);

export const getTranscriptLive = implement(
  getTranscript,
  ({ account, conference_id, transcript_id }) =>
    note({ conference: conference_id, transcript: transcript_id }).pipe(
      Effect.andThen(
        getOne(
          account,
          paths.transcript(conference_id, transcript_id),
          GoogleDocArtifact
        )
      ),
      Effect.map(docArtifactOf)
    )
);

export const listTranscriptEntriesLive = implement(
  listTranscriptEntries,
  (input) =>
    Effect.gen(function* list() {
      const { entryTextLimit } = yield* settings.get;
      yield* note({
        conference: input.conference_id,
        transcript: input.transcript_id,
      });
      const { items, next_page_token } = yield* getPage(
        input,
        below(
          paths.transcript(input.conference_id, input.transcript_id),
          "/entries"
        ),
        "transcriptEntries",
        GoogleTranscriptEntry
      );
      const entries = items.map(transcriptEntryOf(entryTextLimit));
      yield* note({
        truncated: entries.filter((entry) => entry.truncated).length,
      });
      return { entries, next_page_token };
    })
);

export const getTranscriptEntryLive = implement(
  getTranscriptEntry,
  ({ account, conference_id, entry_id, transcript_id }) =>
    Effect.gen(function* get() {
      const { entryTextLimit } = yield* settings.get;
      yield* note({ conference: conference_id, transcript: transcript_id });
      const entry = yield* getOne(
        account,
        below(
          paths.transcript(conference_id, transcript_id),
          "/entries/{entry_id}",
          { entry_id }
        ),
        GoogleTranscriptEntry
      );
      return transcriptEntryOf(entryTextLimit)(entry);
    })
);

export const listSmartNotesLive = implement(listSmartNotes, (input) =>
  note({ conference: input.conference_id }).pipe(
    Effect.andThen(
      getPage(
        input,
        below(paths.conference(input.conference_id), "/smartNotes"),
        "smartNotes",
        GoogleDocArtifact
      )
    ),
    Effect.map(({ items, next_page_token }) => ({
      next_page_token,
      smart_notes: items.map(docArtifactOf),
    }))
  )
);

export const getSmartNoteLive = implement(
  getSmartNote,
  ({ account, conference_id, smart_note_id }) =>
    note({ conference: conference_id, smart_note: smart_note_id }).pipe(
      Effect.andThen(
        getOne(
          account,
          below(
            paths.conference(conference_id),
            "/smartNotes/{smart_note_id}",
            { smart_note_id }
          ),
          GoogleDocArtifact
        )
      ),
      Effect.map(docArtifactOf)
    )
);
