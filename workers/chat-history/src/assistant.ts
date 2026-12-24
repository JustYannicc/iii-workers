// The actions in the assistant itself: every one refuses, since each source reads an export. They
// reach nothing: no source, no index, no person. The line a person would approve is in
// assistant-lines.ts for each that would reach others, so building the route later changes the
// handler alone.
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { implementDescription, refusing } from "person-approval";

import {
  archive,
  archiveAll,
  continueConversation,
  continuing,
  deleting,
  deletingAll,
  moving,
  sharing,
  unsharing,
  deleteAll,
  describeContinue,
  describeDelete,
  describeDeleteAll,
  describeMove,
  describeShare,
  describeUnshare,
  EXPORT_ONLY,
  move,
  NeedsAnotherRoute,
  remove,
  rename,
  share,
  sharedLinks,
  unarchive,
  unshare,
} from "./contracts.ts";
import type { Action } from "./contracts.ts";
import { DEFAULT_SOURCE } from "./history.ts";
import type { Source } from "./history.ts";

interface Asked {
  readonly source?: Source;
}

const refusal =
  (action: Action) =>
  ({ source = DEFAULT_SOURCE }: Asked) =>
    new NeedsAnotherRoute({ action, source, ...EXPORT_ONLY });

/** The two no mark lets say `refuses`: a read, and one that waits for its mark. */
const refuse = (action: Action) => (input: Asked) =>
  Effect.gen(function* refused() {
    const log = yield* EvlogLogger;
    log.set({ refused: EXPORT_ONLY.why });
    return yield* refusal(action)(input);
  });

export const continueLive = implement(
  continueConversation,
  refusing(continueConversation, refusal("continue"))
);
export const renameLive = implement(
  rename,
  refusing(rename, refusal("rename"))
);
export const moveLive = implement(move, refusing(move, refusal("move")));
export const archiveLive = implement(
  archive,
  refusing(archive, refusal("archive"))
);
export const unarchiveLive = implement(
  unarchive,
  refusing(unarchive, refusal("unarchive"))
);
export const removeLive = implement(
  remove,
  refusing(remove, refusal("delete"))
);
export const shareLive = implement(share, refusing(share, refusal("share")));
export const unshareLive = implement(
  unshare,
  refusing(unshare, refusal("unshare"))
);
export const sharedLinksLive = implement(sharedLinks, refuse("shared-links"));
export const archiveAllLive = implement(archiveAll, refuse("archive-all"));
export const deleteAllLive = implement(
  deleteAll,
  refusing(deleteAll, refusal("delete-all"))
);

export const describeContinueLive = implementDescription(
  describeContinue,
  continuing.line
);
export const describeMoveLive = implementDescription(describeMove, moving.line);
export const describeDeleteLive = implementDescription(
  describeDelete,
  deleting.line
);
export const describeShareLive = implementDescription(
  describeShare,
  sharing.line
);
export const describeUnshareLive = implementDescription(
  describeUnshare,
  unsharing.line
);
export const describeDeleteAllLive = implementDescription(
  describeDeleteAll,
  deletingAll.line
);
