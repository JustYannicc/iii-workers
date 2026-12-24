// Importing another podcast app's list, as Effect atoms.
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Atom from "effect/reactivity/Atom";
import { consoleRuntime, requireConnected } from "iii-effect-ui";
import { call } from "iii-effect/client";

import { importFeeds } from "../../src/own.contracts.ts";
import { said } from "./state.ts";

const IMPORTING = { timeout: "3 minutes" } as const;

/** A file as the browser hands it over: read only when it is sent. */
export interface PickedFile {
  readonly size: number;
  readonly text: () => Promise<string>;
}

/** A picked file, and whether the person said that none of its podcasts is a paid one. */
export interface Picked {
  readonly file: PickedFile;
  readonly open: boolean;
}

/** The picked file cannot be sent. */
export class FileUnusable extends Data.TaggedError("FileUnusable")<{
  readonly reason: "too_large" | "unreadable";
}> {}

/** The contract's own bound on a list. */
const LARGEST_LIST = 5_000_000;

const importing = Atom.make(false);

/** Follows every podcast in a file. The list can hold private addresses, so only the file is kept. */
export const importFile = consoleRuntime.fn<Picked>()(({ file, open }) =>
  Effect.gen(function* importingFile() {
    yield* requireConnected;
    if (file.size > LARGEST_LIST) {
      return yield* new FileUnusable({ reason: "too_large" });
    }
    const opml = yield* Effect.tryPromise({
      catch: () => new FileUnusable({ reason: "unreadable" }),
      try: async () => await file.text(),
    });
    if (opml.trim() === "") {
      return yield* new FileUnusable({ reason: "unreadable" });
    }
    return yield* call(
      importFeeds,
      open ? { opml, public: true } : { opml },
      IMPORTING
    );
  })
);

/** Whether the person said that none of the podcasts in the file is a paid one. */
export const allFree = Atom.make(false);

/** Whether the import dialog is open; it opens without what was said of the last file, and without the last import's answer. */
export const importShown = Atom.writable(
  (get) => get(importing),
  (ctx, open: boolean) => {
    Atom.batch(() => {
      ctx.set(importFile, Atom.Reset);
      ctx.set(allFree, false);
      ctx.set(said, "");
      ctx.set(importing, open);
    });
  }
);
