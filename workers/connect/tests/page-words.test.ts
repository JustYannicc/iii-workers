// Every phrase connect can say is one the page says in its own words (ui/src/failure-words.ts), or
// is written down below with why it never reaches the page, so no refusal the page shows falls back
// to the generic "the reason can't be shown here" sentence. The phrases are read from every table in
// src/phrases/, so a phrase added to any of them fails this test until it has page words or a
// reason here. A table is excepted whole only where none of its phrases can reach the page by the
// way it is built; a new phrase in such a table passes, so a table that starts reaching the page
// comes off the list. The page reaches connect through the functions ui/src/state.ts and
// ui/src/steps-state.ts call; a phrase reaches the page only as the `said` of a failure of one of
// them (implement lets a handler fail only with its contract's error union).
import assert from "node:assert/strict";

import { test } from "vitest";

import { connectionsListPhrases } from "../src/phrases/connections-list.ts";
import { GENERIC, wordsFor } from "../ui/src/failure-words.ts";
import { pageWords, phraseIds, tableOf } from "./page-phrases.ts";
import { brokenRule } from "./sentence-rule.ts";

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
    "amazon-sites",
    "Description checks at registration, or a request's store refused (connect::request).",
  ],
  [
    "api",
    "connect::request's own checks and transport; a page path's identity check replaces them.",
  ],
  ["auth-token", "Said only by auth::get_token, which stock workers call."],
  [
    "connecting",
    "Description checks at registration by workers, or nested in them.",
  ],
  [
    "connections-list",
    "Availability text in a successful list answer. The page displays it directly, outside failure-words.",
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
    "git-relay",
    "Said to a service's worker that opens a relay (connect::git-relay::open); the page never does.",
  ],
  [
    "identity-center",
    "AWS IAM Identity Center: device sign-in pages, signed requests, renewals, or nested.",
  ],
  ["kept-declared", "Description checks at registration by workers."],
  [
    "media",
    "api.media_origins checks at registration by workers, and connect::request's media origin checks.",
  ],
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
    "report",
    "connect::accounts::report, which service workers call; then account reason text.",
  ],
  ["request-headers", "Description checks at registration by workers."],
  ["secret-answers", "Registration, or connect::request-secret's door check."],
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
    "tools",
    "connect::call-tool and its kit, which service workers call, and registration by workers.",
  ],
  [
    "web-accounts",
    "Account reason and last_error text of web accounts, shown as text in the list.",
  ],
  [
    "vault-keys",
    "Said only by connect::vault-keys::find, use and copy-for, which agents call and the page never does.",
  ],
]);

/** Phrases of tables that do reach the page, which never do themselves, grouped by why. */
const OFF_THE_PAGE: readonly (readonly [string, readonly string[]])[] = [
  [
    "McpServerRefused: the page says each code in words of its own and never shows the phrase.",
    [
      "mcp-servers.address_invalid",
      "mcp-servers.already_there",
      "mcp-servers.cant_check",
      "mcp-servers.changed",
      "mcp-servers.guard_missing",
      "mcp-servers.guard_refused",
      "mcp-servers.incomplete",
      "mcp-servers.key_in_address",
      "mcp-servers.known_service",
      "mcp-servers.name_taken",
      "mcp-servers.not_added",
      "mcp-servers.not_https",
      "mcp-servers.not_yet",
      "mcp-servers.private_address",
    ],
  ],
  [
    "The scheduled check's account reason, shown as text in the list.",
    [
      "check.answered",
      "check.identity-moved",
      "check.first-no",
      "check.key",
      "check.launch-downloading",
      "check.launch-failed",
      "check.launch-refused",
      "check.no-longer-allowed",
      "check.not-launched",
      "check.refused",
      "check.mcp-refused",
      "check.mcp-unpaid",
      "check.server-key-refused",
      "check.server-refused",
      "check.server-refuses",
      "check.server-unpaid",
      "check.sign-in",
      "check.unexpected",
      "check.unpaid",
    ],
  ],
  [
    "Only a worker registering a service sees these ownership checks.",
    [
      "service-owners.this",
      "service-owners.named",
      "service-owners.no-worker-name",
      "service-owners.belongs",
      "service-owners.accounts-no-owner",
      "service-owners.no-owner",
    ],
  ],
  [
    "Renewing a sign-in for a request or the scheduled check: account reason text, no page call renews.",
    [
      "credentials.amazon-device-gone",
      "credentials.app-secret-gone",
      "credentials.client-gone",
      "credentials.invalid-id-token",
      "credentials.issuer-moved",
      "credentials.no-longer-accepted",
      "credentials.renewal-fails",
      "credentials.renewal-refused",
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
      "credentials.client-gone-detail",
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
      "sign-in.invalid-id-token",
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
      "web-session-custody.name-taken",
      "web-session-custody.removed-meanwhile",
      "web-session-custody.unreadable",
    ],
  ],
  [
    "A credential asked for by connect::request; a key link's trial never meets it.",
    [
      "credentials.key-issuer-moved",
      "credentials.key-moved",
      "credentials.key-refused",
      "credentials.key-refused-first-use",
      "credentials.key-renewal-lost",
      "credentials.key-renewal-unknown",
      "credentials.no-client-id",
      "credentials.no-key",
      "credentials.no-user",
      "credentials.not-turned-on",
      "credentials.removed",
      "credentials.stopped-working",
    ],
  ],
  [
    "Replaced on page paths by a phrase of their own (keys.not-found, importer.not-saved, sign-in.not-saved).",
    ["credentials.key-missing", "credentials.not-saved"],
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
      "inputs.for-nobody",
      "inputs.for-whom-unsaid",
      "inputs.given-for-another",
      "inputs.json-only",
      "inputs.no-longer-alone",
      "inputs.no-such-input",
      "inputs.not-as-read",
      "inputs.not-theirs",
      "inputs.not-given",
      "inputs.not-given-for",
      "inputs.refused",
      "inputs.store-silent",
      "inputs.taken-for-one",
    ],
  ],
  [
    "Description checks when a worker registers a service.",
    [
      "file-answers.kept-back",
      "file-answers.paths",
      "inputs.bad-capture",
      "inputs.fill-bad-pointer",
      "inputs.fill-no-place",
      "inputs.fill-not-own-path",
      "inputs.fill-twice",
      "inputs.fill-whom",
      "inputs.fill-whom-nowhere",
      "inputs.for-whom-once",
      "inputs.max-bytes-text",
      "inputs.name-too-long",
      "inputs.named-twice",
      "inputs.no-path",
      "services.api-check",
      "services.api-switch",
      "services.authorization-params",
      "services.bad-name",
      "services.bad-suite-name",
      "services.words",
      "services.removal-costs",
      "services.basic-no-name",
      "services.user-secret-basic",
      "services.browser-key-basic",
      "services.center-host",
      "services.center-identity",
      "services.center-suite",
      "services.client-id-header-may-not",
      "services.client-id-header-oauth",
      "services.declared",
      "services.declared-suite",
      "services.deliver-account",
      "services.deliver-mcp",
      "services.github-cli-declared",
      "services.mcp-client-declared",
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
      "services.refused-fields",
      "services.withings-description",
      "services.id-token-description",
      "services.id-token-openid",
      "services.identity-path",
      "services.identity-path-or-url",
      "services.identity-url",
      "services.key-fields-most",
      "services.key-fields-secret",
      "services.agent-tools-worker",
      "services.key-fields-twice",
      "services.key-needs-name",
      "services.needs-identity",
      "services.own",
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
      "services.renewal-refused",
      "services.token-refused",
      "services.key-ends",
      "services.unsafe-address",
      "services.vendor-sites",
      "services.web-site-suite",
      "sites.example",
      "sites.go-together",
      "sites.issuer",
      "sites.token-issuers",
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
      "sign-in.app-lacks-rights",
      "sign-in.declined",
      "sign-in.expired",
      "sign-in.no-identity",
      "sign-in.not-completed",
      "sign-in.not-for-account",
      "sign-in.other-site",
      "sign-in.overtaken",
      "sign-in.redirect-mismatch",
      "sign-in.removed-meanwhile",
      "sign-in.renewal-lost",
      "sign-in.replaced",
      "sign-in.unconfirmed",
      "sign-in.withheld",
      "sign-in.would-turn-off",
      "sign-in.wrong-person",
    ],
  ],
  [
    "Never said: only siteSaid makes them, and nothing calls it.",
    ["sites.another-address", "sites.another-site"],
  ],
  [
    "Comes as its text among what a removal ends (connect::accounts::removal-costs), and is shown as it is.",
    ["declared.passes-on"],
  ],
  [
    "Said to a caller of connect::request for a service used only through the copy the person allowed; the page never sends a request.",
    ["declared.copy-only"],
  ],
  [
    "Said to a worker that asks for an input ahead (connect::inputs::ask).",
    ["input-functions.not-asked", "inputs.whom-id", "inputs.whom-name"],
  ],
  [
    "Said to a worker that sends a request or asks for a token; the page does neither.",
    ["owner-only.caller-unknown"],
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
      "web-sign-in.route.unknown",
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

test("a service that cannot be connected yet is said in the page's words when a code sign-in is refused", () => {
  assert.match(pageWords("connecting.not-yet"), /can't start yet/u);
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

const removal = (count: number | string) => ({
  _tag: "ServiceRejected",
  said: { id: "oauth-clients.remove-bound", args: { count } },
});

test("a client refusal shows the count and ignores text supplied as a count", () => {
  assert.match(wordsFor(removal(2)), /2 accounts use this client/u);
  assert.doesNotMatch(wordsFor(removal("untrusted")), /untrusted/u);
});

test("a blocked address calls for a change to the server settings", () => {
  assert.match(
    pageWords("credentials.site-not-sent-to"),
    /server's address settings.*Cloudflare DNS.*Signing in again won't help/u
  );
});

test("all connection status messages meet the page's sentence rules as written", () => {
  for (const text of Object.values(connectionsListPhrases)) {
    assert.equal(brokenRule(text), undefined, text);
  }
});
