// The page's writes that carry something pasted (ui/src/state.ts), while the console's own
// connection is down. Nothing is sent. Keys must be pasted again after reconnecting.
// The other writes can still send the value in their holder.
import assert from "node:assert/strict";

import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import type * as AsyncResult from "effect/reactivity/AsyncResult";
import type * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { fakeConsole } from "iii-effect-ui/testing";
import type { FakeConnection } from "iii-effect-ui/testing";
import { test } from "vitest";

import { sample } from "../ui/fixtures/sample.ts";
import { NOT_CONNECTED } from "../ui/src/failure-words.ts";
import {
  announcement,
  checkImportHere,
  giveInput,
  importHere,
  linkKeyHere,
  pastedOnce,
  problems,
  saveApp,
} from "../ui/src/state.ts";
import type { PastedOnce } from "../ui/src/state.ts";
import { suitesOf } from "../ui/src/suites.ts";
import type { SuiteRow } from "../ui/src/suites.ts";

const suite = (id: string): SuiteRow => {
  const found = suitesOf(sample.services, sample.accounts, sample.clients).find(
    (each) => each.id === id
  );
  assert.ok(found, `the sample has a ${id} suite`);
  return found;
};

/** The writes that carry a pasted value. */
const WRITES = new Set([
  "connect::clients::add",
  "connect::accounts::link-new-key",
  "connect::inputs::set",
]);

const DOWN = ["disconnected", "connecting", "reconnecting", "failed"] as const;

/** What connect answers each write with, by function. */
const ANSWERS = new Map<string, unknown>([
  [
    "connect::clients::add",
    {
      accounts_bound: [],
      client_id: "zd-app",
      client_ref: "c123",
      default: true,
      secret_set: true,
      name: "Office",
      redirect_uri: "https://engine.example.com:3111/connect/callback",
      services: ["zendesk"],
      state: "set",
      suite: "zendesk",
    },
  ],
  [
    "connect::accounts::import-check",
    {
      account: "home",
      checks: [],
      ready: true,
      replaces: false,
      rotating: false,
      service: "google",
    },
  ],
  ["connect::accounts::link-new-key", sample.accounts[0]],
  [
    "connect::inputs::set",
    { account: "main", input: "token", service: "notes" },
  ],
  ["connect::accounts::list", { accounts: sample.accounts }],
  ["connect::clients::list", { clients: sample.clients }],
  ["connect::services::list", { services: sample.services }],
]);

/** A console whose connection is `state`, answering every write as connect would. */
const consoleIn = (state: FakeConnection["state"]) =>
  fakeConsole((functionId) => ANSWERS.get(functionId), { state });

/** Waits until a write the page set has landed or failed. */
const settled = async (
  registry: AtomRegistry.AtomRegistry,
  atom: Atom.Atom<AsyncResult.AsyncResult<unknown, unknown>>
) =>
  await Effect.runPromise(
    Effect.exit(
      AtomRegistry.getResult(registry, atom, { suspendOnWaiting: true })
    )
  );

/** One pasted value's write, by the suite it is for. */
interface Pasted {
  readonly name: string;
  readonly suite: string;
  readonly value: string;
  readonly write: (
    registry: AtomRegistry.AtomRegistry,
    holder: PastedOnce
  ) => Promise<void>;
}

const KEY: Pasted = {
  name: "a key",
  suite: "notes",
  value: "k-pasted-notes-key",
  write: async (registry, key) => {
    registry.set(linkKeyHere, {
      key,
      service: "notes",
      suite: suite("notes"),
    });
    await settled(registry, linkKeyHere);
  },
};

const RETAINED: readonly Pasted[] = [
  {
    name: "an app's client secret",
    suite: "zendesk",
    value: "zd-pasted-secret",
    write: async (registry, secret) => {
      registry.set(saveApp, {
        clientId: "zd-app",
        name: "Office",
        secret,
        suite: suite("zendesk"),
      });
      await settled(registry, saveApp);
    },
  },
  {
    name: "an input's file",
    suite: "notes",
    value: "LS0tLS1CRUdJTiBwYXN0ZWQgZmlsZS0tLS0t",
    write: async (registry, fileBase64) => {
      registry.set(giveInput, {
        account: "main",
        fileBase64,
        input: "token",
        label: "the token",
        service: "notes",
        suite: suite("notes"),
        who: "ada@example.com",
      });
      await settled(registry, giveInput);
    },
  },
  {
    name: "an input's reference",
    suite: "notes",
    value: "secret://INPUT__NOTES__MAIN__TOKEN",
    write: async (registry, secret) => {
      registry.set(giveInput, {
        account: "main",
        input: "token",
        label: "the token",
        secret,
        service: "notes",
        suite: suite("notes"),
        who: "ada@example.com",
      });
      await settled(registry, giveInput);
    },
  },
];

const PASTED = [KEY, ...RETAINED];

const offlineProblem = (each: Pasted) =>
  each === KEY ? `${NOT_CONNECTED} Paste the key again.` : NOT_CONNECTED;

test("while the console is not connected, every paste is refused and keys are cleared", async () => {
  const states = [...DOWN, "Connected", 42, null];
  await Promise.all(
    states.flatMap((state) =>
      PASTED.map(async (each) => {
        const console = consoleIn(state);
        const registry = console.registry();
        registry.set(problems, { [each.suite]: "an earlier failure" });
        const holder = pastedOnce(each.value);
        await each.write(registry, holder);
        const at = `${each.name}, ${JSON.stringify(state)}`;
        assert.deepEqual(console.calls, [], at);
        assert.equal(holder.value, each === KEY ? undefined : each.value, at);
        assert.deepEqual(
          registry.get(problems),
          { [each.suite]: offlineProblem(each) },
          at
        );
        assert.equal(registry.get(announcement), null, at);
      })
    )
  );
});

test("before the console has said anything, a pasted value is refused too", async () => {
  await Promise.all(
    PASTED.map(async (each) => {
      const console = fakeConsole(() => sample.accounts[0], {
        firesOnSubscribe: false,
      });
      const registry = console.registry();
      const holder = pastedOnce(each.value);
      await each.write(registry, holder);
      assert.deepEqual(console.calls, [], each.name);
      assert.equal(
        holder.value,
        each === KEY ? undefined : each.value,
        each.name
      );
      assert.deepEqual(registry.get(problems), {
        [each.suite]: offlineProblem(each),
      });
    })
  );
});

test("after reconnecting only a fresh paste can send a key", async () => {
  const console = consoleIn("reconnecting");
  const registry = console.registry();
  const holder = pastedOnce(KEY.value);
  await KEY.write(registry, holder);
  console.connection("connected");
  await KEY.write(registry, holder);
  assert.equal(console.calls.length, 0);
  assert.equal(registry.get(problems)[KEY.suite], "Paste the key again.");

  const fresh = crypto.randomUUID();
  const replacement = pastedOnce(fresh);
  await KEY.write(registry, replacement);
  const sent = console.calls.filter(({ functionId }) => WRITES.has(functionId));
  assert.equal(sent.length, 1);
  assert.ok(JSON.stringify(sent[0]?.payload).includes(fresh));
  assert.ok(replacement.value === undefined);
  assert.equal(registry.get(problems)[KEY.suite], undefined);
});

test("after reconnecting, app and input writes send the retained value once and empty its holder", async () => {
  await Promise.all(
    RETAINED.map(async (each) => {
      const console = consoleIn("reconnecting");
      const registry = console.registry();
      const holder = pastedOnce(each.value);
      await each.write(registry, holder);
      assert.equal(console.calls.length, 0, each.name);
      console.connection("connected");
      await each.write(registry, holder);
      const sent = console.calls.filter(({ functionId }) =>
        WRITES.has(functionId)
      );
      assert.equal(sent.length, 1, each.name);
      assert.ok(JSON.stringify(sent[0]?.payload).includes(each.value));
      assert.equal(holder.value, undefined, each.name);
      assert.equal(registry.get(problems)[each.suite], undefined, each.name);
    })
  );
});

test("a key saved on the page before, or an app without a secret, is refused without a call too", async () => {
  const console = consoleIn("disconnected");
  const registry = console.registry();
  registry.set(linkKeyHere, { service: "notes", suite: suite("notes") });
  await settled(registry, linkKeyHere);
  registry.set(saveApp, {
    clientId: "zd-app",
    name: "Office",
    suite: suite("zendesk"),
  });
  await settled(registry, saveApp);
  assert.deepEqual(console.calls, []);
  assert.deepEqual(registry.get(problems), {
    notes: NOT_CONNECTED,
    zendesk: NOT_CONNECTED,
  });
});

const IMPORT = {
  clientId: "google-app",
  refreshToken: "secret://IMPORT_GOOGLE_HOME",
} as const;

/** What a form is shown when a write it ran fails: the failure's message. */
const formSees = (exit: Exit.Exit<unknown, unknown>) => {
  assert.ok(Exit.isFailure(exit));
  const failure = Option.getOrUndefined(Cause.findErrorOption(exit.cause));
  return failure instanceof Error ? failure.message : undefined;
};

test("an import's dry run and the import itself, while not connected, send nothing and tell the form", async () => {
  const google = suite("google");
  await Promise.all(
    DOWN.map(async (state) => {
      const console = consoleIn(state);
      const registry = console.registry();
      registry.set(checkImportHere, { ...IMPORT, suite: google });
      const checked = await settled(registry, checkImportHere);
      registry.set(importHere, { ...IMPORT, suite: google });
      const imported = await settled(registry, importHere);
      assert.equal(formSees(checked), NOT_CONNECTED, state);
      assert.equal(formSees(imported), NOT_CONNECTED, state);
      assert.deepEqual(console.calls, [], state);
      assert.equal(registry.get(announcement), null);
    })
  );
});

test("an import's dry run, once connected, goes to connect as before", async () => {
  const console = consoleIn("connected");
  const registry = console.registry();
  registry.set(checkImportHere, { ...IMPORT, suite: suite("google") });
  assert.ok(Exit.isSuccess(await settled(registry, checkImportHere)));
  assert.deepEqual(
    console.calls.map(({ functionId }) => functionId),
    ["connect::accounts::import-check"]
  );
});
