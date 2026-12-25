// Brings a Ryot export into the watch history of the engine at III_URL, over one connection, and
// prints counts only: no title, no list's name. README.md says how to run it.
//   node --env-file=../../.env archives/bring.ts count   ryot.ndjson
//   node --env-file=../../.env archives/bring.ts dry-run ryot.ndjson
//   node --env-file=../../.env archives/bring.ts import  ryot.ndjson
//   node --env-file=../../.env archives/bring.ts list
//   node --env-file=../../.env archives/bring.ts undo-dry-run | undo
// Its calls carry what the person watched, so its own traces hold no payloads either.
import "iii-effect/private";
import { readFileSync } from "node:fs";

import { Cause, Effect, Exit, Layer, Option } from "effect";
import { call, layer } from "iii-effect";
import type { CallFailed, IIIWorker } from "iii-effect";

import { exitUnlessScratch } from "../../../scripts/scratch-engine.ts";
import {
  importArchive,
  listArchives,
  removeArchive,
} from "../src/archive.contracts.ts";
import type { HistoryUnavailable } from "../src/errors.ts";
import { batchesOf, total } from "./batches.ts";
import { readRyot } from "./ryot.ts";

const ARCHIVE = "ryot";
const USAGE =
  "Usage: bring.ts count|dry-run|import <ryot.ndjson> [viewer], or bring.ts list|undo-dry-run|undo";
const say = (text: string) => {
  process.stdout.write(`${text}\n`);
};
/** The SDK tells of its connection on the console; this command prints counts and nothing else. */
const quiet = () => {
  process.stderr.write("");
};
const [command = "", file, viewer] = process.argv.slice(2);

const read = () => {
  if (file === undefined) {
    throw new Error(USAGE);
  }
  return readRyot(readFileSync(file, "utf-8"));
};

const bring = (dryRun: boolean) => {
  // Read before the engine is asked, so a file that does not read says so.
  const archived = read();
  // Said only where a service's plays are of several people: which of them the archive is.
  const plays =
    viewer === undefined
      ? archived.plays
      : archived.plays.map((play) => ({ ...play, viewer }));
  const batches = batchesOf({ ...archived, plays });
  return Effect.gen(function* bringing() {
    const parts: Parameters<typeof total>[0][number][] = [];
    // One call after the other: each sees what the one before it wrote.
    for (const batch of batches) {
      const counts = yield* call(
        importArchive,
        { ...batch, archive: ARCHIVE, dry_run: dryRun },
        { timeout: "2 minutes" }
      );
      parts.push({ batch, counts });
    }
    return { calls: parts.length, dry_run: dryRun, ...total(parts) };
  });
};

const undo = (dryRun: boolean) =>
  call(
    removeArchive,
    { archive: ARCHIVE, dry_run: dryRun },
    { timeout: "2 minutes" }
  );

/** What a command does on the engine; undefined for one there is not. */
const programOf = (
  name: string
):
  | Effect.Effect<object, CallFailed | HistoryUnavailable, IIIWorker>
  | undefined => {
  switch (name) {
    case "dry-run": {
      return bring(true);
    }
    case "import": {
      return bring(false);
    }
    case "list": {
      return call(listArchives, {});
    }
    case "undo": {
      return undo(false);
    }
    case "undo-dry-run": {
      return undo(true);
    }
    default: {
      return undefined;
    }
  }
};

if (command === "count") {
  const { entries, leftOut, lists, plays, ratings } = read();
  const times = plays.map(({ at }) => at).toSorted();
  const held = {
    entries: entries.length,
    finished: plays.filter(({ finished }) => finished === true).length,
    first: times[0],
    last: times.at(-1),
    left_out: leftOut,
    lists: lists.length,
    plays: plays.length,
    ratings: ratings.length,
  };
  say(JSON.stringify(held, null, 2));
} else {
  const program = programOf(command);
  if (program === undefined) {
    throw new Error(USAGE);
  }
  // Only this worktree's scratch engine, unless III_ALLOW_SHARED_ENGINE=1.
  exitUnlessScratch();
  console.debug = quiet;
  console.info = quiet;
  console.log = quiet;
  console.warn = quiet;
  const worker = layer({
    description: "Brings another tracker's archive into the watch history.",
    name: "watching-archive",
    version: "0.0.1",
  });
  const result = await Effect.runPromise(
    Effect.exit(
      program.pipe(
        // Said by its kind: a failure's own words may quote what was sent.
        Effect.mapError((failure) =>
          failure._tag === "CallFailed"
            ? `${failure._tag} (${failure.code})`
            : failure.message
        ),
        Effect.provide(Layer.orDie(worker)),
        Effect.scoped
      )
    )
  );
  if (Exit.isSuccess(result)) {
    say(JSON.stringify(result.value, null, 2));
  } else {
    const why = Option.getOrElse(
      Cause.findErrorOption(result.cause),
      () => "the command broke off"
    );
    process.stderr.write(
      `Not done: ${why}. Each call is whole or not at all, so the same command again is safe.\n`
    );
    process.exitCode = 1;
  }
}
