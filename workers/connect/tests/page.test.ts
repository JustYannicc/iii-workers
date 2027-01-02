// The console page's state (ui/src/state.ts) read as atoms over an in-memory console client: the
// two lists read through connect's contracts, read again when a function that changes them runs,
// a sign-in opened in a tab of its own, its typed failure, and the account event that ends a wait.
import assert from "node:assert/strict";

import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { fakeConsole, typedFailure } from "iii-effect-ui/testing";
import { test } from "vitest";

import { ServiceRejected, UnknownService } from "../src/contracts.ts";
import type { AccountEvent } from "../src/contracts.ts";
import type { Saying } from "../src/said-spec.ts";
import { sample } from "../ui/fixtures/sample.ts";
import { readAs } from "../ui/src/both-ways.ts";
import { GENERIC } from "../ui/src/failure-words.ts";
import type { Opener, SignInTab } from "../ui/src/sign-in-tab.ts";
import {
  announcement,
  giveInput,
  linkKeyHere,
  problems,
  removeDescription,
  removeApp,
  pastedOnce,
  saveApp,
  snapshot,
  shown,
  startSignIn,
  waitState,
} from "../ui/src/state.ts";
import type { PastedOnce } from "../ui/src/state.ts";
import { suitesOf } from "../ui/src/suites.ts";
import type { SuiteRow } from "../ui/src/suites.ts";

const BASE = "https://engine.example.com:3111";
const CHANGES = [
  "connect::accounts::agents-way",
  "connect::accounts::agents-way-seen",
  "connect::accounts::check",
  "connect::accounts::on-changed",
  "connect::accounts::on-checks-finished",
  "connect::accounts::set-default",
  "connect::accounts::rename",
  "connect::accounts::label",
  "connect::accounts::leave-out",
  "connect::accounts::remove",
  "connect::accounts::import",
  "connect::services::register",
  "connect::services::remove",
  "connect::clients::set",
  "connect::clients::remove",
  "connect::accounts::link",
  "connect::clients::on-changed",
  "connect::inputs::on-changed",
];

type Answer = (functionId: string, payload: unknown) => unknown;

/** Connect as the page reads it: the sample lists, and a link for every sign-in. */
const connect =
  (signIn?: Answer): Answer =>
  (functionId, payload) => {
    switch (functionId) {
      case "connect::services::list": {
        return { services: sample.services };
      }
      case "connect::accounts::list": {
        return { accounts: sample.accounts };
      }
      case "connect::clients::list": {
        return { clients: sample.clients };
      }
      case "connect::accounts::sign-in": {
        return signIn === undefined
          ? {
              account: "main",
              service: "todoist",
              attempt: "example-attempt",
              url: `${BASE}/connect/start?service=todoist`,
            }
          : signIn(functionId, payload);
      }
      default: {
        throw new Error(`not connect's: ${functionId}`);
      }
    }
  };

type Tab = SignInTab & { at: string | null; closed: boolean };

/** A browser that opens stand-in tabs. */
const browser = (): Opener & { readonly tabs: Tab[] } => {
  const tabs: Tab[] = [];
  return {
    host: "console.example.com",
    open: () => {
      const tab: Tab = {
        at: null,
        close: () => {
          tab.closed = true;
        },
        closed: false,
        location: {
          replace: (url: string) => {
            tab.at = url;
          },
        },
        opener: {},
      };
      tabs.push(tab);
      return tab;
    },
    tabs,
  };
};

/** What connect answers a key it connected: an account its service has answered for. */
const CONNECTED = sample.accounts.find(({ status }) => status === "connected");

const suite = (id: string): SuiteRow => {
  const found = suitesOf(sample.services, sample.accounts).find(
    (each) => each.id === id
  );
  assert.ok(found, `the sample has a ${id} suite`);
  return found;
};

/** Opens Todoist's first sign-in and waits until it is on its way, or failed. */
const startTodoist = async (
  registry: AtomRegistry.AtomRegistry,
  opener: Opener
) => {
  const todoist = suite("todoist");
  registry.set(startSignIn, {
    action: todoist.connect,
    browser: opener,
    suite: todoist,
  });
  await Effect.runPromise(
    AtomRegistry.getResult(registry, startSignIn, { suspendOnWaiting: true })
  );
};

test("the page reads both lists through connect's contracts, watching what changes them", async () => {
  const console = fakeConsole(connect());
  const registry = console.registry();
  registry.mount(shown);
  await Effect.runPromise(AtomRegistry.getResult(registry, snapshot));
  const { data, error } = registry.get(shown);
  assert.equal(error, null);
  assert.deepEqual(data, sample);
  assert.deepEqual(console.calls.map((each) => each.functionId).toSorted(), [
    "connect::accounts::list",
    "connect::clients::list",
    "connect::services::list",
  ]);
  // One observer per function whose calls change the lists, for both of them.
  assert.deepEqual(
    console.observers.map((each) => each.source).toSorted(),
    [...CHANGES].toSorted()
  );
});

test("removing a stored description refreshes the list and leaves a live suite alone", async () => {
  const stopped = {
    id: "google-drive",
    name: "Google Drive",
    suite: "google",
    suite_name: "Google",
  };
  const live = sample.services.filter((row) => row.id !== stopped.id);
  let removed = false;
  const console = fakeConsole((id, input) => {
    if (id === "connect::services::list") {
      return removed
        ? { services: live }
        : { services: live, unserved: [stopped] };
    }
    if (id === "connect::services::remove") {
      assert.deepEqual(input, { service: stopped.id });
      removed = true;
      return { service: stopped.id };
    }
    return connect()(id, input);
  });
  const registry = console.registry();
  registry.mount(shown);
  const before = await Effect.runPromise(
    AtomRegistry.getResult(registry, snapshot)
  );
  assert.deepEqual(before.unserved, [stopped]);
  const google = suitesOf(before.services, before.accounts).find(
    (row) => row.id === "google"
  );
  assert.deepEqual(google?.services, [{ id: "gmail", name: "Gmail" }]);
  registry.set(removeDescription, { service: stopped.id });
  const result = await Effect.runPromise(
    AtomRegistry.getResult(registry, removeDescription, {
      suspendOnWaiting: true,
    })
  );
  assert.deepEqual(result, { service: stopped.id });
  await console.fire("connect::services::remove", result);
  const after = await Effect.runPromise(
    AtomRegistry.getResult(registry, snapshot, { suspendOnWaiting: true })
  );
  assert.equal(after.unserved, undefined);
  assert.deepEqual(after.services, live);
  assert.deepEqual(after.accounts, before.accounts);
});

test("the page reads again when an account's default changes anywhere", async () => {
  let listed = sample.accounts;
  const console = fakeConsole((functionId, payload) =>
    functionId === "connect::accounts::list"
      ? { accounts: listed }
      : connect()(functionId, payload)
  );
  const registry = console.registry();
  registry.mount(shown);
  await Effect.runPromise(AtomRegistry.getResult(registry, snapshot));
  listed = sample.accounts.map((each) => ({
    ...each,
    default: each.account === "work",
  }));
  await console.fire("connect::accounts::set-default");
  const after = await Effect.runPromise(
    AtomRegistry.getResult(registry, snapshot, { suspendOnWaiting: true })
  );
  assert.deepEqual(after.accounts, listed);
  assert.deepEqual(registry.get(shown).data?.accounts, listed);
});

test("a read that fails says so in the page's words, and keeps nothing it never had", async () => {
  const console = fakeConsole(() => {
    throw Object.assign(new Error("function not found"), {
      code: "function_not_found",
    });
  });
  const registry = console.registry();
  registry.mount(shown);
  await Effect.runPromise(
    Effect.flip(AtomRegistry.getResult(registry, snapshot))
  );
  const { data, error } = registry.get(shown);
  assert.equal(data, null);
  // The console's own text could echo what a call carried: the page says the generic sentence.
  assert.equal(error, GENERIC);
});

test("a sign-in asks connect for its link and opens it in a tab of its own, waiting for it", async () => {
  const console = fakeConsole(connect());
  const registry = console.registry();
  registry.mount(waitState);
  const opener = browser();
  await startTodoist(registry, opener);
  assert.deepEqual(
    console.calls.filter(
      (each) => each.functionId === "connect::accounts::sign-in"
    ),
    [
      {
        functionId: "connect::accounts::sign-in",
        payload: { service: "todoist" },
      },
    ]
  );
  assert.equal(opener.tabs[0]?.at, `${BASE}/connect/start?service=todoist`);
  assert.equal(opener.tabs[0]?.opener, null);
  assert.deepEqual(registry.get(waitState).waiting, [
    {
      account: "main",
      attempt: "example-attempt",
      beside: ["main"],
      name: "Todoist",
      suite: "todoist",
      retry: { kind: "sign-in", input: { service: "todoist" } },
    },
  ]);
  assert.equal(
    registry.get(announcement)?.text,
    "The Todoist sign-in opened in a new tab."
  );
});

test("connect's account event ends the wait and is said out loud, naming who the account is", async () => {
  const console = fakeConsole(connect());
  const registry = console.registry();
  registry.mount(waitState);
  registry.mount(snapshot);
  await Effect.runPromise(
    AtomRegistry.getResult(registry, snapshot, { suspendOnWaiting: true })
  );
  await startTodoist(registry, browser());
  const event: AccountEvent = {
    account: "main",
    at: "2026-03-01T09:00:00Z",
    message: "Connected.",
    service: "todoist",
    status: "connected",
  };
  await console.fire("connect::accounts::on-changed", event);
  assert.deepEqual(registry.get(waitState).waiting, []);
  assert.deepEqual(registry.get(announcement), {
    seq: 2,
    // The row's identity (Ada), never connect's name for the account (main); on a shared screen neither.
    text: {
      live: "Todoist is connected.",
      open: "Todoist: Ada is connected.",
    },
    urgency: "polite",
  });
});

test("a sign-in connect refuses with a typed failure shows the page's sentence for it and stops waiting", async () => {
  const refusal = new UnknownService({ known: ["gmail"], service: "todoist" });
  const console = fakeConsole(
    connect(() => {
      throw typedFailure("connect::accounts::sign-in", {
        _tag: "UnknownService",
        known: refusal.known,
        service: refusal.service,
      });
    })
  );
  const registry = console.registry();
  registry.mount(waitState);
  const opener = browser();
  await startTodoist(registry, opener);
  // UnknownService carries no phrase of connect's: the page's own sentence, never its message.
  assert.deepEqual(registry.get(problems), {
    todoist:
      "That service isn't here any more. Reload the page to see what can be connected.",
  });
  assert.equal(JSON.stringify(registry.get(problems)).includes("gmail"), false);
  assert.deepEqual(registry.get(waitState).waiting, []);
  assert.equal(opener.tabs[0]?.closed, true);
  assert.equal(opener.tabs[0]?.at, null);
});

test("a sign-in opens its tab before anything is awaited, and a second click on the suite is ignored", async () => {
  const console = fakeConsole(connect());
  const registry = console.registry();
  registry.mount(waitState);
  const opener = browser();
  const todoist = suite("todoist");
  const click = {
    action: todoist.connect,
    browser: opener,
    suite: todoist,
  };
  registry.set(startSignIn, click);
  registry.set(startSignIn, click);
  // Synchronously, before any await: a popup blocker allows only a tab opened inside the click.
  assert.equal(opener.tabs.length, 1);
  await Effect.runPromise(
    AtomRegistry.getResult(registry, startSignIn, { suspendOnWaiting: true })
  );
  assert.equal(opener.tabs.length, 1);
});

test("a read again that fails keeps the lists it had and says it failed", async () => {
  let fail = false;
  const console = fakeConsole((functionId, payload) => {
    if (fail) {
      throw new Error("the engine did not answer");
    }
    return connect()(functionId, payload);
  });
  const registry = console.registry();
  registry.mount(shown);
  await Effect.runPromise(AtomRegistry.getResult(registry, snapshot));
  fail = true;
  await console.fire("connect::accounts::rename");
  await Effect.runPromise(
    Effect.flip(
      AtomRegistry.getResult(registry, snapshot, { suspendOnWaiting: true })
    )
  );
  const { data, error } = registry.get(shown);
  assert.deepEqual(data, sample);
  assert.equal(error, GENERIC);
});

test("a console that refuses to observe still shows the lists", async () => {
  const console = fakeConsole(connect());
  console.refuseObserve();
  const registry = console.registry();
  registry.mount(shown);
  await Effect.runPromise(AtomRegistry.getResult(registry, snapshot));
  assert.deepEqual(registry.get(shown).data, sample);
  assert.equal(console.observers.length, 0);
});

/** Connect as the page writes to it: what it was asked, and the answer or refusal. */
const writes = (answer: Answer) => {
  const asked: { functionId: string; payload: unknown }[] = [];
  const reads = { clients: 0 };
  const console = fakeConsole((functionId, payload) => {
    if (functionId === "connect::clients::list") {
      reads.clients += 1;
    }
    if (
      functionId === "connect::clients::update" ||
      functionId === "connect::clients::remove" ||
      functionId === "connect::clients::add" ||
      functionId === "connect::accounts::link" ||
      functionId === "connect::accounts::link-new-key" ||
      functionId === "connect::inputs::set"
    ) {
      asked.push({ functionId, payload });
      return answer(functionId, payload);
    }
    return connect()(functionId, payload);
  });
  return { asked, console, reads };
};

/**
 * Whether anything an atom of the registry holds is `needle` itself or, followed through objects,
 * arrays, maps, sets and errors' messages, a string holding it.
 */
const registryReaches = (
  registry: ReturnType<ReturnType<typeof fakeConsole>["registry"]>,
  needle: string | PastedOnce
) => {
  const left: unknown[] = [...registry.getNodes().values()].map((node) =>
    node.valueOption()
  );
  const seen = new Set<object>();
  for (
    let value = left.pop();
    left.length > 0 || value !== undefined;
    value = left.pop()
  ) {
    if (value === needle) {
      return true;
    }
    if (
      Predicate.isString(value) &&
      Predicate.isString(needle) &&
      value.includes(needle)
    ) {
      return true;
    }
    if (Predicate.isObjectKeyword(value) && !seen.has(value)) {
      seen.add(value);
      const inside: Iterable<unknown> =
        value instanceof Map || value instanceof Set
          ? value.entries()
          : Object.values(value);
      for (const part of inside) {
        left.push(part);
      }
      // An Error's message is its own but not enumerable: read it too.
      if (value instanceof Error) {
        left.push(value.message);
      }
    }
  }
  return false;
};

test("an app's secret goes once to connect, which keeps it and sets the app in one call, and no atom holds it afterwards", async () => {
  const { asked, console, reads } = writes(() => ({
    accounts_bound: [],
    client_id: "zd-app",
    client_ref: "c123",
    default: true,
    secret_set: true,
    name: "Office",
    redirect_uri: `${BASE}/connect/callback`,
    services: ["zendesk"],
    state: "set",
    suite: "zendesk",
  }));
  const registry = console.registry();
  registry.mount(shown);
  await Effect.runPromise(AtomRegistry.getResult(registry, snapshot));
  const readBefore = reads.clients;
  registry.set(problems, { zendesk: "an earlier failure" });
  const pasted = pastedOnce("zd-pasted-secret");
  registry.set(saveApp, {
    clientId: "zd-app",
    name: "Office",
    secret: pasted,
    site: "acme",
    suite: suite("zendesk"),
  });
  await Effect.runPromise(
    AtomRegistry.getResult(registry, saveApp, { suspendOnWaiting: true })
  );
  assert.deepEqual(asked, [
    {
      functionId: "connect::clients::add",
      payload: {
        client_id: "zd-app",
        secret: { pasted: "zd-pasted-secret" },
        name: "Office",
        suite: "zendesk",
        site: "acme",
      },
    },
  ]);
  assert.deepEqual(registry.get(problems), {});
  const said = registry.get(announcement)?.text ?? "";
  assert.deepEqual(
    [false, true].map((live) => readAs(said, live)),
    ["Saved Office for Zendesk.", "Saved the OAuth app for Zendesk."]
  );
  // Nobody observes add, so the save itself reads the lists again.
  await Effect.runPromise(
    AtomRegistry.getResult(registry, snapshot, { suspendOnWaiting: true })
  );
  assert.equal(reads.clients, readBefore + 1);
  // The atom keeps the holder it was called with, which the call emptied: nothing in the
  // registry reaches the value.
  assert.ok(registryReaches(registry, pasted), "the walk misses the argument");
  assert.equal(pasted.value, undefined);
  assert.ok(!registryReaches(registry, "zd-pasted-secret"));
});

test("making a client the default, replacing its secret and removing it use only its ref for identity", async () => {
  const listed = sample.clients.find((item) => item.suite === "google");
  assert.ok(listed);
  const spare = {
    ...listed,
    accounts_bound: [],
    client_ref: "spare",
    client_id: "second-app",
    default: false,
    name: "Second",
  };
  const row = suitesOf(sample.services, sample.accounts, [listed, spare]).find(
    (item) => item.id === "google"
  );
  assert.ok(row);
  const ref = { suite: row.id, client_ref: spare.client_ref };
  const { console, asked } = writes((id) =>
    id === "connect::clients::remove" ? ref : { ...spare, default: true }
  );
  const registry = console.registry();
  const given = {
    suite: row,
    name: spare.name,
    clientId: spare.client_id,
    clientRef: spare.client_ref,
  };
  registry.set(saveApp, { ...given, makeDefault: true });
  await Effect.runPromise(
    AtomRegistry.getResult(registry, saveApp, { suspendOnWaiting: true })
  );
  const secret = pastedOnce("new-client-secret");
  registry.set(saveApp, { ...given, secret });
  await Effect.runPromise(
    AtomRegistry.getResult(registry, saveApp, { suspendOnWaiting: true })
  );
  assert.equal(secret.value, undefined);
  assert.ok(!registryReaches(registry, "new-client-secret"));
  // Its client for agents goes by a word of its own, and no secret goes along.
  registry.set(saveApp, { ...given, agents: "remove" });
  await Effect.runPromise(
    AtomRegistry.getResult(registry, saveApp, { suspendOnWaiting: true })
  );
  registry.set(removeApp, { suite: row, ref: spare.client_ref });
  await Effect.runPromise(
    AtomRegistry.getResult(registry, removeApp, { suspendOnWaiting: true })
  );
  assert.deepEqual(registry.get(problems), {});
  assert.deepEqual(asked, [
    {
      functionId: "connect::clients::update",
      payload: { ...ref, make_default: true },
    },
    {
      functionId: "connect::clients::update",
      payload: { ...ref, secret: { pasted: "new-client-secret" } },
    },
    {
      functionId: "connect::clients::update",
      payload: { ...ref, agents: "remove" },
    },
    { functionId: "connect::clients::remove", payload: ref },
  ]);
});

test("an app saved again from a holder already taken asks for the secret again and sends nothing", async () => {
  const { asked, console } = writes(() => {
    throw new Error("nothing should be sent");
  });
  const registry = console.registry();
  const taken = pastedOnce("zd-pasted-secret");
  taken.value = undefined;
  registry.set(saveApp, {
    clientId: "zd-app",
    name: "Office",
    secret: taken,
    suite: suite("zendesk"),
  });
  await Effect.runPromise(
    AtomRegistry.getResult(registry, saveApp, { suspendOnWaiting: true })
  );
  assert.deepEqual(asked, []);
  assert.deepEqual(registry.get(problems), {
    zendesk: "Paste the client secret again.",
  });
});

test("an app connect refuses keeps the page's sentence for connect's phrase", async () => {
  const refusal = new ServiceRejected({
    reason: "a reason the page never reads",
    said: { args: { suite: "zendesk" }, id: "services.apps-one-site" },
  });
  const { console } = writes(() => {
    throw typedFailure("connect::clients::add", {
      _tag: "ServiceRejected",
      reason: refusal.reason,
      said: refusal.said,
    });
  });
  const registry = console.registry();
  registry.set(saveApp, {
    clientId: "zd-app",
    name: "Office",
    suite: suite("zendesk"),
  });
  await Effect.runPromise(
    AtomRegistry.getResult(registry, saveApp, { suspendOnWaiting: true })
  );
  // The page's own sentence for the phrase's id, named from the suite's row; the reason is not read.
  assert.deepEqual(registry.get(problems), {
    zendesk:
      "Zendesk's apps belong to one site: give the site this app was made at.",
  });
});

test("a key pasted on the page is handed to connect in one step, which names the account", async () => {
  const { asked, console } = writes(() => CONNECTED);
  const registry = console.registry();
  registry.set(linkKeyHere, {
    key: pastedOnce("k-notes"),
    service: "notes",
    suite: suite("notes"),
  });
  await Effect.runPromise(
    AtomRegistry.getResult(registry, linkKeyHere, { suspendOnWaiting: true })
  );
  assert.deepEqual(asked, [
    {
      functionId: "connect::accounts::link-new-key",
      payload: { key: "k-notes", service: "notes" },
    },
  ]);
  assert.equal(registry.get(announcement)?.text, "Notes is connected.");
});

test("a key pasted on the page with its site goes to connect with that site", async () => {
  const { asked, console } = writes(() => CONNECTED);
  const registry = console.registry();
  registry.set(linkKeyHere, {
    key: pastedOnce("k-media"),
    service: "notes",
    // check-public: allow-next-line a made-up tailnet the test needs
    site: "media.tail1234.ts.net:8443",
    suite: suite("notes"),
  });
  await Effect.runPromise(
    AtomRegistry.getResult(registry, linkKeyHere, { suspendOnWaiting: true })
  );
  assert.deepEqual(asked, [
    {
      functionId: "connect::accounts::link-new-key",
      payload: {
        key: "k-media",
        service: "notes",
        // check-public: allow-next-line a made-up tailnet the test needs
        site: "media.tail1234.ts.net:8443",
      },
    },
  ]);
});

/**
 * The atom keeps the holder it was called with, which the call emptied whatever connect answered:
 * nothing in the registry reaches the value.
 */
const assertEmptied = (
  registry: ReturnType<ReturnType<typeof fakeConsole>["registry"]>,
  pasted: PastedOnce,
  value: string
) => {
  assert.ok(registryReaches(registry, pasted), "the walk misses the argument");
  assert.equal(pasted.value, undefined);
  assert.ok(!registryReaches(registry, value));
};

const linkNotesKey = async (answer: Answer) => {
  const { asked, console } = writes(answer);
  const registry = console.registry();
  const pasted = pastedOnce("k-pasted-notes-key");
  registry.set(linkKeyHere, {
    key: pasted,
    service: "notes",
    suite: suite("notes"),
  });
  await Effect.runPromise(
    AtomRegistry.getResult(registry, linkKeyHere, { suspendOnWaiting: true })
  );
  return { asked, pasted, registry };
};

test("a pasted key goes once to connect, and no atom holds it after connect takes it", async () => {
  const { asked, pasted, registry } = await linkNotesKey(
    () => sample.accounts[0]
  );
  assert.deepEqual(asked, [
    {
      functionId: "connect::accounts::link-new-key",
      payload: { key: "k-pasted-notes-key", service: "notes" },
    },
  ]);
  assertEmptied(registry, pasted, "k-pasted-notes-key");
});

test("a pasted key connect refuses is held by no atom either", async () => {
  const { asked, pasted, registry } = await linkNotesKey(() => {
    throw typedFailure("connect::accounts::link-new-key", {
      _tag: "UnknownService",
      known: [],
      service: "notes",
    });
  });
  assert.equal(asked.length, 1);
  assert.ok(registry.get(problems).notes !== undefined);
  assertEmptied(registry, pasted, "k-pasted-notes-key");
});

test("a key linked again from a holder already taken asks for the key again and sends nothing", async () => {
  const { asked, console } = writes(() => {
    throw new Error("nothing should be sent");
  });
  const registry = console.registry();
  const taken = pastedOnce("k-pasted-notes-key");
  taken.value = undefined;
  registry.set(linkKeyHere, {
    key: taken,
    service: "notes",
    suite: suite("notes"),
  });
  await Effect.runPromise(
    AtomRegistry.getResult(registry, linkKeyHere, { suspendOnWaiting: true })
  );
  assert.deepEqual(asked, []);
  assert.deepEqual(registry.get(problems), { notes: "Paste the key again." });
});

const FILE_BYTES = "LS0tLS1CRUdJTiBwYXN0ZWQgZmlsZS0tLS0t";
const TYPED = "typed-input-token-7c1e";

const giveNotesInput = async (
  answer: Answer,
  given: { readonly fileBase64: PastedOnce } | { readonly text: PastedOnce }
) => {
  const { asked, console } = writes(answer);
  const registry = console.registry();
  registry.set(giveInput, {
    ...given,
    account: "main",
    input: "token",
    label: "the token",
    service: "notes",
    suite: suite("notes"),
    who: "Account 2",
  });
  await Effect.runPromise(
    AtomRegistry.getResult(registry, giveInput, { suspendOnWaiting: true })
  );
  return { asked, registry };
};

const inputKept = () => ({ account: "main", input: "token", service: "notes" });

test("a file given for an input goes once to connect, and no atom holds its bytes afterwards", async () => {
  const pasted = pastedOnce(FILE_BYTES);
  const { asked, registry } = await giveNotesInput(inputKept, {
    fileBase64: pasted,
  });
  assert.deepEqual(asked, [
    {
      functionId: "connect::inputs::set",
      payload: {
        account: "main",
        file_base64: FILE_BYTES,
        input: "token",
        service: "notes",
      },
    },
  ]);
  // Said for who the row shows the account is, never connect's name for it ("main").
  assert.equal(
    registry.get(announcement)?.text,
    "the token is kept for Account 2."
  );
  assertEmptied(registry, pasted, FILE_BYTES);
});

test("an input's text goes once to connect, and no atom holds it afterwards", async () => {
  const pasted = pastedOnce(TYPED);
  const { asked, registry } = await giveNotesInput(inputKept, {
    text: pasted,
  });
  assert.deepEqual(asked, [
    {
      functionId: "connect::inputs::set",
      payload: {
        account: "main",
        input: "token",
        service: "notes",
        text: TYPED,
      },
    },
  ]);
  assertEmptied(registry, pasted, TYPED);
});

test("a file connect refuses for an input is held by no atom either", async () => {
  const pasted = pastedOnce(FILE_BYTES);
  const { asked, registry } = await giveNotesInput(
    () => {
      throw typedFailure("connect::inputs::set", {
        _tag: "UnknownService",
        known: [],
        service: "notes",
      });
    },
    { fileBase64: pasted }
  );
  assert.equal(asked.length, 1);
  assert.ok(registry.get(problems).notes !== undefined);
  assertEmptied(registry, pasted, FILE_BYTES);
});

test("an input's text connect refuses is held by no atom either", async () => {
  const pasted = pastedOnce(TYPED);
  const { asked, registry } = await giveNotesInput(
    () => {
      throw typedFailure("connect::inputs::set", {
        _tag: "UnknownService",
        known: [],
        service: "notes",
      });
    },
    { text: pasted }
  );
  assert.equal(asked.length, 1);
  assert.ok(registry.get(problems).notes !== undefined);
  assertEmptied(registry, pasted, TYPED);
});

const sendsNothing = () => {
  throw new Error("nothing should be sent");
};

test("an input given again from a holder already taken asks for it again and sends nothing", async () => {
  const file = pastedOnce(FILE_BYTES);
  file.value = undefined;
  const filed = await giveNotesInput(sendsNothing, { fileBase64: file });
  assert.deepEqual(filed.asked, []);
  assert.deepEqual(filed.registry.get(problems), {
    notes: "Choose the token again.",
  });
  const reference = pastedOnce(TYPED);
  reference.value = undefined;
  const referred = await giveNotesInput(sendsNothing, { text: reference });
  assert.deepEqual(referred.asked, []);
  assert.deepEqual(referred.registry.get(problems), {
    notes: "Give the token again.",
  });
});

/** A key a refusal echoes back, as an engine's decode failure or a service's error might. */
const PLANTED = "k-planted-0123456789abcdef";

test("a refusal that echoes a pasted key shows the page's words, and the key is nowhere in the registry", async () => {
  const refusals: readonly ((functionId: string) => never)[] = [
    // The console's client rejects with text of its own: a CallFailed.
    () => {
      throw new Error(`input.key: expected a reference, got "${PLANTED}"`);
    },
    // One of connect's failures that carries no phrase, its fields holding the key.
    (functionId) => {
      throw typedFailure(functionId, {
        _tag: "UnknownService",
        known: [PLANTED],
        service: "notes",
      });
    },
    // A tag connect does not have, with a reason that is no phrase of connect's.
    (functionId) => {
      throw typedFailure(functionId, {
        _tag: "SignInFailed",
        kind: "key",
        reason: `the service said ${PLANTED} is wrong`,
      });
    },
  ];
  await Promise.all(
    refusals.map(async (refuse) => {
      const { asked, console } = writes(refuse);
      const registry = console.registry();
      registry.set(linkKeyHere, {
        key: pastedOnce(PLANTED),
        service: "notes",
        suite: suite("notes"),
      });
      await Effect.runPromise(
        AtomRegistry.getResult(registry, linkKeyHere, {
          suspendOnWaiting: true,
        })
      );
      assert.equal(asked.length, 1, "the key was sent once");
      const said = readAs(registry.get(problems).notes ?? "", false);
      assert.notEqual(said, "");
      assert.equal(said.includes(PLANTED), false, said);
      assert.ok(!registryReaches(registry, PLANTED), "an atom holds the key");
    })
  );
});

test("a refusal connect built from its phrase is shown in the page's sentence for it", async () => {
  const { console } = writes((functionId) => {
    throw typedFailure(functionId, {
      _tag: "SignInFailed",
      kind: "key",
      reason: "a reason the page never reads",
      said: {
        args: { service: "notes" },
        id: "keys.refused-401",
      },
    });
  });
  const registry = console.registry();
  registry.set(linkKeyHere, {
    key: pastedOnce("k-notes"),
    service: "notes",
    suite: suite("notes"),
  });
  await Effect.runPromise(
    AtomRegistry.getResult(registry, linkKeyHere, { suspendOnWaiting: true })
  );
  // The page took the key from its field when it sent it: it says to paste it again.
  assert.deepEqual(registry.get(problems), {
    notes:
      "Notes refused the key (HTTP 401). Check it was copied whole. To try again, paste the key again.",
  });
});

test("a refusal whose own sentence says to paste the key again says it once", async () => {
  const { said } = await refusedLink({
    _tag: "SignInFailed",
    kind: "wrong_person",
    reason: "a reason the page never reads",
    said: { args: { service: "notes" }, id: "keys.other-account" },
  });
  assert.equal(
    said,
    "Notes says this key is for another account than the one it would replace. Remove this account first, then paste the key again."
  );
});

/** A key link connect refuses with `failure`, as the page sees it: its problem and its registry. */
/** A failure of connect's as it travels: what the page receives, planted values and all. */
interface Travelled {
  readonly _tag: string;
  readonly kind?: string;
  readonly reason?: string;
  readonly said?: Saying;
  readonly service?: string;
}

const refusedLink = async (failure: Travelled) => {
  const { console } = writes((functionId) => {
    throw typedFailure(functionId, failure);
  });
  const registry = console.registry();
  registry.set(linkKeyHere, {
    key: pastedOnce("k-notes"),
    service: "notes",
    suite: suite("notes"),
  });
  await Effect.runPromise(
    AtomRegistry.getResult(registry, linkKeyHere, { suspendOnWaiting: true })
  );
  return { registry, said: registry.get(problems).notes };
};

const PASTE = "To try again, paste the key again.";

test("a phrase connect knows, with a planted value in every string the failure carries, shows only the page's sentence", async () => {
  const refusals: readonly {
    readonly failure: Travelled;
    readonly shown: string;
  }[] = [
    {
      failure: {
        _tag: "SignInFailed",
        kind: "key",
        reason: PLANTED,
        said: {
          args: { other: PLANTED, service: PLANTED },
          id: "keys.refused-401",
        },
      },
      shown: `Notes refused the key (HTTP 401). Check it was copied whole. ${PASTE}`,
    },
    {
      failure: {
        _tag: "SignInFailed",
        kind: "key",
        reason: PLANTED,
        said: {
          args: {
            meant: {
              args: { status: 503, why: PLANTED },
              id: "keys.answered-server",
            },
            service: PLANTED,
          },
          id: "keys.check-answered",
        },
      },
      shown: `Notes had trouble answering (HTTP 503). Try again later. This is the check, not necessarily your key. ${PASTE}`,
    },
    {
      // A status that is not a whole number is not said.
      failure: {
        _tag: "SignInFailed",
        kind: "key",
        reason: PLANTED,
        said: {
          args: {
            meant: { args: { status: PLANTED }, id: "keys.answered-other" },
            service: "notes",
          },
          id: "keys.check-answered",
        },
      },
      shown: `Notes did not answer as expected when asked whose the key is. This is the check, not necessarily your key. ${PASTE}`,
    },
  ];
  await Promise.all(
    refusals.map(async ({ failure, shown: expected }) => {
      const { registry, said } = await refusedLink(failure);
      assert.equal(said, expected);
      assert.ok(!registryReaches(registry, PLANTED), "an atom holds it");
    })
  );
});

test("a phrase the page has no sentence for, or a failure that only looks like one, shows the generic sentence", async () => {
  const failures: readonly Travelled[] = [
    {
      _tag: "SignInFailed",
      kind: "key",
      reason: PLANTED,
      said: { args: {}, id: "keys.not-a-phrase" },
    },
    // A phrase of connect's that the page's calls never fail with.
    {
      _tag: "SignInFailed",
      kind: "key",
      reason: PLANTED,
      said: { args: {}, id: "said.generic" },
    },
  ];
  await Promise.all(
    failures.map(async (failure) => {
      const { registry, said } = await refusedLink(failure);
      assert.equal(said, `${GENERIC} ${PASTE}`);
      assert.ok(!registryReaches(registry, PLANTED), "an atom holds it");
    })
  );
});

test("a read that fails with a planted value keeps none of it, in what is shown or in any atom", async () => {
  const console = fakeConsole((functionId, payload) => {
    if (functionId !== "connect::clients::list") {
      return connect()(functionId, payload);
    }
    // The console's client rejects with text that quotes the planted value.
    throw new Error(`connect::clients::list failed: ${PLANTED}`);
  });
  const registry = console.registry();
  registry.mount(shown);
  await Effect.runPromise(
    Effect.flip(AtomRegistry.getResult(registry, snapshot))
  );
  assert.equal(registry.get(shown).error, GENERIC);
  assert.ok(!registryReaches(registry, PLANTED), "an atom holds it");
});

test("a sign-in whose link cannot open, or whose tab the browser refuses, says a fixed sentence and keeps nothing of the link", async () => {
  const unopenable = fakeConsole(
    connect(() => ({
      account: "main",
      service: "todoist",
      attempt: "example-attempt",
      url: `not an address ${PLANTED}`,
    }))
  );
  const linked = unopenable.registry();
  await startTodoist(linked, browser());
  assert.deepEqual(linked.get(problems), {
    todoist:
      "The sign-in link is broken, so it can't be opened. Try again; if it stays like this, the server's public address is wrong.",
  });
  assert.ok(!registryReaches(linked, PLANTED), "an atom holds the link");

  // The browser itself throws, its text quoting the address: the generic sentence.
  const refusing = browser();
  const throwing: Opener = {
    host: refusing.host,
    open: (url, target) => {
      const tab = refusing.open(url, target);
      return tab === null
        ? null
        : {
            ...tab,
            location: {
              replace: (to: string) => {
                throw new Error(`blocked ${to} ${PLANTED}`);
              },
            },
          };
    },
  };
  const blocked = fakeConsole(connect()).registry();
  await startTodoist(blocked, throwing);
  assert.deepEqual(blocked.get(problems), { todoist: GENERIC });
  assert.ok(!registryReaches(blocked, PLANTED), "an atom holds the text");
});
