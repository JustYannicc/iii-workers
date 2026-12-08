import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readFile,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import nodePath from "node:path";
import { test } from "node:test";

import { Effect, Layer, Schema } from "effect";
import type { WideEvent } from "evlog";
import { call, serve, testLayer } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import {
  append,
  appendDaily,
  backlinks,
  BadPath,
  create,
  FolderNotSet,
  FolderUnavailable,
  list,
  NoteExists,
  NoteNotFound,
  read,
  search,
} from "../src/contracts.ts";
import { dailyPath, formatDate } from "../src/daily.ts";
import { indexNotes } from "../src/links.ts";
import { settings } from "../src/settings.ts";
import type { Settings } from "../src/settings.ts";
import { all } from "./vault-fixture.ts";

// A throwaway vault, made fresh for this file: no one's real notes are read or written.
const SECRET_WORD = "zebracorn";
const files: Record<string, string> = {
  ".obsidian/app.json": "{}",
  ".trash/Old.md": "gone",
  "Archive/Ignored.md": "[[Plan]] archived",
  "Daily/2026-12-01.md": "Talked about the [[Plan]].",
  "Home.md":
    "# Home\nSee [[Plan]] and [[Projects/Plan|the plan]].\n```\n[[Not a link]]\n```\n![[photo.png]] [[Missing note]]",
  "People/Ada.md": `Ada works on the [plan](../Projects/Plan.md#goals) and a ${SECRET_WORD}.`,
  "Plan.md": "A top-level plan.",
  "Projects/Plan.md": "# Plan\nQuarterly goals.\nThe quarterly plan, again.",
  "Projects/Roadmap.md": "Links to [[Plan#Goals]] from inside Projects.",
};

const root = await mkdtemp(nodePath.join(tmpdir(), "notes-vault-"));
const outside = await mkdtemp(nodePath.join(tmpdir(), "notes-outside-"));
process.once("exit", () => {
  rmSync(root, { force: true, recursive: true });
  rmSync(outside, { force: true, recursive: true });
});

const at = (path: string) => nodePath.join(root, path);
const contents = async (path: string) => await readFile(at(path), "utf-8");

const write = async (path: string, text: string, minutesAgo = 0) => {
  await mkdir(nodePath.dirname(at(path)), { recursive: true });
  await writeFile(at(path), text);
  const when = new Date(Date.UTC(2026, 11, 8, 12, 0) - minutesAgo * 60_000);
  await utimes(at(path), when, when);
};

// Each note one minute older than the one before, so "newest first" has one answer.
await Promise.all(
  Object.entries(files).map(async ([path, text], index) => {
    await write(path, text, index + 1);
  })
);
await writeFile(nodePath.join(outside, "Elsewhere.md"), "not in the vault");
await symlink(outside, at("Escape"));

const run = async <A, E>(
  effect: Effect.Effect<A, E, IIIWorker>,
  overrides: Partial<Settings> = {}
) => {
  const events: WideEvent[] = [];
  const worker = serve(...all).pipe(
    Layer.provide(
      settings.of({
        dailyFolder: "Daily",
        dailyFormat: "YYYY-MM-DD",
        excluded: ["Archive"],
        folder: root,
        agentName: "Agent",
        maxFileBytes: 1_000_000,
        searchLimit: 20,
        timeZone: "UTC",
        ...overrides,
      })
    ),
    Layer.provideMerge(
      testLayer({
        name: manifest.name,
        onEvent: (event) => {
          events.push(event);
        },
      })
    )
  );
  const result = await Effect.runPromise(
    Effect.result(effect).pipe(Effect.provide(worker))
  );
  return { events, result };
};

/** The call's output; fails the test with the failure when it failed. */
const succeeds = async <A, E>(
  effect: Effect.Effect<A, E, IIIWorker>,
  overrides: Partial<Settings> = {}
): Promise<A> => {
  const { result } = await run(effect, overrides);
  if (result._tag === "Failure") {
    assert.fail(JSON.stringify(result.failure));
  }
  return result.success;
};

/** The call's typed failure; fails the test when it succeeded. */
const fails = async <A, E>(
  effect: Effect.Effect<A, E, IIIWorker>,
  overrides: Partial<Settings> = {}
): Promise<E> => {
  const { result } = await run(effect, overrides);
  if (result._tag === "Success") {
    assert.fail(`expected a failure, got ${JSON.stringify(result.success)}`);
  }
  return result.failure;
};

await test("every function fails with FolderNotSet until the folder is set", async () => {
  const failure = await fails(call(list, {}), { folder: "" });
  assert.ok(failure instanceof FolderNotSet);
});

await test("a folder that does not exist is FolderUnavailable, naming only the error code", async () => {
  const failure = await fails(call(search, { query: "plan" }), {
    folder: at("nope"),
  });
  assert.ok(failure instanceof FolderUnavailable);
  assert.equal(failure.code, "ENOENT");
});

await test("list skips hidden, excluded and symlinked folders, newest first", async () => {
  const listed = await succeeds(call(list, {}));
  assert.deepEqual(
    listed.notes.map((note) => note.path),
    [
      "Daily/2026-12-01.md",
      "Home.md",
      "People/Ada.md",
      "Plan.md",
      "Projects/Plan.md",
      "Projects/Roadmap.md",
    ]
  );
  assert.equal(listed.total, 6);
  assert.equal(listed.notes[1]?.title, "Home");
  const projects = await succeeds(call(list, { folder: "Projects", limit: 1 }));
  assert.deepEqual(
    projects.notes.map((note) => note.path),
    ["Projects/Plan.md"]
  );
  assert.equal(projects.total, 2);
});

await test("search needs every word, ranks name matches first, and keeps the words off the event", async () => {
  const quarterly = await run(call(search, { query: "Quarterly PLAN" }));
  assert.ok(quarterly.result._tag === "Success");
  const found = quarterly.result.success;
  assert.deepEqual(
    found.matches.map((match) => match.path),
    ["Projects/Plan.md"]
  );
  assert.deepEqual(found.matches[0]?.lines, [
    { line: 1, text: "# Plan" },
    { line: 2, text: "Quarterly goals." },
    { line: 3, text: "The quarterly plan, again." },
  ]);
  const secret = await run(call(search, { query: SECRET_WORD }));
  assert.ok(secret.result._tag === "Success");
  assert.deepEqual(
    secret.result.success.matches.map((match) => match.path),
    ["People/Ada.md"]
  );
  for (const event of [...quarterly.events, ...secret.events]) {
    const recorded = JSON.stringify(event).toLowerCase();
    assert.equal(recorded.includes(SECRET_WORD), false);
    assert.equal(recorded.includes("quarterly"), false);
  }
});

await test("search returns at most the limit, and says how many matched", async () => {
  const found = await succeeds(call(search, { limit: 1, query: "plan" }));
  assert.equal(found.matches.length, 1);
  assert.equal(found.total, 6);
  const bySetting = await succeeds(call(search, { query: "plan" }), {
    searchLimit: 2,
  });
  assert.equal(bySetting.matches.length, 2);
});

await test("read takes a path or a [[link]] name, and resolves the note's links", async () => {
  const { events, result } = await run(call(read, { path: "Home" }));
  assert.ok(result._tag === "Success");
  const note = result.success;
  assert.equal(note.path, "Home.md");
  assert.equal(note.content, files["Home.md"]);
  // [[Plan]] from the top level is the top-level Plan; the code block and the image are not links.
  assert.deepEqual(note.links, ["Plan.md", "Projects/Plan.md"]);
  assert.deepEqual(note.unresolved, ["Missing note"]);
  assert.equal(JSON.stringify(events).includes("A top-level"), false);
  const nested = await succeeds(call(read, { path: "projects/roadmap.md" }));
  // As in Obsidian, a name that is also an exact path means that path, wherever the link is.
  assert.deepEqual(nested.links, ["Plan.md"]);
  const missing = await fails(call(read, { path: "Nowhere" }));
  assert.ok(missing instanceof NoteNotFound);
});

await test("backlinks finds [[links]], Markdown links and links with headings, with their lines", async () => {
  const found = await succeeds(call(backlinks, { path: "Projects/Plan" }));
  assert.equal(found.path, "Projects/Plan.md");
  assert.deepEqual(
    found.backlinks.map(({ lines, path }) => ({
      lines: lines.map(({ line }) => line),
      path,
    })),
    [
      { lines: [2], path: "Home.md" },
      { lines: [1], path: "People/Ada.md" },
    ]
  );
  // The excluded Archive links to Plan too, and is left out.
  const top = await succeeds(call(backlinks, { path: "Plan" }));
  assert.deepEqual(
    top.backlinks.map(({ path }) => path),
    ["Daily/2026-12-01.md", "Home.md", "Projects/Roadmap.md"]
  );
});

await test("a name in several folders means the one beside the linking note, else the shortest path", () => {
  const index = indexNotes([
    "A/Deep/Meeting.md",
    "B/Meeting.md",
    "C/Notes/Index.md",
    "A/Deep/Index.md",
  ]);
  const wiki = (target: string, from: string) =>
    index.resolve({ markdown: false, target }, from);
  assert.equal(wiki("Meeting", "A/Deep/Index.md"), "A/Deep/Meeting.md");
  assert.equal(wiki("Meeting", "C/Notes/Index.md"), "B/Meeting.md");
  assert.equal(wiki("Deep/meeting", "C/Notes/Index.md"), "A/Deep/Meeting.md");
  assert.equal(wiki("photo.png", "C/Notes/Index.md"), undefined);
});

await test("paths that leave the folder or touch hidden files are refused", async () => {
  const refused = await Promise.all(
    [
      "../outside",
      "/etc/hosts",
      ".obsidian/app",
      "Escape/Elsewhere",
      "Projects/../../x",
    ].map(async (path) => ({
      failure: await fails(call(append, { path, text: "x" })),
      path,
    }))
  );
  for (const { failure, path } of refused) {
    assert.ok(failure instanceof BadPath, path);
  }
  const created = await fails(
    call(create, { content: "x", path: "Escape/New" })
  );
  assert.ok(created instanceof BadPath);
  assert.equal(
    await readFile(nodePath.join(outside, "Elsewhere.md"), "utf-8"),
    "not in the vault"
  );
});

await test("append adds text on a new line of an existing note, and marks the event a write", async () => {
  await write("Inbox.md", "first line");
  const { events, result } = await run(
    call(append, { path: "Inbox", text: "- second" })
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success.path, "Inbox.md");
  assert.equal(result.success.size, 20);
  assert.match(result.success.commit, /^[0-9a-f]{40}$/u);
  assert.equal(await contents("Inbox.md"), "first line\n- second\n");
  await succeeds(call(append, { path: "Inbox.md", text: "- third\n" }));
  assert.equal(await contents("Inbox.md"), "first line\n- second\n- third\n");
  assert.deepEqual(events[0]?.obsidian, {
    commit: result.success.commit,
    created: false,
    effect: "write",
    path: "Inbox.md",
    size: 20,
    write: "obsidian::append",
  });
  assert.equal(JSON.stringify(events).includes("second"), false);
  const missing = await fails(call(append, { path: "Inbx", text: "x" }));
  assert.ok(missing instanceof NoteNotFound);
});

await test("daily::append creates the day's note, then appends to it", async () => {
  const first = await succeeds(
    call(appendDaily, { date: "2026-12-08", text: "- woke up" })
  );
  assert.equal(first.created, true);
  assert.equal(first.path, "Daily/2026-12-08.md");
  assert.equal(first.size, 10);
  const second = await succeeds(
    call(appendDaily, { date: "2026-12-08", text: "- coffee" })
  );
  assert.equal(second.created, false);
  assert.equal(await contents("Daily/2026-12-08.md"), "- woke up\n- coffee\n");
  const custom = await succeeds(
    call(appendDaily, { date: "2026-03-04", text: "x" }),
    { dailyFolder: "Journal/", dailyFormat: "D.M.YY [log]" }
  );
  assert.equal(custom.path, "Journal/4.3.26 log.md");
  const { result } = await run(
    call(appendDaily, { date: "2026-02-30", text: "x" })
  );
  assert.equal(result._tag, "Failure");
});

await test("daily::append without a date writes today's note in the time zone", async () => {
  const zone = "Pacific/Kiritimati";
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: zone }).format(
    new Date()
  );
  const written = await succeeds(call(appendDaily, { text: "x" }), {
    timeZone: zone,
  });
  assert.equal(written.path, `Daily/${day}.md`);
});

await test("create makes the note and its folders, and never replaces one", async () => {
  const { events, result } = await run(
    call(create, { content: "# Idea\n", path: "Ideas/2026/New idea" })
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success.created, true);
  assert.equal(result.success.path, "Ideas/2026/New idea.md");
  assert.equal(result.success.size, 7);
  assert.equal(await contents("Ideas/2026/New idea.md"), "# Idea\n");
  assert.equal(JSON.stringify(events).includes("# Idea"), false);
  const again = await fails(
    call(create, { content: "other", path: "Ideas/2026/New idea.md" })
  );
  assert.ok(again instanceof NoteExists);
  assert.equal(await contents("Ideas/2026/New idea.md"), "# Idea\n");
});

await test("the date pattern keeps bracketed text and other characters as they are", () => {
  assert.equal(formatDate("2026-01-05", "YYYY/MM/DD"), "2026/01/05");
  assert.equal(formatDate("2026-01-05", "[Day] D-M-YYYY"), "Day 5-1-2026");
});

await test("every pattern in the settings' JSON Schema is one the engine's validator accepts", () => {
  // The engine refused `[^A-Za-z[\]…]` as "not a regex": it wants `[` escaped inside a class,
  // as the v flag does.
  const patterns: string[] = [];
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const child of node) {
        walk(child);
      }
    } else if (typeof node === "object" && node !== null) {
      for (const [key, child] of Object.entries(node)) {
        if (key === "pattern" && typeof child === "string") {
          patterns.push(child);
        }
        walk(child);
      }
    }
  };
  walk(Schema.toJsonSchemaDocument(settings.schema));
  assert.ok(patterns.length > 0);
  for (const pattern of patterns) {
    assert.doesNotThrow(() => new RegExp(pattern, "v"), pattern);
  }
});

await test("read finds notes in excluded folders, by path, by name in any case or Unicode form, or as a [[link]]", async () => {
  const archived = await succeeds(call(read, { path: "archive/ignored" }));
  assert.equal(archived.path, "Archive/Ignored.md");
  const linked = await succeeds(
    call(read, { path: "[[Projects/Plan#Goals|the plan]]" })
  );
  assert.equal(linked.path, "Projects/Plan.md");
  const decomposed = "Cafe\u0301.md";
  await write(decomposed, "Notes from the café.");
  const composed = await succeeds(call(read, { path: "Caf\u00E9" }));
  assert.equal(composed.path, decomposed);
  const listed = await succeeds(call(list, { folder: "projects" }));
  assert.equal(listed.total, 2);
});

await test("a symlinked note is neither read nor written through", async () => {
  await symlink(nodePath.join(outside, "Elsewhere.md"), at("Linked.md"));
  const appended = await fails(call(append, { path: "Linked", text: "x" }));
  assert.ok(appended instanceof BadPath);
  const readIt = await fails(call(read, { path: "Linked.md" }));
  assert.ok(readIt instanceof BadPath || readIt instanceof NoteNotFound);
  assert.equal(
    await readFile(nodePath.join(outside, "Elsewhere.md"), "utf-8"),
    "not in the vault"
  );
});

await test("daily::append starts a new line in a daily note that ends without one", async () => {
  await write("Daily/2026-12-09.md", "no newline");
  await succeeds(call(appendDaily, { date: "2026-12-09", text: "- next" }));
  assert.equal(await contents("Daily/2026-12-09.md"), "no newline\n- next\n");
});

await test("the daily format refuses tokens it would get wrong, and a / makes folders", () => {
  const decode = Schema.decodeUnknownSync(settings.schema);
  for (const format of ["DD MMMM YYYY", "MMM D, YYYY", "YYYY-DDDD", "dddd"]) {
    assert.throws(() => decode({ dailyFormat: format }), format);
  }
  const nested = decode({ dailyFormat: "YYYY/MM/YYYY-MM-DD" });
  assert.equal(
    dailyPath("2026-12-08", "Daily", nested.dailyFormat),
    "Daily/2026/12/2026-12-08.md"
  );
});
