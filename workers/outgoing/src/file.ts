// What every source of a file answers, and what it asks before it reads one.
import type { Effect } from "effect";
import type { IIIWorker } from "iii-effect";

import type { Bucket } from "./bucket.ts";
import type { NotPut } from "./contracts.ts";
import type { Note } from "./note.ts";

/** A file as it was read, and what its note says of it. */
export interface File {
  /** When it was attached, taken or downloaded, in milliseconds. */
  readonly at: number;
  readonly bytes: Uint8Array;
  readonly mime: string;
  readonly name: string;
  readonly page?: string;
  readonly source: Note["source"];
}

/** Refuses a file of this size when there is no room for it. */
export type Room = (
  size: number
) => Effect.Effect<void, NotPut, Bucket | IIIWorker>;
