// A declared copy kept only on the person's allow (deliver_on_allow): the judge takes the entry
// or says why not by its code, the status says `deliver: "on_allow"`, nothing is copied before the
// person allows it on the Allow page for exactly that account and reader, the copy is taken back
// when any of that changes, a sign-in again as the same person keeps it, the page is reached on
// connect's tailnet address, and the service's accounts are used through no other door.
import assert from "node:assert/strict";

import { Effect, Exit, Option, Schema, Struct } from "effect";
import { CurrentInvocation, implement, serve } from "iii-effect";
import type { Invocation } from "iii-effect";
import { onTestFinished, test } from "vitest";

import { PublicUrl, signsInAt } from "../src/accounts.ts";
import { authGetTokenLive } from "../src/auth-token.ts";
import {
  configurationGet,
  configurationList,
  workersList,
} from "../src/callees.ts";
import { DeclaredEntry } from "../src/contracts.ts";
import type { OAuthService } from "../src/contracts.ts";
import { syncDeclared } from "../src/declared-copies.ts";
import { copies } from "../src/declared-copy-records.ts";
import { Declared, judge } from "../src/declared-entries.ts";
import type { Declarations } from "../src/declared-entries.ts";
import { BegunOnPage } from "../src/declared-gate.ts";
import { declaredStatusLive, registerDeclared } from "../src/declared.ts";
import { deliverAllowPageLive, deliverPageLive } from "../src/deliver-page.ts";
import { confirmDelivery } from "../src/deliver.ts";
import { checkBasics } from "../src/delivery-rules.ts";
import {
  listAccountsLive,
  removeAccountLive,
  requestLive,
  requestSecretLive,
  setDefaultAccountLive,
} from "../src/functions.ts";
import { linkNewKeyLive } from "../src/keys.ts";
import { operatorClients } from "../src/oauth.ts";
import { listServicesLive } from "../src/services.ts";
import { SignIns } from "../src/sign-in.ts";
import { tokenName } from "../src/token-store.ts";
import {
  declaredAccountLine,
  declaredAccountLook,
} from "../ui/src/declared.ts";
import { reconnectPlace } from "../ui/src/look.ts";
import { rowOffers } from "../ui/src/next-step.ts";
import { suitesOf } from "../ui/src/suites.ts";
import { makeWorld, open } from "./harness.ts";
import type { WorldOptions } from "./harness.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();

const slack: OAuthService = {
  ...provider.service,
  auth: { ...provider.service.auth, client: { type: "operator" } },
  id: "slack",
  name: "Slack",
};

const PER_ACCOUNT = "SLACK_{ACCOUNT}_USER_TOKEN";
const FIXED = "SLACK_TEAM_COPY";

const onAllow = (secret: string, reader = "slack", owner = reader) => ({
  deliver_on_allow: { reader, secret },
  description: slack,
  owner,
});

const readOf = (...entries: readonly unknown[]): Declarations => ({
  entries: judge(entries, true),
  file: "read",
  loopback: true,
  outcomes: new Map(),
  suiteRefused: new Map(),
  workerRefused: new Set(),
});

const running = serve(
  implement(workersList, () =>
    Effect.succeed({
      workers: ["slack", "slack-bot"].map((name) => ({
        name,
        status: "connected",
      })),
    })
  ),
  implement(configurationList, () => Effect.succeed({ configurations: [] })),
  implement(configurationGet, ({ id }) => Effect.succeed({ id, value: null }))
);

const under =
  (declarations: Declarations) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.provideService(Declared, declarations),
      Effect.provide(running)
    );

const tailnetAddress = (host: string, network: string) =>
  `https://${host}.${network}.ts.net`;
const ADDRESS = tailnetAddress("connect", "example");
const reviewFor = (account: string) => ({
  account,
  url: `${ADDRESS}/connect/deliver?service=slack&account=${account}`,
});
const OPERATOR = { "tailscale-user-login": "op@example.com" };

const world = (options: WorldOptions = {}) => {
  const made = makeWorld({
    public_address: ADDRESS,
    allow_logins: ["op@example.com"],
    deliver_to: { slack: ["slack"] },
    ...options,
  });
  const opened = open(made);
  onTestFinished(opened.close);
  return { made, run: opened.run };
};

const operatorApp = operatorClients.set("slack", {
  client_id: "slack-app",
  signs_in_at: signsInAt(slack.auth),
});

/** A sign-in begun on connect's page, as an attempt's link and sign-in-here begin one. */
const signInOnPage = (account: string, service = slack) =>
  Effect.gen(function* onPage() {
    const signIns = yield* SignIns;
    const started = yield* signIns
      .start(service, account, [], undefined, true)
      .pipe(Effect.provideService(BegunOnPage, true));
    return yield* signIns.finish(provider.consent(started.url));
  });

const accessOf = (made: ReturnType<typeof makeWorld>, account: string) =>
  /"access_token":"(?<token>[^"]+)"/u.exec(
    made.secrets.get(tokenName("slack", account)) ?? ""
  )?.groups?.token;

/** The page's question for one account: its status, body and the one-time token of its form. */
const ask = (account: string, headers: Record<string, string> = OPERATOR) =>
  deliverPageLive
    .handler({ headers, query_params: { account, service: "slack" } })
    .pipe(
      Effect.map((page) => ({
        ...page,
        offer:
          /offer=(?<token>[A-Za-z0-9_-]{32})/u.exec(page.body)?.groups?.token ??
          "",
      }))
    );

/** The person's answer: the form's POST, from `origin`, with the operator's login unless said. */
const answer = (
  offer: string,
  origin: string = ADDRESS,
  login: Record<string, string> = OPERATOR
) =>
  deliverAllowPageLive.handler({
    headers: { origin, "sec-fetch-site": "same-origin", ...login },
    query_params: { offer },
  });

/** Ask and answer, as a person on the page does. */
const allow = (account: string) =>
  Effect.flatMap(ask(account), (page) => answer(page.offer));

/** The declared row of slack, as connect::services::list answers it. */
const rowOf = Effect.gen(function* row() {
  const listed = yield* listServicesLive.handler({});
  return listed.services.find(({ id }) => id === "slack")?.declared;
});

const reasonOf = (...entries: readonly unknown[]) =>
  judge(entries, true).map(({ reason }) => reason);

test("the judge takes a deliver_on_allow entry, and refuses each misuse by its code", () => {
  const [taken] = judge([onAllow(PER_ACCOUNT)], true);
  assert.equal(taken?.reason, undefined);
  assert.deepEqual(taken?.handover, {
    onAllow: true,
    readers: ["slack"],
    secret: PER_ACCOUNT,
  });
  assert.deepEqual(reasonOf(onAllow(PER_ACCOUNT, "slack-bot", "slack")), [
    "on_allow_reader_not_owner",
  ]);
  assert.deepEqual(
    reasonOf({
      ...onAllow(PER_ACCOUNT),
      store_as: { readers: [], secret: "SLACK_OTHER_COPY" },
    }),
    ["on_allow_with_copy"]
  );
  assert.deepEqual(
    reasonOf({
      ...onAllow(PER_ACCOUNT),
      description: {
        ...slack,
        deliver: { secret: "SLACK_DELIVERED", worker: "slack" },
      },
    }),
    ["on_allow_with_copy"]
  );
  assert.deepEqual(reasonOf({ ...onAllow(FIXED), kind: "one_time" }), [
    "on_allow_one_time",
  ]);
  const machine = {
    ...onAllow("MACHINE_TOKEN"),
    description: {
      api: slack.api,
      auth: {
        auth_method: "basic",
        token_endpoint: `${slack.api.base_url}/token`,
        type: "client_credentials",
      },
      id: "machine",
      name: "Machine",
    },
  };
  assert.deepEqual(reasonOf(machine), ["store_as_auth"]);
  assert.deepEqual(reasonOf(onAllow("connect.slack")), ["store_as_name"]);
  assert.deepEqual(reasonOf(onAllow("IMPORT_SLACK")), ["store_as_name"]);
  assert.deepEqual(reasonOf(onAllow("SLACK_{ACCOUNT}_SECRET")), [
    "name_reserved",
  ]);
  assert.deepEqual(
    reasonOf(
      {
        description: { ...slack, id: "chat", name: "Chat" },
        owner: "chat",
        store_as: { readers: [], secret: "SLACK_WORK_USER_TOKEN" },
      },
      onAllow(PER_ACCOUNT)
    ),
    [undefined, "name_overlaps"]
  );
});

test("the status says an entry keeps its copy on the person's allow", async () => {
  const { run } = world();
  const exit = await run(
    Effect.gen(function* status() {
      yield* operatorApp;
      yield* registerDeclared;
      return yield* declaredStatusLive.handler({});
    }).pipe(under(readOf(onAllow(PER_ACCOUNT))))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value.services, [
    {
      deliver: "on_allow",
      id: "slack",
      outcome: "accepted",
      owner: "slack",
      owner_running: "yes",
    },
  ]);
});

test("nothing is copied before the Allow, which writes exactly the named secret for exactly the reader", async () => {
  provider.person = { email: "ada@example.com", id: "u-ada" };
  const { made, run } = world();
  const entry = readOf(onAllow(PER_ACCOUNT));
  const before = await run(
    Effect.gen(function* signedIn() {
      yield* operatorApp;
      yield* registerDeclared;
      yield* signInOnPage("work");
      yield* syncDeclared();
      const { accounts } = yield* listAccountsLive.handler({});
      const neutral = Effect.provideService(PublicUrl, {
        get: Effect.succeed("https://auth.example.com"),
        tailnet: Effect.succeed(""),
      });
      const listed = yield* listServicesLive.handler({}).pipe(neutral);
      const blocked = yield* ask("work").pipe(neutral);
      assert.equal(blocked.status_code, 403);
      assert.equal(blocked.offer, "");
      return {
        accounts,
        copied: yield* copies.list,
        listed,
        row: yield* rowOf.pipe(neutral),
      };
    }).pipe(under(entry))
  );
  assert.ok(Exit.isSuccess(before), String(before));
  assert.equal(made.secrets.has("SLACK_WORK_USER_TOKEN"), false);
  assert.deepEqual(before.value.copied, []);
  // A public address alone gives the person no Review link.
  assert.deepEqual(before.value.row?.review_accounts, [{ account: "work" }]);
  assert.equal(before.value.row?.sign_in_again_accounts, undefined);
  const suite = suitesOf(
    before.value.listed.services,
    before.value.accounts
  ).find(({ id }) => id === "slack");
  const work = suite?.accounts.find(({ account }) => account === "work");
  assert.ok(suite !== undefined && work !== undefined);
  assert.deepEqual(work.review, {});
  assert.deepEqual(declaredAccountLook(suite, work), {
    label: "Not in use yet",
    status: "error",
  });
  assert.match(
    declaredAccountLine(suite, work) ?? "",
    /possible only from the tailnet/u
  );
  // A Review is no sign-in: nothing to reconnect on its row.
  assert.equal(reconnectPlace(suite, work).onRow, false);
  const allowed = await run(
    Effect.gen(function* allowed() {
      const page = yield* ask("work");
      const done = yield* answer(page.offer);
      return { done, page, row: yield* rowOf };
    }).pipe(under(entry))
  );
  assert.ok(Exit.isSuccess(allowed), String(allowed));
  const { done, page, row } = allowed.value;
  assert.equal(page.status_code, 200);
  // The question names the reader and the account, never the secret.
  assert.match(page.body, /Let slack use your Slack sign-in\?/u);
  assert.doesNotMatch(page.body, /SLACK_WORK_USER_TOKEN|secret:\/\//u);
  assert.equal(done.status_code, 200);
  assert.doesNotMatch(done.body, /SLACK_WORK_USER_TOKEN|secret:\/\//u);
  assert.equal(
    made.secrets.get("SLACK_WORK_USER_TOKEN"),
    accessOf(made, "work")
  );
  assert.deepEqual(made.readersOf.get("SLACK_WORK_USER_TOKEN"), ["slack"]);
  assert.equal(row?.review_accounts, undefined);
  const kept = await run(copies.list);
  assert.ok(Exit.isSuccess(kept));
  assert.equal(kept.value.length, 1);
  const [record] = kept.value;
  assert.equal(record?.reviewed?.identity, "u-ada");
  assert.equal(record?.readers[0], "slack");
  assert.ok(
    record?.reviewed !== undefined && record.reviewed.account_id !== ""
  );
});

/** The account's sign-in as it comes back from a check that found someone else signed in. */
const signedInAs = (made: ReturnType<typeof makeWorld>, id: string) => {
  made.changeAccount("slack", "work", (stored) => ({
    ...stored,
    identity: { id, name: `${id}@example.com` },
  }));
};

test("an Allow for another account, another reader, or the same account signed in as someone else is refused", async () => {
  provider.person = { email: "bo@example.com", id: "u-bo" };
  const { made, run } = world();
  const entry = readOf(onAllow(PER_ACCOUNT));
  const otherEntry = readOf(onAllow(PER_ACCOUNT, "slack-bot"));
  const exit = await run(
    Effect.gen(function* refused() {
      yield* operatorApp;
      yield* registerDeclared;
      yield* signInOnPage("work");
      const nobody = yield* ask("nobody");
      // Asked for slack, answered once the entry names another reader.
      const asked = yield* ask("work");
      const otherReader = yield* Effect.andThen(
        registerDeclared,
        answer(asked.offer)
      ).pipe(under(otherEntry));
      yield* registerDeclared;
      // Asked for bo, answered once the account came back signed in as someone else.
      const again = yield* ask("work");
      yield* Effect.sync(() => {
        signedInAs(made, "u-cy");
      });
      const someoneElse = yield* answer(again.offer);
      return { nobody, otherReader, someoneElse };
    }).pipe(under(entry))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { nobody, otherReader, someoneElse } = exit.value;
  assert.equal(nobody.status_code, 400);
  assert.equal(nobody.offer, "");
  assert.equal(otherReader.status_code, 400);
  assert.match(otherReader.body, /asks for something else now/u);
  assert.equal(someoneElse.status_code, 400);
  assert.match(someoneElse.body, /signed in again as someone else/u);
  assert.equal(made.secrets.has("SLACK_WORK_USER_TOKEN"), false);
});

/** A world where work is signed in on the page as `person` and allowed, its copy written. */
const allowedWorld = async (secret: string, id: string) => {
  provider.person = { email: `${id}@example.com`, id };
  const opened = world();
  const exit = await opened.run(
    Effect.gen(function* allowedFirst() {
      yield* operatorApp;
      yield* registerDeclared;
      yield* signInOnPage("work");
      const done = yield* allow("work");
      assert.equal(done.status_code, 200, done.body);
    }).pipe(under(readOf(onAllow(secret))))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.ok(opened.made.secrets.has(secret.replace("{ACCOUNT}", "WORK")));
  return opened;
};

/** What is left of the allow and the copy, and the row's reviews, after `then`. */
const afterwards = async (
  opened: Awaited<ReturnType<typeof allowedWorld>>,
  entry: Declarations,
  removeFirst = false
) => {
  const exit = await opened.run(
    Effect.gen(function* after() {
      if (removeFirst) {
        yield* removeAccountLive.handler({ account: "work", service: "slack" });
      }
      yield* registerDeclared;
      return {
        allowed: (yield* copies.list).filter(
          (copy) => copy.reviewed !== undefined
        ).length,
        copied: (yield* copies.list).length,
        row: yield* rowOf,
      };
    }).pipe(under(entry))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  return exit.value;
};

test("the allow ends, and the copy is taken back, when the account is removed", async () => {
  const opened = await allowedWorld(PER_ACCOUNT, "u-dee");
  const left = await afterwards(opened, readOf(onAllow(PER_ACCOUNT)), true);
  assert.equal(opened.made.secrets.has("SLACK_WORK_USER_TOKEN"), false);
  assert.deepEqual([left.allowed, left.copied], [0, 0]);
});

test("the allow ends when the account is made again under the name, and Review is asked again", async () => {
  const opened = await allowedWorld(PER_ACCOUNT, "u-eve");
  opened.made.changeAccount("slack", "work", (stored) => ({
    ...stored,
    account_id: "made-again",
  }));
  const left = await afterwards(opened, readOf(onAllow(PER_ACCOUNT)));
  assert.equal(opened.made.secrets.has("SLACK_WORK_USER_TOKEN"), false);
  assert.deepEqual([left.allowed, left.copied], [0, 0]);
  assert.deepEqual(left.row?.review_accounts, [reviewFor("work")]);
});

test("an account that comes back signed in as someone else has its copy taken back", async () => {
  const opened = await allowedWorld(PER_ACCOUNT, "u-fay");
  signedInAs(opened.made, "u-gus");
  const left = await afterwards(opened, readOf(onAllow(PER_ACCOUNT)));
  assert.equal(opened.made.secrets.has("SLACK_WORK_USER_TOKEN"), false);
  assert.deepEqual([left.allowed, left.copied], [0, 0]);
  assert.deepEqual(left.row?.review_accounts, [reviewFor("work")]);
});

test("a sign-in again as the same person keeps the allow and renews the copy", async () => {
  const opened = await allowedWorld(PER_ACCOUNT, "u-hal");
  const first = opened.made.secrets.get("SLACK_WORK_USER_TOKEN");
  const exit = await opened.run(
    Effect.gen(function* samePerson() {
      yield* registerDeclared;
      yield* signInOnPage("work");
      return {
        allowed: (yield* copies.list).filter(
          (copy) => copy.reviewed !== undefined
        ).length,
        row: yield* rowOf,
      };
    }).pipe(under(readOf(onAllow(PER_ACCOUNT))))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const now = opened.made.secrets.get("SLACK_WORK_USER_TOKEN");
  assert.notEqual(now, first);
  assert.equal(now, accessOf(opened.made, "work"));
  assert.equal(exit.value.allowed, 1);
  assert.equal(exit.value.row?.review_accounts, undefined);
});

const changedEntry = async (changed: ReturnType<typeof onAllow>) => {
  const opened = await allowedWorld(PER_ACCOUNT, "u-ivy");
  const left = await afterwards(opened, readOf(changed));
  assert.equal(opened.made.secrets.has("SLACK_WORK_USER_TOKEN"), false);
  assert.equal(opened.made.secrets.has("SLACK_WORK_OTHER_TOKEN"), false);
  assert.deepEqual([left.allowed, left.copied], [0, 0]);
  assert.deepEqual(left.row?.review_accounts, [reviewFor("work")]);
};

test("the allow ends, and the copy is taken back, when the entry's secret changes", async () => {
  await changedEntry(onAllow("SLACK_{ACCOUNT}_OTHER_TOKEN"));
});

test("the allow ends, and the copy is taken back, when the entry's reader changes", async () => {
  await changedEntry(onAllow(PER_ACCOUNT, "slack-bot"));
});

test("the allow ends, and the copy is taken back, when the declaration is removed", async () => {
  const opened = await allowedWorld(PER_ACCOUNT, "u-jan");
  const left = await afterwards(opened, readOf());
  assert.equal(opened.made.secrets.has("SLACK_WORK_USER_TOKEN"), false);
  assert.deepEqual([left.allowed, left.copied], [0, 0]);
});

test("a fixed name is the default account's alone: Review only for it, and taken back when the default moves", async () => {
  provider.person = { email: "kit@example.com", id: "u-kit" };
  const { made, run } = world();
  const entry = readOf(onAllow(FIXED));
  const exit = await run(
    Effect.gen(function* fixed() {
      yield* operatorApp;
      yield* registerDeclared;
      yield* signInOnPage("work");
      provider.person = { email: "kit.home@example.com", id: "u-kit-home" };
      yield* signInOnPage("home");
      const first = yield* rowOf;
      const { accounts } = yield* listAccountsLive.handler({});
      const listed = yield* listServicesLive.handler({});
      const suite = suitesOf(listed.services, accounts).find(
        ({ id }) => id === "slack"
      );
      assert.ok(suite);
      assert.equal(rowOffers(suite), "none");
      const stale = yield* ask("work");
      const home = yield* ask("home");
      const done = yield* allow("work");
      const copied = made.secrets.get(FIXED);
      yield* setDefaultAccountLive.handler({
        account: "home",
        service: "slack",
      });
      return {
        allowed: (yield* copies.list).filter(
          (copy) => copy.reviewed !== undefined
        ).length,
        copied,
        done,
        first,
        home,
        moved: yield* rowOf,
        stale: yield* answer(stale.offer),
      };
    }).pipe(under(entry))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { allowed, copied, done, first, home, moved } = exit.value;
  assert.equal(first?.one_copy, true);
  assert.equal(exit.value.stale.status_code, 400);
  assert.deepEqual(first?.review_accounts, [reviewFor("work")]);
  assert.equal(home.status_code, 400);
  assert.match(home.body, /Only the default Slack account/u);
  assert.equal(done.status_code, 200);
  assert.equal(copied, accessOf(made, "work"));
  // The default moved: the copy is taken back and the new default is asked about.
  assert.equal(made.secrets.has(FIXED), false);
  assert.equal(allowed, 0);
  assert.deepEqual(moved?.review_accounts, [reviewFor("home")]);
});

test("Review links and the Allow form are on tailnet_url when set, and the answer is taken only from there", async () => {
  provider.person = { email: "lea@example.com", id: "u-lea" };
  const tailnet = tailnetAddress("box", "example");
  const { made, run } = world({
    public_address: "https://auth.example.com",
    tailnet_url: tailnet,
  });
  const exit = await run(
    Effect.gen(function* onTailnet() {
      yield* operatorApp;
      yield* registerDeclared;
      yield* signInOnPage("work");
      const row = yield* rowOf;
      const { accounts } = yield* listAccountsLive.handler({});
      const listed = yield* listServicesLive.handler({});
      const shown = suitesOf(listed.services, accounts)
        .find(({ id }) => id === "slack")
        ?.accounts.find(({ account }) => account === "work");
      const page = yield* ask("work");
      const fromPublic = yield* answer(page.offer, "https://auth.example.com");
      const afterPublic = made.secrets.has("SLACK_WORK_USER_TOKEN");
      const fromTailnet = yield* answer(page.offer, tailnet);
      return { afterPublic, fromPublic, fromTailnet, page, row, shown };
    }).pipe(under(readOf(onAllow(PER_ACCOUNT))))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { afterPublic, fromPublic, fromTailnet, page, row, shown } = exit.value;
  // The page's row offers Review at that address, and says nothing of the tailnet.
  assert.deepEqual(shown?.review, {
    url: `${tailnet}/connect/deliver?service=slack&account=work`,
  });
  assert.deepEqual(row?.review_accounts, [
    {
      account: "work",
      url: `${tailnet}/connect/deliver?service=slack&account=work`,
    },
  ]);
  assert.ok(
    page.body.includes(
      `action="${tailnet}/connect/deliver?offer=${page.offer}"`
    )
  );
  assert.equal(fromPublic.status_code, 403);
  assert.equal(afterPublic, false);
  assert.equal(fromTailnet.status_code, 200);
  assert.ok(made.secrets.has("SLACK_WORK_USER_TOKEN"));
});

test("Review links are on public_url when tailnet_url is unset and public_url is on a tailnet", async () => {
  provider.person = { email: "max@example.com", id: "u-max" };
  const publicAddress = tailnetAddress("connect", "another-example");
  const { run } = world({ public_address: publicAddress });
  const exit = await run(
    Effect.gen(function* onPublic() {
      yield* operatorApp;
      yield* registerDeclared;
      yield* signInOnPage("work");
      return yield* rowOf;
    }).pipe(under(readOf(onAllow(PER_ACCOUNT))))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value?.review_accounts, [
    {
      account: "work",
      url: `${publicAddress}/connect/deliver?service=slack&account=work`,
    },
  ]);
});

test("an Allow without a Tailscale login the operator allows writes nothing", async () => {
  provider.person = { email: "ned@example.com", id: "u-ned" };
  const { made, run } = world();
  const exit = await run(
    Effect.gen(function* noLogin() {
      yield* operatorApp;
      yield* registerDeclared;
      yield* signInOnPage("work");
      const strangerAsks = yield* ask("work", {});
      const page = yield* ask("work");
      const without = yield* answer(page.offer, undefined, {});
      const other = yield* answer(page.offer, undefined, {
        "tailscale-user-login": "someone@example.com",
      });
      return { other, strangerAsks, without };
    }).pipe(under(readOf(onAllow(PER_ACCOUNT))))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.strangerAsks.status_code, 403);
  assert.equal(exit.value.without.status_code, 403);
  assert.equal(exit.value.other.status_code, 403);
  assert.equal(made.secrets.has("SLACK_WORK_USER_TOKEN"), false);
});

test("a connect that does not know deliver_on_allow shows the row and copies nothing", async () => {
  provider.person = { email: "oli@example.com", id: "u-oli" };
  // An earlier connect's schema: the same entry without the field, which it ignores when it reads.
  const Earlier = Schema.Struct(
    Struct.omit(DeclaredEntry.fields, ["deliver_on_allow"])
  );
  const read = Schema.decodeUnknownSync(Earlier)(onAllow(PER_ACCOUNT));
  assert.equal("deliver_on_allow" in read, false);
  const { made, run } = world();
  const exit = await run(
    Effect.gen(function* earlier() {
      yield* operatorApp;
      yield* registerDeclared;
      yield* signInOnPage("work");
      yield* syncDeclared();
      return yield* rowOf;
    }).pipe(under(readOf(read)))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value?.readers, "no_copy");
  // Only the sign-in itself is kept: no copy, under any name, for any reader.
  assert.deepEqual(
    [...made.readersOf.keys()].filter((name) => name.startsWith("SLACK")),
    []
  );
});

test("Review needs a fresh sign-in when the original grant kept only requested scopes", async () => {
  provider.grantExtra = ["extra:read"];
  onTestFinished(() => {
    provider.grantExtra = [];
  });
  const { made, run } = world();
  const before = await run(
    Effect.gen(function* beforeReview() {
      yield* operatorApp;
      yield* registerDeclared;
      yield* signInOnPage("work");
    }).pipe(under(readOf({ description: slack, owner: "slack" })))
  );
  assert.ok(Exit.isSuccess(before), String(before));
  const after = await run(
    Effect.gen(function* requireReview() {
      yield* registerDeclared;
      const old = yield* ask("work");
      assert.equal(old.status_code, 400);
      assert.equal(old.offer, "");
      assert.match(old.body, /Reconnect/u);
      yield* signInOnPage("work");
      const fresh = yield* ask("work");
      assert.equal(fresh.status_code, 200);
      assert.match(fresh.body, /<code>extra:read<\/code>/u);
      assert.equal(made.secrets.has("SLACK_WORK_USER_TOKEN"), false);
      assert.equal((yield* answer(fresh.offer)).status_code, 200);
      assert.equal(made.secrets.has("SLACK_WORK_USER_TOKEN"), true);
    }).pipe(under(readOf(onAllow(PER_ACCOUNT))))
  );
  assert.ok(Exit.isSuccess(after), String(after));
});

/** Who asks: another worker, the reader itself, the console's page, and a call naming no worker. */
const callers = {
  browser: {
    function: undefined,
    invocation: undefined,
    worker: "browser:tab-1",
  },
  "no worker": undefined,
  other: { function: undefined, invocation: undefined, worker: "gateway" },
  reader: { function: undefined, invocation: undefined, worker: "slack" },
} satisfies Record<string, Invocation["caller"]>;

const as =
  (who: Invocation["caller"]) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.provideService(effect, CurrentInvocation, {
      caller: who,
      functionId: "test",
      invocationId: "test",
      within: undefined,
    });

const Said = Schema.Struct({ said: Schema.Struct({ id: Schema.String }) });
const saidOf = Schema.decodeUnknownOption(Said);

/** The tag a call failed with, its phrase when it says one, or what it answered. */
const outcome = <A, E extends { readonly _tag: string }, R>(
  effect: Effect.Effect<A, E, R>
) =>
  Effect.match(effect, {
    onFailure: (failed) =>
      Option.match(saidOf(failed), {
        onNone: () => failed._tag,
        onSome: ({ said }) => `${failed._tag}:${said.id}`,
      }),
    onSuccess: (value) => (value === null ? "null" : "answered"),
  });

test("an allowed service's accounts go through no other door, for any caller, the reader included", async () => {
  const opened = await allowedWorld(PER_ACCOUNT, "u-pia");
  const exit = await opened.run(
    Effect.gen(function* doors() {
      const seen: Record<string, readonly string[]> = {};
      for (const [name, who] of Object.entries(callers)) {
        seen[name] = [
          yield* outcome(
            requestLive
              .handler({
                account: "work",
                method: "GET",
                path: "/api/me",
                service: "slack",
              })
              .pipe(as(who))
          ),
          yield* outcome(
            requestSecretLive
              .handler({
                account: "work",
                method: "GET",
                path: "/api/me",
                service: "slack",
              })
              .pipe(as(who))
          ),
          yield* outcome(
            authGetTokenLive.handler({ provider: "slack::work" }).pipe(as(who))
          ),
          yield* outcome(
            authGetTokenLive.handler({ provider: "slack" }).pipe(as(who))
          ),
          yield* outcome(
            confirmDelivery(
              slack,
              {
                account: "work",
                secret: "SLACK_WORK_OTHER",
                suite: "slack",
                worker: "slack",
              },
              []
            ).pipe(as(who))
          ),
        ];
      }
      const delivery = yield* checkBasics("slack", {
        account: "work",
        secret: "SLACK_WORK_OTHER",
        suite: "slack",
        worker: "slack",
      });
      return { delivery, seen };
    }).pipe(under(readOf(onAllow(PER_ACCOUNT))))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const refused = "RequestRefused:declared.copy-only";
  for (const name of Object.keys(callers)) {
    assert.deepEqual(
      exit.value.seen[name],
      Array.from({ length: 5 }, () => refused),
      name
    );
  }
  assert.ok(Option.isSome(exit.value.delivery));
  assert.match(exit.value.delivery.value, /used only through the copy/u);
});

test("each account has its own Review and a one-time answer bound to the login", async () => {
  const { made, run } = world({
    allow_logins: ["op@example.com", "two@example.com"],
    deliver_to: {},
  });
  const exit = await run(
    Effect.gen(function* separate() {
      yield* operatorApp;
      yield* registerDeclared;
      provider.person = { email: "first@example.com", id: "first" };
      yield* signInOnPage("work");
      provider.person = { email: "second@example.com", id: "second" };
      yield* signInOnPage("personal");
      assert.deepEqual(
        (yield* rowOf)?.review_accounts
          ?.map(({ account }) => account)
          .toSorted(),
        ["personal", "work"]
      );
      const page = yield* ask("personal");
      const wrong = yield* answer(page.offer, undefined, {
        "tailscale-user-login": "two@example.com",
      });
      assert.equal(wrong.status_code, 403);
      assert.equal(made.secrets.has("SLACK_PERSONAL_USER_TOKEN"), false);
      assert.equal((yield* answer(page.offer)).status_code, 200);
      assert.equal((yield* answer(page.offer)).status_code, 400);
      assert.deepEqual((yield* rowOf)?.review_accounts, [reviewFor("work")]);
      assert.equal(made.secrets.has("SLACK_WORK_USER_TOKEN"), false);
      assert.equal(
        made.secrets.get("SLACK_PERSONAL_USER_TOKEN"),
        accessOf(made, "personal")
      );
      assert.equal((yield* allow("work")).status_code, 200);
      assert.equal(
        made.secrets.get("SLACK_WORK_USER_TOKEN"),
        accessOf(made, "work")
      );
      assert.equal((yield* rowOf)?.review_accounts, undefined);
      yield* removeAccountLive.handler({ account: "work", service: "slack" });
      assert.equal(made.secrets.has("SLACK_WORK_USER_TOKEN"), false);
      assert.equal(
        made.secrets.get("SLACK_PERSONAL_USER_TOKEN"),
        accessOf(made, "personal")
      );
      assert.deepEqual(
        (yield* copies.list).map(({ account }) => account),
        ["personal"]
      );
    }).pipe(under(readOf(onAllow(PER_ACCOUNT))))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test("a failed Allow for a pasted key grants no later write", async () => {
  const { made, run } = world();
  const key = "k-review";
  provider.keys.set(key, { email: "key@example.com", id: "key-user" });
  const entry = {
    ...onAllow(FIXED),
    description: {
      api: { base_url: slack.api.base_url },
      auth: { in: "header", name: "x-api-key", type: "api_key" },
      connecting: { key_from: { url: "https://example.com/keys" } },
      id: "slack",
      identity: { id: "id", name: "email", path: "/api/me" },
      name: "Slack",
    },
  };
  const exit = await run(
    Effect.gen(function* keyCopy() {
      yield* registerDeclared;
      yield* linkNewKeyLive.handler({ key, service: "slack" });
      const account = "key-example-com";
      assert.deepEqual((yield* rowOf)?.review_accounts, [reviewFor(account)]);
      assert.equal(made.secrets.has(FIXED), false);
      made.failNextWrite = true;
      const failed = yield* allow(account);
      assert.equal(failed.status_code, 503);
      assert.ok(!failed.body.includes(FIXED));
      yield* syncDeclared();
      assert.equal(made.secrets.has(FIXED), false);
      assert.deepEqual((yield* rowOf)?.review_accounts, [reviewFor(account)]);
      assert.equal((yield* allow(account)).status_code, 200);
      assert.equal(made.secrets.get(FIXED), key);
      // The TokenStore stand-in lists readers in addition to connect.
      assert.deepEqual(made.readersOf.get(FIXED), ["slack"]);
    }).pipe(under(readOf(entry)))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test("Review shows only the person's actual scopes from authed_user, escaped and bound to the answer", async () => {
  const service: OAuthService = {
    ...slack,
    auth: {
      ...slack.auth,
      scope_param: "user_scope",
      token_path: "authed_user",
    },
  };
  provider.slack = true;
  provider.grantExtra = ["channels:history,users:read", "<extra>&"];
  onTestFinished(() => {
    provider.slack = false;
    provider.grantExtra = [];
  });
  const { made, run } = world();
  const exit = await run(
    Effect.gen(function* actualScopes() {
      yield* operatorApp;
      yield* registerDeclared;
      yield* signInOnPage("work", service);
      const page = yield* ask("work");
      assert.equal(page.status_code, 200);
      assert.match(
        page.body,
        /<code>channels:history<\/code>, <code>users:read<\/code>/u
      );
      assert.match(page.body, /&lt;extra&gt;&amp;/u);
      assert.doesNotMatch(
        page.body,
        /<extra>|bot:only|bot-access|bot-refresh|access-\d+|refresh-\d+/u
      );
      assert.doesNotMatch(
        JSON.stringify(yield* listAccountsLive.handler({})),
        /channels:history|extra/u
      );
      provider.grantExtra = ["users:read"];
      yield* signInOnPage("work", service);
      assert.equal((yield* answer(page.offer)).status_code, 400);
      assert.equal(made.secrets.has("SLACK_WORK_USER_TOKEN"), false);
      assert.equal((yield* allow("work")).status_code, 200);
      assert.equal(
        made.secrets.get("SLACK_WORK_USER_TOKEN"),
        accessOf(made, "work")
      );
    }).pipe(under(readOf({ ...onAllow(PER_ACCOUNT), description: service })))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});
