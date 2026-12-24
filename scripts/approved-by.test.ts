import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { afterAll, test } from "vitest";

import { offeredToAgents } from "./approved-by.ts";
import { exitsSince } from "./on-behalf-ratchet.ts";
import { onBehalfProblems, unmarkedWrites } from "./on-behalf.ts";
import type { ActsFor, Context } from "./on-behalf.ts";
import { actsFor, namedContracts } from "./worker-contracts.ts";

/** A backend write behind the messages hub, as the layer's factory defines it. */
const backend = (fields: Partial<ActsFor> = {}): ActsFor => ({
  approvedBy: "messages::send",
  calledBy: undefined,
  callers: undefined,
  describes: false,
  errors: "{}",
  event: false,
  id: "messages-bridges::send",
  keeps: undefined,
  name: "send",
  onBehalf: "sends",
  readOnly: false,
  refuses: undefined,
  ...fields,
});

/** The hub function, which asks the person. */
const hubFn = (fields: Partial<ActsFor> = {}): ActsFor => ({
  approvedBy: undefined,
  calledBy: undefined,
  callers: undefined,
  keeps: undefined,
  describes: true,
  errors: '{"_tag":{"const":"NeedsPersonApproval"}}',
  event: false,
  id: "messages::send",
  name: "send",
  onBehalf: "sends",
  readOnly: false,
  refuses: undefined,
  ...fields,
});

const HUB_SOURCE = `export const sendLive = implement(send, (input) =>
  Effect.gen(function* () {
    yield* requirePersonApproval(send);
    return yield* call(backendOf(input).send, input);
  })
);`;

/** The backend's handler with `body` inside its generator, the contract read off a module. */
const served = (body: string) =>
  `import * as c from "./contracts.ts";\nexport const sendLive = implement(c.send, (input) =>\n  Effect.gen(function* () {\n${body}\n  })\n);`;

const FROM_HUB = served(
  '    yield* fromHub("bridges");\n    return yield* client.send(input);'
);

const context = (fields: Partial<Context> = {}): Context => ({
  barred: () => false,
  callees: new Map(),
  exposed: () => false,
  hub: (id) =>
    id === "messages::send" ? { fn: hubFn(), source: HUB_SOURCE } : undefined,
  ...fields,
});

test("a backend write that refuses every caller but its hub first, behind a hub that asks, passes", () => {
  assert.deepEqual(onBehalfProblems([backend()], FROM_HUB, context()), []);
  // It needs no NeedsPersonApproval failure or describe line of its own: the hub's are shown.
  assert.deepEqual(
    onBehalfProblems(
      [backend({ describes: false, errors: "{}" })],
      FROM_HUB,
      context()
    ),
    []
  );
  // The logger may come first, as before an approval.
  assert.deepEqual(
    onBehalfProblems(
      [backend()],
      served(
        '    const log = yield* EvlogLogger;\n    log.set({ chat: input.chat });\n    yield* fromHub("bridges");\n    return yield* client.send(input);'
      ),
      context()
    ),
    []
  );
});

test("a hub no agent can call asks nobody, so nothing is approved by it", () => {
  const onBehalf = "deletes_for_good";
  const hub = hubFn({ calledBy: "The person, on its page", onBehalf });
  const problems = onBehalfProblems(
    [backend({ onBehalf })],
    FROM_HUB,
    context({ hub: () => ({ fn: hub, source: HUB_SOURCE }) })
  );
  assert.equal(problems.length, 1);
  assert.match(
    problems[0] ?? "",
    /approvedBy messages::send, which says calledBy and so asks nobody/u
  );
});

test("home's fromLayer refuses every caller but the layer, as fromHub does", () => {
  assert.deepEqual(
    onBehalfProblems(
      [backend()],
      served("    yield* fromLayer();\n    return yield* client.send(input);"),
      context()
    ),
    []
  );
  // Named but not called first, it is the same miss as fromHub's.
  assert.equal(
    onBehalfProblems(
      [backend()],
      served("    yield* client.send(input);\n    yield* fromLayer();"),
      context()
    ).length,
    1
  );
});

test("a backend handler that does not refuse other callers first is named", () => {
  for (const [body, says] of [
    [
      "    return yield* client.send(input);",
      /it does `return yield\* client\.send/u,
    ],
    [
      '    const sent = yield* client.send(input);\n    yield* fromHub("bridges");',
      /it does `const sent = yield\* client\.send/u,
    ],
    [
      '    yield* fromHub("bridges").pipe(Effect.ignore);',
      /it follows the check with `\.pipe\(Effect\.ignore\)`/u,
    ],
    // iii-effect's callerIs only answers a boolean, so alone it refuses nothing.
    [
      "    yield* callerIs((w) => w === 'messages');",
      /it does `yield\* callerIs/u,
    ],
    ["", /it never checks its caller/u],
  ] as const) {
    const problems = onBehalfProblems([backend()], served(body), context());
    assert.equal(problems.length, 1, body);
    assert.match(
      problems[0] ?? "",
      /does not refuse every caller but the hub's worker first/u
    );
    assert.match(problems[0] ?? "", says, body);
  }
  // Without any handler.
  assert.match(
    onBehalfProblems([backend()], "", context())[0] ?? "",
    /no handler implement\(send, …\) is in its source/u
  );
});

test("a hub that is missing, marked otherwise, approved elsewhere or not asking first is named", () => {
  const withHub = (fn: ActsFor, source = HUB_SOURCE) =>
    onBehalfProblems(
      [backend()],
      FROM_HUB,
      context({ hub: () => ({ fn, source }) })
    );
  assert.match(
    onBehalfProblems([backend()], FROM_HUB, context({ hub: () => {} }))[0] ??
      "",
    /approvedBy messages::send, which no worker of this repository defines/u
  );
  assert.match(
    withHub(hubFn({ onBehalf: "spends" }))[0] ?? "",
    /which is marked "spends", not "sends"/u
  );
  assert.match(
    withHub(hubFn({ onBehalf: "sends_to_person" }))[0] ?? "",
    /which is marked "sends_to_person", not "sends"/u
  );
  assert.match(
    withHub(hubFn({ approvedBy: "other::send" }))[0] ?? "",
    /which is itself approvedBy other::send/u
  );
  const [late] = withHub(
    hubFn(),
    "export const sendLive = implement(send, (input) =>\n  Effect.gen(function* () {\n    yield* call(backend.send, input);\n    yield* requirePersonApproval(send);\n  })\n);"
  );
  assert.match(late ?? "", /which does not pass its own check/u);
  assert.match(late ?? "", /does not ask for the person's approval first/u);
});

test("a backend write agents are offered is named; a deny or no allow keeps it from them", () => {
  assert.match(
    onBehalfProblems(
      [backend()],
      FROM_HUB,
      context({ exposed: () => true })
    )[0] ?? "",
    /iii-permissions\.yaml offers it to agents/u
  );
  // Without what check-worker.ts knows, every function counts as offered and no hub is found.
  assert.equal(onBehalfProblems([backend()], FROM_HUB).length, 2);
  const offered = offeredToAgents(
    'version: 1\nrules:\n  - "!messages-bridges::send"\n  - function: "messages-bridges::chats::*"\n    action: deny\n  - "messages-bridges::*"\n'
  );
  assert.equal(offered("messages-bridges::send"), false);
  assert.equal(offered("messages-bridges::edit"), true);
  assert.equal(offered("messages-bridges::chats::leave"), false);
  assert.equal(
    offeredToAgents("version: 1\nrules: []\n")("messages-bridges::send"),
    false
  );
});

test("unsupported structured rules do not count as agent allows", () => {
  const offered = offeredToAgents(
    "version: 1\nrules:\n  - function: messages-bridges::send\n    action: allow\n    modes: [full]\n  - function: messages-bridges::edit\n    action: permit\n"
  );
  assert.equal(offered("messages-bridges::send"), false);
  assert.equal(offered("messages-bridges::edit"), false);
});

test("approvedBy beside the person's approval, or on any mark but a send, spend or act, is named", () => {
  assert.match(
    onBehalfProblems(
      [backend()],
      served(
        '    yield* fromHub("bridges");\n    yield* requirePersonApproval(c.send);\n    return yield* client.send(input);'
      ),
      context()
    )[0] ?? "",
    /asks for the person's approval itself/u
  );
  for (const onBehalf of ["nobody_else", "sends_to_person"] as const) {
    assert.deepEqual(
      onBehalfProblems([backend({ onBehalf })], FROM_HUB, context()),
      [
        `messages-bridges::send is approvedBy messages::send, but is marked "${onBehalf}"; only a send, spend, physical act or deletion for good is approved at a hub. Fix: drop approvedBy`,
      ]
    );
  }
});

test("a backend write is marked: it is no unmarked write, and leaves the baseline by saying it sends", () => {
  assert.deepEqual(unmarkedWrites([backend()]), []);
  const base = {
    backlog: { "messages-bridges": ["messages-bridges::send"] },
    sendsOrSpends: {},
  };
  const { problems } = exitsSince(
    base,
    { backlog: {}, sendsOrSpends: {} },
    new Map([
      [
        "messages-bridges::send",
        { event: false, onBehalf: "sends", readOnly: false, refuses: false },
      ],
    ]),
    { base: [], head: [] }
  );
  assert.deepEqual(problems, []);
});

// A backend worker in Messages' shape: the layer's factory, and the worker re-exporting its result.
const fixture = mkdtempSync(path.join(tmpdir(), "approved-by-"));
afterAll(() => {
  rmSync(fixture, { force: true, recursive: true });
});

test("contracts destructured from a factory's result are read with approvedBy", async () => {
  const contract = pathToFileURL(
    path.join(import.meta.dirname, "../packages/iii-effect/src/contract.ts")
  ).href;
  writeFileSync(
    path.join(fixture, "backend.ts"),
    `import { Schema } from "${import.meta.resolve("effect")}";
import { defineFunction } from "${contract}";
const Text = Schema.Struct({ text: Schema.String });
const write = (backend: string, suffix: string, onBehalf: "sends" | "nobody_else") =>
  defineFunction({
    description: "A backend write.",
    id: \`messages-\${backend}::\${suffix}\`,
    input: Text,
    internal: true,
    onBehalf,
    output: Text,
    ...(onBehalf === "sends" ? { approvedBy: \`messages::\${suffix}\` } : {}),
  });
export const backendContracts = (backend: string) => ({
  markUnread: write(backend, "chats::mark-unread", "nobody_else"),
  markRead: write(backend, "chats::mark-read", "sends"),
  send: write(backend, "send", "sends"),
});
`
  );
  mkdirSync(path.join(fixture, "src"));
  writeFileSync(
    path.join(fixture, "src/contracts.ts"),
    'import { backendContracts } from "../backend.ts";\nexport const { send, markRead, markUnread } = backendContracts("bridges");\n'
  );
  const named = await namedContracts(fixture);
  const read = named.map(actsFor);
  assert.deepEqual(
    read.map(({ approvedBy, id, name, onBehalf }) => ({
      approvedBy,
      id,
      name,
      onBehalf,
    })),
    [
      {
        approvedBy: "messages::chats::mark-read",
        id: "messages-bridges::chats::mark-read",
        name: "markRead",
        onBehalf: "sends",
      },
      {
        approvedBy: undefined,
        id: "messages-bridges::chats::mark-unread",
        name: "markUnread",
        onBehalf: "nobody_else",
      },
      {
        approvedBy: "messages::send",
        id: "messages-bridges::send",
        name: "send",
        onBehalf: "sends",
      },
    ]
  );
  // A module's exports come sorted by name.
  const send = read.at(-1);
  assert.ok(send);
  assert.deepEqual(onBehalfProblems([send], FROM_HUB, context()), []);
});
