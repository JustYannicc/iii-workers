// What is in a folder of notes, as the Open Knowledge Format's index.md would list it: each note's
// title, kind and one sentence, and the folders below. It is put together for each call and never
// stored: a stored one would hold words of a note that is later erased for good.
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { current } from "./context.ts";
import { contents } from "./contracts.ts";
import { summary, titleOf, visible } from "./functions.ts";
import { aboutOf } from "./knowledge.ts";
import { same } from "./links.ts";
import { allNotes, describeAll, filePath, readAll } from "./vault.ts";

export const contentsLive = implement(
  contents,
  ({ folder: under = "", limit = 200 }) =>
    Effect.gen(function* contentsHandler() {
      const log = yield* EvlogLogger;
      const { folder } = yield* current;
      const at =
        under.trim() === "" || under.trim() === "/"
          ? ""
          : `${yield* filePath(under)}/`;
      const below = visible(folder, yield* allNotes(folder)).filter((path) =>
        same(path).startsWith(same(at))
      );
      const folders = new Map<string, number>();
      const here: string[] = [];
      for (const path of below) {
        const [name = "", ...rest] = path.slice(at.length).split("/");
        if (rest.length === 0) {
          here.push(path);
        } else {
          folders.set(name, (folders.get(name) ?? 0) + 1);
        }
      }
      const shown = here.toSorted((a, b) => a.localeCompare(b)).slice(0, limit);
      const files = new Map(
        (yield* describeAll(folder, shown)).map((file) => [file.path, file])
      );
      const notes = (yield* readAll(folder, shown)).flatMap(
        ({ path, text }) => {
          const file = files.get(path);
          if (file === undefined) {
            return [];
          }
          const about = aboutOf(text);
          return [
            {
              description: about?.description ?? "",
              path,
              title:
                about?.title === ""
                  ? titleOf(path)
                  : (about?.title ?? titleOf(path)),
              type: about?.type ?? "",
              unchecked: summary(folder, file, text).unchecked,
            },
          ];
        }
      );
      log.set({
        notes: {
          folders: folders.size,
          listed: notes.length,
          total: here.length,
        },
      });
      return {
        folders: [...folders]
          .map(([name, count]) => ({ notes: count, path: `${at}${name}` }))
          .toSorted((a, b) => a.path.localeCompare(b.path)),
        notes,
        total: here.length,
      };
    })
);
