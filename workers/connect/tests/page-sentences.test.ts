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
import type { AccountRow, DeclaredRow, SuiteRow } from "../ui/src/suites.ts";
import { pageWords, phraseIds } from "./page-phrases.ts";

const NAME = "Cloudflare DNS";

/** What the server is made of, never said to the person. */
const MACHINERY =
  /\b(?:engines?|readmes?|tokens?|stor(?:e|es|ed|ing)|cop(?:y|ies)|regist(?:er|ered|ration)|web[- ]sessions?|workers?|pkce)\b/iu;

/** "connect" as the page uses the verb; anything else is connect the worker. */
const CONNECT_AS_A_VERB = new RegExp(
  String.raw`\b(?:to|you|and|then) connect\b|\bconnect (?:it|one|them|an account|${NAME})\b`,
  "giu"
);
const CONNECT_THE_WORKER = /\bconnect(?:['’]s)?\b/iu;

/** A secret's name as it is kept: capitals with an underscore at one end. */
const SECRET_NAME = /\b[A-Z][A-Z0-9]*_|_[A-Z][A-Z0-9]+\b/u;

/** Which rule a sentence breaks, or none. */
const brokenRule = (sentence: string): string | undefined => {
  if (MACHINERY.test(sentence)) {
    return "machinery";
  }
  if (CONNECT_THE_WORKER.test(sentence.replaceAll(CONNECT_AS_A_VERB, ""))) {
    return "connect";
  }
  return SECRET_NAME.test(sentence) ? "secret name" : undefined;
};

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
  again: { kind: "page", url: "https://server.example.com/connect#dns" },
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
  connect: { kind: "page", url: "https://server.example.com/connect#dns" },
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
  row({ ...KEY, givenAt: "2026-12-19T12:00:00.000Z", kind: "one_time" }),
  row({ ...KEY, readers: "none" }, [ACCOUNT]),
  row({ ...KEY, readers: "none" }, [{ ...ACCOUNT, who: "" }]),
  row(KEY, [{ ...ACCOUNT, keptElsewhere: true }]),
  row(KEY, [{ ...ACCOUNT, signInAgain: true }]),
];

/** What a declared row says, from each function that words it. */
const declaredSentences = (suite: SuiteRow): readonly string[] => {
  const sheet = pasteWords(suite);
  const replacing = pasteWords(suite, true);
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
