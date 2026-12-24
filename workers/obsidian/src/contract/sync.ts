// What a device's Obsidian plugin calls. A device says hello, pulls what changed since the revision
// it has, reads files at a revision, and pushes its edits as one operation on the revision it
// edited. After every landed change the worker calls `obsidian-device::<device>::on-head` on each
// device it knows: a hint to pull, since a sleeping device misses it.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import {
  BadPath,
  Commit,
  FileTooLarge,
  OperationReused,
  RevisionNotFound,
  VaultFailures,
} from "./failures.ts";

export const Device = Schema.String.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,39}$/u)
).annotate({
  description:
    "The device's id: lowercase letters, digits and dashes, chosen when it is set up",
});

const Landing = Schema.Struct({
  commit: Commit.annotate({
    description:
      "The operation's own commit: exactly the device's edits on its base. A device takes it as the revision its pushed files are at, since a merge may have changed them further",
  }),
  conflict: Schema.NullOr(
    Schema.Struct({
      conflict: Schema.String,
      paths: Schema.Array(Schema.String),
    })
  ).annotate({
    description:
      "When the edits conflict: they wait as this conflict, and nothing landed",
  }),
  head: Commit.annotate({ description: "The vault's revision now" }),
  status: Schema.Literals(["landed", "conflict"]),
});

export const hello = defineFunction({
  description:
    "Device sync: a device announces itself; returns the vault's revision.",
  error: Schema.Union([...VaultFailures]),
  id: "obsidian::sync::hello",
  takesMore:
    "Its plugin is released apart from the worker, and a newer one may send more.",
  input: Schema.Struct({
    device: Device,
    name: Schema.NonEmptyString.annotate({
      description: "What a person calls the device, such as Laptop",
    }),
  }),
  output: Schema.Struct({ head: Schema.NullOr(Commit) }),
});

export const pull = defineFunction({
  description:
    "Device sync: the files that changed since a revision, a page at a time, each with its blob id (null when deleted).",
  error: Schema.Union([...VaultFailures, RevisionNotFound]),
  id: "obsidian::sync::changes",
  input: Schema.Struct({
    cursor: Schema.optionalKey(
      Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
    ),
    device: Device,
    limit: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ maximum: 1000, minimum: 1 }))
    ),
    to: Schema.optionalKey(
      Commit.annotate({
        description:
          "The head the first page returned; pass it back with the cursor",
      })
    ),
    since: Schema.NullOr(Commit).annotate({
      description: "The revision the device has; null for none",
    }),
  }),
  output: Schema.Struct({
    changes: Schema.Array(
      Schema.Struct({ blob: Schema.NullOr(Schema.String), path: Schema.String })
    ),
    head: Schema.NullOr(Commit),
    next: Schema.NullOr(Schema.Int).annotate({
      description: "The cursor of the next page; null on the last",
    }),
  }),
  readOnly: true,
});

export const fetch = defineFunction({
  description:
    "Device sync: a file's bytes at a revision, in parts: text as UTF-8 when it is text, else base64.",
  error: Schema.Union([...VaultFailures, BadPath, RevisionNotFound]),
  id: "obsidian::sync::read",
  input: Schema.Struct({
    length: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ maximum: 8_388_608, minimum: 1 }))
    ),
    offset: Schema.optionalKey(
      Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
    ),
    path: Schema.String,
    revision: Commit,
  }),
  output: Schema.Struct({
    blob: Schema.String,
    data: Schema.String,
    encoding: Schema.Literals(["utf-8", "base64"]),
    next: Schema.NullOr(Schema.Int).annotate({
      description: "The offset of the next part; null at the end",
    }),
    size: Schema.Int,
  }),
  readOnly: true,
});

export const push = defineFunction({
  description:
    "Device sync: a device's edits as one operation on the revision it edited. Lands them, merged with changes made since, or keeps them as a conflict. Retrying an operation id returns its first result.",
  error: Schema.Union([
    ...VaultFailures,
    BadPath,
    FileTooLarge,
    OperationReused,
    RevisionNotFound,
  ]),
  id: "obsidian::sync::push",
  takesMore:
    "Its plugin is released apart from the worker, and a newer one may send more.",
  input: Schema.Struct({
    base: Schema.NullOr(Commit).annotate({
      description: "The revision the edits were made on; null for none",
    }),
    device: Device,
    edits: Schema.Array(
      Schema.Struct({
        content: Schema.NullOr(Schema.String).annotate({
          description: "The new bytes; null to delete",
        }),
        encoding: Schema.optionalKey(Schema.Literals(["utf-8", "base64"])),
        path: Schema.String,
      })
    ),
    operation: Schema.String.check(
      Schema.isPattern(/^[A-Za-z0-9._-]{8,100}$/u)
    ).annotate({
      description: "A fresh id per operation, kept until its result is known",
    }),
  }),
  output: Landing,
});

export const status = defineFunction({
  description:
    "Device sync: what became of an operation, after a push whose answer was lost.",
  error: Schema.Union([...VaultFailures]),
  id: "obsidian::sync::status",
  input: Schema.Struct({ operation: Schema.String }),
  output: Schema.Struct({
    landing: Schema.NullOr(Landing).annotate({
      description: "null when the operation never reached the vault",
    }),
  }),
  readOnly: true,
});

/** What the worker calls on each device after a change lands: a hint to pull. */
export const onHead = (device: string) =>
  defineFunction({
    description: "On a device: the vault moved to a new revision.",
    id: `obsidian-device::${device}::on-head`,
    input: Schema.Struct({ head: Commit }),
    output: Schema.Struct({}),
  });
