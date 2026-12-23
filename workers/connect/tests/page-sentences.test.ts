// The page's sentences are read by the person, not by whoever runs the server: none names a worker,
// the engine, the README, a token, a store, a copy, a registration, a web session or PKCE, and
// none names a secret by its name unless the person needs that name to act, which is written down
// below with why. Every sentence of ui/src/failure-words.ts and ui/src/declared.ts is walked: the
// page's words for every phrase connect can say (every answer of a key check among them), for the
// failures without one, for every reason a web sign-in cannot start or opens in a new tab, and
// every line, label and sheet title of a declared row.
import assert from "node:assert/strict";

import { test } from "vitest";

import { NotHere, WebNotReady, WebRouteState } from "../src/contracts.ts";
import {
  declaredAccountLine,
  declaredAccountLook,
  declaredLines,
  declaredLook,
  KEPT_ELSEWHERE,
  KEPT_UNKNOWN,
  KEPT_UNREADABLE,
  pasteWords,
  REPLACE_IT,
  withNext,
  withPasteAgain,
} from "../ui/src/declared.ts";
import {
  GENERIC,
  NOT_CONNECTED,
  notHereWords,
  notReadyWords,
  signInEndedWords,
  signInExpired,
  wordsFor,
} from "../ui/src/failure-words.ts";
import { TRY_KEY_AGAIN } from "../ui/src/state.ts";
import type { AccountRow, DeclaredRow, SuiteRow } from "../ui/src/suites.ts";
import { pageWords, phraseIds } from "./page-phrases.ts";
import { pageSourceTexts } from "./page-source-sentences.ts";
import { brokenRule, NAME } from "./sentence-rule.ts";

/** Sentences that name a secret because the person types that name to act, each with why. */
const NAMES_THE_PERSON_TYPES = new Map<string, string>([
  [
    "importer.not-export",
    "The import form asks for the name of a secret made for the import, which starts with IMPORT_.",
  ],
  [
    "importer.parked",
    "The person brings the renewed sign-in in by its name: the export's, with _RENEWED at the end.",
  ],
]);

test.each([
  ["connect does not keep it", "connect"],
  ["connect doesn't keep it", "connect"],
  ["connect is busy", "connect"],
  ["connect was asked", "connect"],
  ["connect would send it", "connect"],
  ["connect needs the key", "connect"],
  ["connect opens a tab", "connect"],
  ["connect writes it", "connect"],
  ["connect deletes it", "connect"],
  ["connect renews it", "connect"],
  ["connect's address", "connect"],
  ["connect’s address", "connect"],
  ["Connect could not read it", "connect"],
  ["Two engines answered", "machinery"],
  ["It is stored here", "machinery"],
  ["Its registration failed", "machinery"],
  ["The web sessions are gone", "machinery"],
  ["The web-session is gone", "machinery"],
  ["The README says how", "machinery"],
  ["The refresh token is spent", "machinery"],
  ["The copies are kept", "machinery"],
  ["A worker runs it", "machinery"],
  ["It checks PKCE", "machinery"],
  ["Name it IMPORT_ACCOUNT", "secret name"],
  ["Under its name with _RENEWED", "secret name"],
  ["Say which site to connect.", undefined],
  ["Nobody can connect it until its app is set up.", undefined],
  ["Cannot connect right now.", undefined],
  ["Connect", undefined],
  ["Connect the saved key", undefined],
  ["Connecting the account again brings it back.", undefined],
  ["Connect writes this key in its place.", "connect"],
  ["Remove it and connect it again.", undefined],
  ["Connect one so you can use it.", undefined],
  [`Connect ${NAME}`, undefined],
  ["Reload the page to see what can be connected.", undefined],
  ["This account is connected to another address.", undefined],
  ["Check it was copied whole.", undefined],
  ["Restore it from its row.", undefined],
  ["Cloudflare DNS refused the key (HTTP 401).", undefined],
])("%s breaks: %s", (sentence, rule) => {
  assert.equal(brokenRule(sentence), rule);
});

const ACCOUNT: AccountRow = {
  account: "example-com",
  again: { input: { service: "dns" }, kind: "sign-in" },
  details: [],
  inputs: [],
  isDefault: true,
  labels: [],
  named: false,
  needsPerson: false,
  on: ["DNS"],
  turnOn: [],
  who: "example.com",
};

const row = (
  declared: DeclaredRow,
  accounts: readonly AccountRow[] = []
): SuiteRow => ({
  accounts,
  canName: false,
  connect: { input: { service: "dns" }, kind: "sign-in" },
  declared,
  id: "dns",
  keyHere: { service: "dns" },
  name: NAME,
  services: [{ id: "dns", name: "DNS" }],
  takes: "key",
});

const KEY: DeclaredRow = {
  keptElsewhere: false,
  kind: "key",
  owner: "running",
  readers: "owner",
};

/** A declared row in each state it says something different in. */
const DECLARED_ROWS: readonly SuiteRow[] = [
  row(KEY, [ACCOUNT]),
  row({ ...KEY, held: true }),
  row({ ...KEY, keptUnreadable: true }),
  row({ ...KEY, owner: "not_running" }, [ACCOUNT]),
  row({ ...KEY, owner: "unknown" }, [ACCOUNT]),
  row({ ...KEY, keptUnknown: true }),
  row({ ...KEY, keptElsewhere: true }),
  row({ ...KEY, kind: "one_time" }),
  row({ ...KEY, keptElsewhere: true, kind: "one_time" }),
  row({ ...KEY, keptUnknown: true, kind: "one_time" }),
  row({ ...KEY, keptElsewhere: true, keptUnlike: true, kind: "one_time" }),
  row({ ...KEY, givenAt: "2026-12-19T12:00:00.000Z", kind: "one_time" }),
  row({ ...KEY, readers: "none" }, [ACCOUNT]),
  row({ ...KEY, readers: "none" }, [{ ...ACCOUNT, who: "" }]),
  row(KEY, [{ ...ACCOUNT, keptElsewhere: true }]),
  row(KEY, [{ ...ACCOUNT, signInAgain: true }]),
];

/** What a declared row says, from each function that words it. */
const declaredSentences = (suite: SuiteRow): readonly string[] => {
  const sheet = pasteWords(suite);
  const replacing = pasteWords(suite, { action: "replace", title: "work" });
  return [
    ...declaredLines(suite),
    declaredLook(suite, suite.accounts)?.label ?? "",
    sheet.button,
    sheet.title,
    replacing.button,
    replacing.title,
    ...suite.accounts.flatMap((account) => [
      declaredAccountLine(suite, account) ?? "",
      declaredAccountLook(suite, account)?.label ?? "",
    ]),
  ].filter((sentence) => sentence !== "");
};

/** What a key check's answer can mean, each answer with and without its status. */
const CHECK_ANSWERS = [
  "keys.answered-200",
  "keys.answered-402",
  "keys.answered-403",
  "keys.answered-404",
  "keys.answered-429",
  "keys.answered-server",
  "keys.answered-other",
  "keys.answered-unknown",
].flatMap((meant) => [
  pageWords("keys.check-answered", { meant: { args: {}, id: meant } }),
  pageWords("keys.check-answered", {
    meant: { args: { status: 500 }, id: meant },
  }),
]);

/** Every sentence the two files say, each with where it comes from. */
const pageSentences = async (): Promise<
  readonly (readonly [string, string])[]
> => {
  const ids = await phraseIds();
  return [
    ["generic", GENERIC],
    ["not connected", NOT_CONNECTED],
    ["sign-in declined", signInEndedWords(NAME, "declined")],
    ["sign-in failed", signInEndedWords(NAME, "failed")],
    ["sign-in expired", signInExpired(NAME)],
    ...ids.map((id): readonly [string, string] => [id, pageWords(id)]),
    ...CHECK_ANSWERS.map((words): readonly [string, string] => [
      "keys.check-answered",
      words,
    ]),
    ...["AccountNotFound", "NameTaken", "UnknownService"].map(
      (_tag): readonly [string, string] => [_tag, wordsFor({ _tag })]
    ),
    ...WebNotReady.literals.map((why): readonly [string, string] => [
      why,
      notReadyWords({ why }, NAME),
    ]),
    ...WebRouteState.literals.map((state): readonly [string, string] => [
      state,
      notReadyWords(
        { route: "home", route_state: state, why: "route_unavailable" },
        NAME
      ),
    ]),
    ...NotHere.literals.flatMap((why): (readonly [string, string])[] => {
      const words = notHereWords(why);
      return words === undefined ? [] : [[why, words]];
    }),
    ["kept elsewhere", KEPT_ELSEWHERE],
    ["kept unreadable", KEPT_UNREADABLE],
    ["kept unknown", KEPT_UNKNOWN],
    ["replace it", REPLACE_IT],
    ["paste again", withPasteAgain("It was refused.")],
    ...DECLARED_ROWS.flatMap(declaredSentences).map(
      (sentence): readonly [string, string] => ["declared row", sentence]
    ),
  ];
};

test("no sentence the page says names a worker or how the server keeps things", async () => {
  const sentences = await pageSentences();
  const broken = sentences.flatMap(([from, sentence]) => {
    const rule = brokenRule(sentence);
    const typed = rule === "secret name" && NAMES_THE_PERSON_TYPES.has(from);
    return rule === undefined || typed
      ? []
      : [`${from} (${rule}): ${sentence}`];
  });
  assert.deepEqual(broken, []);
});

test("every name the person types is said by the sentence it is excepted for", async () => {
  const sentences = new Map(await pageSentences());
  for (const from of NAMES_THE_PERSON_TYPES.keys()) {
    const sentence = sentences.get(from) ?? "";
    assert.equal(brokenRule(sentence), "secret name", from);
  }
});

/**
 * Texts in the page's sources that break the rule because the person needs exactly those words to
 * act, each with why. The phrases' own page words are excepted above by phrase id; their texts
 * are read here too, since failure-words.ts is one of the page's sources.
 */
const SOURCE_TEXTS_THE_PERSON_NEEDS = new Map<string, string>([
  [
    "Copy the planned redirect address",
    "The button copies the planned address, distinct from the active address.",
  ],
  [
    "Copy MCP server address",
    "The button puts the MCP address on the person's clipboard.",
  ],
  [
    "No secret stored (older client): add one with Edit",
    "An older app may have no client secret. Distinguish it from a saved secret that is never shown.",
  ],
  [
    "Copy the redirect address",
    "A button that puts the address on the person's clipboard: copying is what the person does.",
  ],
  [
    "Use an account you signed in to elsewhere without signing in again. It must use the same app set up here. Save the exported sign-in as a secret on this server with a name starting with IMPORT_ and let only Connections read it. Connections renews the sign-in once, keeps it here and deletes the export.",
    "The import form asks for the name of a secret made for the import, which starts with IMPORT_.",
  ],
  [
    "This isn't an export: an export's name starts with IMPORT_. Give the name of a secret made for this import.",
    "importer.not-export's page words, excepted above.",
  ],
  [
    "The renewed sign-in is kept beside the export, under its name with _RENEWED at the end. Bring it in under that name.",
    "importer.parked's page words, excepted above.",
  ],
]);

/** The sentences of a text, compared without case or the space around them. */
const sentencesOf = (text: string) =>
  text
    .split(/(?<=[.!?])\s+/u)
    .map((each) => each.trim().toLowerCase())
    .filter((each) => each !== "");

test("no sentence the page says repeats one before it, a pasted key's refusal with what to do next included", async () => {
  const texts = await pageSentences();
  const said = texts.flatMap(([from, words]) => [
    [from, words] as const,
    // As a pasted key's row and its sheet say a refusal: why, then what to do next, once each.
    [
      `${from} as a pasted key's refusal`,
      withPasteAgain(withNext(words, TRY_KEY_AGAIN)),
    ] as const,
  ]);
  for (const [from, words] of said) {
    const each = sentencesOf(words);
    assert.equal(new Set(each).size, each.length, `${from}: ${words}`);
    assert.ok(
      (words.match(/paste the key again/giu) ?? []).length <= 1,
      `${from}: ${words}`
    );
  }
});

/** A word said twice in a row, such as "in in". */
const DOUBLED = /\b(?<word>\w+) \k<word>\b/iu;

/** A sentence that asks the person to try again, in any of the page's ways of saying it. */
const ASKS_AGAIN = /\bagain\b|\bonce more\b/iu;

test("a pasted key's refusal asks to try again once, whatever connect said", async () => {
  const ids = await phraseIds();
  const twice = ids
    // A phrase said only inside another (a key check's answer) has no words of its own here.
    .filter((id) => id.startsWith("keys.") && pageWords(id) !== GENERIC)
    .flatMap((id) => {
      const words = withPasteAgain(withNext(pageWords(id), TRY_KEY_AGAIN));
      return sentencesOf(words).filter((each) => ASKS_AGAIN.test(each)).length >
        1
        ? [`${id}: ${words}`]
        : [];
    });
  assert.deepEqual(twice, []);
});

test("no text in the page's sources says a word twice in a row", () => {
  const doubled = pageSourceTexts().flatMap(({ at, text }) =>
    // A class list repeats its prefixes; it is code, not words.
    text.includes(" ") && !text.includes("-") && DOUBLED.test(text)
      ? [`${at}: ${text}`]
      : []
  );
  assert.deepEqual(doubled, []);
});

test("no text in the page's sources names a worker or how the server keeps things", () => {
  const broken = pageSourceTexts().flatMap(({ at, text }) => {
    const rule = brokenRule(text);
    return rule === undefined || SOURCE_TEXTS_THE_PERSON_NEEDS.has(text)
      ? []
      : [`${at} (${rule}): ${text}`];
  });
  assert.deepEqual(broken, []);
});

test("every source text excepted is still written in the page and still needs its exception", () => {
  const texts = new Set(pageSourceTexts().map(({ text }) => text));
  for (const text of SOURCE_TEXTS_THE_PERSON_NEEDS.keys()) {
    assert.ok(texts.has(text), `no longer in the page: ${text}`);
    assert.notEqual(brokenRule(text), undefined, `breaks no rule now: ${text}`);
  }
});

test("the source reading finds the page's own sentences", () => {
  const texts = new Set(pageSourceTexts().map(({ text }) => text));
  for (const known of [
    "Outside services iii uses on your behalf",
    "Couldn't read the accounts.",
    `No account connected yet. Connect ${NAME} so iii can use it.`,
    // Says what iii does with the account, not that it acts as it.
    "No account connected yet. Connect one so iii can use it.",
    "Exported sign-in",
    "MCP server address",
  ]) {
    assert.ok(texts.has(known), known);
  }
});

test("an unreachable service explains the failed key check and gives one next step", () => {
  assert.equal(
    pageWords("keys.unreachable"),
    "Cloudflare DNS couldn't be reached to check the key. In a moment, paste the key again."
  );
});
