// The rules check:public applies. Samples are assembled at run time, so this file holds none.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { test } from "vitest";

import { denyRule } from "./public-deny.ts";
import {
  allowedByMarker,
  attribution,
  flaggedLines,
  INLINE_ALLOW,
  problems,
} from "./public-patterns.ts";
import type { Exception } from "./public-rule.ts";

const j = (...parts: string[]) => parts.join("");

const privateLines = [
  j("III_URL=ws", "://engine.", "homebox", ":49134"),
  j("see ws", "://", "buildbox", ":8080/x"),
  j("ssh", " ", "workbox"),
  j("scp ", "file deploy@", "workbox:/tmp"),
  j("curl https%3A%2F%2F", "buildbox", "%3A8080"),
  j("10.", "1.2.3"),
  j("172.", "20.1.2"),
  j("169.", "254.1.2"),
  j("192.", "168.0.10"),
  j("100.", "100.1.2"),
  j("fd12:", "3456::1"),
  j("printer", ".local"),
  j("nas", ".lan"),
  j("db", ".internal"),
  j("x.", "ts.net"),
  j("/ro", "ot/notes"),
  j("/private/var/", "folders/ab/x"),
  j("C:\\", "Users\\x"),
  j("/home/", "Alice/x"),
  j("/Users/", "bob/x"),
  j("~/", ".ssh/id_ed25519"),
  j("~/", "Desktop/x"),
  j("ghp_", "a".repeat(36)),
  j("sk-", "ant-", "b".repeat(20)),
  j("xoxb-", "1234-abcdefghij"),
  j("AKIA", "ABCDEFGHIJKLMNOP"),
  j("open; thr", "ead: Move GitHub to iii."),
  j("| Looked ", "after by |"),
  j("alice", "@", "corp", ".co"),
  j("-----BEGIN OPENSSH ", "PRIVATE KEY-----"),
  // No scheme: a bare machine and port, an address and port.
  j("III_URL=", "workbox", ":49134"),
  j("connect ", "203.0.113", ".7:8080"),
  // Keys and passwords in their other shapes.
  j("sk-", "proj-", "c".repeat(24)),
  j("Authorization: ", "Bearer ", "d".repeat(32)),
  j("eyJ", "hbGciOiJIUzI1", ".eyJ", "zdWIiOiIxMjM0", ".", "e".repeat(20)),
  j("db?user=app&", "password=", "hunter22"),
];

const publicLines = [
  "    thread: Schema.String,",
  "https://iii.dev/docs/llms.txt",
  "ws://localhost:49134",
  j("ws://127.0.0.1", ":49134"),
  "ws://<host>:49134",
  "3/4 and/or 12/04/2026",
  '"packageManager": "pnpm@12.26.0"',
  "use ssh and scp with keys",
  "~/.local/bin/tool",
  "fetch https://api.example.com/v1/users",
  // Public services on public suffixes beyond .com.
  'base_url: "https://api.nasa.gov" and https://www.ox.ac.uk and https://w3.mit.edu',
  j("jane", "@", "example.com"),
  // Import aliases, git remotes, country-code domains, version numbers, placeholders.
  'import { x } from "~/lib/x";',
  j("git clone git", "@", "github.com:iii-hq/workers.git"),
  "see https://example.co.uk/x and https://iii.de and https://docs.rs/effect",
  j("version ", "10.5", ".3.2", " and v", "10.1", ".2.3 and 10.1", ".2.3.4"),
  j("password=$", "{PASSWORD} and timeout:30000 and localhost:49134"),
];

test("lines that point at a machine, network, person or credential are flagged", () => {
  for (const line of privateLines) {
    assert.ok(problems(line).length > 0, line);
  }
});

test("ordinary lines pass", () => {
  for (const line of publicLines) {
    assert.deepEqual(problems(line), [], line);
  }
});

test("the local deny list adds literals and regexes", () => {
  const extra = [denyRule("myhost"), denyRule("/secret-\\d+/u")];
  assert.ok(problems("connect to MyHost now", extra).length > 0);
  assert.ok(problems("secret-42", extra).length > 0);
  assert.deepEqual(problems("nothing here", extra), []);
});

test("an allow marker covers exactly one line: its own, or with allow-next-line the next", () => {
  const flagged = j("ssh", " ", "workbox");
  const own = [`${flagged} // check-public: allow test data`, flagged];
  assert.equal(allowedByMarker(own, 0), true);
  assert.equal(allowedByMarker(own, 1), false);
  const next = ["// check-public: allow-next-line test data", flagged, flagged];
  assert.equal(allowedByMarker(next, 1), true);
  assert.equal(allowedByMarker(next, 2), false);
});

test("an inline allow needs a reason", () => {
  assert.ok(
    INLINE_ALLOW.test("x // check-public: allow an SSRF guard's range")
  );
  assert.ok(!INLINE_ALLOW.test("x // check-public: allow"));
});

test("links to agent threads and notes on how the work was organised are flagged", () => {
  for (const line of [
    // check-public: allow-next-line a fixture of what the rule refuses
    "See [the UI thread](t3-thread://v2/abc/mcp:def).",
    j("A review ", "found two gaps; both fixed in round ", "2."),
    j("The coord", "inator merges it; the next ", "PR adds the rest."),
  ]) {
    assert.ok(problems(line).length > 0, line);
  }
  for (const line of [
    "The clock fires on the next process's first sweep.",
    "Math.round(4.2) rounds; a round trip costs 20 ms.",
  ]) {
    assert.deepEqual(problems(line), [], line);
  }
});

// Each is a line from a description or a commit message that told how the work went.
const processLines = [
  j("Two review ", "rounds ran: three reviewers."),
  j("Checked by a fresh ", "Opus defect review."),
  j("Five rounds of ", "independent review."),
  j("Fix what the review ", "of the store found."),
  j("From ", "review:"),
  j("Waits on ", "#131."),
  j("Stacked ", "on this one."),
  j("Turned on in a follow", "-up pull request."),
  j("## Connection ", "day"),
  j("The worker ", "ran from a lap", "top against a real engine."),
  j("Tested on ", "a Mac with demo devices."),
  j("Proven from ", "a dev machine."),
  j("The UI is be", "ing built."),
  j("Collections: not built ", "yet."),
  j("Checked ", "8 December 2026 against the docs."),
  j("iii's docs (", "December 2026) say so."),
  j("Fix what the review of the reader behind web ", "found."),
  j("From the second ", "review:"),
  j("The question was put to them by the web-sessions ", "thread."),
  j("Back", "log A3 is done."),
  j("The README opening (", "A8)."),
  j("The kit will expose them in a follow", "-up."),
  j("The follow", "-up here waits on it."),
];

test("in a description or a commit message, review talk, plans, models, places and dates are flagged", () => {
  for (const line of processLines) {
    assert.ok(problems(line, [], { text: true }).length > 0, line);
  }
});

test("in files, a worker's own words pass: NotOffered routes, model ids, a service's reviews", () => {
  for (const line of [
    j("// The failure of a function whose route is not built ", "yet."),
    j('model: "claude-', 'haiku-5-5",'),
    "const reviews = (found.reviews ?? []).map((review) => review.text);",
    "reviewers: found.reviewerResponses?.length ?? 0,",
    "Two rounds of a chat: the tool call and its result.",
    "From a laptop to an engine on another machine: 7.3 ms added.",
    "node --test workers/home/tests/*.test.ts",
    j(".claude/settings", ".local.json is a person's own."),
    "A passkey check would close that; it is not built.",
  ]) {
    assert.deepEqual(problems(line), [], line);
  }
});

test("the attribution lines are allowed, and nothing else on their pattern", () => {
  assert.ok(
    attribution(
      j("Co-Authored-By: Claude ", "Opus 5.5 <noreply", "@anthropic.com>")
    )
  );
  assert.ok(
    attribution(
      j("🤖 Generated with [Claude Code](https://claude.com/claude", "-code)")
    )
  );
  assert.ok(
    !attribution(j("Co-Authored-By: Someone <some", "one@", "corp.co>"))
  );
  assert.ok(!attribution(j("Reviewed by Claude ", "Opus 5.5")));
});

test("in a description or a commit message, a chat product's own threads and follow-up questions pass", () => {
  for (const line of [
    "Follow-up questions are asked in the same thread of the conversation.",
    "It drafts the follow-up email and sends it.",
    "A reply goes to the email thread it answers.",
    "Stores objects in S3 (S3) and draws headings (H1).",
  ]) {
    assert.deepEqual(problems(line, [], { text: true }), [], line);
  }
});

test("a failure names the words that matched", () => {
  const [why] = problems(j("Waits on ", "#131."), [], { text: true });
  assert.ok((why ?? "").includes(j('"Waits on ', '#1"')), why);
});

test("a marker allows a line of a file, never a line of a description or a commit message", () => {
  const lines = [
    "// check-public: allow-next-line a sample",
    j("Two review ", "rounds ran."),
  ];
  assert.deepEqual(flaggedLines({ lines, name: "notes.ts", text: false }), []);
  assert.equal(
    flaggedLines({ lines, name: "description", text: true }).length,
    1
  );
});

test("a file's exceptions pass only as a rule's whole finding, and every rule reads on", () => {
  // Built, so this file holds no address or name for the check to find.
  const own = ["amara", "acme.com"].join("@");
  const longer = ["s", own].join("");
  const longerDomain = [own, "au"].join(".");
  const other = ["ops", "acme.com"].join("@");
  const internalName = ["api", "internal"].join(".");
  const prodName = ["prod-api", "internal"].join(".");
  const host = `http://${["192", "168", "1", "20"].join(".")}:8080`;
  const lines = [
    `owner: "${own}",`,
    `owner: "${own}", backup: "${other}",`,
    `url: "${host}",`,
    "name: plover-box",
    `owner: "${longer}",`,
    `owner: "${longerDomain}",`,
    `this.${internalName};`,
    `host: "${prodName}"`,
    `this.${internalName}; host: "${prodName}"`,
    `owner: "${own}" ${own}`,
  ];
  const name =
    "packages/console-blocks/src/generated/dashboardblocks/forms.tsx";
  const extra = [denyRule("plover-box")];
  const flaggedAt = (exceptions: readonly Exception[]) =>
    flaggedLines({ exceptions, lines, name, text: false }, extra).map(
      (flag) => flag.split(":")[1]
    );
  assert.deepEqual(flaggedAt([]), [
    "1",
    "2",
    "3",
    "4",
    "5",
    "6",
    "7",
    "8",
    "9",
    "10",
  ]);
  // Its own address and name pass; another address beside them, a longer address or name that
  // holds them, a private address and the private list's word are still caught.
  assert.deepEqual(
    flaggedAt([
      { why: "email address", word: own },
      { why: "local network name", word: internalName },
    ]),
    ["2", "3", "4", "5", "6", "8", "9"]
  );
  // An exception is bound to its rule: the same word listed for another rule passes nothing.
  assert.deepEqual(
    flaggedAt([{ why: "local network name", word: own }]).includes("1"),
    true
  );
  // A description or a commit message takes no exceptions.
  assert.equal(
    flaggedLines(
      {
        exceptions: [{ why: "email address", word: own }],
        lines: [own],
        name: "description",
        text: true,
      },
      []
    ).length,
    1
  );
});

const exempted = [denyRule("/\\bplover\\b/i !workers/birds/** !docs/birds.md")];
const ploverLine = ["The Plover is here."];

test("a deny rule without exemptions applies everywhere, as before", () => {
  const rule = [denyRule("plover"), denyRule("/\\bplover\\b/i")];
  for (const name of ["workers/birds/a.ts", "README.md"]) {
    assert.equal(
      flaggedLines({ lines: ploverLine, name, text: false }, rule).length,
      1,
      name
    );
  }
  // A line without " !" reads as it always did, even with a "!" in it.
  assert.ok(problems("say !plover", [denyRule("!plover")]).length > 0);
  assert.ok(problems("/x/i rest", [denyRule("/x/i rest")]).length > 0);
});

test("a deny rule skips the files its exemptions name, in files only", () => {
  for (const name of ["workers/birds/src/a.ts", "docs/birds.md"]) {
    assert.deepEqual(
      flaggedLines({ lines: ploverLine, name, text: false }, exempted),
      [],
      name
    );
  }
  for (const name of [
    "workers/birdsong/a.ts",
    "docs/birds.md.bak",
    "README.md",
  ]) {
    assert.equal(
      flaggedLines({ lines: ploverLine, name, text: false }, exempted).length,
      1,
      name
    );
  }
  // A literal ends at the first " !", too.
  const literal = [denyRule("the plover !workers/birds/**")];
  const lines = ["THE PLOVER"];
  assert.equal(
    flaggedLines({ lines, name: "README.md", text: false }, literal).length,
    1
  );
  assert.deepEqual(
    flaggedLines({ lines, name: "workers/birds/a.ts", text: false }, literal),
    []
  );
});

test("a title, a description or a commit message ignores exemptions", () => {
  assert.equal(
    flaggedLines(
      { lines: ploverLine, name: "workers/birds/a.ts", text: true },
      exempted
    ).length,
    1
  );
});

test("a malformed exemption is an error, never a wider allow", () => {
  for (const entry of [
    "plover !",
    "plover !workers/birds/** extra",
    "plover !/abs/**",
    "plover !C:/abs/**",
    "plover !../up/**",
    "plover !workers/../**",
    "plover !./workers/**",
    "plover !workers//birds",
    "plover !**",
    "plover !*",
    "plover !**/?*",
    "plover !{**,x}",
    "plover !*.md",
    "plover !a/{..,y}/*",
    "plover !a/{..,y}/README.md",
    "plover !docs/{x/..,y}/**",
    "plover !docs/a..b/**",
    "plover !docs/@(a|b)/**",
    "plover !docs/[ab]/**",
    "plover !docs/?.md",
    "plover !docs/!(a)/**",
    "/plover/i !",
    "/plover/i !**/ !workers/x",
  ]) {
    assert.throws(() => denyRule(entry), entry);
  }
});

const checkPublic = (
  rules: string,
  args: readonly string[],
  { cwd, input }: { readonly cwd?: string; readonly input?: string } = {}
) => {
  const deny = path.join(mkdtempSync(path.join(tmpdir(), "deny-")), "deny");
  writeFileSync(deny, `${rules}\n`);
  return spawnSync(
    process.execPath,
    [path.join(import.meta.dirname, "check-public.ts"), ...args],
    {
      cwd,
      encoding: "utf-8",
      env: { ...process.env, CHECK_PUBLIC_DENY: deny },
      input,
    }
  );
};

const checkText = (rule: string, input: string) =>
  checkPublic(rule, ["--text", "-"], { input });

test("the check stops on a malformed exemption, and --text applies an exempted rule", () => {
  const malformed = checkText("plover !**", "nothing");
  assert.equal(malformed.status, 2, malformed.stderr);
  assert.match(malformed.stderr, /CHECK_PUBLIC_DENY:1: .*plain folder/u);
  assert.equal(checkText("plover !workers/birds/**", "A plover.").status, 1);
  assert.equal(checkText("plover !workers/birds/**", "A gull.").status, 0);
});

test("in files, exemptions name paths from the checkout root, and letters beyond ASCII match", () => {
  const root = mkdtempSync(path.join(tmpdir(), "check-public-"));
  execFileSync("git", ["init", "-q"], { cwd: root });
  const birds = path.join(root, "workers/birds");
  mkdirSync(birds, { recursive: true });
  writeFileSync(path.join(birds, "a.md"), "The Plöver.\n");
  writeFileSync(path.join(birds, "b.md"), "The Plöver.\n");
  const rules = "/\\bpl[oö]ver\\b/i !workers/birds/a.md";
  assert.equal(
    checkPublic(rules, ["workers/birds/a.md"], { cwd: root }).status,
    0
  );
  // From a folder of the checkout, a.md is still workers/birds/a.md, and b.md is not exempt.
  assert.equal(checkPublic(rules, ["a.md"], { cwd: birds }).status, 0);
  const caught = checkPublic(rules, ["b.md"], { cwd: birds });
  assert.equal(caught.status, 1);
  assert.match(caught.stderr, /workers\/birds\/b\.md:1: .*"Plöver"/u);
});
