// A Google whose APIs nobody switched on: the sign-in goes through and says who it is, and every API
// answers 403 SERVICE_DISABLED. The account says which services cannot work and names the page that
// switches exactly those on, by the descriptions the Google workers register themselves.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { test } from "vitest";

import * as gmail from "../../gmail/src/service.ts";
import * as calendar from "../../google-calendar/src/service.ts";
import * as contacts from "../../google-contacts/src/service.ts";
import * as docs from "../../google-docs/src/service.ts";
import * as drive from "../../google-drive/src/service.ts";
import { findAccount, services } from "../src/accounts.ts";
import { askApisOf, askDueApis } from "../src/api-states.ts";
import { signsIn } from "../src/contracts.ts";
import type { Service } from "../src/contracts.ts";
import { nextFirstCheck } from "../src/first-checks.ts";
import {
  checkAccountLive,
  listAccountsLive,
  requestLive,
} from "../src/functions.ts";
import { googleErrors, suites } from "../src/kit.ts";
import { operatorClients } from "../src/oauth-clients.ts";
import { sayingOf } from "../src/said.ts";
import { whyNot } from "../src/services.ts";
import { SignIns } from "../src/sign-in.ts";
import { row, stage } from "./proof-stage.ts";
import type { Reply } from "./proof-stage.ts";

const PROJECT = "415104041262";
const GOOGLE = [
  gmail.service,
  calendar.service,
  contacts.directory,
  contacts.service,
  docs.service,
  drive.service,
].map(({ service }) => service);
const IDS = GOOGLE.map(({ id }) => id).toSorted();
const API_OF = new Map(
  GOOGLE.map(({ api, id }) => [id, api.switch?.name ?? assert.fail(id)])
);

/** Google's refusal by an API that is off (https://google.aip.dev/193). */
const DISABLED: Reply = {
  body: {
    error: {
      code: 403,
      details: [
        {
          "@type": "type.googleapis.com/google.rpc.ErrorInfo",
          domain: "googleapis.com",
          metadata: { consumer: `projects/${PROJECT}` },
          reason: "SERVICE_DISABLED",
        },
      ],
      message: "The API has not been used in this project before.",
      status: "PERMISSION_DENIED",
    },
  },
  status: 403,
};
/** The same as the older APIs say it. */
const NOT_CONFIGURED: Reply = {
  body: { error: { code: 403, errors: [{ reason: "accessNotConfigured" }] } },
  status: 403,
};
const NOT_ALLOWED: Reply = {
  body: { error: { code: 403, status: "PERMISSION_DENIED" } },
  status: 403,
};
const who = (name: string): Reply => ({
  body: { email: `${name}@example.com`, sub: name },
});
const FOUND: Reply = { body: {} };

const google = (api: (url: URL) => Reply = () => DISABLED) => {
  const world = stage();
  // Google's own ID token would name Google: who signed in is asked of userinfo.
  world.answers.idToken = false;
  const say = (next: (url: URL) => Reply, person = "ada") => {
    world.answers.at = (url) =>
      url.pathname === "/v1/userinfo" ? who(person) : next(url);
  };
  say(api);
  return { ...world, say };
};

/** Signs in for these services, and asks what a sign-in's end has asked. */
const signIn = (
  wanted: readonly Service[] = GOOGLE,
  clientId = `${PROJECT}-made-up.apps.googleusercontent.com`,
  account = "main"
) =>
  Effect.gen(function* signsInTo() {
    yield* Effect.all(
      wanted.map((service) => services.set(service.id, service))
    );
    yield* operatorClients.set("google", { client_id: clientId });
    const [first] = wanted;
    assert.ok(first !== undefined && signsIn(first));
    const sign = yield* SignIns;
    const url = yield* sign.begin(
      first,
      account,
      wanted.map(({ id }) => id)
    );
    const state = new URL(url).searchParams.get("state") ?? "";
    yield* sign.finish({ code: "example", state });
    return yield* askApisOf(yield* nextFirstCheck, "due");
  });

const offNow = row.pipe(Effect.map(({ apis_off: off }) => off));
const checkNow = checkAccountLive.handler({
  account: "main",
  service: "google",
});
const pageFor = (ids: readonly string[], project = PROJECT) => {
  const names = new Set(ids.flatMap((id) => API_OF.get(id) ?? []));
  return `https://console.cloud.google.com/flows/enableapi?apiid=${[...names].toSorted((a, b) => a.localeCompare(b)).join(",")}&project=${project}`;
};

test("a sign-in to a Google whose APIs are all off says so of every service, with one page for them all", async () => {
  const { run } = google();
  await run(
    Effect.gen(function* allOff() {
      assert.equal(yield* signIn(), true);
      const account = yield* row;
      assert.deepEqual(account.services, IDS);
      assert.deepEqual(account.apis_off, { services: IDS, url: pageFor(IDS) });
      // The sign-in itself works: nothing asks the person to do it again.
      assert.deepEqual(
        [account.status, account.proof, account.trouble],
        ["connected", "proved", undefined]
      );
    })
  );
});

test("Check now asks every API again: the page names those still off, and nothing once all are on", async () => {
  const { asked, run, say } = google();
  await run(
    Effect.gen(function* switchedOn() {
      yield* signIn();
      say(({ hostname }) =>
        hostname === "docs.googleapis.com" ? NOT_CONFIGURED : FOUND
      );
      const some = yield* checkNow;
      assert.deepEqual("apis_off" in some && some.apis_off, {
        services: ["google-docs"],
        url: pageFor(["google-docs"]),
      });
      // Nothing has the id Docs is asked for: the API that says so is on.
      say(() => ({ status: 404 }));
      asked.length = 0;
      yield* checkNow;
      assert.equal(yield* offNow, undefined);
      // Who is signed in, and one read for each API: Contacts' two services share theirs.
      assert.equal(asked.length, 1 + new Set(API_OF.values()).size);
    })
  );
});

test.for<readonly [string, Reply]>([
  ["403 without that code", NOT_ALLOWED],
  ["401", { status: 401 }],
  ["429", { status: 429 }],
  ["500", { status: 500 }],
  ["nothing", { thrown: "silent" }],
])(
  "an API that answers %s says nothing of whether it is on, nor of the sign-in",
  async ([, other]) => {
    const { run, say } = google(() => other);
    await run(
      Effect.gen(function* saysNothing() {
        yield* signIn();
        assert.equal(yield* offNow, undefined);
        say(() => DISABLED);
        yield* checkNow;
        say(() => other);
        yield* checkNow;
        const account = yield* row;
        assert.deepEqual(account.apis_off?.services, IDS);
        assert.equal(account.status, "connected");
      })
    );
  }
);

test("the page switches on what every account of the app lacks, whichever row it is opened from", async () => {
  const { run, say } = google();
  await run(
    Effect.gen(function* twoAccounts() {
      yield* signIn([gmail.service.service]);
      say(() => DISABLED, "grace");
      yield* signIn([drive.service.service], undefined, "work");
      const { accounts } = yield* listAccountsLive.handler({});
      const url = pageFor(["gmail", "google-drive"]);
      assert.deepEqual(
        accounts.map((each) => "apis_off" in each && each.apis_off),
        [
          { services: ["gmail"], url },
          { services: ["google-drive"], url },
        ]
      );
    })
  );
});

test("a worker's own request that finds the API off says so at once, and one that goes through takes it back", async () => {
  const { run, say } = google(() => FOUND);
  await run(
    Effect.gen(function* byUse() {
      yield* signIn();
      assert.equal(yield* offNow, undefined);
      const send = requestLive.handler({
        method: "GET",
        path: "/gmail/v1/users/me/messages",
        service: "gmail",
      });
      say(() => DISABLED);
      assert.equal((yield* send).status, 403);
      assert.deepEqual((yield* offNow)?.services, ["gmail"]);
      say(() => FOUND);
      yield* send;
      assert.equal(yield* offNow, undefined);
    })
  );
});

test("by itself, one that is off is asked again within a quarter of an hour, and one that is on once a day", async () => {
  const { asked, run, say } = google(({ hostname }) =>
    hostname === "gmail.googleapis.com" ? DISABLED : FOUND
  );
  await run(
    Effect.gen(function* byItself() {
      yield* signIn();
      asked.length = 0;
      yield* TestClock.adjust("14 minutes");
      assert.equal(yield* askDueApis, false);
      assert.deepEqual(asked, []);
      say(() => FOUND);
      yield* TestClock.adjust("1 minute");
      assert.equal(yield* askDueApis, true);
      assert.deepEqual(asked, ["/gmail/v1/users/me/profile"]);
      assert.equal(yield* offNow, undefined);
      asked.length = 0;
      yield* TestClock.adjust("23 hours");
      assert.equal(yield* askDueApis, false);
      assert.deepEqual(asked, []);
      yield* TestClock.adjust("2 hours");
      yield* askDueApis;
      assert.equal(asked.length, new Set(API_OF.values()).size);
    })
  );
});

test("an answer for the sign-in before, or a service turned off since, says nothing of the account", async () => {
  const { run } = google();
  await run(
    Effect.gen(function* since() {
      yield* signIn();
      const before = yield* findAccount("google", "main");
      assert.notEqual(before.api_states, undefined);
      // Signed in anew: another app's project may have them on.
      const sign = yield* SignIns;
      assert.ok(signsIn(gmail.service.service));
      const url = yield* sign.begin(gmail.service.service, "main");
      const state = new URL(url).searchParams.get("state") ?? "";
      yield* sign.finish({ code: "example", state });
      assert.equal(yield* offNow, undefined);
    })
  );
});

test("without a project in the app's client ID there is no page to open, and it is still said", async () => {
  const { run } = google();
  await run(
    Effect.gen(function* noProject() {
      yield* signIn([gmail.service.service], "made-up-client");
      assert.deepEqual(yield* offNow, { services: ["gmail"] });
    })
  );
});

test("a description's switch is refused where its codes, read or page could not work", () => {
  const good = suites.google({
    base_url: "https://gmail.googleapis.com",
    id: "gmail",
    name: "Gmail",
    scopes: ["https://mail.google.com/"],
  });
  const { switch: api } = good.api;
  assert.ok(api !== undefined);
  assert.equal(whyNot(good), undefined);
  for (const bad of [
    { ...api, off: [] },
    { ...api, off: ["NOT_DECLARED"] },
    { ...api, name: "Gmail API&project=1" },
    { ...api, read: { path: "https://elsewhere.example.com" } },
    { ...api, page: "https://console.cloud.google.com/apis" },
    { ...api, page: "http://console.example.com/?apis={apis}" },
  ]) {
    const said = whyNot({ ...good, api: { ...good.api, switch: bad } });
    assert.equal(
      said === undefined ? undefined : sayingOf(said).id,
      "services.api-switch",
      JSON.stringify(bad)
    );
  }
  assert.ok(api.off.every((code) => googleErrors.codes.includes(code)));
});
