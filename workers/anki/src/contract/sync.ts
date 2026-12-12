// Sync with the person's own Anki sync server, and the collection's backups.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import { AnkiFailure, Pending } from "./failures.ts";
import { DryRun, Time } from "./shared.ts";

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
  input: Schema.Struct({
    media: Schema.optionalKey(
      Schema.Boolean.annotate({
        description: "Sync media files too; true when absent",
      })
    ),
  }),
  onBehalf: "nobody_else",
  output: Synced,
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
});

export const fullDownload = defineFunction({
  description:
    "Replaces the worker's collection with the server's copy, after a backup, when the server asks for a full sync. The dry run, the default, changes nothing: after a sync that failed with FullSyncRequired it lists the changes here that would be lost; the real run syncs normally instead when it can (NotOffered says so) and never takes an empty server's copy. While the server asks for a full sync, writes here are refused.",
  error: AnkiFailure,
  id: "anki::sync::full-download",
  input: Schema.Struct({ dry_run: DryRun }),
  onBehalf: "nobody_else",
  output: Schema.Struct({
    discarded: Schema.optionalKey(Pending),
    dry_run: Schema.Boolean,
    last_sync: Schema.optionalKey(Schema.NullOr(Time)),
    notes: Schema.optionalKey(Schema.Int),
    would_discard: Schema.optionalKey(Pending),
  }),
});

export const fullUpload = defineFunction({
  description:
    "Sends the worker's collection to a sync server that holds none, after a backup. Refused (NotOffered) when the server already holds a collection: that would overwrite every device's history. The dry run, the default, changes nothing and answers from what the last sync found; the real run checks again.",
  error: AnkiFailure,
  id: "anki::sync::full-upload",
  input: Schema.Struct({ dry_run: DryRun }),
  onBehalf: "nobody_else",
  output: Schema.Struct({
    cards: Schema.Int,
    dry_run: Schema.Boolean,
    notes: Schema.Int,
  }),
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
});

export const backupsCreate = defineFunction({
  description:
    "Makes a backup of the collection now, in Anki's own .colpkg format, and copies it to the storage bucket.",
  error: AnkiFailure,
  id: "anki::backups::create",
  input: Schema.Struct({}),
  onBehalf: "nobody_else",
  output: Schema.Struct({
    ...Backups,
    created: Schema.Boolean.annotate({
      description: "false when nothing changed since the last backup",
    }),
  }),
});

export const backupsRestore = defineFunction({
  description:
    "Always refused (NotOffered): restoring a backup replaces the whole collection, so the next sync would overwrite every device. The answer says how to restore one in Anki on a computer.",
  error: AnkiFailure,
  id: "anki::backups::restore",
  input: Schema.Struct({ name: Schema.String }),
  onBehalf: "nobody_else",
  output: Schema.Struct({}),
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
});
