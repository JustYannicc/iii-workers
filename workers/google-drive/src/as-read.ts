// What a call that asks goes through once the person approved it: the file, folder or shared drive it
// names is read again, and nothing is changed when Drive has it otherwise than they read it.
import { Effect, Schema } from "effect";
import { heldTo } from "google-suite/asking";

import { ask, at, fileAt, FOLDER } from "./drive.ts";

type Account = string | undefined;

const Seen = Schema.Struct({
  driveId: Schema.optionalKey(Schema.String),
  id: Schema.String,
  mimeType: Schema.String,
  name: Schema.String,
  ownedByMe: Schema.optionalKey(Schema.Boolean),
  parents: Schema.optionalKey(Schema.Array(Schema.String)),
  shared: Schema.optionalKey(Schema.Boolean),
  size: Schema.optionalKey(Schema.String),
});

/** A shared drive's name. As a file, Drive calls every one of them the same. */
export const driveName = (account: Account, id: string, asAdmin?: boolean) =>
  ask(Schema.Struct({ name: Schema.String }), {
    account,
    method: "GET",
    ...at("drives/{id}", { id }),
    query: { fields: "name", useDomainAdminAccess: asAdmin },
  }).pipe(Effect.map(({ name }) => name));

export const seenAt = Effect.fnUntraced(function* seenAt(
  account: Account,
  id: string
) {
  const seen = yield* ask(Seen, {
    account,
    method: "GET",
    ...fileAt(id),
    query: {
      fields: "driveId,id,mimeType,name,ownedByMe,parents,shared,size",
      supportsAllDrives: true,
    },
  });
  return seen.driveId === id
    ? { ...seen, name: yield* driveName(account, id) }
    : seen;
});

/** Folders by their own ids, as a file names its own: root is only another name for My Drive's. */
export const folderIds = (account: Account, ids: readonly string[]) =>
  Effect.all(
    ids.map((id) =>
      id === "root"
        ? seenAt(account, id).pipe(Effect.map((folder) => folder.id))
        : Effect.succeed(id)
    )
  );

/** A file as a call that asks names it. */
interface Named {
  readonly file_name: string;
  readonly mime_type: string;
}

/** Holds a file read just now to the name and type the person read. */
export const asNamed = Effect.fnUntraced(function* asNamed(
  seen: { readonly mimeType: string; readonly name: string },
  input: Named
) {
  yield* heldTo("the file's name", seen.name === input.file_name);
  yield* heldTo("the file's type", seen.mimeType === input.mime_type);
});

/** The file a call is about, once it is what the person read. */
export const theFileNow = Effect.fnUntraced(function* theFileNow(
  input: Named & {
    readonly account?: string | undefined;
    readonly file_id: string;
  }
) {
  const seen = yield* seenAt(input.account, input.file_id);
  yield* asNamed(seen, input);
  return seen;
});

/** The folder something goes to, once it is a folder of the name the person read. */
export const theFolderNow = Effect.fnUntraced(function* theFolderNow(
  account: Account,
  folder: { readonly id: string; readonly name: string }
) {
  const seen = yield* seenAt(account, folder.id);
  yield* heldTo(
    "the folder",
    seen.mimeType === FOLDER && seen.name === folder.name
  );
  return seen;
});

/** Whether somebody else has it too. Where Drive does not say, as in a shared drive, they do. */
export const othersHave = (seen: {
  readonly driveId?: string;
  readonly shared?: boolean;
}) => seen.driveId !== undefined || seen.shared !== false;

/** Holds a file that changes hands to the owner the person read. */
export const theOwnerNow = Effect.fnUntraced(function* theOwnerNow(input: {
  readonly account?: string | undefined;
  readonly file_id: string;
  readonly owner_now?: string;
}) {
  if (input.owner_now === undefined) {
    return yield* Effect.void;
  }
  const { owners = [] } = yield* ask(
    Schema.Struct({
      owners: Schema.optionalKey(
        Schema.Array(
          Schema.Struct({ emailAddress: Schema.optionalKey(Schema.String) })
        )
      ),
    }),
    {
      account: input.account,
      method: "GET",
      ...fileAt(input.file_id),
      query: { fields: "owners(emailAddress)", supportsAllDrives: true },
    }
  );
  return yield* heldTo(
    "who owns it",
    owners.length === 1 && owners[0]?.emailAddress === input.owner_now
  );
});
