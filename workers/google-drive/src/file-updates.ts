import { given } from "connect/service";
// Changing a file but not its content: what can be taken back runs, once a look at it showed that it
// changes nothing for others; the rest waits for the person's approval.
import { Clock, Effect, Schema } from "effect";
import { heldTo } from "google-suite/asking";
import { implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import {
  asNamed,
  driveName,
  folderIds,
  othersHave,
  seenAt,
  theFolderNow,
  theOwnerNow,
} from "./as-read.ts";
import { updateAnyFile, updateFile } from "./contracts.ts";
import {
  ask,
  DETAIL_FIELDS,
  detailed,
  DriveFileDetails,
  fileAt,
  note,
  notShared,
  refuse,
} from "./drive.ts";

type Account = string | undefined;

/** A file with what a change needs to know of it first. */
const FileNow = Schema.Struct({
  ...DriveFileDetails.fields,
  capabilities: Schema.optionalKey(
    Schema.Struct({
      canTrash: Schema.optionalKey(Schema.Boolean),
      canUntrash: Schema.optionalKey(Schema.Boolean),
    })
  ),
  contentRestrictions: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        ownerRestricted: Schema.optionalKey(Schema.Boolean),
        readOnly: Schema.optionalKey(Schema.Boolean),
        reason: Schema.optionalKey(Schema.String),
      })
    )
  ),
  downloadRestrictions: Schema.optionalKey(
    Schema.Struct({
      itemDownloadRestriction: Schema.optionalKey(
        Schema.Struct({
          restrictedForReaders: Schema.optionalKey(Schema.Boolean),
          restrictedForWriters: Schema.optionalKey(Schema.Boolean),
        })
      ),
    })
  ),
});
type Now = typeof FileNow.Type;

/** The same as DETAIL_FIELDS, with all that a lock says. */
const LOCK_FIELDS = DETAIL_FIELDS.replace(
  "contentRestrictions(readOnly)",
  "contentRestrictions(ownerRestricted,readOnly,reason)"
);

const nowAt = (account: Account, id: string) =>
  ask(FileNow, {
    account,
    method: "GET",
    ...fileAt(id),
    query: {
      fields: `${LOCK_FIELDS},capabilities(canTrash,canUntrash),downloadRestrictions(itemDownloadRestriction)`,
      supportsAllDrives: true,
    },
  });

/**
 * Whether the account may take the file out of the bin again. Google says canUntrash of the file as it
 * is, and not what it says while the file is in no bin. So there a missing or false one is no answer,
 * and what else Google says counts: an owner may restore their file, and in a shared drive every role
 * that may put one in the bin (canTrash) may take it out.
 * https://developers.google.com/workspace/drive/api/guides/ref-roles
 * https://support.google.com/a/users/answer/12380484
 */
const mayRestore = ({ capabilities, driveId, ownedByMe, trashed }: Now) => {
  if (capabilities?.canUntrash === true) {
    return true;
  }
  if (trashed !== false) {
    return false;
  }
  return driveId === undefined
    ? ownedByMe === true
    : capabilities?.canTrash === true;
};

/** The limits on downloads the file itself has, not those of its shared drive or its organisation. */
const limitsOf = (was: Now) =>
  was.downloadRestrictions?.itemDownloadRestriction ?? {};

const allowed = <A>(limited: boolean | undefined, unsaid: A) =>
  limited === undefined ? unsaid : !limited;

type Locked = Pick<Now, "contentRestrictions">;

/** Whether only the owner may take the file's lock off; null where Drive does not say. */
const isOwnersLock = ({ contentRestrictions = [] }: Locked) => {
  if (contentRestrictions.some((each) => each.ownerRestricted === true)) {
    return true;
  }
  const isUnsaid = contentRestrictions.some(
    (each) => each.readOnly === true && each.ownerRestricted === undefined
  );
  return isUnsaid ? null : false;
};

/** The lock on a file, if it has one. */
const lockOn = ({ contentRestrictions = [] }: Locked) =>
  contentRestrictions.find((each) => each.readOnly === true);

interface Change {
  readonly description?: string | undefined;
  readonly editors_can_share?: boolean | undefined;
  readonly folder_color?: string | undefined;
  readonly lock_reason?: string | undefined;
  readonly locked?: boolean | undefined;
  readonly name?: string | undefined;
  readonly starred?: boolean | undefined;
  readonly trashed?: boolean | undefined;
  readonly viewers_can_copy?: boolean | undefined;
}
/** The folders a move puts the file into and takes it out of. */
interface Move {
  readonly add?: string | undefined;
  readonly remove: readonly string[];
}

/** Drive keeps a file 30 days in the bin, in a shared drive's too. */
const IN_BIN_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * The change in Drive's own fields. "Setting a content restriction on an item overwrites the existing
 * one", so what a lock has already goes along: whose it is, and its reason unless another is given.
 * https://developers.google.com/workspace/drive/api/guides/content-restrictions
 */
const bodyOf = (was: Now, change: Change) =>
  given({
    contentRestrictions:
      change.locked === undefined
        ? undefined
        : [
            given({
              ownerRestricted:
                change.locked && isOwnersLock(was) === true ? true : undefined,
              readOnly: change.locked,
              // Drive keeps a reason only on a lock.
              reason: change.locked
                ? (change.lock_reason ?? lockOn(was)?.reason)
                : undefined,
            }),
          ],
    copyRequiresWriterPermission:
      change.viewers_can_copy === undefined
        ? undefined
        : !change.viewers_can_copy,
    description: change.description,
    folderColorRgb: change.folder_color,
    name: change.name,
    starred: change.starred,
    trashed: change.trashed,
    writersCanShare: change.editors_can_share,
  });

/** What the change changed, as it was: the fields it gives, and no other. */
const beforeOf = (was: Now, change: Change, move: Move | undefined) => {
  const before = detailed(was);
  const { restrictedForReaders, restrictedForWriters } = limitsOf(was);
  return given({
    description:
      change.description === undefined ? undefined : before.description,
    editors_can_copy:
      change.viewers_can_copy === undefined
        ? undefined
        : allowed(restrictedForWriters, null),
    editors_can_share:
      change.editors_can_share === undefined
        ? undefined
        : before.editors_can_share,
    folder_color:
      change.folder_color === undefined ? undefined : before.folder_color,
    lock_owner_only:
      change.locked === undefined ? undefined : isOwnersLock(was),
    lock_reason:
      change.locked === undefined ? undefined : (lockOn(was)?.reason ?? null),
    locked: change.locked === undefined ? undefined : before.locked,
    name: change.name === undefined ? undefined : before.name,
    parents: move === undefined ? undefined : before.parents,
    starred: change.starred === undefined ? undefined : before.starred,
    trashed: change.trashed === undefined ? undefined : before.trashed,
    viewers_can_copy:
      change.viewers_can_copy === undefined
        ? undefined
        : allowed(restrictedForReaders, before.viewers_can_copy),
  });
};

/** The change sent, answered with how what it changed was before. */
const send = Effect.fnUntraced(function* send(
  account: Account,
  was: Now,
  change: Change,
  move: Move | undefined
) {
  const remove = move?.remove ?? [];
  if (change.locked === true && isOwnersLock(was) === null) {
    return yield* refuse(
      403,
      "Drive does not say whether only the file's owner may take its lock off, and locking it again could end that: the person does it in Google Drive"
    );
  }
  const made = yield* ask(FileNow, {
    account,
    body: bodyOf(was, change),
    method: "PATCH",
    ...fileAt(was.id),
    query: {
      addParents: move?.add,
      fields: LOCK_FIELDS,
      removeParents: remove.length === 0 ? undefined : remove.join(","),
      supportsAllDrives: true,
    },
  });
  yield* note({
    file: {
      id: was.id,
      locked: change.locked ?? null,
      moved: move !== undefined,
      renamed: change.name !== undefined,
      trashed: change.trashed ?? null,
    },
  });
  const now = yield* Clock.currentTimeMillis;
  return {
    ...detailed(made),
    ...given({
      lock_owner_only:
        change.locked === undefined ? undefined : isOwnersLock(made),
    }),
    before: beforeOf(was, change, move),
    restorable_until:
      change.trashed === true && was.trashed !== true && mayRestore(was)
        ? new Date(now + IN_BIN_MS).toISOString()
        : null,
  };
});

const ASKS =
  "use google-drive::files::update-any, which needs the person's approval";

/** Fails for what changes something for others: the person has to say yes to that. */
const onlyOwn = Effect.fnUntraced(function* onlyOwn(
  input: typeof updateFile.input.Type,
  was: Now,
  move: Move | undefined
) {
  const rights = [
    input.locked,
    input.editors_can_share,
    input.viewers_can_copy,
  ].some((each) => each !== undefined);
  if (rights && (othersHave(was) || was.ownedByMe !== true)) {
    return yield* refuse(
      403,
      `others have the file, and this changes what they may do with it: ${ASKS}`
    );
  }
  // Google's older field for downloads, the one sent, speaks of viewers and changes editors too.
  if (
    input.viewers_can_copy !== undefined &&
    limitsOf(was).restrictedForWriters !== false
  ) {
    return yield* refuse(
      403,
      `its editors may not download it either, or Drive does not say, and that could not be set back: ${ASKS}`
    );
  }
  if (input.locked !== undefined && isOwnersLock(was) !== false) {
    return yield* refuse(
      403,
      `only its owner may take its lock off, or Drive does not say, and that could not be set back: ${ASKS}`
    );
  }
  // Out of the bin nobody loses anything.
  if (input.trashed === true && !mayRestore(was)) {
    return yield* refuse(
      403,
      `the account may not take the file out of the bin again: ${ASKS}`
    );
  }
  if (move === undefined) {
    return yield* Effect.void;
  }
  if (was.driveId !== undefined || was.ownedByMe !== true) {
    return yield* refuse(
      403,
      `the file is a shared drive's or somebody else's: ${ASKS}`
    );
  }
  if (move.remove.length === 0) {
    return yield* refuse(
      403,
      `Drive does not show the folder the file is in, so who would lose it is not known: ${ASKS}`
    );
  }
  // Access comes from the folder, so a move out of a shared one takes it from people.
  for (const folder of [...move.remove, move.add ?? "root"]) {
    yield* notShared(input.account, folder, ASKS);
  }
});

export const updateFileLive = implement(updateFile, (input) =>
  Effect.gen(function* update() {
    const was = yield* nowAt(input.account, input.id);
    const { account, add_parents = [], remove_parents = [] } = input;
    const [to] = yield* folderIds(account, add_parents);
    const removed = yield* folderIds(account, remove_parents);
    const parents = was.parents ?? [];
    const leaves = to === undefined ? removed : parents;
    if (removed.some((folder) => !parents.includes(folder))) {
      return yield* refuse(
        409,
        "the file is not in the folder remove_parents names"
      );
    }
    const stays = to !== undefined && parents.includes(to);
    const move =
      stays || (to === undefined && leaves.length === 0)
        ? undefined
        : { add: to, remove: leaves };
    yield* onlyOwn(input, was, move);
    return yield* send(input.account, was, input, move);
  })
);

/** A shared drive's name; null when Drive keeps it from the account, which may have only a folder. */
const nameOfDrive = (account: Account, id: string | undefined) =>
  id === undefined
    ? Effect.succeed(id)
    : driveName(account, id).pipe(
        Effect.catchTag("ServiceRefused", (refused) =>
          refused.status === 403 || refused.status === 404
            ? Effect.succeed(null)
            : Effect.fail(refused)
        )
      );

export const updateAnyFileLive = implement(updateAnyFile, (input) =>
  Effect.gen(function* updateAny() {
    yield* requirePersonApproval(updateAnyFile);
    const was = yield* nowAt(input.account, input.file_id);
    yield* asNamed(was, input);
    const { restorable, to_folder } = input;
    if (restorable !== undefined) {
      yield* heldTo(
        "whether this account may take it out of the bin again",
        mayRestore(was) === restorable
      );
    }
    if (to_folder === undefined) {
      return yield* send(input.account, was, input, undefined);
    }
    const to = yield* theFolderNow(input.account, to_folder);
    const isWithin = was.driveId === to.driveId;
    const leaves = isWithin
      ? undefined
      : yield* nameOfDrive(input.account, was.driveId);
    const gets = isWithin
      ? undefined
      : yield* nameOfDrive(input.account, to.driveId);
    yield* heldTo(
      "whose it is then: the shared drive it leaves or goes to",
      input.from_drive === leaves && input.to_drive === gets
    );
    // A shared drive's file has no owner to name.
    yield* heldTo(
      "whose the file is (for somebody else's in no shared drive give owner_now, as google-drive::permissions::list answers it, and for any other leave it out)",
      (was.driveId === undefined && was.ownedByMe !== true) ===
        (input.owner_now !== undefined)
    );
    yield* theOwnerNow(input);
    if (
      was.driveId !== undefined &&
      to.driveId === undefined &&
      to.ownedByMe !== true
    ) {
      return yield* refuse(
        403,
        "Google does not say who owns a file that leaves a shared drive for somebody else's folder: move it to a folder of the account's own first"
      );
    }
    const parents = was.parents ?? [];
    if (parents.includes(to.id)) {
      return yield* refuse(409, "the file is in that folder already");
    }
    const [from] = parents;
    const name =
      from === undefined ? null : (yield* seenAt(input.account, from)).name;
    yield* heldTo("the folder it is in", name === input.from_folder);
    return yield* send(input.account, was, input, {
      add: to.id,
      remove: parents,
    });
  })
);
