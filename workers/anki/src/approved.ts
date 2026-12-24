// What Anki cannot give back, each run only on the person's approval of exactly that call
// (person-approval): deleting, overwriting notes' text or cards' schedules, and taking the sync
// server's copy over changes made here. Each asks first, with nothing before it; the bridge then
// holds the call to what the person read (`seen`, a fingerprint of the text too, and what else its
// ::preview said) and changes nothing when it is another by then. The describe lines say what goes;
// they are beside the contracts, which refuse a call whose line cannot show all of it.
import { Effect } from "effect";
import { implement } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";
import {
  implementDescription,
  refusing,
  requirePersonApproval,
} from "person-approval";

import { askBridge, operationOf } from "./bridged.ts";
import { forgetting, rescheduling } from "./contract/cards.ts";
import { deckDeletion, noteTypeDeletion } from "./contract/decks.ts";
import { NotOffered } from "./contract/failures.ts";
import { mediaDeletion } from "./contract/files.ts";
import { optimizing, switching } from "./contract/fsrs.ts";
import {
  typeChange,
  notesDeletion,
  replacing,
  untagging,
} from "./contract/notes.ts";
import { downloading, RESTORE_REFUSED, restoring } from "./contract/sync.ts";
import {
  backupsRestore,
  cardsForget,
  cardsReschedule,
  decksDelete,
  describeBackupsRestore,
  describeCardsForget,
  describeCardsReschedule,
  describeDecksDelete,
  describeFsrsOptimize,
  describeFsrsSwitch,
  describeFullDownload,
  describeMediaDelete,
  describeNotesChangeType,
  describeNotesDelete,
  describeNotesFindReplace,
  describeNoteTypesDelete,
  describeTagsRemove,
  fsrsOptimize,
  fsrsSwitch,
  fullDownload,
  mediaDelete,
  notesChangeType,
  notesDelete,
  notesFindReplace,
  noteTypesDelete,
  tagsRemove,
} from "./contracts.ts";

const asked = <I, O, E>(spec: FunctionSpec<I, O, E>, input: I) =>
  askBridge(spec.output, operationOf(spec.id), input);

const cardsForgetLive = implement(cardsForget, (input) =>
  requirePersonApproval(cardsForget).pipe(
    Effect.andThen(asked(cardsForget, input))
  )
);

const cardsRescheduleLive = implement(cardsReschedule, (input) =>
  requirePersonApproval(cardsReschedule).pipe(
    Effect.andThen(asked(cardsReschedule, input))
  )
);

const decksDeleteLive = implement(decksDelete, (input) =>
  requirePersonApproval(decksDelete).pipe(
    Effect.andThen(asked(decksDelete, input))
  )
);

const noteTypesDeleteLive = implement(noteTypesDelete, (input) =>
  requirePersonApproval(noteTypesDelete).pipe(
    Effect.andThen(asked(noteTypesDelete, input))
  )
);

const mediaDeleteLive = implement(mediaDelete, (input) =>
  requirePersonApproval(mediaDelete).pipe(
    Effect.andThen(asked(mediaDelete, input))
  )
);

const notesChangeTypeLive = implement(notesChangeType, (input) =>
  requirePersonApproval(notesChangeType).pipe(
    Effect.andThen(asked(notesChangeType, input))
  )
);

const notesDeleteLive = implement(notesDelete, (input) =>
  requirePersonApproval(notesDelete).pipe(
    Effect.andThen(asked(notesDelete, input))
  )
);

const notesFindReplaceLive = implement(notesFindReplace, (input) =>
  requirePersonApproval(notesFindReplace).pipe(
    Effect.andThen(asked(notesFindReplace, input))
  )
);

const tagsRemoveLive = implement(tagsRemove, (input) =>
  requirePersonApproval(tagsRemove).pipe(
    Effect.andThen(asked(tagsRemove, input))
  )
);

const fullDownloadLive = implement(fullDownload, (input) =>
  requirePersonApproval(fullDownload).pipe(
    Effect.andThen(asked(fullDownload, input))
  )
);

const fsrsSwitchLive = implement(fsrsSwitch, (input) =>
  requirePersonApproval(fsrsSwitch).pipe(
    Effect.andThen(asked(fsrsSwitch, input))
  )
);

const fsrsOptimizeLive = implement(fsrsOptimize, (input) =>
  requirePersonApproval(fsrsOptimize).pipe(
    Effect.andThen(asked(fsrsOptimize, input))
  )
);

// Restoring one is done in Anki on a computer: nothing is asked for.
const backupsRestoreLive = implement(
  backupsRestore,
  refusing(backupsRestore, () => new NotOffered({ reason: RESTORE_REFUSED }))
);

const lines = [
  implementDescription(describeCardsForget, forgetting.line),
  implementDescription(describeCardsReschedule, rescheduling.line),
  implementDescription(describeDecksDelete, deckDeletion.line),
  implementDescription(describeNoteTypesDelete, noteTypeDeletion.line),
  implementDescription(describeNotesDelete, notesDeletion.line),
  implementDescription(describeNotesChangeType, typeChange.line),
  implementDescription(describeNotesFindReplace, replacing.line),
  implementDescription(describeTagsRemove, untagging.line),
  implementDescription(describeMediaDelete, mediaDeletion.line),
  implementDescription(describeFsrsSwitch, switching.line),
  implementDescription(describeFsrsOptimize, optimizing.line),
  implementDescription(describeFullDownload, downloading.line),
  implementDescription(describeBackupsRestore, restoring.line),
] as const;

export const approved = [
  cardsForgetLive,
  cardsRescheduleLive,
  decksDeleteLive,
  noteTypesDeleteLive,
  mediaDeleteLive,
  notesChangeTypeLive,
  notesDeleteLive,
  notesFindReplaceLive,
  tagsRemoveLive,
  fsrsSwitchLive,
  fsrsOptimizeLive,
  fullDownloadLive,
  backupsRestoreLive,
  ...lines,
] as const;
