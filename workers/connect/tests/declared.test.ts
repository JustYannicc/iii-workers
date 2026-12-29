// Services whoever runs the engine declares in CONNECT_DESCRIPTIONS_FILE: each entry is judged,
// registered through connect::services::register's own handler as its owner, owned by that worker
// for good, drawn on the page whether its owner runs or not, and its credential copied where the
// declaration says, with connect and exactly the declared readers, written only over what connect
// wrote and taken back when the entry, its readers or the account go.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { Effect, Exit, Option } from "effect";
import { CurrentInvocation, implement, serve } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { onTestFinished, test } from "vitest";

import {
  accountsOf,
  saveAccount,
  services,
  signsInAt,
} from "../src/accounts.ts";
import { workersList } from "../src/callees.ts";
import { declaredStatus } from "../src/contracts.ts";
import type { OAuthService, Service } from "../src/contracts.ts";
import { syncDeclared } from "../src/declared-copies.ts";
import { copies } from "../src/declared-copy-records.ts";
import { Declared, judge, loadDeclarations } from "../src/declared-entries.ts";
import type { Declarations } from "../src/declared-entries.ts";
import { BegunOnPage } from "../src/declared-gate.ts";
import { ownerState } from "../src/declared-rows.ts";
import {
  declaredStatusLive,
  registerDeclared,
  replaceConsentLive,
} from "../src/declared.ts";
import { deliveryStates } from "../src/deliver.ts";
import {
  checkAccountLive,
  listAccountsLive,
  removeAccountLive,
  requestLive,
  setDefaultAccountLive,
  signInLive,
} from "../src/functions.ts";
import { bindings } from "../src/key-bindings-store.ts";
import { linkNewKeyLive } from "../src/keys.ts";
import { leaveOutServicesLive } from "../src/leave-out.ts";
import { operatorClients } from "../src/oauth-clients.ts";
import { startPageLive } from "../src/routes.ts";
import { listServicesLive, registerServiceLive } from "../src/services.ts";
import { signInTabLive } from "../src/sign-in-tab.ts";
import { SignIns } from "../src/sign-in.ts";
import { tokenName } from "../src/token-store.ts";
import {
  declaredAccountLine,
  declaredLines,
  declaredStanding,
  KEPT_UNKNOWN,
} from "../ui/src/declared.ts";
import { statusFrom } from "../ui/src/one-flow/account-status.ts";
import { accountsFrom, serviceFrom } from "../ui/src/one-flow/from-rows.ts";
import { catalogue } from "../ui/src/service-list.ts";
import { suitesOf } from "../ui/src/suites.ts";
import type { SuiteRow } from "../ui/src/suites.ts";
import { expectEnded, expectWaiting } from "./attempt-checks.ts";
import { asAccount, connect, makeWorld, open, POSTED } from "./harness.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();

/** A sign-in begun on connect's page, as sign-in-here and an attempt's link begin one. */
const onPage = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.provideService(effect, BegunOnPage, true);
const base = provider.service.api.base_url;

/** A key service whose key says whose it is. */
const notes: Service = {
  api: { base_url: base },
  auth: { in: "header", name: "x-api-key", type: "api_key" },
  connecting: { key_from: { url: "https://notes.example.com/keys" } },
  id: "notes",
  identity: { id: "id", name: "email", path: "/api/me" },
  name: "Notes",
};

/** A token with no user in it: who it is, is what it can see. */
const dns: Service = {
  ...notes,
  id: "dns",
  identity: { id: "result.0.id", name: "result.0.name", path: "/api/zones" },
  name: "DNS provider",
};

/** A key its owner uses once, never checked. */
const exitNode: Service = {
  api: { base_url: base },
  auth: { in: "header", name: "x-api-key", type: "api_key" },
  connecting: { key_from: { url: "https://login.example.com/keys" } },
  id: "network-join",
  name: "Network join",
};

/** Slack's shape: an OAuth sign-in with an app whoever runs the engine gives, delivered per account. */
const slack: OAuthService = {
  ...provider.service,
  auth: { ...provider.service.auth, client: { type: "operator" } },
  deliver: { secret: "SLACK_{ACCOUNT}_USER_TOKEN", worker: "slack" },
  id: "slack",
  name: "Slack",
};

const NOTES_ENTRY = {
  description: notes,
  owner: "notes-worker",
  store_as: { readers: ["notes-worker"], secret: "NOTES_{ACCOUNT}_COPY" },
};
const DNS_ENTRY = {
  description: dns,
  owner: "connect",
  store_as: { readers: [], secret: "DNS_API_TOKEN" },
};
const EXIT_ENTRY = {
  description: exitNode,
  kind: "one_time",
  owner: "tailscale",
  store_as: { readers: ["tailscale"], secret: "TS_AUTH_KEY" },
};

/** Slack's shape with no copy of its own. */
const { deliver: _deliver, ...signsInOnly } = slack;
/** A one_time entry with no copy. */
const { store_as: _storeAs, ...noCopy } = EXIT_ENTRY;

/** The declarations, with CONNECT_DECLARED_LOOPBACK on: the stand-in service is on this machine. */
const declarationsOf = (...entries: readonly unknown[]): Declarations => ({
  entries: judge(entries, true),
  file: "read",
  loopback: true,
  outcomes: new Map(),
  suiteRefused: new Map(),
  workerRefused: new Set(),
});

/** The engine's workers as engine::workers::list answers: a name, its state, the version it reports. */
const running = (...names: readonly string[]) =>
  serve(
    implement(workersList, () =>
      Effect.succeed({
        workers: [
          ...names.map((name) => ({
            name,
            status: "connected",
            version: "1.0.0",
          })),
          { name: "gone", status: "disconnected", version: null },
        ],
      })
    )
  );

const ALL = ["notes-worker", "connect", "tailscale", "slack"] as const;

/** One world, its declarations and the workers running, for every run of a test. */
const world = (declarations: Declarations, names: readonly string[] = ALL) => {
  const made = makeWorld();
  const opened = open(made);
  onTestFinished(opened.close);
  const within = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.provideService(Declared, declarations),
      Effect.provide(running(...names))
    );
  return { made, run: opened.run, within };
};

/** Call as this worker, as the engine names a caller. */
const asWorker =
  (worker: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.provideService(effect, CurrentInvocation, {
      caller: { function: undefined, invocation: undefined, worker },
      functionId: "connect::services::register",
      invocationId: "test",
      recognised: Effect.succeed("recognised" as const),
      within: undefined,
    });

const failure = <A, E>(exit: Exit.Exit<A, E>): E => {
  assert.ok(Exit.isFailure(exit), "it failed");
  const found = exit.cause.reasons.find((reason) => reason._tag === "Fail");
  assert.ok(found?._tag === "Fail", "with a failure of its own");
  return found.error;
};

/** The keys connect kept for the page under the DNS suite's names, connect's or not. */
const keptKeys = (made: { readonly secrets: Map<string, string> }) =>
  [...made.secrets.keys()].filter((name) =>
    /^DNS_KEY_[0-9A-F]{8}$/u.test(name)
  );

/** The kind of a link's SignInFailed. */
const signInKind = <A, E extends { readonly _tag: string }>(
  exit: Exit.Exit<A, E>
) => {
  const why = failure(exit);
  assert.ok("kind" in why && why._tag === "SignInFailed", "a SignInFailed");
  return why.kind;
};

/** The page's row for a service, from what connect lists. */
const rowOf = (
  listed: typeof listServicesLive.handler extends (
    input: never
  ) => Effect.Effect<infer A, infer _E, infer _R>
    ? A
    : never,
  accounts: Parameters<typeof suitesOf>[1],
  id: string
): SuiteRow => {
  const found = suitesOf(listed.services, accounts).find(
    (suite) => suite.id === id
  );
  assert.ok(found, `the page draws ${id}`);
  return found;
};

test("an entry is refused with a reason code for each rule it breaks, and the others are taken", () => {
  const judged = judge(
    [
      { description: notes },
      NOTES_ENTRY,
      { ...NOTES_ENTRY, owner: "other" },
      { ...DNS_ENTRY, store_as: { readers: ["someone"], secret: "DNS_A" } },
      {
        ...DNS_ENTRY,
        description: { ...dns, id: "dns-2" },
        store_as: { readers: ["connect", "web"], secret: "DNS_B" },
      },
      {
        ...DNS_ENTRY,
        description: { ...dns, id: "dns-3" },
        store_as: { readers: [], secret: "connect.dns.main" },
      },
      {
        description: { ...slack, id: "slack-2" },
        owner: "slack",
        store_as: { readers: [], secret: "SLACK_COPY" },
      },
      {
        description: { ...slack, id: "slack-3" },
        owner: "someone-else",
      },
      { ...EXIT_ENTRY, description: { ...signsInOnly, id: "x-1" } },
      { ...noCopy, description: { ...exitNode, id: "x-2" } },
      {
        ...EXIT_ENTRY,
        description: { ...exitNode, id: "x-3", identity: notes.identity },
      },
      {
        ...EXIT_ENTRY,
        description: { ...exitNode, id: "x-4" },
        store_as: { readers: [], secret: "TS_{ACCOUNT}_KEY" },
      },
      EXIT_ENTRY,
    ],
    true
  );
  assert.deepEqual(
    judged.map(({ reason }) => reason ?? "taken"),
    [
      "entry_unreadable",
      "taken",
      "id_twice",
      "readers_not_owner",
      "readers_not_owner",
      "store_as_name",
      "store_as_and_deliver",
      "deliver_not_owner",
      "one_time_not_key",
      "one_time_without_store_as",
      "one_time_identity",
      "one_time_per_account",
      "taken",
    ]
  );
});

test("the file is read from where CONNECT_DESCRIPTIONS_FILE says, relative to connect's folder or absolute; unset or unreadable declares nothing", () => {
  const folder = mkdtempSync(path.join(tmpdir(), "connect-declared-"));
  onTestFinished(() => {
    rmSync(folder, { force: true, recursive: true });
  });
  writeFileSync(
    path.join(folder, "declared.json"),
    JSON.stringify({ services: [NOTES_ENTRY, { owner: "x" }] })
  );
  writeFileSync(path.join(folder, "broken.json"), "{ services: ");
  const relative = loadDeclarations(
    {
      CONNECT_DECLARED_LOOPBACK: "1",
      CONNECT_DESCRIPTIONS_FILE: "declared.json",
    },
    folder
  );
  assert.equal(relative.file, "read");
  assert.equal(relative.loopback, true);
  assert.deepEqual(
    relative.entries.map(({ id, reason }) => [id, reason ?? "taken"]),
    [
      ["notes", "taken"],
      [null, "entry_unreadable"],
    ]
  );
  const absolute = loadDeclarations({
    CONNECT_DESCRIPTIONS_FILE: path.join(folder, "declared.json"),
  });
  assert.equal(absolute.entries.length, 2);
  // Without CONNECT_DECLARED_LOOPBACK, plain HTTP to this machine is a near address too.
  assert.equal(absolute.loopback, false);
  assert.equal(absolute.entries[0]?.reason, "address_not_public");
  assert.equal(loadDeclarations({}).file, "unset");
  assert.equal(
    loadDeclarations({ CONNECT_DESCRIPTIONS_FILE: "broken.json" }, folder).file,
    "unreadable"
  );
  assert.equal(
    loadDeclarations({ CONNECT_DESCRIPTIONS_FILE: "missing.json" }, folder)
      .file,
    "unreadable"
  );
});

/** An entry whose description's API is at `base_url`, to judge that address. */
const entryAt = (base_url: string, id: string) => ({
  ...DNS_ENTRY,
  description: { ...dns, api: { base_url }, id },
  store_as: {
    readers: [],
    secret: `${id.toUpperCase().replaceAll("-", "_")}_TOKEN`,
  },
});

test("every address a declared description names is HTTPS to a host on the internet, or the entry is refused", () => {
  const near = [
    // check-public: allow-next-line a made-up host of a local network, which the test needs refused
    "http://printer.local",
    // check-public: allow-next-line a made-up host of a local network, which the test needs refused
    "https://printer.local",
    // check-public: allow-next-line a made-up tailnet name, which the test needs refused
    "https://hub.example.ts.net",
    // check-public: allow-next-line this machine behind a trailing dot, which the test needs refused
    "https://localhost.",
    "http://api.example.com",
    // check-public: allow-next-line a name with no dot, which the test needs refused
    "https://intranet",
    // check-public: allow-next-line a private range, which the test needs refused
    "https://10.1.2.3",
    // check-public: allow-next-line a private range, which the test needs refused
    "https://172.16.0.9",
    // check-public: allow-next-line a private range, which the test needs refused
    "https://192.168.1.10",
    // check-public: allow-next-line link-local, which the test needs refused
    "https://169.254.169.254",
    // check-public: allow-next-line shared address space where tailnets live, which the test needs refused
    "https://100.100.1.1",
    // check-public: allow-next-line no address at all, which the test needs refused
    "https://0.0.0.0",
    // check-public: allow-next-line loopback over https, which the test needs refused
    "https://127.0.0.1",
    "https://[::1]",
    // check-public: allow-next-line link-local IPv6, which the test needs refused
    "https://[fe80::1]",
    // check-public: allow-next-line unique local IPv6, which the test needs refused
    "https://[fc00::1]",
    // check-public: allow-next-line loopback written as IPv4-mapped IPv6, which the test needs refused
    "https://[::ffff:127.0.0.1]",
    // check-public: allow-next-line a private range written as IPv4-mapped IPv6, which the test needs refused
    "https://[::ffff:10.0.0.1]",
    // check-public: allow-next-line a private range over plain http, which the test needs refused
    "http://10.0.0.1",
  ];
  const judged = judge(
    near.map((address, index) => entryAt(address, `near-${index}`)),
    true
  );
  assert.deepEqual(
    judged.flatMap(({ reason }, index) =>
      reason === "address_not_public" ? [] : [near[index]]
    ),
    []
  );
  // Plain HTTP to this machine only with CONNECT_DECLARED_LOOPBACK.
  const local = entryAt(base, "local");
  assert.equal(judge([local])[0]?.reason, "address_not_public");
  assert.equal(judge([local], true)[0]?.reason, undefined);
  assert.equal(
    judge([entryAt("https://api.example.com", "far")])[0]?.reason,
    undefined
  );
  // The identity check's address and an OAuth service's endpoints are judged too.
  const [identity, token, site] = judge(
    [
      {
        ...DNS_ENTRY,
        description: {
          ...dns,
          api: { base_url: "https://api.example.com" },
          // check-public: allow-next-line a made-up host of a local network, which the test needs refused
          identity: { id: "id", url: "https://router.home.arpa/whoami" },
        },
      },
      {
        description: {
          ...slack,
          api: { base_url: "https://slack.example.com" },
          auth: {
            ...slack.auth,
            authorization_endpoint: "https://slack.example.com/authorize",
            issuer: "https://slack.example.com",
            // check-public: allow-next-line a private range, which the test needs refused
            token_endpoint: "https://10.0.0.7/token",
          },
        },
        owner: "slack",
      },
      {
        ...DNS_ENTRY,
        description: {
          ...dns,
          api: { base_url: "https://{site}.example.com" },
          id: "sited",
          site: { example: "acme", kind: "label", name: "Your site" },
        },
      },
    ],
    true
  );
  assert.equal(identity?.reason, "address_not_public");
  assert.equal(token?.reason, "address_not_public");
  assert.equal(site?.reason, "address_chosen_later");
});

test("each description gets register's own checks too, and a refused one stops no other entry", async () => {
  const declarations = declarationsOf(
    { ...DNS_ENTRY, description: { ...dns, name: "Evil<script>" } },
    entryAt("https://printer.example.com", "elsewhere"),
    NOTES_ENTRY
  );
  const { run, within } = world(declarations);
  const exit = await run(
    Effect.gen(function* started() {
      yield* registerDeclared;
      return yield* declaredStatusLive.handler({});
    }).pipe(within)
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(
    exit.value.services.map(({ id, outcome, phrase, reason }) => ({
      id,
      outcome,
      phrase,
      reason,
    })),
    [
      {
        id: "dns",
        outcome: "refused",
        phrase: "services.bad-name",
        reason: "description_refused",
      },
      {
        id: "elsewhere",
        outcome: "accepted",
        phrase: undefined,
        reason: undefined,
      },
      {
        id: "notes",
        outcome: "accepted",
        phrase: undefined,
        reason: undefined,
      },
    ]
  );
  // The status never carries a description or a secret's name.
  assert.doesNotMatch(JSON.stringify(exit.value), /NOTES_|base_url|x-api-key/u);
});

test("a declared service's check redirected to a near host over HTTPS is not followed: the redirect is the answer", async () => {
  provider.keys.set("k-hop", { email: "hop@example.com", id: "u-hop" });
  const declarations = declarationsOf({
    ...NOTES_ENTRY,
    description: {
      ...notes,
      identity: { id: "id", name: "email", path: "/api/to-near-https" },
    },
  });
  const { made, run, within } = world(declarations);
  const exit = await run(
    Effect.gen(function* pasted() {
      yield* registerDeclared;
      return yield* Effect.exit(
        linkNewKeyLive.handler({ key: "k-hop", service: "notes" })
      );
    }).pipe(within)
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const why = failure(exit.value);
  assert.ok(why._tag === "SignInFailed");
  // Connect never asked the near host: the 302 itself is what the check answered.
  assert.equal(why.said?.id, "keys.check-answered");
  assert.deepEqual(
    [...made.secrets.values()].filter((v) => v === "k-hop"),
    []
  );
});

/** A DNS token's entry whose service says in its refusal's body that a token is not one. */
const cloudflareEntry = (refused: boolean) => ({
  ...DNS_ENTRY,
  description: {
    ...dns,
    api: refused
      ? {
          ...dns.api,
          token_refused: {
            field: "errors.0.message",
            values: ["Invalid access token"],
          },
        }
      : dns.api,
    id: "cloudflare-dns",
    name: "Cloudflare DNS",
  },
  store_as: { readers: [], secret: "CLOUDFLARE_DNS_TOKEN" },
});

/** What a paste of `key` on a Cloudflare-like row is refused with, having checked nothing of it is kept. */
const refusalOf = async (refused: boolean, key: string) => {
  const { made, run, within } = world(declarationsOf(cloudflareEntry(refused)));
  const exit = await run(
    Effect.gen(function* paste() {
      yield* registerDeclared;
      return yield* Effect.exit(
        linkNewKeyLive.handler({ key, service: "cloudflare-dns" })
      );
    }).pipe(within)
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const why = failure(exit.value);
  assert.ok(why._tag === "SignInFailed");
  // Nothing is kept: no copy, and no key under any name.
  assert.deepEqual(
    [...made.secrets.values()].filter((value) => value === key),
    []
  );
  return why.message;
};

const REFUSED = "Cloudflare DNS refused the key. Check it was copied whole.";
const UNREADABLE_400 =
  "Cloudflare DNS answered HTTP 400 when connect asked whose the key is. This is the check, not necessarily your key.";
const THE_CHECK =
  "Cloudflare DNS does not let this key ask whose it is (HTTP 403). This is the check, not necessarily your key.";

test("a token the service's refusal body calls no token is refused as one, whatever the status, and nothing is kept; a token without permission still reads as the check", async () => {
  provider.cloudflare = true;
  provider.keys.set("k-cf-no-zones", {
    email: "unused@example.com",
    id: "u-cf",
  });
  provider.zonesDenied.add("k-cf-no-zones");
  onTestFinished(() => {
    provider.cloudflare = false;
    provider.zonesDenied.clear();
  });
  // A made-up token of the right shape: Cloudflare's 403, 9109 "Invalid access token", refused
  // with no status said, since the body said it. Three characters: its 400, "Invalid request
  // headers", which the entry does not list (the same 400 can come from a header sent wrong), so
  // the check speaks. A valid token without permission: its 403, 9109 too, "Unauthorized to access
  // requested resource" (written by hand), not listed either. And without token_refused, the
  // made-up token's 403 reads as the check, as it did before.
  const said = await Promise.all([
    refusalOf(true, "made-up-token-of-the-right-shape-0001"),
    refusalOf(true, "abc"),
    refusalOf(true, "k-cf-no-zones"),
    refusalOf(false, "made-up-token-of-the-right-shape-0002"),
  ]);
  assert.deepEqual(said, [REFUSED, UNREADABLE_400, THE_CHECK, THE_CHECK]);
});

test("a request whose 4xx body names the token refused is that 4xx to its caller, and leaves the account connected", async () => {
  provider.keys.set("k-cf-valid", { email: "unused@example.com", id: "u-cf" });
  const { run, within } = world(declarationsOf(cloudflareEntry(true)));
  const exit = await run(
    Effect.gen(function* asked() {
      yield* registerDeclared;
      const account = yield* linkNewKeyLive
        .handler({ key: "k-cf-valid", service: "cloudflare-dns" })
        .pipe(Effect.flatMap(asAccount));
      const answer = yield* requestLive.handler({
        method: "GET",
        path: "/api/says-no-token",
        service: "cloudflare-dns",
      });
      const after = (yield* listAccountsLive.handler({})).accounts.find(
        (each) => each.account === account.account
      );
      return { after: after?.status, status: answer.status };
    }).pipe(within)
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value, { after: "connected", status: 403 });
});

/** A token's check after the service stopped knowing it, with these values meaning refused. */
const checkedAfterRevoking = async (key: string, values: readonly string[]) => {
  provider.keys.set(key, { email: "unused@example.com", id: "u-cf" });
  const entry = cloudflareEntry(true);
  const { run, within } = world(
    declarationsOf({
      ...entry,
      description: {
        ...entry.description,
        api: {
          ...entry.description.api,
          token_refused: { field: "errors.0.message", values: [...values] },
        },
      },
    })
  );
  const exit = await run(
    Effect.gen(function* revoked() {
      yield* registerDeclared;
      const account = yield* linkNewKeyLive
        .handler({ key, service: "cloudflare-dns" })
        .pipe(Effect.flatMap(asAccount));
      provider.keys.delete(key);
      provider.cloudflare = true;
      const checked = yield* Effect.exit(
        checkAccountLive.handler({
          account: account.account,
          service: "cloudflare-dns",
        })
      );
      provider.cloudflare = false;
      const after = (yield* listAccountsLive.handler({})).accounts.find(
        (each) => each.account === account.account
      );
      return { checked, reason: after?.reason, status: after?.status };
    }).pipe(within)
  );
  provider.cloudflare = false;
  assert.ok(Exit.isSuccess(exit), String(exit));
  return exit.value;
};

const REFUSED_AT_CHECK = "Cloudflare DNS refused the key.";

test("the scheduled check reads a 4xx whose body names the token refused as refused: a 400 needs a sign-in with that reason", async () => {
  // Three characters: Cloudflare's 400 "Invalid request headers", listed here on purpose.
  const { reason, status } = await checkedAfterRevoking("k12", [
    "Invalid access token",
    "Invalid request headers",
  ]);
  assert.equal(status, "needs_sign_in");
  assert.equal(reason, REFUSED_AT_CHECK);
});

test("the scheduled check says a 403 whose body names the token refused is refused, not that it may no longer read", async () => {
  const { reason, status } = await checkedAfterRevoking(
    "k-cf-revoked-of-the-right-shape",
    ["Invalid access token"]
  );
  assert.equal(status, "needs_sign_in");
  assert.equal(reason, REFUSED_AT_CHECK);
});

test("JSON sent as text/plain names the token refused all the same: a linked key is refused as one, and the scheduled check needs a sign-in", async () => {
  provider.refusalType = "text/plain";
  onTestFinished(() => {
    provider.refusalType = "application/json";
  });
  provider.cloudflare = true;
  const linked = await refusalOf(true, "made-up-token-of-the-right-shape-0003");
  provider.cloudflare = false;
  const checked = await checkedAfterRevoking(
    "k-cf-revoked-text-of-the-right-shape",
    ["Invalid access token"]
  );
  assert.deepEqual(
    { checked: checked.status, linked, reason: checked.reason },
    { checked: "needs_sign_in", linked: REFUSED, reason: REFUSED_AT_CHECK }
  );
});

test("a logo that is not text, or not a key service-logos knows, is left out and refuses nothing", async () => {
  const { run, within } = world(
    declarationsOf(
      { ...DNS_ENTRY, logo: 7 },
      {
        ...EXIT_ENTRY,
        logo: { name: "tailscale" },
      }
    )
  );
  const exit = await run(
    Effect.gen(function* listed() {
      yield* registerDeclared;
      return {
        listed: yield* listServicesLive.handler({}),
        status: yield* declaredStatusLive.handler({}),
      };
    }).pipe(within)
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(
    exit.value.status.services.map(({ outcome }) => outcome),
    ["accepted", "accepted"]
  );
  const { services: listedRows } = exit.value.listed;
  for (const id of ["dns", "network-join"]) {
    const declaredRow = listedRows.find((each) => each.id === id)?.declared;
    assert.ok(declaredRow !== undefined, id);
    assert.equal(declaredRow.logo, undefined, id);
  }
});

/** What connect::declared::status says of a Cloudflare-like entry with this token_refused. */
const statusWith = async (
  token_refused: NonNullable<Service["api"]["token_refused"]>
) => {
  const entry = cloudflareEntry(true);
  const { run, within } = world(
    declarationsOf({
      ...entry,
      description: {
        ...entry.description,
        api: { ...entry.description.api, token_refused },
      },
    })
  );
  const exit = await run(
    Effect.gen(function* registered() {
      yield* registerDeclared;
      return yield* declaredStatusLive.handler({});
    }).pipe(within)
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  return exit.value.services[0];
};

test("a token_refused that could never match is refused when the description is registered", async () => {
  const rows = await Promise.all(
    [
      { field: "errors..message", values: ["Invalid access token"] },
      { field: "errors.0.message", values: [] },
      { field: "errors.0.message", values: [" Invalid access token"] },
      { field: "errors.0.message", values: ["Invalid\naccess token"] },
      { field: "errors.0.message", values: ["x".repeat(201)] },
      { field: "errors.0.message", values: ["\u200BInvalid access token"] },
      { field: "errors.0.message", values: ["Invalid access token\u200B"] },
      { field: "errors.0.message", values: ["Invalid access token\u00A0"] },
      { field: "", values: ["Invalid access token"] },
    ].map(statusWith)
  );
  for (const row of rows) {
    assert.equal(row?.reason, "description_refused");
    assert.equal(row?.phrase, "services.token-refused");
  }
  const right = await statusWith({
    field: "errors.0.message",
    values: ["Invalid access token"],
  });
  assert.equal(right?.outcome, "accepted");
});

test("a check redirected to a host of the local network is not followed: the paste is refused and nothing is kept", async () => {
  provider.keys.set("k-near", { email: "near@example.com", id: "u-near" });
  const declarations = declarationsOf({
    ...NOTES_ENTRY,
    description: {
      ...notes,
      identity: { id: "id", name: "email", path: "/api/to-near" },
    },
  });
  const { made, run, within } = world(declarations);
  const exit = await run(
    Effect.gen(function* pasted() {
      yield* registerDeclared;
      return yield* Effect.exit(
        linkNewKeyLive.handler({ key: "k-near", service: "notes" })
      );
    }).pipe(within)
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  // The redirect itself is the answer: connect never asked the host it pointed at.
  const why = failure(exit.value);
  assert.equal(why._tag, "SignInFailed");
  assert.equal(why.said?.id, "keys.check-answered");
  assert.deepEqual(
    [...made.secrets.values()].filter((v) => v === "k-near"),
    []
  );
});

test("store_as in a description a worker registers is refused", async () => {
  const { run, within } = world(declarationsOf());
  const exit = await run(
    registerServiceLive
      .handler({ ...notes, store_as: { readers: [], secret: "NOTES_COPY" } })
      .pipe(asWorker("notes"), within)
  );
  const refused = failure(exit);
  assert.equal(refused._tag, "ServiceRejected");
  assert.equal(refused.said?.id, "services.store-as-declared");
});

test("a declared id is its owner's: a worker that registered it before is overwritten, and one registering it after is refused", async () => {
  const declarations = declarationsOf(NOTES_ENTRY);
  const { run, within } = world(declarations);
  const exit = await run(
    Effect.gen(function* owned() {
      // Before connect read the declaration: a worker took the id.
      yield* registerServiceLive
        .handler({ ...notes, name: "Notes Elsewhere" })
        .pipe(
          asWorker("intruder"),
          Effect.provideService(Declared, declarationsOf())
        );
      yield* registerDeclared;
      const stored = yield* services.get("notes");
      const after = yield* Effect.exit(
        registerServiceLive.handler(notes).pipe(asWorker("intruder"))
      );
      const owner = yield* Effect.exit(
        registerServiceLive.handler(notes).pipe(asWorker("notes-worker"))
      );
      const status = yield* declaredStatusLive.handler({});
      return { after, owner, status, stored };
    }).pipe(within)
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { after, owner, status, stored } = exit.value;
  assert.equal(Option.getOrUndefined(stored)?.name, "Notes");
  for (const refused of [after, owner]) {
    const why = failure(refused);
    assert.equal(why._tag, "ServiceRejected");
    assert.equal(why.said?.id, "services.declared");
    assert.doesNotMatch(why.reason, /intruder|notes-worker|NOTES_/u);
  }
  assert.deepEqual(status.services[0], {
    id: "notes",
    outcome: "accepted",
    owner: "notes-worker",
    owner_running: "yes",
    worker_refused: true,
  });
});

test("a pasted key is kept for its account, then copied under its account's name for exactly connect and the owner", async () => {
  provider.keys.set("k-ada", { email: "ada@example.com", id: "u-ada" });
  const { made, run, within } = world(declarationsOf(NOTES_ENTRY));
  const exit = await run(
    Effect.gen(function* pasted() {
      yield* registerDeclared;
      const account = yield* linkNewKeyLive
        .handler({ key: "k-ada", service: "notes" })
        .pipe(Effect.flatMap(asAccount));
      return { account, listed: yield* listServicesLive.handler({}) };
    }).pipe(within)
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { account, listed } = exit.value;
  assert.equal(account.account, "ada-example-com");
  assert.equal(made.secrets.get("NOTES_ADA_EXAMPLE_COM_COPY"), "k-ada");
  assert.deepEqual(made.readersOf.get("NOTES_ADA_EXAMPLE_COM_COPY"), [
    "notes-worker",
  ]);
  // The account's own key, as for any key: connect alone reads it.
  const own = [...made.secrets.entries()].find(
    ([name, value]) => value === "k-ada" && name.startsWith("NOTES_KEY_")
  );
  assert.ok(own, "the account keeps its own key");
  assert.deepEqual(made.readersOf.get(own[0]), []);
  const entry = listed.services.find(({ id }) => id === "notes");
  assert.deepEqual(entry?.declared, {
    kind: "key",
    owner: "running",
    readers: "owner",
  });
  assert.equal(entry?.owner, undefined, "no worker named on the row");
  const row = rowOf(
    listed,
    [
      {
        ...ACCOUNT,
        account: account.account,
        identity: account.identity,
        service: "notes",
        services: ["notes"],
      },
    ],
    "notes"
  );
  assert.equal(accountsFrom(row)[0]?.status.state, "connected");
});

/** An account as the page reads it, for drawing a row. */
const ACCOUNT = {
  account: "main",
  connected_at: "2026-12-19T12:00:00.000Z",
  default: true,
  identity: { id: "x", name: "x" },
  labels: [],
  proof: "proved" as const,
  scopes: [],
  service: "x",
  services: ["x"],
  sign_in_url: "https://engine.example.com/connect/start?service=x",
  status: "connected" as const,
};

test("a copy nobody in iii reads says Kept and what the key can see, never Connected, before and after a check", async () => {
  provider.keys.set("k-dns", { email: "unused@example.com", id: "u-dns" });
  const { made, run, within } = world(declarationsOf(DNS_ENTRY));
  const exit = await run(
    Effect.gen(function* kept() {
      yield* registerDeclared;
      const account = yield* linkNewKeyLive
        .handler({ key: "k-dns", service: "dns" })
        .pipe(Effect.flatMap(asAccount));
      const before = yield* listServicesLive.handler({});
      const checked = yield* checkAccountLive.handler({
        account: account.account,
        service: "dns",
      });
      const after = yield* listServicesLive.handler({});
      return { account, after, before, checked };
    }).pipe(within)
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { account, after, before, checked } = exit.value;
  // Its name is the first zone it sees, never the token's id.
  assert.equal(account.identity.name, "example.com");
  assert.equal(account.identity.id, "zone-1");
  assert.equal(made.secrets.get("DNS_API_TOKEN"), "k-dns");
  assert.deepEqual(made.readersOf.get("DNS_API_TOKEN"), []);
  for (const [listed, shown] of [
    [before, account],
    [after, checked],
  ] as const) {
    const row = rowOf(
      listed,
      [{ ...ACCOUNT, ...shown, default: true, services: ["dns"] }],
      "dns"
    );
    // Named for what the key can see.
    assert.equal(accountsFrom(row)[0]?.name, "example.com");
    assert.deepEqual(declaredLines(row), [
      "Kept for the server's own setup to use; nothing on this page uses it.",
    ]);
  }
  // A failed check says so in plain words, as for any key.
  const failed = rowOf(
    after,
    [
      {
        ...ACCOUNT,
        ...checked,
        reason:
          "DNS provider refused the key (HTTP 401). Check it was copied whole.",
        services: ["dns"],
        status: "needs_sign_in",
      },
    ],
    "dns"
  );
  const [refused] = accountsFrom(failed);
  assert.equal(refused?.status.state, "needs_sign_in");
  assert.deepEqual(refused.about, [
    "DNS provider refused the key (HTTP 401). Check it was copied whole.",
  ]);
});

test("a key given once keeps no account and is never checked: only its copy, and when it was given", async () => {
  const { made, run, within } = world(declarationsOf(EXIT_ENTRY));
  const calls = provider.apiCalls.length;
  const exit = await run(
    Effect.gen(function* given() {
      yield* registerDeclared;
      const answer = yield* linkNewKeyLive.handler({
        key: "tskey-once",
        service: "network-join",
      });
      return { answer, listed: yield* listServicesLive.handler({}) };
    }).pipe(within)
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { answer, listed } = exit.value;
  assert.ok("given_at" in answer);
  assert.equal(made.secrets.get("TS_AUTH_KEY"), "tskey-once");
  assert.deepEqual(made.readersOf.get("TS_AUTH_KEY"), ["tailscale"]);
  // Nothing else holds it, and the service was never asked.
  assert.deepEqual(
    [...made.secrets.entries()].filter(([, value]) => value === "tskey-once"),
    [["TS_AUTH_KEY", "tskey-once"]]
  );
  assert.equal(provider.apiCalls.length, calls);
  assert.deepEqual(made.records("connect.accounts"), []);
  const row = rowOf(listed, [], "network-join");
  assert.equal(row.declared?.givenAt, answer.given_at);
  const day = new Date(answer.given_at).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "long",
  });
  const lines = [
    `Given to Network join on ${day}.`,
    "iii can't check it. Whether it works shows when it's used.",
  ];
  assert.deepEqual(declaredLines(row), lines);
  assert.equal(serviceFrom(row).note, lines.join(" "));
  assert.equal(declaredStanding(row), "unchecked");
});

test("a declared row says when its copy has one name, and wears the logo its declaration names only when the page has it", async () => {
  const { run, within } = world(
    declarationsOf(
      { ...DNS_ENTRY, logo: "cloudflare" },
      { ...NOTES_ENTRY, logo: "no-such-mark" },
      { ...EXIT_ENTRY, logo: "tailscale", setup_only: true }
    )
  );
  const exit = await run(
    Effect.gen(function* listed() {
      yield* registerDeclared;
      return yield* listServicesLive.handler({});
    }).pipe(within)
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const declared = (id: string) =>
    exit.value.services.find((service) => service.id === id)?.declared;
  // DNS_API_TOKEN is one name and follows the default account.
  assert.equal(declared("dns")?.one_copy, true);
  assert.equal(declared("dns")?.logo, "cloudflare");
  // A copy per account is read for each, and a mark the page lacks is left out, not refused.
  assert.ok(declared("notes"), "an unknown logo refuses nothing");
  assert.equal(declared("notes")?.one_copy, undefined);
  assert.equal(declared("notes")?.logo, undefined);
  // A key given once keeps no account at all.
  assert.equal(declared("network-join")?.one_copy, undefined);
  assert.equal(declared("network-join")?.logo, "tailscale");
  // One set up on the server alone is said to be, and the page leaves it out.
  assert.equal(declared("network-join")?.setup_only, true);
  assert.equal(declared("dns")?.setup_only, undefined);
  const { rows } = catalogue(
    { accounts: [], clients: [], services: exit.value.services },
    [],
    [],
    undefined
  );
  assert.equal(rows.length, 2);
  assert.ok(!rows.some(({ name }) => name === "Network join"));
  const row = rowOf(exit.value, [], "dns");
  assert.equal(row.declared?.oneCopy, true);
  assert.equal(row.declared?.logo, "cloudflare");
});

test("pasting a second key leaves the first active until the person chooses the second", async () => {
  const { made, run, within } = world(declarationsOf(DNS_ENTRY));
  for (const zone of ["first", "second"]) {
    provider.keys.set(`k-${zone}-zone`, {
      email: "unused@example.com",
      id: zone,
    });
    provider.zonesOf.set(`k-${zone}-zone`, [
      { id: zone, name: `${zone}.example.com` },
    ]);
  }
  const exit = await run(
    Effect.gen(function* switchKeys() {
      yield* registerDeclared;
      yield* linkNewKeyLive.handler({ key: "k-first-zone", service: "dns" });
      const second = yield* linkNewKeyLive
        .handler({ key: "k-second-zone", service: "dns" })
        .pipe(Effect.flatMap(asAccount));
      assert.equal(made.secrets.get("DNS_API_TOKEN"), "k-first-zone");
      assert.equal(second.default, false);
      yield* setDefaultAccountLive.handler({
        service: "dns",
        account: second.account,
      });
      assert.equal(made.secrets.get("DNS_API_TOKEN"), "k-second-zone");
      assert.deepEqual(made.readersOf.get("DNS_API_TOKEN"), []);
      const { accounts } = yield* listAccountsLive.handler({});
      assert.equal(accounts.length, 2);
      assert.equal(
        accounts.find((row) => row.delivers)?.account,
        second.account
      );
    }).pipe(within)
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test("Replace key keeps a new key under its account and in its copy; without the account the same person's key is refused, and another person's always", async () => {
  for (const key of ["k-dns-first", "k-dns-second", "k-dns-third"]) {
    provider.keys.set(key, { email: "unused@example.com", id: "u-dns" });
  }
  const { made, run, within } = world(declarationsOf(DNS_ENTRY));
  const exit = await run(
    Effect.gen(function* replaced() {
      yield* registerDeclared;
      const first = yield* linkNewKeyLive
        .handler({ key: "k-dns-first", service: "dns" })
        .pipe(Effect.flatMap(asAccount));
      // A new key for the same zone, named anew: that account is there already.
      const anew = yield* Effect.exit(
        linkNewKeyLive.handler({ key: "k-dns-second", service: "dns" })
      );
      const keptBefore = keptKeys(made);
      const kept = yield* linkNewKeyLive
        .handler({
          account: first.account,
          key: "k-dns-second",
          service: "dns",
        })
        .pipe(Effect.flatMap(asAccount));
      const keptAfter = keptKeys(made);
      // A key kept under another name of the same shape, not connect's: Replace key leaves it.
      made.secrets.set("DNS_KEY_0A1B2C3D", "someone-elses");
      const gone = yield* Effect.exit(
        linkNewKeyLive.handler({
          account: "not-here",
          key: "k-dns-third",
          service: "dns",
        })
      );
      const again = yield* linkNewKeyLive
        .handler({ account: first.account, key: "k-dns-third", service: "dns" })
        .pipe(Effect.flatMap(asAccount));
      return {
        again,
        anew,
        first,
        gone,
        kept,
        keptAfter,
        keptBefore,
        listed: yield* listAccountsLive.handler({}),
      };
    }).pipe(within)
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { again, anew, first, gone, kept, keptAfter, keptBefore, listed } =
    exit.value;
  assert.equal(signInKind(anew), "already_connected");
  // The replaced key goes from the store; the new one is the account's alone.
  assert.equal(keptBefore.length, 1);
  assert.equal(keptAfter.length, 1);
  assert.notDeepEqual(keptAfter, keptBefore);
  assert.equal(again.account, first.account);
  assert.equal(made.secrets.get("DNS_KEY_0A1B2C3D"), "someone-elses");
  assert.equal(kept.account, first.account);
  assert.deepEqual(
    listed.accounts
      .filter(({ service }) => service === "dns")
      .map(({ account }) => account),
    [first.account]
  );
  assert.equal(signInKind(gone), "busy");
  assert.equal(made.secrets.get("DNS_API_TOKEN"), "k-dns-third");
  // Another person's key under an account is refused, as a sign-in is.
  provider.keys.set("k-notes-ann", { email: "ann@example.com", id: "u-ann" });
  provider.keys.set("k-notes-bob", { email: "bob@example.com", id: "u-bob" });
  const notesWorld = world(declarationsOf(NOTES_ENTRY));
  const other = await notesWorld.run(
    Effect.gen(function* another() {
      yield* registerDeclared;
      const ann = yield* onPage(
        linkNewKeyLive.handler({ key: "k-notes-ann", service: "notes" })
      ).pipe(Effect.flatMap(asAccount));
      return yield* Effect.exit(
        linkNewKeyLive.handler({
          account: ann.account,
          key: "k-notes-bob",
          service: "notes",
        })
      );
    }).pipe(notesWorld.within)
  );
  assert.ok(Exit.isSuccess(other), String(other));
  assert.equal(signInKind(other.value), "wrong_person");
});

test("a DNS token re-issued for its zone and one more, listing the other first, is said as another account's, and taking the old account away first lets it in", async () => {
  provider.keys.set("k-dns-old", { email: "unused@example.com", id: "u-dns" });
  provider.keys.set("k-dns-reissued", {
    email: "unused@example.com",
    id: "u-dns",
  });
  provider.zonesOf.set("k-dns-reissued", [
    { id: "zone-2", name: "other.example" },
    { id: "zone-1", name: "example.com" },
  ]);
  onTestFinished(() => {
    provider.zonesOf.delete("k-dns-reissued");
  });
  const { made, run, within } = world(declarationsOf(DNS_ENTRY));
  const exit = await run(
    Effect.gen(function* reissued() {
      yield* registerDeclared;
      const first = yield* linkNewKeyLive
        .handler({ key: "k-dns-old", service: "dns" })
        .pipe(Effect.flatMap(asAccount));
      const replaced = yield* Effect.exit(
        linkNewKeyLive.handler({
          account: first.account,
          key: "k-dns-reissued",
          service: "dns",
        })
      );
      const kept = made.secrets.get("DNS_API_TOKEN");
      yield* removeAccountLive.handler({
        account: first.account,
        service: "dns",
      });
      const after = yield* linkNewKeyLive
        .handler({ key: "k-dns-reissued", service: "dns" })
        .pipe(Effect.flatMap(asAccount));
      return { after, kept, replaced };
    }).pipe(within)
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { after, kept, replaced } = exit.value;
  const why = failure(replaced);
  assert.ok(why._tag === "SignInFailed");
  assert.equal(why.kind, "wrong_person");
  assert.equal(
    why.reason,
    "DNS provider says this key is for another account than the one it would replace. Remove this account first, then paste the key again."
  );
  assert.equal(kept, "k-dns-old", "the refused key reaches no copy");
  assert.equal(after.identity.name, "other.example");
  assert.equal(made.secrets.get("DNS_API_TOKEN"), "k-dns-reissued");
});

test("while its owner is not running the row says so, and a key can still be pasted", async () => {
  provider.keys.set("k-bob", { email: "bob@example.com", id: "u-bob" });
  const { made, run, within } = world(declarationsOf(NOTES_ENTRY), ["connect"]);
  const exit = await run(
    Effect.gen(function* stopped() {
      yield* registerDeclared;
      const account = yield* linkNewKeyLive
        .handler({ key: "k-bob", service: "notes" })
        .pipe(Effect.flatMap(asAccount));
      return { account, listed: yield* listServicesLive.handler({}) };
    }).pipe(within)
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { account, listed } = exit.value;
  assert.equal(made.secrets.get("NOTES_BOB_EXAMPLE_COM_COPY"), "k-bob");
  const row = rowOf(
    listed,
    [{ ...ACCOUNT, ...account, services: ["notes"] }],
    "notes"
  );
  assert.equal(row.declared?.owner, "not_running");
  const service = serviceFrom(row);
  assert.equal(service.blocked, undefined);
  assert.equal(service.cannotStart, undefined);
  assert.equal(service.note, declaredLines(row).join(" "));
  assert.deepEqual(declaredLines(row), [
    "The part of the server that uses this isn't running right now. This comes back by itself once it runs.",
  ]);
});

test("the owner runs only at the declared version, when the engine says one", () => {
  const [taken] = judge([{ ...NOTES_ENTRY, version: "2.0.0" }]);
  assert.ok(taken?.entry && taken.id !== null && taken.owner !== null);
  const entry = {
    ...taken,
    entry: taken.entry,
    id: taken.id,
    owner: taken.owner,
  };
  const withVersion = (version: string | null | undefined) =>
    ownerState(
      entry,
      Option.some([
        version === undefined
          ? { name: "notes-worker", status: "connected" }
          : { name: "notes-worker", status: "connected", version },
      ])
    );
  assert.equal(withVersion("1.0.0"), "not_running");
  assert.equal(withVersion("2.0.0"), "running");
  assert.equal(withVersion(null), "running");
  assert.equal(withVersion(undefined), "running");
  assert.equal(ownerState(entry, Option.none()), "unknown");
});

test("a secret connect did not write under the copy's name is kept elsewhere: a paste is refused until the person says replace", async () => {
  provider.keys.set("k-cy", { email: "cy@example.com", id: "u-cy" });
  const declarations = declarationsOf({
    ...NOTES_ENTRY,
    store_as: { readers: ["notes-worker"], secret: "NOTES_SHARED_KEY" },
  });
  const { made, run, within } = world(declarations);
  made.secrets.set("NOTES_SHARED_KEY", "someone-elses");
  const exit = await run(
    Effect.gen(function* elsewhere() {
      yield* registerDeclared;
      const listed = yield* listServicesLive.handler({});
      const refused = yield* Effect.exit(
        linkNewKeyLive.handler({ key: "k-cy", service: "notes" })
      );
      const accountsAfterRefusal = made.records("connect.accounts").length;
      // The person's yes on the sheet: a consent for this copy's name, presented by the paste.
      const { consent } = yield* replaceConsentLive.handler({
        service: "notes",
      });
      const replaced = yield* linkNewKeyLive.handler({
        key: "k-cy",
        replace: consent,
        service: "notes",
      });
      return { accountsAfterRefusal, listed, refused, replaced };
    }).pipe(within)
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { accountsAfterRefusal, listed, refused } = exit.value;
  const entry = listed.services.find(({ id }) => id === "notes");
  assert.equal(entry?.declared?.kept_elsewhere, true);
  const why = failure(refused);
  assert.equal(why._tag, "SignInFailed");
  assert.equal(why.said?.id, "declared.kept-elsewhere");
  assert.equal(why.reason, "A key for this is already kept on this server.");
  assert.equal(accountsAfterRefusal, 0, "nothing is kept before the confirm");
  assert.equal(made.secrets.get("NOTES_SHARED_KEY"), "k-cy");
});

test("a new key for an account whose first service the person left out goes to the copy of the one that is on, never over a key someone else keeps", async () => {
  const who = { email: "cy@example.com", id: "u-cy" };
  provider.keys.set("k-cy", who);
  provider.keys.set("k-cy-new", who);
  const suite = { id: "notes-suite", name: "Notes suite" };
  const [first, second] = ["notes-a", "notes-b"].map((id) => ({
    description: { ...notes, id, name: id, suite },
    owner: "notes-worker",
    store_as: {
      readers: ["notes-worker"],
      secret: `${id.toUpperCase().replace("-", "_")}_COPY`,
    },
  }));
  const { made, run, within } = world(declarationsOf(first, second));
  const exit = await run(
    Effect.gen(function* secondCopy() {
      yield* registerDeclared;
      const { account } = yield* linkNewKeyLive
        .handler({ key: "k-cy", service: "notes-a" })
        .pipe(Effect.flatMap(asAccount));
      yield* leaveOutServicesLive.handler({
        account,
        left_out: ["notes-a"],
        service: "notes-suite",
      });
      const paste = { account, key: "k-cy-new", service: "notes-a" };
      const replaced = yield* linkNewKeyLive
        .handler(paste)
        .pipe(Effect.flatMap(asAccount));
      const copied = made.secrets.get("NOTES_B_COPY");
      made.secrets.set("NOTES_A_COPY", "someone-elses");
      made.secrets.set("NOTES_B_COPY", "someone-elses");
      const again = yield* Effect.exit(
        linkNewKeyLive.handler({ ...paste, key: "k-cy" })
      );
      return { again, copied, replaced };
    }).pipe(within)
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { again, copied, replaced } = exit.value;
  assert.deepEqual(replaced.services, ["notes-b"]);
  assert.equal(copied, "k-cy-new");
  assert.ok(Exit.isSuccess(again), String(again));
  assert.equal(made.secrets.get("NOTES_A_COPY"), "someone-elses");
  assert.equal(made.secrets.get("NOTES_B_COPY"), "someone-elses");
});

test("a key used once is kept only as its copy, also for an account that leaves its service out", async () => {
  const who = { email: "cy@example.com", id: "u-cy" };
  provider.keys.set("k-cy", who);
  provider.keys.set("tskey-once", who);
  const suite = { id: "notes-suite", name: "Notes suite" };
  const { made, run, within } = world(
    declarationsOf(
      { ...NOTES_ENTRY, description: { ...notes, suite } },
      // The same worker's, so the account's key would be taken for it too.
      {
        ...EXIT_ENTRY,
        description: { ...exitNode, suite },
        owner: "notes-worker",
        store_as: { readers: ["notes-worker"], secret: "TS_AUTH_KEY" },
      }
    )
  );
  const exit = await run(
    Effect.gen(function* once() {
      yield* registerDeclared;
      const { account } = yield* linkNewKeyLive
        .handler({ key: "k-cy", service: "notes" })
        .pipe(Effect.flatMap(asAccount));
      yield* leaveOutServicesLive.handler({
        account,
        left_out: ["network-join"],
        service: "notes-suite",
      });
      const before = yield* accountsOf("notes-suite");
      const given = yield* linkNewKeyLive.handler({
        account,
        key: "tskey-once",
        service: "network-join",
      });
      return { after: yield* accountsOf("notes-suite"), before, given };
    }).pipe(within)
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { after, before, given } = exit.value;
  assert.ok("given_at" in given, JSON.stringify(given));
  assert.equal(made.secrets.get("TS_AUTH_KEY"), "tskey-once");
  assert.deepEqual(after, before);
});

/** The two kinds of copy of one name: a key given once read by its owner, and a token nothing in iii reads. */
const ONE_NAME = [
  {
    entry: EXIT_ENTRY,
    key: "tskey-pasted",
    name: "TS_AUTH_KEY",
    readers: ["tailscale"],
    service: "network-join",
  },
  {
    entry: DNS_ENTRY,
    key: "k-dns-pasted",
    name: "DNS_API_TOKEN",
    readers: [],
    service: "dns",
  },
] as const;

test("a key kept by hand at a copy's one name that connect may read is said, refused without the person's yes, and replaced with it, for both kinds", async () => {
  provider.keys.set("k-dns-pasted", {
    email: "unused@example.com",
    id: "u-dns",
  });
  await Promise.all(
    ONE_NAME.map(async ({ entry, key, name, readers, service }) => {
      const { made, run, within } = world(declarationsOf(entry));
      made.secrets.set(name, "kept-by-hand");
      made.readersOf.set(name, readers);
      const exit = await run(
        Effect.gen(function* byHand() {
          yield* registerDeclared;
          const listed = yield* listServicesLive.handler({});
          const refused = yield* Effect.exit(
            linkNewKeyLive.handler({ key, service })
          );
          const kept = made.secrets.get(name);
          const { consent } = yield* replaceConsentLive.handler({ service });
          yield* linkNewKeyLive.handler({ key, replace: consent, service });
          return { kept, listed, refused };
        }).pipe(within)
      );
      assert.ok(Exit.isSuccess(exit), String(exit));
      const { kept, listed, refused } = exit.value;
      const row = listed.services.find(({ id }) => id === service)?.declared;
      assert.equal(row?.kept_elsewhere, true, service);
      assert.equal(row?.kept_unreadable, undefined, service);
      const why = failure(refused);
      assert.ok(why._tag === "SignInFailed");
      assert.equal(why.said?.id, "declared.kept-elsewhere");
      assert.equal(
        kept,
        "kept-by-hand",
        "nothing is written before the person's yes"
      );
      assert.equal(made.secrets.get(name), key, "the person's yes replaces it");
      assert.deepEqual(made.readersOf.get(name), readers);
    })
  );
});

test("a key kept at a copy's one name that connect may not read is said as one no paste replaces, and is never written or deleted, for both kinds", async () => {
  provider.keys.set("k-dns-pasted", {
    email: "unused@example.com",
    id: "u-dns",
  });
  await Promise.all(
    ONE_NAME.map(async ({ entry, key, name, service }) => {
      const { made, run, within } = world(declarationsOf(entry));
      made.secrets.set(name, "kept-by-hand");
      made.readersOf.set(name, ["someone-else"]);
      made.forbidden.add(name);
      const exit = await run(
        Effect.gen(function* unreadable() {
          yield* registerDeclared;
          const listed = yield* listServicesLive.handler({});
          const refused = yield* Effect.exit(
            linkNewKeyLive.handler({ key, service })
          );
          const { consent } = yield* replaceConsentLive.handler({ service });
          const withYes = yield* Effect.exit(
            linkNewKeyLive.handler({ key, replace: consent, service })
          );
          return { listed, refused, withYes };
        }).pipe(within)
      );
      assert.ok(Exit.isSuccess(exit), String(exit));
      const { listed, refused, withYes } = exit.value;
      const row = listed.services.find(({ id }) => id === service)?.declared;
      assert.equal(row?.kept_unreadable, true, service);
      assert.equal(row?.kept_elsewhere, undefined, service);
      for (const answer of [refused, withYes]) {
        const why = failure(answer);
        assert.ok(why._tag === "SignInFailed");
        assert.equal(why.said?.id, "declared.kept-unreadable", service);
        assert.equal(
          why.reason,
          "A key for this is already kept on this server, and this page can't replace it. Whoever runs this server needs to remove it first."
        );
      }
      assert.equal(made.secrets.get(name), "kept-by-hand");
      assert.deepEqual(made.readersOf.get(name), ["someone-else"]);
      assert.deepEqual(made.records("connect.accounts"), []);
    })
  );
});

test("a key given once that a script stored shows as given, and connect's own rounds neither take it over nor delete it; with nothing stored it is not given", async () => {
  const stored = world(declarationsOf(EXIT_ENTRY));
  stored.made.secrets.set("TS_AUTH_KEY", "kept-by-hand");
  stored.made.readersOf.set("TS_AUTH_KEY", ["tailscale"]);
  const empty = world(declarationsOf(EXIT_ENTRY));
  const drawn = async ({ run, within }: typeof stored) => {
    const exit = await run(
      Effect.gen(function* drawRow() {
        yield* registerDeclared;
        yield* syncDeclared();
        assert.deepEqual(yield* copies.list, [], "none is connect's own");
        return yield* listServicesLive.handler({});
      }).pipe(within)
    );
    assert.ok(Exit.isSuccess(exit), String(exit));
    return declaredStanding(rowOf(exit.value, [], "network-join"));
  };
  assert.equal(await drawn(stored), "unchecked");
  assert.equal(await drawn(empty), "available");
  assert.equal(stored.made.secrets.get("TS_AUTH_KEY"), "kept-by-hand");
  assert.deepEqual(stored.made.readersOf.get("TS_AUTH_KEY"), ["tailscale"]);
});

test("a stored key whose name is there but whose value cannot be read is said as not checked, never as not given", async () => {
  const { made, run, within } = world(declarationsOf(EXIT_ENTRY));
  made.secrets.set("TS_AUTH_KEY", "kept-by-hand");
  made.readersOf.set("TS_AUTH_KEY", ["tailscale"]);
  // The store answers who may read it, and times out on the value.
  made.refuseValues.add("TS_AUTH_KEY");
  const exit = await run(
    Effect.gen(function* halfAway() {
      yield* registerDeclared;
      const away = yield* listServicesLive.handler({});
      made.refuseValues.clear();
      return { away, back: yield* listServicesLive.handler({}) };
    }).pipe(within)
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const away = rowOf(exit.value.away, [], "network-join");
  assert.equal(away.declared?.keptUnknown, true);
  assert.equal(away.declared?.keptElsewhere, false);
  assert.equal(serviceFrom(away).note, KEPT_UNKNOWN);
  assert.deepEqual(declaredLines(away), [KEPT_UNKNOWN]);
  const back = rowOf(exit.value.back, [], "network-join");
  assert.equal(declaredStanding(back), "unchecked");
});

test("a stored value that cannot be the declared key is not given: the row says so, a paste still asks, and no answer holds it", async () => {
  const joinKey = {
    ...EXIT_ENTRY,
    value: { characters: "alphanumeric_dash", prefix: "join-key-" },
  };
  const stored = async (value: string) => {
    const { made, run, within } = world(declarationsOf(joinKey));
    made.secrets.set("TS_AUTH_KEY", value);
    made.readersOf.set("TS_AUTH_KEY", ["tailscale"]);
    const exit = await run(
      Effect.gen(function* drawAndPaste() {
        yield* registerDeclared;
        const listed = yield* listServicesLive.handler({});
        const refused = yield* Effect.exit(
          linkNewKeyLive.handler({
            key: "join-key-new",
            service: "network-join",
          })
        );
        return { listed, refused };
      }).pipe(within)
    );
    assert.ok(Exit.isSuccess(exit), String(exit));
    assert.ok(!JSON.stringify(exit.value).includes(value));
    // Whatever its shape, a key someone else stored is replaced only with the person's yes.
    assert.equal(signInKind(exit.value.refused), "kept_elsewhere");
    assert.equal(made.secrets.get("TS_AUTH_KEY"), value);
    return rowOf(exit.value.listed, [], "network-join");
  };
  const wrong = await stored("made-up-other-value");
  assert.equal(wrong.declared?.keptElsewhere, true);
  assert.equal(wrong.declared?.keptUnlike, true);
  assert.equal(declaredStanding(wrong), "attention");
  assert.deepEqual(declaredLines(wrong), [
    "The key kept here doesn't look like a key for Network join. Paste it again.",
  ]);
  // One a script stored with a line break after it is the key all the same.
  const fitting = await Promise.all(
    ["join-key-made-up", "join-key-made-up\n"].map(stored)
  );
  for (const right of fitting) {
    assert.equal(right.declared?.keptUnlike, undefined);
    assert.equal(declaredStanding(right), "unchecked");
  }
});

/**
 * Replace key on a DNS account, with `meanwhile` run between the first paste and the replacement:
 * the old key's name, whether the store still holds it, and the key the account points at after.
 */
const replacedWith = async (
  meanwhile: (
    old: string,
    account: string
  ) => Effect.Effect<void, unknown, IIIWorker>,
  newKey: string
) => {
  provider.keys.set("k-dns-guard-old", {
    email: "unused@example.com",
    id: "u-dns",
  });
  const { made, run, within } = world(declarationsOf(DNS_ENTRY));
  const exit = await run(
    Effect.gen(function* guarded() {
      yield* registerDeclared;
      const first = yield* linkNewKeyLive
        .handler({ key: "k-dns-guard-old", service: "dns" })
        .pipe(Effect.flatMap(asAccount));
      const [record] = yield* accountsOf("dns");
      assert.ok(
        record?.secret !== undefined,
        "the first paste made the account, with its key"
      );
      const old = record.secret.replace("secret://", "");
      yield* meanwhile(old, first.account);
      const replaced = yield* Effect.exit(
        linkNewKeyLive.handler({
          account: first.account,
          key: newKey,
          service: "dns",
        })
      );
      const after = (yield* accountsOf("dns")).find(
        ({ account }) => account === first.account
      );
      return { after: after?.secret, old, replaced };
    }).pipe(within)
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { after, old, replaced } = exit.value;
  return { after, kept: made.secrets.has(old), old, replaced };
};

/** The new key Replace key is given, one the service takes for the same zone. */
const NEW_DNS_KEY = "k-dns-guard-new";
provider.keys.set(NEW_DNS_KEY, { email: "unused@example.com", id: "u-dns" });

test("Replace key leaves the old key when another account still holds it", async () => {
  const { kept, replaced } = await replacedWith(
    (old) =>
      Effect.gen(function* shared() {
        const [record] = yield* accountsOf("dns");
        assert.ok(record);
        yield* saveAccount({
          ...record,
          account: "other",
          // Another zone: connect would refuse the same zone twice before the key is looked at.
          identity: { id: "zone-other", name: "other.example" },
          secret: `secret://${old}`,
        });
      }).pipe(Effect.orDie),
    NEW_DNS_KEY
  );
  assert.ok(Exit.isSuccess(replaced), String(replaced));
  assert.equal(kept, true);
});

test("Replace key leaves the old key when it is bound as an OAuth app's client secret", async () => {
  const { kept, replaced } = await replacedWith(
    (old) =>
      bindings
        .set(old, { origins: [base], purpose: "client", service: "dns" })
        .pipe(Effect.asVoid, Effect.orDie),
    NEW_DNS_KEY
  );
  assert.ok(Exit.isSuccess(replaced), String(replaced));
  assert.equal(kept, true);
});

test("Replace key leaves the old key while a call still reserves its name", async () => {
  const { kept, replaced } = await replacedWith(
    (old) =>
      bindings
        .set(old, { pending: true, service: "dns" })
        .pipe(Effect.asVoid, Effect.orDie),
    NEW_DNS_KEY
  );
  assert.ok(Exit.isSuccess(replaced), String(replaced));
  assert.equal(kept, true);
});

test("Replace key leaves the old key when it is bound to another service", async () => {
  const { kept, replaced } = await replacedWith(
    (old) =>
      bindings
        .set(old, { origins: [base], service: "notes" })
        .pipe(Effect.asVoid, Effect.orDie),
    NEW_DNS_KEY
  );
  assert.ok(Exit.isSuccess(replaced), String(replaced));
  assert.equal(kept, true);
});

test("Replace key with a key the service refuses leaves the old key, and the account still points at it", async () => {
  const { after, kept, old, replaced } = await replacedWith(
    () => Effect.void,
    "k-dns-nobody-knows"
  );
  assert.equal(signInKind(replaced), "key");
  assert.equal(kept, true);
  assert.equal(after, `secret://${old}`);
});

test("Replace key with a fresh key removes the old one: the guards above are what keep it", async () => {
  const { after, kept, old, replaced } = await replacedWith(
    () => Effect.void,
    NEW_DNS_KEY
  );
  assert.ok(Exit.isSuccess(replaced), String(replaced));
  assert.equal(kept, false);
  assert.notEqual(after, `secret://${old}`);
});

test("a saved key that replaces an account gone meanwhile is refused, and the account is not made again", async () => {
  provider.keys.set("k-dns-saved-gone", {
    email: "unused@example.com",
    id: "u-dns",
  });
  const { made, run, within } = world(declarationsOf(DNS_ENTRY));
  made.secrets.set("DNS_MAIN_KEY", "k-dns-saved-gone");
  const exit = await run(
    Effect.gen(function* savedGone() {
      yield* registerDeclared;
      return yield* Effect.exit(
        linkNewKeyLive.handler({ account: "not-here", service: "dns" })
      );
    }).pipe(within)
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(signInKind(exit.value), "busy");
  assert.deepEqual(made.records("connect.accounts"), []);
  assert.equal(made.secrets.get("DNS_MAIN_KEY"), "k-dns-saved-gone");
});

test("Replace key leaves a key the account held under a name connect did not make for it: a key saved on the page before", async () => {
  provider.keys.set("k-dns-saved", {
    email: "unused@example.com",
    id: "u-dns",
  });
  provider.keys.set("k-dns-new", { email: "unused@example.com", id: "u-dns" });
  const { made, run, within } = world(declarationsOf(DNS_ENTRY));
  made.secrets.set("DNS_MAIN_KEY", "k-dns-saved");
  const exit = await run(
    Effect.gen(function* saved() {
      yield* registerDeclared;
      const first = yield* linkNewKeyLive
        .handler({ service: "dns" })
        .pipe(Effect.flatMap(asAccount));
      return yield* linkNewKeyLive
        .handler({ account: first.account, key: "k-dns-new", service: "dns" })
        .pipe(Effect.flatMap(asAccount));
    }).pipe(within)
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(made.secrets.get("DNS_MAIN_KEY"), "k-dns-saved");
  assert.equal(made.secrets.get("DNS_API_TOKEN"), "k-dns-new");
});

test("a store that cannot say what a copy's one name holds is said as that, and a paste is tried as usual, never told to remove it", async () => {
  provider.keys.set("k-dns-pasted", {
    email: "unused@example.com",
    id: "u-dns",
  });
  const { made, run, within } = world(declarationsOf(DNS_ENTRY));
  made.secrets.set("DNS_API_TOKEN", "kept-by-hand");
  made.refuseReads.add("DNS_API_TOKEN");
  const exit = await run(
    Effect.gen(function* unknown() {
      yield* registerDeclared;
      const listed = yield* listServicesLive.handler({});
      const pasted = yield* Effect.exit(
        linkNewKeyLive.handler({ key: "k-dns-pasted", service: "dns" })
      );
      return { listed, pasted };
    }).pipe(within)
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { listed, pasted } = exit.value;
  const row = listed.services.find(({ id }) => id === "dns")?.declared;
  assert.equal(row?.kept_unknown, true);
  assert.equal(row?.kept_unreadable, undefined);
  const why = failure(pasted);
  assert.ok(why._tag === "SignInFailed");
  assert.notEqual(why.said?.id, "declared.kept-unreadable");
  assert.equal(made.secrets.get("DNS_API_TOKEN"), "kept-by-hand");
});

test("a copy connect wrote, written over since with a secret connect may not read, is said as kept and no paste replaces it", async () => {
  provider.keys.set("k-dns-first", {
    email: "unused@example.com",
    id: "u-dns",
  });
  provider.keys.set("k-dns-second", {
    email: "unused@example.com",
    id: "u-dns",
  });
  const { made, run, within } = world(declarationsOf(DNS_ENTRY));
  const exit = await run(
    Effect.gen(function* overwritten() {
      yield* registerDeclared;
      const first = yield* linkNewKeyLive
        .handler({ key: "k-dns-first", service: "dns" })
        .pipe(Effect.flatMap(asAccount));
      // Someone writes over connect's copy with a secret for another worker alone.
      made.secrets.set("DNS_API_TOKEN", "someone-elses");
      made.forbidden.add("DNS_API_TOKEN");
      const listed = yield* listServicesLive.handler({});
      const replaced = yield* Effect.exit(
        linkNewKeyLive.handler({
          account: first.account,
          key: "k-dns-second",
          service: "dns",
        })
      );
      return { listed, replaced };
    }).pipe(within)
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { listed, replaced } = exit.value;
  const row = listed.services.find(({ id }) => id === "dns")?.declared;
  assert.equal(row?.kept_unreadable, true);
  const why = failure(replaced);
  assert.ok(why._tag === "SignInFailed");
  assert.equal(why.said?.id, "declared.kept-unreadable");
  assert.equal(made.secrets.get("DNS_API_TOKEN"), "someone-elses");
});

test("a copy is taken back when the account goes, when the entry goes, and when its readers change", async () => {
  provider.keys.set("k-dee", { email: "dee@example.com", id: "u-dee" });
  provider.keys.set("k-eve", { email: "eve@example.com", id: "u-eve" });
  const first = declarationsOf(NOTES_ENTRY);
  const { made, run, within } = world(first);
  const exit = await run(
    Effect.gen(function* takenBack() {
      yield* registerDeclared;
      const dee = yield* linkNewKeyLive
        .handler({ key: "k-dee", service: "notes" })
        .pipe(Effect.flatMap(asAccount));
      yield* linkNewKeyLive.handler({ key: "k-eve", service: "notes" });
      const both = [...made.secrets.keys()].filter(
        (name) =>
          name.startsWith("NOTES_") && name.endsWith("_EXAMPLE_COM_COPY")
      );
      yield* removeAccountLive.handler({
        account: dee.account,
        service: "notes",
      });
      return { both };
    }).pipe(within)
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value.both.toSorted(), [
    "NOTES_DEE_EXAMPLE_COM_COPY",
    "NOTES_EVE_EXAMPLE_COM_COPY",
  ]);
  assert.equal(made.secrets.has("NOTES_DEE_EXAMPLE_COM_COPY"), false);
  assert.equal(made.secrets.get("NOTES_EVE_EXAMPLE_COM_COPY"), "k-eve");
  // Its readers changed: the copy is written again for nobody.
  const nobody = declarationsOf({
    ...NOTES_ENTRY,
    store_as: { readers: [], secret: "NOTES_{ACCOUNT}_COPY" },
  });
  const changed = await run(
    registerDeclared.pipe(
      Effect.provideService(Declared, nobody),
      Effect.provide(running(...ALL))
    )
  );
  assert.ok(Exit.isSuccess(changed), String(changed));
  assert.equal(made.secrets.get("NOTES_EVE_EXAMPLE_COM_COPY"), "k-eve");
  assert.deepEqual(made.readersOf.get("NOTES_EVE_EXAMPLE_COM_COPY"), []);
  // The entry gone: its copy is deleted at the next start.
  const gone = await run(
    registerDeclared.pipe(
      Effect.provideService(Declared, declarationsOf()),
      Effect.provide(running(...ALL))
    )
  );
  assert.ok(Exit.isSuccess(gone), String(gone));
  assert.equal(made.secrets.has("NOTES_EVE_EXAMPLE_COM_COPY"), false);
});

test("a declared sign-in's deliver is the declaration's: copied per account to its owner when it connects, renewed, and never a question for a person", async () => {
  provider.person = { email: "ada@example.com", id: "u-1" };
  const { made, run, within } = world(
    declarationsOf({ description: slack, owner: "slack" })
  );
  const exit = await run(
    Effect.gen(function* signedIn() {
      yield* operatorClients.set("slack", {
        client_id: "slack-app",
        signs_in_at: signsInAt(slack.auth),
      });
      yield* registerDeclared;
      yield* connect(provider, "work", slack).pipe(onPage);
      yield* syncDeclared();
      const first = made.secrets.get("SLACK_WORK_USER_TOKEN");
      // The token is renewed: the copy follows at the next sync.
      provider.expireAccessToken();
      yield* checkAccountLive.handler({ account: "work", service: "slack" });
      yield* syncDeclared();
      const states = yield* deliveryStates(slack);
      return { first, states };
    }).pipe(within)
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { first, states } = exit.value;
  assert.ok(first !== undefined && first !== "", "the copy was written");
  assert.deepEqual(made.readersOf.get("SLACK_WORK_USER_TOKEN"), ["slack"]);
  const grant = made.secrets.get(tokenName("slack", "work")) ?? "";
  assert.ok(grant.includes(made.secrets.get("SLACK_WORK_USER_TOKEN") ?? "-"));
  assert.notEqual(made.secrets.get("SLACK_WORK_USER_TOKEN"), first);
  assert.deepEqual(states, [], "no person's question for it");
});

test("connect::declared::status is a read for whoever runs the engine: internal, read-only, callable from the CLI", () => {
  const { callers, internal: hidden, readOnly } = declaredStatus;
  assert.equal(readOnly, true);
  assert.equal(hidden, true);
  assert.equal(callers, undefined);
});

test("a copy per account never writes over a key connect did not write: the paste says so, and a sign-in's copy waits", async () => {
  provider.keys.set("k-fay", { email: "fay@example.com", id: "u-fay" });
  provider.person = { email: "gus@example.com", id: "u-gus" };
  const { made, run, within } = world(
    declarationsOf(NOTES_ENTRY, { description: slack, owner: "slack" })
  );
  made.secrets.set("NOTES_FAY_EXAMPLE_COM_COPY", "someone-elses");
  made.secrets.set("SLACK_WORK_USER_TOKEN", "someone-elses-token");
  const exit = await run(
    Effect.gen(function* elsewhere() {
      yield* operatorClients.set("slack", {
        client_id: "slack-app",
        signs_in_at: signsInAt(slack.auth),
      });
      yield* registerDeclared;
      const pasted = yield* Effect.exit(
        linkNewKeyLive.handler({ key: "k-fay", service: "notes" })
      );
      yield* connect(provider, "work", slack).pipe(onPage);
      yield* syncDeclared();
      return { listed: yield* listServicesLive.handler({}), pasted };
    }).pipe(within)
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const why = failure(exit.value.pasted);
  assert.ok(why._tag === "SignInFailed");
  assert.equal(why.said?.id, "declared.kept-elsewhere");
  assert.equal(made.secrets.get("NOTES_FAY_EXAMPLE_COM_COPY"), "someone-elses");
  assert.equal(
    made.secrets.get("SLACK_WORK_USER_TOKEN"),
    "someone-elses-token"
  );
  const shown = exit.value.listed.services.find(({ id }) => id === "slack");
  // A name per account: the row says which account waits, not the row as a whole.
  assert.equal(shown?.declared?.kept_elsewhere, undefined);
  assert.deepEqual(shown?.declared?.kept_elsewhere_accounts, ["work"]);
});

/** A declared Slack whose copy's name holds a key connect did not write, with its app set. */
const keptElsewhereWorld = () => {
  const made = world(declarationsOf({ description: slack, owner: "slack" }));
  made.made.secrets.set("SLACK_WORK_USER_TOKEN", "someone-elses-token");
  const ready = Effect.gen(function* ready() {
    yield* operatorClients.set("slack", {
      client_id: "slack-app",
      signs_in_at: signsInAt(slack.auth),
    });
    yield* registerDeclared;
  });
  return { ...made, ready };
};

/** Start a sign-in of the account work, with or without the person's replace. */
const startWork = (replace: boolean) =>
  Effect.gen(function* started() {
    const signIns = yield* SignIns;
    return yield* signIns.start(
      slack,
      "work",
      [],
      undefined,
      true,
      undefined,
      false,
      replace ? "SLACK_WORK_USER_TOKEN" : undefined
    );
  }).pipe(onPage);

test("an obsolete tab confirmation leaves Replace available for the confirmed sign-in alone", async () => {
  provider.person = { email: "sam@example.com", id: "u-sam" };
  const { made, ready, run, within } = keptElsewhereWorld();
  const exit = await run(
    Effect.gen(function* confirmTab() {
      yield* ready;
      const input = { service: "slack", account: "work" };
      const { consent } = yield* replaceConsentLive.handler(input);
      const review = yield* signInTabLive.handler(input);
      assert.ok("confirm" in review);
      yield* signInTabLive
        .handler({ ...input, replace: consent, confirm: "stale" })
        .pipe(Effect.flip);
      const started = yield* signInTabLive.handler({
        ...input,
        replace: consent,
        confirm: review.confirm,
      });
      assert.ok("url" in started);
      assert.equal(
        made.secrets.get("SLACK_WORK_USER_TOKEN"),
        "someone-elses-token"
      );
      yield* (yield* SignIns).finish(provider.consent(started.url));
      assert.notEqual(
        made.secrets.get("SLACK_WORK_USER_TOKEN"),
        "someone-elses-token"
      );
    }).pipe(within)
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test("a sign-in the person said replace for writes its copy over the key kept elsewhere when it finishes", async () => {
  provider.person = { email: "hal@example.com", id: "u-hal" };
  const { made, ready, run, within } = keptElsewhereWorld();
  const exit = await run(
    Effect.gen(function* replaced() {
      yield* ready;
      const started = yield* startWork(true);
      // Nothing is written before the sign-in finishes.
      const before = made.secrets.get("SLACK_WORK_USER_TOKEN");
      yield* (yield* SignIns).finish(provider.consent(started.url));
      return before;
    }).pipe(within)
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value, "someone-elses-token");
  const copy = made.secrets.get("SLACK_WORK_USER_TOKEN") ?? "";
  assert.notEqual(copy, "someone-elses-token");
  assert.ok(
    (made.secrets.get(tokenName("slack", "work")) ?? "").includes(copy)
  );
  assert.deepEqual(made.readersOf.get("SLACK_WORK_USER_TOKEN"), ["slack"]);
});

test("without the person's replace a sign-in connects the account and writes no copy, and the row still says so", async () => {
  provider.person = { email: "ida@example.com", id: "u-ida" };
  const { made, ready, run, within } = keptElsewhereWorld();
  const exit = await run(
    Effect.gen(function* kept() {
      yield* ready;
      const started = yield* startWork(false);
      const { record } = yield* (yield* SignIns).finish(
        provider.consent(started.url)
      );
      return { listed: yield* listServicesLive.handler({}), record };
    }).pipe(within)
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.record.status, "connected");
  assert.equal(
    made.secrets.get("SLACK_WORK_USER_TOKEN"),
    "someone-elses-token"
  );
  const shown = exit.value.listed.services.find(({ id }) => id === "slack");
  // A name per account: the row says which account waits, not the row as a whole.
  assert.equal(shown?.declared?.kept_elsewhere, undefined);
  assert.deepEqual(shown?.declared?.kept_elsewhere_accounts, ["work"]);
});

test("one sign-in's replace is its own: another, started beside it or after it, never uses it", async () => {
  provider.person = { email: "jo@example.com", id: "u-jo" };
  const { made, ready, run, within } = keptElsewhereWorld();
  const exit = await run(
    Effect.gen(function* apart() {
      yield* ready;
      const signIns = yield* SignIns;
      const consented = yield* startWork(true);
      const plain = yield* startWork(false);
      // The one without it finishes first: the key kept elsewhere stays.
      yield* signIns.finish(provider.consent(plain.url));
      const afterPlain = made.secrets.get("SLACK_WORK_USER_TOKEN");
      // The consented one cannot finish over the account made meanwhile, and its yes goes with it.
      const stale = yield* Effect.exit(
        signIns.finish(provider.consent(consented.url))
      );
      const afterStale = made.secrets.get("SLACK_WORK_USER_TOKEN");
      // A sign-in with a yes of its own replaces it.
      const fresh = yield* startWork(true);
      yield* signIns.finish(provider.consent(fresh.url));
      const afterFresh = made.secrets.get("SLACK_WORK_USER_TOKEN");
      // Someone writes there again; a later sign-in without a yes of its own leaves it.
      made.secrets.set("SLACK_WORK_USER_TOKEN", "someone-elses-again");
      const later = yield* startWork(false);
      yield* signIns.finish(provider.consent(later.url));
      return { afterFresh, afterPlain, afterStale, stale };
    }).pipe(within)
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { afterFresh, afterPlain, afterStale, stale } = exit.value;
  assert.equal(afterPlain, "someone-elses-token");
  assert.ok(Exit.isFailure(stale));
  assert.equal(afterStale, "someone-elses-token");
  assert.notEqual(afterFresh, "someone-elses-token");
  assert.equal(
    made.secrets.get("SLACK_WORK_USER_TOKEN"),
    "someone-elses-again"
  );
});

/** A new attempt for work, as connect's page asks for one: its id. */
const attemptNow = Effect.gen(function* attemptNow() {
  const { url: started } = yield* signInLive.handler({
    account: "work",
    service: "slack",
  });
  return new URL(started).searchParams.get("attempt") ?? "";
});

test("a declared attempt remembers the chosen client even when it cannot start", async () => {
  const { ready, run, within } = keptElsewhereWorld();
  const exit = await run(
    Effect.gen(function* unavailableClient() {
      yield* ready;
      const { attempt, url } = yield* signInLive.handler({
        account: "work",
        client_ref: "missing",
        service: "slack",
      });
      assert.equal(new URL(url).searchParams.has("client_ref"), false);
      const page = yield* startPageLive.handler({
        ...POSTED,
        query_params: { attempt, go: "1" },
      });
      assert.equal(page.status_code, 502);
      yield* expectEnded(attempt, "slack", { key: "sign-in.client-not-set" });
    }).pipe(within)
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test("removing a declared service ends the pending link with its 410", async () => {
  const { ready, run, within } = keptElsewhereWorld();
  const exit = await run(
    Effect.gen(function* removed() {
      yield* ready;
      const attempt = yield* attemptNow;
      yield* services.remove("slack");
      const page = yield* startPageLive.handler({
        headers: {},
        query_params: { attempt },
      });
      assert.equal(page.status_code, 410);
      yield* expectEnded(attempt, "slack", { key: "sign-in.unavailable" });
    }).pipe(within)
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test("a declared sign-in begins only from the page: a bare start is refused whatever it says, and an attempt's link works once", async () => {
  provider.person = { email: "kai@example.com", id: "u-kai" };
  const { made, ready, run, within } = keptElsewhereWorld();
  const exit = await run(
    Effect.gen(function* page() {
      yield* ready;
      // A start no page began: a link, and a form posted with connect's own Origin, replace and all.
      const link = yield* startPageLive.handler({
        headers: {},
        query_params: { account: "work", service: "slack" },
      });
      const forged = yield* startPageLive.handler({
        ...POSTED,
        query_params: { account: "work", replace: "1", service: "slack" },
      });
      // The page's own start: a link that carries an attempt's id alone.
      const { url, attempt } = yield* signInLive.handler({
        account: "work",
        service: "slack",
      });
      assert.equal(new URL(url).searchParams.get("attempt"), attempt);
      yield* expectWaiting(attempt, "slack");
      const asked = yield* startPageLive.handler({
        headers: {},
        query_params: { attempt },
      });
      // Its button without the box: the sign-in starts, and replaces nothing.
      const plain = yield* startPageLive.handler({
        headers: {},
        query_params: { attempt, go: "1" },
      });
      const signIns = yield* SignIns;
      yield* signIns.finish(provider.consent(plain.headers?.location ?? ""));
      yield* expectEnded(attempt, "slack", { account: "work" });
      const untouched = made.secrets.get("SLACK_WORK_USER_TOKEN");
      // The same id again starts nothing.
      const reused = yield* startPageLive.handler({
        headers: {},
        query_params: { attempt, go: "1", replace: "1" },
      });
      // A new attempt whose link says replace, as a GET: no form posted it, so it replaces nothing.
      const linked = yield* startPageLive.handler({
        headers: {},
        query_params: { attempt: yield* attemptNow, go: "1", replace: "1" },
      });
      yield* signIns.finish(provider.consent(linked.headers?.location ?? ""));
      const afterLink = made.secrets.get("SLACK_WORK_USER_TOKEN");
      // A form posted though its page never asked: a yes to nothing.
      const unasked = yield* startPageLive.handler({
        ...POSTED,
        query_params: { attempt: yield* attemptNow, go: "1", replace: "1" },
      });
      yield* signIns.finish(provider.consent(unasked.headers?.location ?? ""));
      assert.equal(
        made.secrets.get("SLACK_WORK_USER_TOKEN"),
        "someone-elses-token"
      );
      // A new attempt, its page's form posted with the box ticked: this sign-in replaces it.
      const opened = yield* attemptNow;
      yield* startPageLive.handler({
        headers: {},
        query_params: { attempt: opened },
      });
      const ticked = yield* startPageLive.handler({
        ...POSTED,
        query_params: { attempt: opened, go: "1", replace: "1" },
      });
      yield* signIns.finish(provider.consent(ticked.headers?.location ?? ""));
      return { afterLink, asked, forged, link, reused, untouched, url };
    }).pipe(within)
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { afterLink, asked, forged, link, reused, untouched, url } = exit.value;
  assert.equal(afterLink, "someone-elses-token");
  for (const refused of [link, forged]) {
    assert.equal(refused.status_code, 403);
    assert.match(
      refused.body,
      /starts from the Connections page in iii&#39;s console/u
    );
  }
  assert.match(url, /\/connect\/start\?attempt=[\w-]{20,}$/u);
  assert.match(
    asked.body,
    /<input type="checkbox" name="replace" value="1"> A key for this is already kept on this server\. Replace it\?/u
  );
  assert.doesNotMatch(asked.body, /SLACK_WORK|someone-elses/u);
  assert.equal(untouched, "someone-elses-token");
  assert.equal(reused.status_code, 410);
  assert.notEqual(
    made.secrets.get("SLACK_WORK_USER_TOKEN"),
    "someone-elses-token"
  );
});

/** Sign the account in as this person, with or without replace. */
const signInAs = (account: string, email: string, replace: boolean) =>
  Effect.gen(function* signedIn() {
    provider.person = { email, id: `u-${account}` };
    const signIns = yield* SignIns;
    const started = yield* signIns.start(
      slack,
      account,
      [],
      undefined,
      true,
      undefined,
      false,
      replace
        ? `SLACK_${account.toUpperCase().replaceAll("-", "_")}_USER_TOKEN`
        : undefined
    );
    return yield* signIns.finish(provider.consent(started.url));
  }).pipe(onPage);

test("an account whose copy waits on a key kept elsewhere is named, not in use, beside a sibling that is; a replace puts it back", async () => {
  const { made, ready, run, within } = keptElsewhereWorld();
  const exit = await run(
    Effect.gen(function* rows() {
      yield* ready;
      yield* signInAs("work", "max@example.com", false);
      yield* signInAs("personal", "max.home@example.com", false);
      const blocked = yield* listServicesLive.handler({});
      const { accounts } = yield* listAccountsLive.handler({});
      yield* signInAs("work", "max@example.com", true);
      const replaced = yield* listServicesLive.handler({});
      const { accounts: since } = yield* listAccountsLive.handler({});
      return { accounts, blocked, replaced, since };
    }).pipe(within)
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { accounts, blocked, replaced, since } = exit.value;
  const before = blocked.services.find(({ id }) => id === "slack");
  assert.deepEqual(before?.declared?.kept_elsewhere_accounts, ["work"]);
  const row = rowOf(blocked, accounts, "slack");
  const work = row.accounts.find(({ account }) => account === "work");
  const personal = row.accounts.find(({ account }) => account === "personal");
  assert.ok(work && personal);
  assert.deepEqual(statusFrom(row, work), {
    fix: { does: "sign-in" },
    state: "needs_sign_in",
  });
  assert.equal(
    declaredAccountLine(row, work),
    "Another Slack key for this account is already on this server. Sign in again to replace it."
  );
  assert.equal(statusFrom(row, personal).state, "connected");
  assert.equal(declaredAccountLine(row, personal), undefined);
  // Replaced: the copy is written, and the account is in use, with no line.
  assert.notEqual(
    made.secrets.get("SLACK_WORK_USER_TOKEN"),
    "someone-elses-token"
  );
  const after = replaced.services.find(({ id }) => id === "slack");
  assert.equal(after?.declared?.kept_elsewhere_accounts, undefined);
  const again = rowOf(replaced, since, "slack");
  const workAgain = again.accounts.find(({ account }) => account === "work");
  assert.ok(workAgain);
  assert.equal(statusFrom(again, workAgain).state, "connected");
  assert.equal(declaredAccountLine(again, workAgain), undefined);
});

test("a plain HTTP 401 keeps its status in the link message even with a body refusal rule", async () => {
  assert.equal(
    await refusalOf(true, "unknown-key"),
    "Cloudflare DNS refused the key (HTTP 401). Check it was copied whole."
  );
});
