/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Changed files, as the event `google-drive::on-file-changed`. Google pushes changes only to a
// public HTTPS address, so the worker reads each account's change log from the last page token it
// saw (https://developers.google.com/workspace/drive/api/guides/about-changes), one request per
// account and tick, while something observes.
// The log holds one entry per file, its newest, and says how the file stands, not what was done.
// What kind of change it was is worked out here from Google's times and a short memory kept with
// the token (change-memory.ts).
import { createHash } from "node:crypto";

import { given } from "connect/service";
import type { ServiceCall } from "connect/service";
import { Effect, Option, Schema } from "effect";
import { constUndefined } from "effect/Function";
import { EvlogLogger } from "iii-effect";
import { changes, PollFailed, refusedPoll } from "iii-effect-adapters/changes";
import type { Poll, RestartReason } from "iii-effect-adapters/changes";
import type { Owner } from "iii-effect-adapters/owner";
import { forgetsRemoved, ownerOf } from "removed-accounts";

import { kindOf, Memory, timeOf } from "./change-memory.ts";
import { fileChanged, onAccountRemoved } from "./contracts.ts";
import type { FileChanged } from "./contracts.ts";
import { at } from "./drive.ts";
import { ID } from "./links.ts";
import { service } from "./service.ts";
import { settings } from "./settings.ts";

// Changes a look reads: as many as it sends, so the next one starts on a new page.
const PER_LOOK = 25;
// What Drive may answer to a page token it no longer takes. Google documents that tokens do not
// expire, and no status for one it refuses. A 400 can mean anything else that is wrong with the
// request, so a new token is tried before the old one is given up (startAt).
const TOKEN_REFUSED: ReadonlySet<number> = new Set([400, 404, 410]);

// A field Google may leave out; one that cannot be read is left out too, never the whole file.
const maybe = <S extends Schema.Constraint>(schema: S) => {
  const field = Schema.optionalKey(schema);
  return Schema.catchDecoding<typeof field>(() =>
    Effect.succeed(Option.none())
  )(field);
};

// https://developers.google.com/workspace/drive/api/reference/rest/v3/changes#Change
const Entry = Schema.Struct({
  changeType: Schema.optionalKey(Schema.String),
  file: maybe(
    Schema.Struct({
      createdTime: maybe(Schema.String),
      driveId: maybe(Schema.String),
      lastModifyingUser: maybe(Schema.Struct({ me: maybe(Schema.Boolean) })),
      mimeType: maybe(Schema.String),
      modifiedTime: maybe(Schema.String),
      sharedWithMeTime: maybe(Schema.String),
      trashed: maybe(Schema.Boolean),
    })
  ),
  fileId: Schema.optionalKey(Schema.String.check(Schema.isPattern(ID))),
  removed: Schema.optionalKey(Schema.Boolean),
  time: Schema.String,
});
type Entry = typeof Entry.Type;
// Only what is used: no name, link, folder, owner or address.
const FIELDS =
  "nextPageToken,newStartPageToken,changes(changeType,time,removed,fileId,file(createdTime,driveId,lastModifyingUser(me),mimeType,modifiedTime,sharedWithMeTime,trashed))";

// Each entry is read by itself, so an odd one holds no other back.
const Page = Schema.Struct({
  changes: Schema.optionalKey(Schema.Array(Schema.Unknown)),
  newStartPageToken: Schema.optionalKey(Schema.String),
  nextPageToken: Schema.optionalKey(Schema.String),
});

// Where the watch of one Drive stands: whose it is (a hash of Google's id of the person, so an
// account name given to somebody else starts afresh), the next page token, and the memory.
const Cursor = Schema.fromJsonString(
  Schema.Struct({ drive: Schema.String, memory: Memory, token: Schema.String })
);
type Cursor = typeof Cursor.Type;

const driveOf = (identity: string) =>
  createHash("sha256").update(identity).digest("hex").slice(0, 16);

const encode = (cursor: Cursor) =>
  Schema.encodeEffect(Cursor)(cursor).pipe(Effect.orDie);

/** The memory with Google's own time as its start, once an answer said it. */
const startedAt = (
  memory: Memory,
  headers: Readonly<Record<string, string>>
): Memory => {
  const since = timeOf(headers.date);
  return memory.since === undefined && since !== undefined
    ? { ...memory, since }
    : memory;
};

/** A read of the account's change log, with the answer's headers: Google's time is in them. */
const ask = <A>(
  account: string,
  template: string,
  query: ServiceCall["query"],
  schema: Schema.Codec<A, unknown>
) =>
  service
    .sendWithHeaders({
      account,
      insteadOfTools: { reason: "watch" },
      method: "GET",
      ...at(template),
      query,
    })
    .pipe(
      Effect.flatMap(({ body, headers }) =>
        Effect.succeed(body).pipe(
          service.as(schema),
          Effect.map((answer) => ({ answer, headers }))
        )
      )
    );

/** Whose Drive a look reads: the account's name, the person's hash, and connect's account. */
interface Whose {
  readonly account: string;
  readonly drive: string;
  readonly owner: Owner | undefined;
}

/** Where the Drive is now: the starting point of a first look, and of one that starts again. */
const startAt = (
  { account, drive, owner }: Whose,
  restarted: RestartReason | undefined
) =>
  Effect.gen(function* readWhereNowIs() {
    const { answer, headers } = yield* ask(
      account,
      "changes/startPageToken",
      { fields: "startPageToken", supportsAllDrives: true },
      Schema.Struct({ startPageToken: Schema.String })
    ).pipe(Effect.mapError(refusedPoll));
    if (
      restarted === "token_dropped" &&
      (yield* readPage(account, answer.startPageToken)) === undefined
    ) {
      // Not the token, then. Starting again would look like success and report nothing, for ever.
      return yield* new PollFailed({
        reason: "Google Drive refuses to read its changes from any page token",
      });
    }
    return {
      changes: [],
      cursor: yield* encode({
        drive,
        memory: startedAt({ told: [], trash: [] }, headers),
        token: answer.startPageToken,
      }),
      owner,
      restarted,
    };
  });

/** One page of the account's change log; undefined when Drive no longer takes the token. */
const readPage = (account: string, token: string) =>
  ask(
    account,
    "changes",
    {
      fields: FIELDS,
      // A file that only moved to another drive comes with its fields, one that is gone without.
      includeCorpusRemovals: true,
      includeItemsFromAllDrives: true,
      includeRemoved: true,
      pageSize: PER_LOOK,
      pageToken: token,
      supportsAllDrives: true,
    },
    Page
  ).pipe(
    Effect.catchTag("ServiceRefused", (refusal) =>
      TOKEN_REFUSED.has(refusal.status)
        ? Effect.undefined
        : Effect.fail(refusal)
    ),
    Effect.mapError(refusedPoll)
  );

/** What is known of the file beside its id; nothing of one that is gone. */
const detailsOf = (file: Entry["file"]) =>
  given({
    drive_id: file?.driveId,
    mime_type: file?.mimeType,
    modified_at: file?.modifiedTime,
    modified_by_me: file?.lastModifyingUser?.me,
  });

const readEntry = Schema.decodeUnknownOption(Entry);
const readId = Schema.decodeUnknownOption(
  Schema.Struct({ fileId: Schema.String.check(Schema.isPattern(ID)) })
);

/** The events in a page, oldest first, what could not be read, and the memory after it. */
const changesIn = (
  entries: readonly unknown[],
  account: string,
  before: Memory
) => {
  const found: FileChanged[] = [];
  const unreadable: string[] = [];
  let memory = before;
  let drives = 0;
  for (const raw of entries) {
    const entry = Option.getOrUndefined(readEntry(raw));
    // A shared drive itself: joined, renamed, left. It is no file.
    if (entry?.changeType === "drive") {
      drives += 1;
      continue;
    }
    const time = timeOf(entry?.time);
    if (entry?.fileId === undefined || time === undefined) {
      unreadable.push(
        Option.match(readId(raw), {
          onNone: () => "a change without a file id",
          onSome: ({ fileId }) => fileId,
        })
      );
      continue;
    }
    const { file, fileId } = entry;
    const seen = kindOf(memory, {
      createdTime: file?.createdTime,
      fileId,
      gone: entry.removed === true && file === undefined,
      sharedWithMeTime: file?.sharedWithMeTime,
      time,
      // A file that is there and says nothing of the trash is not in it.
      trashed: file && file.trashed === true,
    });
    ({ memory } = seen);
    found.push({
      account,
      at: entry.time,
      // The log has one entry per file, and each change gives it a new time. Not the file's
      // version: it also grows with changes the log does not show, and one that is gone has none.
      event_id: `${account}/${fileId}/${entry.time}`,
      file_id: fileId,
      kind: seen.kind,
      ...detailsOf(file),
    });
  }
  return { drives, found, memory, unreadable };
};

const poll = (stored: string | undefined, account: string) =>
  Effect.gen(function* readChanges() {
    const log = yield* EvlogLogger;
    const connected = yield* service
      .find(account)
      .pipe(Effect.mapError(refusedPoll));
    const drive = driveOf(connected.identity.id);
    const whose = { account, drive, owner: ownerOf(connected) };
    if (stored === undefined) {
      return yield* startAt(whose, undefined);
    }
    const cursor = yield* Schema.decodeEffect(Cursor)(stored).pipe(
      Effect.orElseSucceed(constUndefined)
    );
    if (cursor === undefined || cursor.drive !== drive) {
      return yield* startAt(
        whose,
        cursor === undefined ? "token_dropped" : "account_changed"
      );
    }
    const read = yield* readPage(account, cursor.token);
    if (read === undefined) {
      return yield* startAt(whose, "token_dropped");
    }
    const { answer: page, headers } = read;
    const token = page.nextPageToken ?? page.newStartPageToken;
    if (token === undefined) {
      // Going on from the same token would report the same page for ever.
      return yield* new PollFailed({
        reason: "Google Drive did not say where its changes go on",
      });
    }
    const { drives, found, memory, unreadable } = changesIn(
      page.changes ?? [],
      account,
      cursor.memory
    );
    log.set({
      drive: { account, changed: found.length, shared_drives: drives },
    });
    return {
      changes: found,
      cursor: yield* encode({
        drive,
        memory: startedAt(memory, headers),
        token,
      }),
      more: page.nextPageToken !== undefined,
      owner: whose.owner,
      unreadable,
    } satisfies Poll<FileChanged>;
  });

// Every connected account with Drive on, unless the person named some.
const watched = settings.get.pipe(
  Effect.flatMap(({ eventAccounts }) =>
    service.connected.pipe(
      Effect.map((accounts) =>
        eventAccounts.length === 0
          ? accounts
          : accounts.filter((account) => eventAccounts.includes(account))
      )
    )
  )
);

export const fileEvents = changes({
  attempts: settings.get.pipe(Effect.map(({ eventAttempts }) => eventAttempts)),
  dueLimit: settings.get.pipe(Effect.map(({ dueLimit }) => dueLimit)),
  event: fileChanged,
  every: settings.get.pipe(
    Effect.map(({ pollSeconds }) => `${pollSeconds} seconds` as const)
  ),
  keys: watched,
  poll,
  raisesPerLook: Effect.succeed(PER_LOOK),
});

/** What is kept about an account, all of it in the cursor, goes when the person removes it. */
export const forgetting = forgetsRemoved({
  contract: onAccountRemoved,
  kept: [fileEvents.kept],
  service: service.service,
});
