// The rest of what Obsidian shows a person: the graph, the tags pane and the daily note.
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { current } from "./context.ts";
import { graph, NoteNotFound, readDaily, tags } from "./contracts.ts";
import { dailyPath, today } from "./daily.ts";
import { find, summary, visible } from "./functions.ts";
import { indexNotes, linksIn } from "./links.ts";
import { tagsOf } from "./markdown.ts";
import { allNotes, notePath, readAll, readNote } from "./vault.ts";

export const graphLive = implement(graph, ({ depth = 1, path: given }) =>
  Effect.gen(function* graphHandler() {
    const log = yield* EvlogLogger;
    const { folder } = yield* current;
    const paths = yield* allNotes(folder);
    const index = indexNotes(paths);
    const shown = visible(folder, paths);
    const notes = yield* readAll(folder, shown);
    const edges = new Map<string, { from: string; to: string }>();
    for (const { path: from, text } of notes) {
      for (const link of linksIn(text)) {
        const to = index.resolve(link, from);
        if (to !== undefined && to !== from && shown.includes(to)) {
          edges.set(`${from}\0${to}`, { from, to });
        }
      }
    }
    let kept = new Set(shown);
    if (given !== undefined) {
      const centre = (yield* find(folder, given)).path;
      kept = new Set([centre]);
      for (let step = 0; step < depth; step += 1) {
        const reached = new Set(kept);
        for (const { from, to } of edges.values()) {
          if (reached.has(from) || reached.has(to)) {
            kept.add(from);
            kept.add(to);
          }
        }
      }
    }
    const links = [...edges.values()].filter(
      ({ from, to }) => kept.has(from) && kept.has(to)
    );
    log.set({
      notes: { links: links.length, notes: kept.size, path: given },
    });
    return { links, notes: [...kept].toSorted() };
  })
);

export const tagsLive = implement(tags, () =>
  Effect.gen(function* tagsHandler() {
    const log = yield* EvlogLogger;
    const { folder } = yield* current;
    const notes = yield* readAll(
      folder,
      visible(folder, yield* allNotes(folder))
    );
    const counts = new Map<string, number>();
    for (const { text } of notes) {
      for (const tag of tagsOf(text)) {
        counts.set(tag, (counts.get(tag) ?? 0) + 1);
      }
    }
    const listed = [...counts]
      .map(([tag, count]) => ({ notes: count, tag }))
      .toSorted((a, b) => b.notes - a.notes || a.tag.localeCompare(b.tag));
    log.set({ notes: { tags: listed.length } });
    return { tags: listed };
  })
);

export const readDailyLive = implement(readDaily, ({ date }) =>
  Effect.gen(function* readDailyHandler() {
    const log = yield* EvlogLogger;
    const { folder, head, values } = yield* current;
    const day = date ?? today(values.timeZone);
    const wanted = yield* notePath(
      dailyPath(day, values.dailyFolder, values.dailyFormat)
    );
    const path = indexNotes(yield* allNotes(folder)).exact(wanted);
    log.set({ notes: { date: day, path: path ?? wanted } });
    if (path === undefined) {
      return yield* new NoteNotFound({ path: wanted });
    }
    const note = yield* readNote(folder, path);
    return {
      ...summary(folder, note, note.text),
      content: note.text,
      revision: head ?? "",
    };
  })
);

export const explore = [graphLive, tagsLive, readDailyLive] as const;
