// Prints the names a change added to layers-without-backend.json, so a reviewer sees each layer
// that lands before its first backend: `node scripts/layers-listed.ts --since <ref>`. It fails
// nothing; `pnpm check:worker` holds the list exact.
import { execFileSync } from "node:child_process";
import path from "node:path";

import { Schema } from "effect";

import {
  addedToList,
  LAYERS_WITHOUT_BACKEND,
  layersWithoutBackend,
} from "./layers.ts";

const root = path.resolve(import.meta.dirname, "..");
const at = process.argv.indexOf("--since");
const since = at === -1 ? undefined : process.argv[at + 1];
if (since === undefined) {
  console.error("Usage: node scripts/layers-listed.ts --since <ref>");
  process.exit(2);
}

/** The list as `ref` had it; none when the file was not there yet. */
const listedAt = (ref: string): readonly string[] => {
  try {
    return Schema.decodeUnknownSync(Schema.Array(Schema.String))(
      JSON.parse(
        execFileSync("git", ["show", `${ref}:${LAYERS_WITHOUT_BACKEND}`], {
          cwd: root,
          encoding: "utf-8",
          stdio: ["ignore", "pipe", "ignore"],
        })
      )
    );
  } catch {
    return [];
  }
};

const added = addedToList(listedAt(since), layersWithoutBackend(root));
console.log(
  added.length === 0
    ? `No layer added to ${LAYERS_WITHOUT_BACKEND} since ${since}.`
    : `Added to ${LAYERS_WITHOUT_BACKEND} since ${since}, layers with no backend yet: ${added.join(", ")}.`
);
