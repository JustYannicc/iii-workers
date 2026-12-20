// Every phrase connect can say is one the page says in its own words (ui/src/failure-words.ts), or
// is written down below with why it never reaches the page, so no refusal the page shows falls back
// to the generic "cannot repeat here" sentence. The phrases are read from every table in
// src/phrases/, so a phrase added to any of them fails this test until it has page words or a
// reason here. A table is excepted whole only where none of its phrases can reach the page by the
// way it is built; a new phrase in such a table passes, so a table that starts reaching the page
// comes off the list. The page reaches connect through the functions ui/src/state.ts and
// ui/src/steps-state.ts call; a phrase reaches the page only as the `said` of a failure of one of
// them (implement lets a handler fail only with its contract's error union).
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";

import { Schema } from "effect";
import { test } from "vitest";

import {
  NotHere,
  SignInFailed,
  WebNotReady,
  WebRouteState,
} from "../src/contracts.ts";
import {
  GENERIC,
  NOT_CONNECTED,
  notHereWords,
  notReadyWords,
  signInEndedWords,
  signInExpired,
  wordsFor,
} from "../ui/src/failure-words.ts";

/** Whole tables none of whose phrases can reach the page, each with why. */
const TABLES_OFF_THE_PAGE = new Map<string, string>([
  [
    "account-device",
    "Said only by connect::accounts::device, which the registering worker calls.",
  ],
  [
    "amazon",
    "Amazon's own OAuth failures: on connect's sign-in pages, or in renewals for requests and checks.",
  ],
  [
    "amazon-sign-in",
    "Amazon sign-ins run only on connect's own /connect/start pages (amazon-route.ts).",
  ],
  [
    "amazon-sites",
    "Description checks at registration, or a request's store refused (connect::request).",
  ],
  [
    "api",
    "connect::request's own checks and transport; a page path's identity check replaces them.",
  ],
  ["auth-token", "Said only by auth::get_token, which stock workers call."],
  [
    "check",
    "The scheduled check's account reason, shown as text in the list, never a failure.",
  ],
  [
    "connecting",
    "Description checks at registration by workers, or nested in them.",
  ],
  [
    "device-sign-in",
    "Device sign-ins run only on connect's own /connect/start pages (device-route.ts).",
  ],
  [
    "discovered",
    "Lists and targets a request reads (connect::request), or nested in them.",
  ],
  [
    "discovered-answers",
    "What a request's list answer withholds (connect::request).",
  ],
  [
    "identity-center",
    "AWS IAM Identity Center: device sign-in pages, signed requests, renewals, or nested.",
  ],
  ["kept-declared", "Description checks at registration by workers."],
  [
    "kit",
    "Said inside service workers by connect/service (kit.ts); nothing in connect imports it.",
  ],
  [
    "oauth",
    "OAuth client failures: nested in another phrase or logged and replaced on page paths.",
  ],
  [
    "path-template",
    "Nested in api.path-refused, a request's path check, or in the workers' testing kit.",
  ],
  [
    "pin-sign-in",
    "Sign-ins by code run only on connect's own /connect/start pages (pin-route.ts).",
  ],
  [
    "report",
    "connect::accounts::report, which service workers call; then account reason text.",
  ],
  ["request-headers", "Description checks at registration by workers."],
  ["secret-answers", "Registration, or connect::request-secret's door check."],
  [
    "service-owners",
    "Who owns a service, at registration and connect::services::remove by workers.",
  ],
  [
    "sign-in-here",
    "Connect's own callback page, or the reason text beside a code the page reads (why).",
  ],
  [
    "signed",
    "Signed requests (connect::request with sign) and their registration checks.",
  ],
  [
    "steps",
    "Answer, label, event and account-reason text of step sign-ins; their calls fail only with UnknownService.",
  ],
  [
    "suite-replaced",
    "Account reason text written when a worker registers a suite anew.",
  ],
  [
    "testing",
    "Said by connect/testing, the workers' testing kit; nothing in connect imports it.",
  ],
  [
    "token-store",
    "TokenStoreFailed is in no page contract's errors; page paths map it to their own phrases.",
  ],
  [
    "web-accounts",
    "Account reason and last_error text of web accounts, shown as text in the list.",
  ],
]);

/** Phrases of tables that do reach the page, which never do themselves, grouped by why. */
const OFF_THE_PAGE: readonly (readonly [string, readonly string[]])[] = [
  [
    "Renewing a sign-in for a request or the scheduled check: account reason text, no page call renews.",
    [
      "credentials.amazon-device-gone",
      "credentials.issuer-moved",
      "credentials.no-longer-accepted",
      "credentials.no-refresh-token",
      "credentials.no-sign-in",
      "credentials.nothing-to-renew",
      "credentials.sign-in-moved",
    ],
  ],
  [
    "Only an argument nested in another phrase, which the page words itself.",
    [
      "credentials.aws-client-ran-out",
      "credentials.code-not-renewed",
      "credentials.coded",
      "credentials.issuer-moved-detail",
      "credentials.sign-in-moved-detail",
      "importer.app-another",
      "importer.app-none",
      "keys.answered-200",
      "keys.answered-402",
      "keys.answered-403",
      "keys.answered-404",
      "keys.answered-429",
      "keys.answered-other",
      "keys.answered-server",
      "services.is",
      "services.is-not",
      "services.place.header",
      "services.place.query",
      "sign-in.more",
      "sign-in.need",
      "sign-in.needs",
      "sign-in.no-answer",
      "sign-in.no-way-to-ask",
      "sign-in.none",
      "sign-in.one",
      "sites.kind.host",
      "sites.kind.label",
      "web-session-custody.leftover-not-deleted",
      "web-session-custody.removed-meanwhile",
    ],
  ],
  [
    "A credential asked for by connect::request; a key link's trial never meets it.",
    [
      "credentials.key-issuer-moved",
      "credentials.key-moved",
      "credentials.key-refused",
      "credentials.no-client-id",
      "credentials.no-key",
      "credentials.no-user",
      "credentials.not-turned-on",
      "credentials.removed",
      "credentials.site-not-sent-to",
      "credentials.stopped-working",
    ],
  ],
  [
    "Replaced on page paths by a phrase of their own (keys.not-found, importer.not-saved, sign-in.not-saved, functions.inputs-not-moved).",
    [
      "credentials.key-missing",
      "credentials.not-saved",
      "inputs.written-meanwhile",
    ],
  ],
  [
    "Said by connect::accounts::link, which the page never calls (it pastes with link-new-key).",
    ["declared.one-time-link"],
  ],
  [
    "Said only to callers other than the console page, which passes the page's check.",
    ["declared.start-in-console", "sign-in.takes-key"],
  ],
  [
    "connect::request's routing and input checks.",
    [
      "functions.mcp",
      "functions.no-role",
      "functions.no-site",
      "functions.no-targets",
      "functions.target-or-role",
      "functions.web",
      "inputs.api-only",
      "inputs.capture-not-json",
      "inputs.capture-not-text",
      "inputs.json-only",
      "inputs.no-longer-alone",
      "inputs.no-such-input",
      "inputs.not-given",
      "inputs.refused",
    ],
  ],
  [
    "Description checks when a worker registers a service.",
    [
      "inputs.bad-capture",
      "inputs.fill-bad-pointer",
      "inputs.fill-no-place",
      "inputs.fill-not-own-path",
      "inputs.fill-twice",
      "inputs.max-bytes-text",
      "inputs.name-too-long",
      "inputs.named-twice",
      "inputs.no-path",
      "services.authorization-params",
      "services.bad-name",
      "services.bad-suite-name",
      "services.basic-no-name",
      "services.center-host",
      "services.center-identity",
      "services.center-suite",
      "services.client-id-header-may-not",
      "services.client-id-header-oauth",
      "services.declared",
      "services.declared-suite",
      "services.deliver-account",
      "services.deliver-mcp",
      "services.deliver-secret",
      "services.deliver-web",
      "services.discovered-alternation",
      "services.discovered-fixed-domain",
      "services.discovered-groups",
      "services.discovered-path",
      "services.discovered-regex",
      "services.discovered-token",
      "services.discovered-whole",
      "services.errors-at",
      "services.header-cannot-carry",
      "services.headers-may-not-set",
      "services.identity-path",
      "services.identity-path-or-url",
      "services.identity-url",
      "services.key-fields-most",
      "services.key-fields-secret",
      "services.key-fields-twice",
      "services.key-needs-name",
      "services.needs-identity",
      "services.owner-read-suite",
      "services.owner-read-worker",
      "services.owner-reads-listed",
      "services.pin-headers",
      "services.pin-identity",
      "services.pin-link",
      "services.pin-no-site",
      "services.pin-origin",
      "services.pin-origin-public",
      "services.pin-paths",
      "services.pin-poll-id",
      "services.pin-product",
      "services.scope-param",
      "services.secret-answers",
      "services.sign-in-origins",
      "services.site-worker-only",
      "services.store-as-declared",
      "services.suite-differs",
      "services.suite-is-service",
      "services.suite-kind",
      "services.suite-of-others",
      "services.token-refused",
      "services.unsafe-address",
      "services.web-site-suite",
      "sites.example",
      "sites.go-together",
      "sites.issuer",
      "sites.region",
      "sites.region-in-base",
    ],
  ],
  [
    "Said by the workers' testing kit (connect/testing) alone.",
    [
      "inputs.marker-undeclared",
      "inputs.not-that-path",
      "inputs.not-where-it-stands",
    ],
  ],
  [
    "Connect's own sign-in callback and /connect/start pages, never the console page.",
    [
      "sign-in.already-connected",
      "sign-in.declined",
      "sign-in.expired",
      "sign-in.no-identity",
      "sign-in.not-completed",
      "sign-in.other-site",
      "sign-in.renew-no-store",
      "sign-in.renewal-lost",
      "sign-in.withheld",
      "sign-in.wrong-person",
    ],
  ],
  [
    "Never said: only siteSaid makes them, and nothing calls it.",
    ["sites.another-address", "sites.another-site"],
  ],
  [
    "Said to the workers that keep web sessions (connect::web::session).",
    ["web-session-custody.deleted", "web-session-custody.not-a-keeper"],
  ],
  [
    "The reason text beside a code in webCanSignIn's answer; the page reads the code.",
    [
      "web-sign-in.route.browser-takes-no-proxy",
      "web-sign-in.route.down",
      "web-sign-in.route.elsewhere",
      "web-sign-in.route.exit-offline",
      "web-sign-in.route.no-tailscale",
      "web-sign-in.route.not-set-up",
      "web-sign-in.route.starting",
      "web-sign-in.why.browser-unavailable",
      "web-sign-in.why.no-keeper",
      "web-sign-in.why.not-answered",
      "web-sign-in.why.other",
      "web-sign-in.why.route-unavailable",
      "web-sign-in.why.unknown-site",
    ],
  ],
];

const EXCEPTED = new Set(OFF_THE_PAGE.flatMap(([, ids]) => ids));

/** A phrase module as it is: each export a table of phrase ids and their texts. */
const decodeTables = Schema.decodeUnknownSync(
  Schema.Record(Schema.String, Schema.Record(Schema.String, Schema.String))
);

/** Every phrase id of every table in src/phrases/. */
const phraseIds = async (): Promise<readonly string[]> => {
  const folder = new URL("../src/phrases/", import.meta.url);
  const tables = await Promise.all(
    readdirSync(folder)
      .filter((file) => file.endsWith(".ts"))
      .map(async (file): Promise<readonly string[]> => {
        const loaded = decodeTables(await import(new URL(file, folder).href));
        return Object.values(loaded).flatMap((table) => Object.keys(table));
      })
  );
  return tables.flat().toSorted();
};

const tableOf = (id: string) => id.slice(0, id.indexOf("."));

/** What the page says for a failure carrying this phrase, on a row named Cloudflare DNS. */
const pageWords = (id: string) =>
  wordsFor(
    new SignInFailed({ kind: "key", reason: "-", said: { args: {}, id } }),
    "Cloudflare DNS"
  );

test("every phrase that can reach the page has page words of its own, never the generic sentence", async () => {
  const ids = await phraseIds();
  const generic = ids.filter(
    (id) =>
      pageWords(id) === GENERIC &&
      !TABLES_OFF_THE_PAGE.has(tableOf(id)) &&
      !EXCEPTED.has(id)
  );
  assert.deepEqual(generic, []);
});

test("every exception names a phrase or a table there is, and one the page has no words for", async () => {
  const ids = await phraseIds();
  const known = new Set(ids);
  const tables = new Set(ids.map(tableOf));
  for (const id of EXCEPTED) {
    assert.ok(known.has(id), `${id} is no phrase`);
    assert.equal(pageWords(id), GENERIC, `${id} has page words: take it off`);
  }
  for (const table of TABLES_OFF_THE_PAGE.keys()) {
    assert.ok(tables.has(table), `${table} is no table`);
  }
});

/**
 * Words the page's sentences never hold: the reader is the person, not whoever runs the server, so
 * no worker's name and nothing of how the server keeps things. "connect" stays as the verb
 * ("connect it again"); connect the worker is caught where it is the subject or an owner.
 */
const NOT_FOR_THE_PERSON =
  /\b(?:engine|readme|tokens?|stores?|cop(?:y|ies)|registered|web-sessions|workers?)\b|\bconnect's\b|\bconnect (?:asks|asked|can|cannot|could|has|keeps|sends|takes|will)\b/iu;

test("no sentence the page says names a worker or how the server keeps things", async () => {
  const ids = await phraseIds();
  const sentences = [
    GENERIC,
    NOT_CONNECTED,
    signInEndedWords("Cloudflare DNS", "declined"),
    signInEndedWords("Cloudflare DNS", "failed"),
    signInExpired("Cloudflare DNS"),
    ...ids.map(pageWords),
    ...WebNotReady.literals.map((why) =>
      notReadyWords({ why }, "Cloudflare DNS")
    ),
    ...WebRouteState.literals.map((state) =>
      notReadyWords(
        { route: "home", route_state: state, why: "route_unavailable" },
        "Cloudflare DNS"
      )
    ),
    ...NotHere.literals.flatMap((why) => notHereWords(why) ?? []),
  ];
  assert.deepEqual(
    sentences.filter((sentence) => NOT_FOR_THE_PERSON.test(sentence)),
    []
  );
});
