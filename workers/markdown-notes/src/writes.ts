// An agent's writes. Each is one commit by the agent on the vault's current revision, under the
// single-writer lock, so it always lands; then every device is told, also when only the folder could not follow. markdown-notes::edit alone works on
// an older revision (the one the text was read at) and may conflict. New notes go in the agents'
// folder and no move crosses its edge (agents-folder.ts). The wide event has the path and the
// commit, never the text.
import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { amongAgents, mayMake, mayMove } from "./agents-folder.ts";
import { current, agent, vaultIo } from "./context.ts";
import {
  append,
  appendDaily,
  Conflicted,
  create,
  edit,
  move,
  NoteExists,
  NoteNotFound,
  remove,
  restore,
  RevisionNotFound,
} from "./contracts.ts";
import { dailyPath, today } from "./daily.ts";
import { announce, announcingLanded } from "./devices.ts";
import { absorbFolder, land } from "./folder.ts";
import { gitText } from "./git.ts";
import {
  edited,
  finishing,
  isKnowledge,
  marked,
  mayWrite,
  mustFit,
} from "./keeping.ts";
import { dayNote } from "./knowledge.ts";
import { indexNotes } from "./links.ts";
import { commitEdits, exclusively, fileAt, isAncestor } from "./repository.ts";
import type { Author, Edit } from "./repository.ts";
import { allNotes, notePath, staysInside } from "./vault.ts";
import type { Folder } from "./vault.ts";

interface Planned {
  readonly path: string;
  readonly edits: readonly Edit[];
  readonly created: boolean;
  /** Bytes of the note after the write; 0 when it was deleted. */
  readonly size: number;
  /** For a text brought back: the change that gave the note that text. */
  readonly textFrom?: string;
  /** Whether the agent wrote any of it; a text moved or brought back is not written. */
  readonly isWritten?: true;
}

type Context = Effect.Success<typeof current> & {
  readonly head: string | undefined;
};

/**
 * The spelling on disk of a note path given in any case or Unicode form, else the path itself;
 * BadPath when it would lead through a symlink out of the vault.
 */
const spelled = (folder: Folder, path: string) =>
  Effect.gen(function* spelledEffect() {
    const found = indexNotes(yield* allNotes(folder)).exact(path) ?? path;
    yield* staysInside(folder, found, path);
    return found;
  });

const textAt = (dir: string, head: string | undefined, path: string) =>
  head === undefined ? Effect.succeed(undefined) : fileAt(dir, head, path);

const separated = (text: string) => (text.endsWith("\n") ? text : `${text}\n`);

/** Plans and lands one write on the current revision, then tells the devices. */
export const write = <E>(
  label: string,
  plan: (context: Context) => Effect.Effect<Planned, E>,
  /** An agent's, unless it says otherwise. */
  by?: Author
) =>
  Effect.gen(function* writeEffect() {
    const log = yield* EvlogLogger;
    const context = yield* current;
    const author = by ?? agent(context.values.agentName);
    const { landing, planned } = yield* vaultIo(
      exclusively(
        Effect.gen(function* landWrite() {
          const head = yield* absorbFolder(context.dir);
          const plannedHere = yield* plan({ ...context, head });
          log.set({
            notes: { effect: "write", path: plannedHere.path, write: label },
          });
          // What the person does on the page is theirs as it is.
          const edits =
            by === undefined
              ? yield* marked(
                  { ...context, head },
                  plannedHere.edits,
                  plannedHere.isWritten === true
                )
              : plannedHere.edits;
          const commit = yield* commitEdits(context.dir, {
            author,
            base: head,
            edits,
            message: `${label} ${plannedHere.path}`,
            operation: `agent-${randomUUID()}`,
            textFrom: plannedHere.textFrom,
          });
          return {
            // What the person changes in the folder at this moment is put together with it too.
            landing: yield* land(
              context.dir,
              commit,
              author,
              false,
              by === undefined && plannedHere.isWritten === true
                ? finishing(context.dir, context.values)
                : undefined
            ),
            planned: {
              ...plannedHere,
              size:
                edits.find(({ path }) => path === plannedHere.path)?.content
                  ?.length ?? 0,
            },
          };
        })
      )
    ).pipe((landed) => announcingLanded(landed, context.dir));
    yield* announce(context.dir, landing.head);
    log.set({
      notes: {
        commit: landing.head,
        created: planned.created,
        size: planned.size,
      },
    });
    return {
      commit: landing.head,
      created: planned.created,
      path: planned.path,
      size: planned.size,
    };
  });

const appendTo = (context: Context, path: string, text: string) =>
  Effect.gen(function* appendToEffect() {
    const before = yield* textAt(context.dir, context.head, path);
    const start =
      before === undefined || before.length === 0 || before.at(-1) === 10
        ? ""
        : "\n";
    const content = Buffer.concat([
      before ?? Buffer.alloc(0),
      Buffer.from(`${start}${separated(text)}`),
    ]);
    return {
      created: before === undefined,
      edits: [{ content, path }],
      isWritten: true,
      path,
      size: content.length,
    } satisfies Planned;
  });

export const appendLive = implement(append, ({ path: given, text }) =>
  write("markdown-notes::append", (context) =>
    Effect.gen(function* planAppend() {
      const path = yield* spelled(context.folder, yield* notePath(given));
      if ((yield* textAt(context.dir, context.head, path)) === undefined) {
        return yield* new NoteNotFound({ path: given });
      }
      return yield* appendTo(context, path, text);
    })
  )
);

export const appendDailyLive = implement(appendDaily, ({ date, text }) =>
  write("markdown-notes::daily::append", (context) =>
    Effect.gen(function* planDaily() {
      const { dailyFolder, dailyFormat, timeZone } = context.values;
      const day = date ?? today(timeZone);
      const path = yield* spelled(
        context.folder,
        yield* notePath(
          amongAgents(
            context.folder.agents,
            dailyPath(day, dailyFolder, dailyFormat)
          )
        )
      );
      const isNew =
        isKnowledge(context.values) &&
        (yield* textAt(context.dir, context.head, path)) === undefined;
      return yield* appendTo(context, path, isNew ? dayNote(day, text) : text);
    })
  )
);

export const createLive = implement(create, ({ content, path: given }) =>
  write("markdown-notes::create", (context) =>
    Effect.gen(function* planCreate() {
      const path = yield* spelled(context.folder, yield* notePath(given));
      yield* mayMake(context.folder.agents, path);
      yield* mayWrite(context.values, path);
      if ((yield* textAt(context.dir, context.head, path)) !== undefined) {
        return yield* new NoteExists({ path });
      }
      yield* mustFit(context.values, content, path);
      const bytes = Buffer.from(content);
      return {
        created: true,
        edits: [{ content: bytes, path }],
        isWritten: true,
        path,
        size: bytes.length,
      } satisfies Planned;
    })
  )
);

export const moveLive = implement(move, ({ path: given, to }) =>
  write("markdown-notes::move", (context) =>
    Effect.gen(function* planMove() {
      const path = yield* spelled(context.folder, yield* notePath(given));
      const target = yield* spelled(context.folder, yield* notePath(to));
      yield* mayMove(context.folder.agents, path, target);
      const bytes = yield* textAt(context.dir, context.head, path);
      if (bytes === undefined) {
        return yield* new NoteNotFound({ path: given });
      }
      const existing = yield* spelled(context.folder, target);
      if (
        existing !== path &&
        (yield* textAt(context.dir, context.head, existing)) !== undefined
      ) {
        return yield* new NoteExists({ path: existing });
      }
      return {
        created: true,
        edits: [
          { content: null, path },
          { content: bytes, path: target },
        ],
        path: target,
        size: bytes.length,
      } satisfies Planned;
    })
  )
);

export const removeLive = implement(remove, ({ path: given }) =>
  write("markdown-notes::delete", (context) =>
    Effect.gen(function* planRemove() {
      const path = yield* spelled(context.folder, yield* notePath(given));
      if ((yield* textAt(context.dir, context.head, path)) === undefined) {
        return yield* new NoteNotFound({ path: given });
      }
      return {
        created: false,
        edits: [{ content: null, path }],
        path,
        size: 0,
      } satisfies Planned;
    })
  )
);

/** Fails with RevisionNotFound unless `revision` is a commit in main's history. */
const known = (dir: string, head: string | undefined, revision: string) =>
  Effect.gen(function* knownEffect() {
    const kind = yield* gitText(dir, ["cat-file", "-t", revision], {
      accept: [128],
    });
    const inHistory =
      kind === "commit" &&
      head !== undefined &&
      (yield* isAncestor(dir, revision, head));
    if (!inHistory) {
      return yield* new RevisionNotFound({ revision });
    }
  });

/** The change on main that gave the file at `path` the text it has at `revision`. */
const lastChange = (dir: string, revision: string, path: string) =>
  gitText(dir, [
    "--literal-pathspecs",
    "log",
    "-1",
    "--first-parent",
    "-m",
    "--format=%H",
    revision,
    "--",
    path,
  ]);

export const restoreLive = implement(restore, ({ path: given, revision }) =>
  write("markdown-notes::restore", (context) =>
    Effect.gen(function* planRestore() {
      const path = yield* spelled(context.folder, yield* notePath(given));
      yield* known(context.dir, context.head, revision);
      const bytes = yield* fileAt(context.dir, revision, path);
      if (bytes === undefined) {
        return yield* new NoteNotFound({ path: given });
      }
      const created =
        (yield* textAt(context.dir, context.head, path)) === undefined;
      return {
        created,
        edits: [{ content: bytes, path }],
        path,
        size: bytes.length,
        textFrom: yield* lastChange(context.dir, revision, path),
      } satisfies Planned;
    })
  )
);

export const editLive = implement(edit, ({ content, path: given, revision }) =>
  Effect.gen(function* editHandler() {
    const log = yield* EvlogLogger;
    const context = yield* current;
    const author = agent(context.values.agentName);
    const path = yield* notePath(given);
    yield* staysInside(context.folder, path, given);
    log.set({
      notes: { effect: "write", path, revision, write: "markdown-notes::edit" },
    });
    const landing = yield* vaultIo(
      exclusively(
        Effect.gen(function* landEdit() {
          const head = yield* absorbFolder(context.dir);
          yield* known(context.dir, head, revision);
          if ((yield* fileAt(context.dir, revision, path)) === undefined) {
            return yield* new NoteNotFound({ path: given });
          }
          const vault = { ...context, head };
          const { base, text } = yield* edited(vault, {
            content,
            path,
            revision,
          });
          const commit = yield* commitEdits(context.dir, {
            author,
            base,
            edits: [{ content: Buffer.from(text), path }],
            message: `markdown-notes::edit ${path}`,
            operation: `agent-${randomUUID()}`,
          });
          return yield* land(
            context.dir,
            commit,
            author,
            false,
            finishing(context.dir, context.values)
          );
        })
      )
    ).pipe((landed) => announcingLanded(landed, context.dir));
    if (landing.status === "conflict") {
      log.set({ notes: { conflict: landing.conflict } });
      return yield* new Conflicted({
        conflict: landing.conflict,
        paths: landing.paths,
      });
    }
    yield* announce(context.dir, landing.head);
    log.set({ notes: { commit: landing.head } });
    return {
      commit: landing.head,
      created: false,
      path,
      size: Buffer.byteLength(content),
    };
  })
);

export const writes = [
  appendLive,
  appendDailyLive,
  createLive,
  editLive,
  moveLive,
  removeLive,
  restoreLive,
] as const;
