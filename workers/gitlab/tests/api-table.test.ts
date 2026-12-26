// The writes gitlab::api takes, one by one: each fits the line the person reads, shows every field and
// every name, and names GitLab's page about it.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { test } from "vitest";

import { TABLE } from "../src/api-table.ts";
import type { Entry, Kind } from "../src/api-table.ts";
import { matched, writeLine, wrongWrite } from "../src/api-writes.ts";
import type { ApiWrite } from "../src/api-writes.ts";
import { isFields } from "../src/json.ts";
import type { Json } from "../src/json.ts";
import { isShown } from "../src/words.ts";

/** Two values a field takes, by what it says it takes. */
const VALUES = new Map<string, readonly [Json, Json]>([
  ["a day as YYYY-MM-DD", ["2027-01-31", "2027-02-28"]],
  ["a list of names, none with a comma in it", [["Q3"], ["Q4", "Q5"]]],
  ["a name", ["first", "second"]],
  [
    "a branch's plain name (main, not refs/heads/main), a tag or a commit",
    ["main", "v1.2"],
  ],
  [
    "a project's full path such as group/project, never its number",
    ["team/other", "team/third"],
  ],
  ["a text", ["Some words", "Other words"]],
  [
    "a web address without a login in it",
    ["https://example.com/a", "https://example.com/b"],
  ],
  ["a whole number", [4, 5]],
  ["an ISO 8601 time", ["2027-01-31T10:00:00Z", "2027-02-28T10:00:00Z"]],
  ["true or false", [true, false]],
]);
const valuesOf = ({ takes }: Kind): readonly [Json, Json] => {
  const [one = "", other = `${one} only`] = takes
    .replace("one of ", "")
    .split(", ");
  return VALUES.get(takes) ?? [one, other];
};

const PARAMS: ReadonlyMap<string, string> = new Map([
  ["flag", "new-home"],
  ["group", "team"],
  ["label", "bug"],
  ["project", "team%2Fengine"],
  ["slug", "home"],
  ["tag", "v1.2"],
]);
const PLACEHOLDER = /\{(?<name>\w+)\}/gu;

const writeOf = (entry: Entry, params = PARAMS): ApiWrite => {
  // What it needs, or one field to change.
  const fields =
    entry.required.length === 0 && entry.method === "PUT"
      ? Object.keys(entry.fields).slice(0, 1)
      : entry.required;
  const write = {
    method: entry.method,
    now: Object.fromEntries(
      entry.named.map(({ thing }) => [thing, `The ${thing}`])
    ),
    path: `/api/v4${entry.path.replaceAll(PLACEHOLDER, (_, name: string) => params.get(name) ?? "7")}`,
  };
  const body = Object.fromEntries(
    Object.entries(entry.fields)
      .filter(([name]) => fields.includes(name))
      .map(([name, kind]) => [name, valuesOf(kind)[0]])
  );
  return fields.length === 0 ? write : { ...write, body };
};

const withField = (write: ApiWrite, name: string, value: Json): ApiWrite => ({
  ...write,
  body: Object.fromEntries([
    ...(isFields(write.body) ? Object.entries(write.body) : []),
    [name, value],
  ]),
});

/** The line of a write that may run. */
const said = (write: ApiWrite) => {
  assert.equal(wrongWrite(write), undefined, write.path);
  const line = writeLine(write);
  assert.ok(isShown(line), `${line.length}: ${line}`);
  return line;
};

for (const entry of TABLE) {
  test(`${entry.method} ${entry.path} shows every field, every name and all it stands for`, () => {
    const write = writeOf(entry);
    assert.equal(matched(write)?.entry, entry);
    const line = said(write);
    assert.doesNotMatch(line, /[{}]|undefined/u);
    for (const [name, kind] of Object.entries(entry.fields)) {
      const lines = valuesOf(kind)
        .filter((value) => kind.is(value))
        .map((value) => said(withField(write, name, value)));
      assert.equal(new Set(lines).size, lines.length, name);
      const left = entry.defaults[name];
      if (left !== undefined) {
        assert.equal(said(withField(write, name, left)), line, name);
      } else if (!entry.required.includes(name) && entry.method === "POST") {
        assert.ok(!lines.includes(line), name);
      }
    }
    for (const { thing } of entry.named) {
      const now = { ...write.now, [thing]: "Another" };
      assert.notEqual(said({ ...write, now }), line, thing);
      assert.match(
        wrongWrite({ ...write, now: { ...now, [thing]: "" } }) ?? "",
        /^give now\["/u
      );
    }
    for (const name of Object.keys(matched(write)?.params ?? {})) {
      const number = name === "iid" || name.endsWith("_id");
      const another = name === "project" ? "a%2Fb" : "other";
      const params = new Map(PARAMS).set(name, number ? "8" : another);
      assert.notEqual(said(writeOf(entry, params)), line, name);
    }
  });
}

test("every write fits the line with a long project, long names and an account of its own", () => {
  const long = new Map(PARAMS)
    .set(
      "project",
      "a-company-in-europe%2Fplatform-and-tooling%2Fteam-engine%2Fservice%2Fengine-start-worker"
    )
    .set("group", "a-company-in-europe%2Fplatform-and-tooling%2Fteam-engine")
    .set("tag", "v2027.01.31-rc.1")
    .set("slug", "guides%2Fengine-start");
  // Each as it is, and with the field that changes what follows.
  const calls = TABLE.flatMap((entry) => {
    const write = writeOf(entry, long);
    return entry.forced === undefined
      ? [{ entry, write }]
      : [
          { entry, write },
          { entry, write: withField(write, entry.forced.field, true) },
        ];
  });
  const tooLong = calls
    .map(({ entry, write }) => {
      const now = Object.fromEntries(
        entry.named.map(({ long: isText, thing }) => [
          thing,
          isText
            ? "Make the engine start faster than before"
            : "review/PLAT-1234-make-the-engine-start-much-faster",
        ])
      );
      return writeLine({ ...write, account: "company", now });
    })
    .filter((line) => !isShown(line));
  assert.deepEqual(tooLong, []);
});

const LINKS = TABLE.flatMap((entry) =>
  Object.entries(entry.fields)
    .filter(([, { takes }]) => takes.startsWith("a web address"))
    .map(([name]) => ({ entry, name }))
);

test.each(LINKS)(
  "$entry.method $entry.path says what is odd about $name",
  ({ entry, name }) => {
    const withLink = (link: string) =>
      said(withField(writeOf(entry), name, link));
    assert.match(
      withLink("https://ex\u0430mple.com/a"),
      /"https:\/\/ex\u0430mple\.com\/a" \(CYRILLIC \u0430\)/u
    );
    assert.match(
      // check-public: allow-next-line example.com with an umlaut, nobody's host
      withLink("https://xn--exmple-cua.com/a"),
      / \(READS AS "ex\u00E4mple\.com", with \u00E4\)/u
    );
    // Short of room it is said in fewer words, so none is refused that a plain host would not be.
    const shownAt = (host: string) =>
      Array.from({ length: 60 }, (_, at) => {
        const link = `https://${host}/${"a".repeat(at * 4)}`;
        return isShown(writeLine(withField(writeOf(entry), name, link)));
      });
    const plain = shownAt("example.com");
    assert.ok(plain.includes(true) && plain.includes(false));
    assert.deepEqual(shownAt("ex\u00E4mple.com"), plain);
    // check-public: allow-next-line example.com with an umlaut, nobody's host
    assert.deepEqual(shownAt("xn--exmple-cua.com"), plain);
  }
);

test("the link a badge has now is said with what is odd about it", () => {
  const entries = TABLE.filter(({ says }) => says.includes("{now:badge}"));
  assert.equal(entries.length, 4);
  for (const entry of entries) {
    const call = writeOf(entry);
    assert.match(
      said({
        ...call,
        now: { ...call.now, badge: "https://ex\u0430mple.com/a" },
      }),
      /the badge to "https:\/\/ex\u0430mple\.com\/a" \(CYRILLIC \u0430\)/u
    );
  }
});

test("the table has fields that hold a link", () => {
  assert.ok(LINKS.length >= 6, `${LINKS.length}`);
});

test("the table names one entry for a path, and a field it does not have is refused by name", () => {
  const places = TABLE.map(({ method, path }) => `${method} ${path}`);
  assert.equal(new Set(places).size, places.length);
  for (const entry of TABLE) {
    const write = writeOf(entry);
    assert.match(
      wrongWrite(withField(write, "sudo", "root")) ?? "",
      /^it takes no field sudo here/u
    );
  }
});

/** The table as the README has it: a row per page of GitLab's, a project's and a group's as one. */
const expectedRows = () => {
  const pages = new Map<string, Map<string, string>>();
  for (const { fields, method, page, path, required } of TABLE) {
    const name = page
      .replace(/^group_(?=badges)/u, "project_")
      .replace(/^group_/u, "");
    const takes = Object.keys(fields)
      .map((field) => (required.includes(field) ? `**${field}**` : field))
      .join(", ");
    const below = path.replace(/^\/(?:projects|groups)\/\{\w+\}/u, "");
    const writes = pages.get(name) ?? new Map<string, string>();
    writes.set(
      `${method} ${below}`,
      `\`${method} ${below}\`${takes === "" ? "" : ` (${takes})`}`
    );
    pages.set(name, writes);
  }
  const groups = new Set(
    TABLE.filter(({ path }) => path.startsWith("/groups")).map(({ page }) =>
      page.replace("group_", "")
    )
  );
  return [...pages].map(([page, writes]) => [
    `[${page.replace(/\/$/u, "").replaceAll(/[_/]/gu, " ")}](https://docs.gitlab.com/api/${page})`,
    groups.has(page.replace("project_", "")) ? "projects, groups" : "projects",
    [...writes.values()].join("<br>"),
  ]);
};

const HEADER = "| GitLab's page | Under | Writes and the fields each takes |";
/** The cells of a row as Markdown reads them: what stands between two bars that are not escaped. */
const cellsOf = (row: string) =>
  row
    .split(/(?<!\\)\|/u)
    .slice(1, -1)
    .map((cell) => cell.trim());

test("the README's table is the table: every write with its fields, three cells to a row", () => {
  const lines = readFileSync(
    new URL("../README.md", import.meta.url),
    "utf-8"
  ).split("\n");
  const from = lines.indexOf(HEADER);
  assert.notEqual(from, -1);
  const rows = lines.slice(from + 1, lines.indexOf("", from));
  assert.deepEqual(rows.map(cellsOf), [
    ["---", "---", "---"],
    ...expectedRows(),
  ]);
});
