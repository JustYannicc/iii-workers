// Sync with the person's own Anki sync server, and the collection's backups.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { describeContract } from "person-approval/contract";
import {
  approvalLine,
  asked,
  count,
  exact,
  joined,
  line,
  takesOnly,
} from "person-approval/line";

import { AnkiFailure, Pending } from "./failures.ts";
import { APPROVED, DryRun, forGood, previewOf, Time } from "./shared.ts";

const Synced = Schema.Struct({
  at: Time,
  full_sync: Schema.NullOr(Schema.Literal("download")).annotate({
    description:
      "download when the worker took the server's copy because it had nothing the server lacked; null for a normal sync",
  }),
  media: Schema.Literals(["done", "running", "skipped"]),
  received: Schema.Boolean.annotate({
    description:
      "Whether the collection changed: something came from the server",
  }),
  sent: Pending.annotate({ description: "What was sent to the server" }),
  server_message: Schema.NullOr(Schema.String),
});

export const sync = defineFunction({
  description:
    "Syncs the collection with the Anki sync server now, the way Anki's apps do: changes go both ways and nothing is overwritten. Fails with FullSyncRequired when only a full sync could continue, SyncFailed when the server cannot be reached or refuses the account.",
  error: AnkiFailure,
  id: "anki::sync",
  input: takesOnly(
    Schema.Struct({
      media: Schema.optionalKey(
        Schema.Boolean.annotate({
          description: "Sync media files too; true when absent",
        })
      ),
    })
  ),
  onBehalf: "nobody_else",
  output: Synced,
  title: "Sync the collection",
});

export const syncStatus = defineFunction({
  description:
    "Whether the collection is in step with the sync server: when it last synced, what is waiting to be sent, and whether the server has changes.",
  error: AnkiFailure,
  id: "anki::sync::status",
  input: Schema.Struct({}),
  output: Schema.Struct({
    configured: Schema.Boolean,
    endpoint: Schema.NullOr(Schema.String),
    last_result: Schema.NullOr(Synced),
    last_sync: Schema.NullOr(Time),
    media_syncing: Schema.Boolean.annotate({
      description:
        "Whether media files are still being synced in the background",
    }),
    pending: Pending,
    server: Schema.NullOr(Schema.String).annotate({
      description:
        "no_changes, normal_sync or full_sync as the server answers, or why it could not be asked",
    }),
  }),
  readOnly: true,
  title: "Check sync status",
});

const FULL_DOWNLOAD = "anki::sync::full-download";

export const fullDownloadPreview = defineFunction({
  ...previewOf(FULL_DOWNLOAD),
  description:
    "What anki::sync::full-download would lose: after a sync that failed with FullSyncRequired, the changes made here that the server does not have. It changes nothing.",
  input: Schema.Struct({}),
  output: Schema.Struct({
    last_sync: Schema.NullOr(Time),
    notes: Schema.Int,
    would_discard: Pending,
  }),
  title: "Preview replacing the local collection",
});

const FullDownloadInput = Schema.Struct({
  discards_now: Pending.annotate({
    description:
      "would_discard of anki::sync::full-download::preview. The person approving reads it, and nothing is replaced when it is another.",
  }),
});

/** What of the changes made here is lost, by how many of each kind. */
const discarded = (pending: typeof Pending.Type) => {
  const lost = [
    [pending.cards, count(pending.cards, "card")],
    [pending.config, count(pending.config, "collection setting")],
    [pending.deck_config, count(pending.deck_config, "deck option")],
    [pending.decks, count(pending.decks, "deck")],
    [pending.graves, count(pending.graves, "deletion")],
    [pending.notes, count(pending.notes, "note")],
    [pending.notetypes, count(pending.notetypes, "note type")],
    [pending.revlog, count(pending.revlog, "review")],
    [pending.tags, count(pending.tags, "tag")],
  ] as const;
  const some = lost.flatMap(([many, said]) => (many === 0 ? [] : [said]));
  return some.length === 0
    ? line`Nothing made here is lost`
    : line`Changes made here that never synced are lost: ${joined(some)}`;
};

const fullDownloadLine = ({ discards_now }: typeof FullDownloadInput.Type) =>
  approvalLine(
    line`Replace the Anki collection here with the sync server's copy. ${discarded(discards_now)}`
  );

/** The input of the change, held to the line the person reads. */
export const downloading = asked(FullDownloadInput, fullDownloadLine);

export const fullDownload = defineFunction({
  ...forGood(FULL_DOWNLOAD),
  description: `Replaces the worker's collection with the server's copy, after a backup, when the server asks for a full sync; changes made here that never synced are lost. It syncs normally instead when it can (NotOffered says so) and never takes an empty server's copy. While the server asks for a full sync, writes here are refused. ${APPROVED}`,
  input: downloading.input,
  output: Schema.Struct({ discarded: Pending, notes: Schema.Int }),
  title: "Download the full collection",
});

export const describeFullDownload = describeContract({
  ...fullDownload,
  input: downloading.described,
});

export const fullUpload = defineFunction({
  description:
    "Sends the worker's collection to a sync server that holds none, after a backup. Refused (NotOffered) when the server already holds a collection: that would overwrite every device's history. The dry run, the default, changes nothing and answers from what the last sync found; the real run checks again.",
  error: AnkiFailure,
  id: "anki::sync::full-upload",
  input: takesOnly(Schema.Struct({ dry_run: DryRun })),
  onBehalf: "nobody_else",
  output: Schema.Struct({
    cards: Schema.Int,
    dry_run: Schema.Boolean,
    notes: Schema.Int,
  }),
  title: "Upload to an empty server",
});

const Backup = Schema.Struct({
  at: Time,
  bytes: Schema.Int,
  name: Schema.String,
  stored: Schema.Boolean.annotate({
    description: "Whether a copy is in the storage bucket, off this machine",
  }),
});

const Backups = {
  backups: Schema.Array(Backup),
  bucket: Schema.NullOr(Schema.String).annotate({
    description:
      "The storage bucket backups are copied to (under anki/backups/); null when they stay local",
  }),
  problem: Schema.NullOr(Schema.String).annotate({
    description:
      "Why the bucket could not be read or written, when it could not",
  }),
};

export const backupsList = defineFunction({
  description:
    "Lists the collection's backups, newest first, and which have a copy in the storage bucket. The worker makes one before its first write after it starts and before every full sync, and copies each to the bucket within a minute.",
  error: AnkiFailure,
  id: "anki::backups::list",
  input: Schema.Struct({}),
  output: Schema.Struct(Backups),
  readOnly: true,
  title: "List backups",
});

export const backupsCreate = defineFunction({
  description:
    "Makes a backup of the collection now, in Anki's own .colpkg format, and copies it to the storage bucket.",
  error: AnkiFailure,
  id: "anki::backups::create",
  input: takesOnly(Schema.Struct({})),
  onBehalf: "nobody_else",
  output: Schema.Struct({
    ...Backups,
    created: Schema.Boolean.annotate({
      description: "false when nothing changed since the last backup",
    }),
  }),
  title: "Back up the collection",
});

export const RESTORE_REFUSED =
  "restoring a backup replaces the whole collection, so the next sync would have to overwrite the server and every device; restore it in Anki on a computer (File > Switch Profile > Open Backup), which asks before it uploads";

const BackupName = Schema.Struct({ name: Schema.String });

const restoreLine = ({ name }: typeof BackupName.Type) =>
  approvalLine(
    line`Replace the whole Anki collection with the backup ${exact(name)}`
  );

/** The input of the change, held to the line the person reads. */
export const restoring = asked(BackupName, restoreLine);

export const backupsRestore = defineFunction({
  ...forGood("anki::backups::restore"),
  description:
    "Always refused (NotOffered): restoring a backup replaces the whole collection, so the next sync would overwrite every device. The answer says how to restore one in Anki on a computer.",
  input: restoring.input,
  output: Schema.Struct({}),
  refuses: RESTORE_REFUSED,
  title: "How to restore a backup",
});

export const describeBackupsRestore = describeContract({
  ...backupsRestore,
  input: restoring.described,
});

export const SyncedEvent = Schema.Struct({
  at: Time,
  full_sync: Schema.NullOr(Schema.Literal("download")),
  received: Schema.Boolean,
  sent: Schema.Int.annotate({ description: "How many records were sent" }),
});

export const onSynced = defineFunction({
  description:
    "Raised after a sync that moved something: changes made on another device arrived, or changes made here were sent.",
  id: "anki::on-synced",
  input: SyncedEvent,
  output: SyncedEvent,
  private: true,
  title: "Collection synced",
});

/** Why the sync server is not running, for a caller to branch on; the text says it to a person. */
export const ServerCode = Schema.Literals([
  "no_account",
  "account_unreadable",
  "listen_unreadable",
  "privileged_port",
  "beyond_loopback",
  "host_unresolved",
  "port_held",
  "server_unstartable",
  "server_exited",
]);

export const tick = defineFunction({
  description:
    "Runs every minute from the engine's cron: keeps the sync server running, syncs when due, checks what is due. Calling it runs one round now.",
  id: "anki::tick",
  input: Schema.Struct({}),
  internal: true,
  onBehalf: "nobody_else",
  output: Schema.Struct({
    checked: Schema.Boolean,
    listening: Schema.NullOr(Schema.String).annotate({
      description:
        "Where the running sync server says it listens (HOST:PORT), from its own startup line; null until it says so",
    }),
    server: Schema.NullOr(Schema.String).annotate({
      description:
        "Why the sync server is not running, in words; null when nothing is wrong",
    }),
    server_code: Schema.NullOr(ServerCode),
    synced: Schema.NullOr(Schema.String),
  }),
  title: "Check the collection",
});
