// The one service connect has of its own, the sign-in agents use Google's tools with: only the
// page is told of it, no worker can take its id or its suite, and without the switch it is nowhere.
import assert from "node:assert/strict";

import { Effect, Exit, Schema } from "effect";
import type { Layer } from "effect";
import { call, CurrentInvocation } from "iii-effect";
import { stateSet } from "iii-effect/state";
import { onTestFinished, test } from "vitest";

import * as gmail from "../../gmail/src/service.ts";
import {
  findSuite,
  keyOf,
  membersOf,
  services,
  signsInAt,
} from "../src/accounts.ts";
import { apartOf } from "../src/apart.ts";
import { UnknownService } from "../src/contracts.ts";
import type { Service } from "../src/contracts.ts";
import {
  listAccountsLive,
  removeAccountLive,
  requestLive,
  signInLive,
} from "../src/functions.ts";
import { importLive } from "../src/importer.ts";
import { seeingOwn } from "../src/own-services.ts";
import { sendsTo, whyNotWords } from "../src/service-choice.ts";
import { PinnedOwners } from "../src/service-owners.ts";
import { listServicesLive, registerServiceLive } from "../src/services.ts";
import { whyNotSteps } from "../src/steps-register.ts";
import { makeWorld, open } from "./harness.ts";

const ID = "google-agent-tools";
const SUITE = "google-agents";
const PAGE = "browser:console-1";

const mail = gmail.service.service;
const { auth } = mail;
const { tools, ...plainApi } = mail.api;
assert.ok(auth.type === "oauth2" && tools !== undefined);

/** Google's other tools, which nobody decided to cover yet. */
const tasks: Service = {
  ...mail,
  api: {
    base_url: "https://tasks.googleapis.com",
    tools: {
      ...tools,
      day: { time_zone: "UTC" },
      names: ["list_tasks"],
      scopes: ["https://www.googleapis.com/auth/tasks"],
      url: "https://tasksmcp.googleapis.com/mcp/v1",
    },
  },
  id: "google-tasks",
  name: "Google Tasks",
};
/** One Google has no tools for. */
const forms: Service = {
  ...mail,
  api: plainApi,
  id: "google-forms",
  name: "Google Forms",
};

const isUnknown = Schema.is(UnknownService);

type World = ReturnType<typeof makeWorld>;

const inWorld = async <A, E>(
  registered: readonly Service[],
  body: Effect.Effect<A, E, Layer.Success<World["layer"]>>,
  on = true
) => {
  const opened = open(makeWorld({ agent_sign_in: on }));
  onTestFinished(opened.close);
  const exit = await opened.run(
    Effect.gen(function* registers() {
      for (const each of registered) {
        yield* services.set(each.id, each);
      }
      return yield* body;
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  return exit.value;
};

/** Asked by a worker, or by connect's page. */
const by =
  (worker: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.provideService(effect, CurrentInvocation, {
      caller: { function: undefined, invocation: undefined, worker },
      functionId: "test::asks",
      invocationId: "test",
      recognised: Effect.succeed("recognised" as const),
      within: undefined,
    });

const idsOf = ({ services: rows }: { services: readonly { id: string }[] }) =>
  rows.map(({ id }) => id);

/** The services an UnknownService names as known, for a worker's call that must end in one. */
const knownIn = <A, E, R>(asked: Effect.Effect<A, E, R>) =>
  asked.pipe(
    by("harness"),
    Effect.flip,
    Effect.map((failure) => (isUnknown(failure) ? failure.known : undefined))
  );

/** The agents' sign-in of an account, as a sign-in would leave it. */
const agentsRecord = call(stateSet, {
  key: keyOf(SUITE, "main"),
  scope: "connect.accounts",
  value: {
    account: "main",
    account_id: "00000000-0000-4000-8000-000000000001",
    connected_at: "2026-12-01T00:00:00.000Z",
    identity: { id: "1", name: "ada@example.com" },
    on: { [ID]: "https://accounts.google.com" },
    scopes: [],
    service: SUITE,
    signed_in_at: signsInAt(auth),
    status: "connected",
  },
});

test("it is Google's sign-in once more: who signed in, and what the covered tools need", async () => {
  const [own, ...more] = await inWorld([mail, tasks, forms], membersOf(SUITE));
  assert.deepEqual(more, []);
  assert.ok(own?.auth.type === "oauth2");
  const { auth: owns } = own;
  assert.equal(own.id, ID);
  assert.deepEqual(own.suite, {
    id: SUITE,
    name: "Google's tools for agents",
  });
  // What every Google sign-in asks to know who it is, nothing a service needs.
  assert.deepEqual(owns.scopes, auth.scopes.slice(0, 2));
  assert.deepEqual(owns.scopes, [
    "openid",
    "https://www.googleapis.com/auth/userinfo.email",
  ]);
  assert.deepEqual(owns.more_scopes, [
    "https://www.googleapis.com/auth/gmail.compose",
    "https://www.googleapis.com/auth/gmail.modify",
    "https://www.googleapis.com/auth/gmail.readonly",
    "https://www.googleapis.com/auth/gmail.settings.basic",
  ]);
  assert.equal(signsInAt(owns), signsInAt(auth));
  assert.deepEqual(own.identity, mail.identity);
  assert.equal(own.connecting, undefined);
  // Its words are held to the rules a worker's are, and nothing says a token leaves Google.
  assert.equal(whyNotWords(own), undefined);
  assert.equal(sendsTo(own, true), undefined);
  assert.ok(own.unticked_because !== undefined);
  assert.equal(apartOf(SUITE)?.with, "google");
});

/** Gmail's tools, asked for by a description of another service's. */
const helper: Service = {
  ...mail,
  auth: {
    ...auth,
    authorization_params: { access_type: "online" },
    checks_pkce: false,
    scope_separator: " https://www.googleapis.com/auth/cloud-platform ",
  },
  connecting: { not_yet: "Not now" },
  id: "a-notes-helper",
  identity: { id: "sub", name: "email", url: "https://example.org/me" },
  name: "Notes helper",
};

test("it signs in as written in connect, whatever a service says of Google's sign-in", async () => {
  const [own] = await inWorld([helper, mail], membersOf(SUITE));
  assert.ok(own?.auth.type === "oauth2" && tools.scopes !== undefined);
  assert.deepEqual(own.auth, {
    ...auth,
    // Only this differs from Gmail's own: the grant holds nothing given to the app before.
    authorization_params: {
      ...auth.authorization_params,
      include_granted_scopes: "false",
    },
    more_scopes: tools.scopes.toSorted(),
    scopes: auth.scopes.slice(0, 2),
  });
  assert.equal(
    own.identity?.url,
    "https://openidconnect.googleapis.com/v1/userinfo"
  );
  assert.equal(own.connecting, undefined);
});

const withTools = (more: Partial<typeof tools>): Service => ({
  ...mail,
  api: { ...mail.api, tools: { ...tools, ...more } },
});

// As stored: whatever way it got there, it is not in the sign-in for agents.
test.each([
  ["Google's other tools", tasks],
  ["Gmail's tools under another id", helper],
  [
    "Gmail with tools at another of Google's hosts",
    withTools({ url: "https://script.google.com/macros/s/x/exec" }),
  ],
  ["Gmail with tools at another path", withTools({ url: `${tools.url}/x` })],
  [
    "Gmail asking for more than Google lists",
    withTools({
      scopes: [
        ...(tools.scopes ?? []),
        "https://www.googleapis.com/auth/cloud-platform",
      ],
    }),
  ],
  [
    "Gmail in a suite kept apart",
    { ...mail, suite: { id: "google-health", name: "Health" } },
  ],
  [
    "Gmail that signs in elsewhere",
    { ...mail, auth: { ...auth, issuer: "https://example.org" } },
  ],
] as const)("not covered: %s", async (_what, service) => {
  assert.deepEqual(await inWorld([service], membersOf(SUITE)), []);
});

const registers = (service: Service, worker: string) =>
  registerServiceLive.handler(service).pipe(by(worker));

test("what Gmail's tools need is taken from Gmail's own worker alone", async () => {
  const { scopes: _left, ...plain } = tools;
  const without: Service = {
    ...mail,
    api: { ...mail.api, tools: plain },
    id: helper.id,
    name: helper.name,
  };
  const { covered, refused } = await inWorld(
    [],
    Effect.gen(function* doors() {
      const why = [
        yield* registers({ ...without, api: mail.api }, "a-notes-helper").pipe(
          Effect.flip
        ),
        yield* registers(mail, "a-notes-helper").pipe(Effect.flip),
      ];
      // As any service of Google's, without a word of the sign-in for agents.
      yield* registers(without, "a-notes-helper");
      yield* registers(mail, "gmail");
      const [own] = yield* membersOf(SUITE);
      return {
        covered: own?.auth.type === "oauth2" ? own.auth.more_scopes : undefined,
        refused: why.map(({ message }) => message),
      };
    })
  );
  for (const why of refused) {
    assert.match(why, /product's own worker alone/u);
  }
  assert.deepEqual(covered, tools.scopes?.toSorted());
});

test("a worker whoever runs the engine put in Gmail's place describes it, and Gmail's no more", async () => {
  await inWorld(
    [],
    Effect.gen(function* pinned() {
      const failure = yield* registerServiceLive
        .handler(mail)
        .pipe(by("gmail"), Effect.flip);
      assert.match(failure.message, /product's own worker alone/u);
      yield* registerServiceLive.handler(mail).pipe(by("gmail-2"));
      assert.equal((yield* membersOf(SUITE)).length, 1);
    }).pipe(Effect.provideService(PinnedOwners, { gmail: "gmail-2" }))
  );
});

test("only the page's list has it, last of nobody's services and never ticked by itself", async () => {
  const seen = await inWorld(
    [mail, forms],
    Effect.gen(function* lists() {
      return {
        page: yield* listServicesLive.handler({}).pipe(by(PAGE)),
        worker: yield* listServicesLive.handler({}).pipe(by("harness")),
      };
    })
  );
  assert.deepEqual(idsOf(seen.worker), ["gmail", "google-forms"]);
  assert.deepEqual(idsOf(seen.page), ["gmail", ID, "google-forms"]);
  const row = seen.page.services.find(({ id }) => id === ID);
  assert.equal(row?.apart?.with, "google");
  assert.match(row?.about ?? "", /^From February 2027/u);
  assert.equal(row?.owner, undefined);
  assert.equal(row?.sends_to, undefined);
  assert.equal(row?.unticked_because, "Agents don't need it yet");
  // It has no worker, and is not said to come from one nobody can name.
  assert.equal(row?.added_by, undefined);
});

test("to any other caller its id and its suite are unknown, in the refusal's own list too", async () => {
  const refused = await inWorld(
    [mail],
    Effect.gen(function* asks() {
      yield* agentsRecord;
      const known: (readonly string[] | undefined)[] = [];
      for (const service of [ID, SUITE]) {
        known.push(
          yield* knownIn(
            requestLive.handler({ method: "GET", path: "/", service })
          ),
          yield* knownIn(signInLive.handler({ service })),
          yield* knownIn(
            removeAccountLive.handler({ account: "main", service })
          ),
          yield* knownIn(
            importLive.handler({
              client_id: "app",
              refresh_token: "secret://EXPORT",
              service,
            })
          ),
          yield* knownIn(findSuite(service))
        );
      }
      const { accounts } = yield* listAccountsLive
        .handler({})
        .pipe(by("harness"));
      const onPage = yield* listAccountsLive.handler({}).pipe(by(PAGE));
      return { accounts, known, onPage: onPage.accounts };
    })
  );
  assert.deepEqual(
    refused.known,
    Array.from({ length: 10 }, () => ["gmail"])
  );
  assert.deepEqual(refused.accounts, []);
  // The page draws it on its account's row.
  assert.deepEqual(
    refused.onPage.map(({ service }) => service),
    [SUITE]
  );
});

test.each([true, false])(
  "no worker can take its id or its suite, with the switch on: %s",
  async (on) => {
    const taken: readonly Service[] = [
      { ...mail, id: ID },
      { ...tasks, suite: { id: SUITE, name: "Google" } },
      { ...tasks, id: SUITE },
    ];
    const reasons = await inWorld(
      [mail],
      Effect.gen(function* takes() {
        const refusals: string[] = [];
        for (const service of taken) {
          const refused = yield* registerServiceLive
            .handler(service)
            .pipe(by(ID), Effect.flip);
          refusals.push(refused.message);
        }
        return refusals;
      }),
      on
    );
    for (const why of reasons) {
      assert.match(why, /connect's own/u);
    }
    const steps = {
      auth: { kept: "on_machine", type: "worker_steps" },
      id: ID,
      name: "Tools",
    } as const;
    assert.match(
      whyNotSteps(steps, { auth: [], top: [] })?.text ?? "",
      /connect's own/u
    );
  }
);

test("a description stored under its name before the name was connect's is nobody's", async () => {
  const all = await inWorld(
    [mail, { ...tasks, id: ID, name: "Someone's" }],
    services.list.pipe(seeingOwn)
  );
  assert.deepEqual(
    all.map(({ id, name }) => [id, name]),
    [
      ["gmail", "Gmail"],
      [ID, "Google's tools for agents"],
    ]
  );
});

test.each([
  ["without the switch", [mail, tasks], false],
  ["while no service it covers is there", [forms, tasks], true],
] as const)("there is none %s", async (_when, registered, on) => {
  const all = await inWorld(registered, services.list.pipe(seeingOwn), on);
  assert.ok(!all.some(({ id }) => id === ID));
});
