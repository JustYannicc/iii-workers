// Which held call each link names. A link carries only a hash, so once a call is gone nobody could say
// any more what became of it. Written when a link is made, to a file in the page's folder, which only this
// worker's user and root can enter: two ids and a time, nothing of what the call was.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { Clock, Effect, Option, Schema } from "effect";
import { EvlogLogger } from "iii-effect";

import type { HeldCall } from "./gate.ts";
import { replace } from "./passkeys.ts";
import { heldId } from "./place.ts";

const LinkSchema = Schema.Struct({
  function_call_id: Schema.String,
  /** When a link to it was last made. */
  seen: Schema.Int,
  session_id: Schema.String,
});
export type Linked = typeof LinkSchema.Type;
const FileSchema = Schema.fromJsonString(
  Schema.Record(Schema.String, LinkSchema)
);

const DAY_MS = 24 * 60 * 60_000;
const KEPT_MS = 7 * DAY_MS;
const MOST_KEPT = 1000;

const fileIn = (folder: string) => path.join(folder, "links.json");

/** A file that can't be read counts as empty: the page then says less, and the next link starts it anew. */
const linksIn = (folder: string): Readonly<Record<string, Linked>> =>
  existsSync(fileIn(folder))
    ? Option.getOrElse(
        Option.liftThrowable(() =>
          Schema.decodeUnknownSync(FileSchema)(
            readFileSync(fileIn(folder), "utf-8")
          )
        )(),
        () => ({})
      )
    : {};

type Named = Pick<HeldCall, "function_call_id" | "session_id">;

const write = (folder: string, calls: readonly Named[], now: number) => {
  const kept = linksIn(folder);
  const added = calls.flatMap(({ function_call_id, session_id }) => {
    const id = heldId(session_id, function_call_id);
    const before = kept[id];
    return before !== undefined && now - before.seen < DAY_MS
      ? []
      : [[id, { function_call_id, seen: now, session_id }] as const];
  });
  if (added.length === 0) {
    return;
  }
  const all = Object.entries({ ...kept, ...Object.fromEntries(added) })
    .filter(([, { seen }]) => now - seen < KEPT_MS)
    .toSorted(([, one], [, other]) => other.seen - one.seen)
    .slice(0, MOST_KEPT);
  replace(
    fileIn(folder),
    Schema.encodeSync(FileSchema)(Object.fromEntries(all))
  );
};

/** Remembers the calls whose links go out now. That it can't be written never keeps a link back. */
export const remember = (folder: string, calls: readonly Named[]) =>
  Effect.gen(function* rememberLinks() {
    const now = yield* Clock.currentTimeMillis;
    yield* Effect.try(() => {
      write(folder, calls, now);
    }).pipe(
      Effect.catch(() =>
        Effect.gen(function* sayNotKept() {
          (yield* EvlogLogger).set({ links: "not_kept" });
        })
      )
    );
  });

/** Longer than a call from outside waits and the gate then knows how it ended, a day each. */
const RECENT_MS = 3 * DAY_MS;

/** The calls whose links were made lately, the newest first. */
export const recent = (folder: string, now: number) =>
  Effect.sync(() =>
    Object.entries(linksIn(folder))
      .filter(([, { seen }]) => now - seen < RECENT_MS)
      .toSorted(([, one], [, other]) => other.seen - one.seen)
      .map(([id, { function_call_id, session_id }]) => ({
        function_call_id,
        id,
        session_id,
      }))
  );

/** The call a link named, as long as it is remembered. */
export const linked = (folder: string, id: string) =>
  Effect.sync(() => Option.fromNullishOr(linksIn(folder)[id]));
