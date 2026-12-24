// Every function the worker serves. Almost all are one operation of the bridge to Anki's library
// (python/bridge/main.py's table); sync and the due checks are in watch.ts.
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";

import { approved } from "./approved.ts";
import { backupsCreateLive, backupsListLive } from "./backups.ts";
import { askBridge, bridged, operationOf } from "./bridged.ts";
import {
  cardsBury,
  cardsFind,
  cardsFlag,
  cardsForgetPreview,
  cardsGet,
  cardsMove,
  cardsReschedulePreview,
  cardsSuspend,
  cardsUnbury,
  cardsUnsuspend,
  due,
  onDeckFinished,
  onDue,
  reviewAnswer,
  reviewUndo,
  reviewNext,
  reviewsList,
  stats,
} from "./contract/cards.ts";
import {
  decksCreate,
  decksCreateFiltered,
  decksDeletePreview,
  decksList,
  decksRename,
  decksStudy,
  noteTypesCreate,
  noteTypesDeletePreview,
  noteTypesEdit,
  noteTypesGet,
  noteTypesList,
  optionsGet,
  optionsSet,
} from "./contract/decks.ts";
import { TooLarge } from "./contract/failures.ts";
import {
  exportDeck,
  importDeck,
  mediaAdd,
  mediaCheck,
  mediaDeletePreview,
  mediaGet,
  mediaList,
} from "./contract/files.ts";
import {
  fsrsOptimizePreview,
  fsrsSet,
  fsrsSwitchPreview,
} from "./contract/fsrs.ts";
import {
  notesAdd,
  notesAddMany,
  notesChangeTypePreview,
  notesDeletePreview,
  notesFind,
  notesFindReplacePreview,
  notesGet,
  notesUpdate,
  tagsAdd,
  tagsList,
  tagsRemovePreview,
  tagsRename,
} from "./contract/notes.ts";
import {
  fullDownloadPreview,
  fullUpload,
  onSynced,
  syncStatus,
} from "./contract/sync.ts";
import { settings } from "./settings.ts";
import { checkQuietly, syncLive, tickLive } from "./watch.ts";

const MB = 1024 * 1024;

/** The largest file the worker hands over in one call, in bytes. */
const limit = settings.get.pipe(
  Effect.map((current) => current.maxFileMegabytes * MB)
);

/** Refuses base64 data whose bytes pass the limit before it reaches the bridge. */
const fits = <I extends { readonly data: string }>(input: I) =>
  Effect.gen(function* fitsCheck() {
    const bytes = Math.floor((input.data.length * 3) / 4);
    const most = yield* limit;
    if (bytes > most) {
      return yield* new TooLarge({ bytes, limit: most });
    }
    return input;
  });

const mediaGetLive = implement(mediaGet, (input) =>
  Effect.gen(function* mediaGetHandler() {
    const most = yield* limit;
    const size = yield* askBridge(Schema.Int, "media.size", input);
    if (size > most) {
      return yield* new TooLarge({ bytes: size, limit: most });
    }
    return yield* askBridge(mediaGet.output, operationOf(mediaGet.id), input);
  })
);

const answerLive = implement(reviewAnswer, (input) =>
  askBridge(reviewAnswer.output, operationOf(reviewAnswer.id), input).pipe(
    // Answering may finish a deck for the day: tell observers now, not at the next tick.
    Effect.tap(() => checkQuietly)
  )
);

/** An event's own handler: observers get the event; the worker records which, and returns it. */
const raised = <A>(
  spec: FunctionSpec<A, A, never>,
  deckOf: (payload: A) => string | null
) =>
  implement(spec, (payload) =>
    Effect.gen(function* raisedRecord() {
      const wide = yield* EvlogLogger;
      wide.set({ anki: { deck: deckOf(payload), event: spec.id } });
      return payload;
    })
  );

export const functions = [
  ...approved,
  syncLive,
  tickLive,
  bridged(syncStatus),
  bridged(fullDownloadPreview),
  bridged(fullUpload),
  backupsListLive,
  backupsCreateLive,
  bridged(decksList),
  bridged(decksCreate),
  bridged(decksCreateFiltered),
  bridged(decksRename),
  bridged(decksStudy),
  bridged(decksDeletePreview),
  bridged(optionsGet),
  bridged(optionsSet),
  bridged(noteTypesList),
  bridged(noteTypesGet),
  bridged(noteTypesCreate),
  bridged(noteTypesEdit),
  bridged(noteTypesDeletePreview),
  bridged(notesFind),
  bridged(notesGet),
  bridged(notesAdd),
  bridged(notesAddMany),
  bridged(notesUpdate),
  bridged(notesDeletePreview),
  bridged(notesChangeTypePreview),
  bridged(notesFindReplacePreview),
  bridged(tagsList),
  bridged(tagsAdd),
  bridged(tagsRemovePreview),
  bridged(tagsRename),
  bridged(cardsFind),
  bridged(cardsGet),
  bridged(cardsSuspend),
  bridged(cardsUnsuspend),
  bridged(cardsBury),
  bridged(cardsUnbury),
  bridged(cardsMove),
  bridged(cardsFlag),
  bridged(cardsReschedulePreview),
  bridged(cardsForgetPreview),
  bridged(reviewNext),
  answerLive,
  bridged(reviewUndo),
  bridged(fsrsSet),
  bridged(fsrsSwitchPreview),
  bridged(fsrsOptimizePreview),
  bridged(due),
  bridged(reviewsList),
  bridged(stats),
  bridged(mediaAdd, fits),
  mediaGetLive,
  bridged(mediaList),
  bridged(mediaDeletePreview),
  bridged(mediaCheck),
  bridged(importDeck, fits),
  bridged(exportDeck, (input) =>
    limit.pipe(Effect.map((most) => ({ ...input, max_bytes: most })))
  ),
  raised(onDue, (event) => event.deck),
  raised(onDeckFinished, (event) => event.deck),
  raised(onSynced, () => null),
] as const;
