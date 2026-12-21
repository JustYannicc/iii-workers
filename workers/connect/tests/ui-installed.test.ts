import assert from "node:assert/strict";

import * as Effect from "effect/Effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { fakeConsole } from "iii-effect-ui/testing";
import { test } from "vitest";

import { keeperShown } from "../ui/src/keeper.ts";
import { suiteLook, accountTitle } from "../ui/src/look.ts";
import { nextStep, rowOffers } from "../ui/src/next-step.ts";
import type { Installation } from "../ui/src/page-lists.ts";
import { catalogue, rowsUnder } from "../ui/src/service-list.ts";
import { installations, installed, snapshot } from "../ui/src/state.ts";
import { stepRows } from "../ui/src/steps-state.ts";
import { groups } from "./page-dom/logo-services.ts";
import {
  answers,
  apps,
  chat,
  several,
  listed,
  service,
  vault,
} from "./service-answers.ts";

test("the three list reads agree on one row per sign-in, including every installed app", async ({
  onTestFinished,
}) => {
  const reply = answers(apps);
  const client = fakeConsole((id, payload) => {
    if (id === "connect::steps::list") {
      return { services: [several] };
    }
    if (id === "connect::accounts::list") {
      const shared = several.accounts.map(({ account, title, status }) => ({
        account,
        display_name: title ?? account,
        service: several.id,
        status,
      }));
      return { accounts: [...listed.accounts, ...shared] };
    }
    return reply(id, payload);
  });
  const registry = client.registry();
  onTestFinished(() => {
    registry.dispose();
  });
  registry.mount(installations);
  const data = await Effect.runPromise(
    AtomRegistry.getResult(registry, snapshot)
  );
  const steps = await Effect.runPromise(
    AtomRegistry.getResult(registry, stepRows)
  );
  await Effect.runPromise(AtomRegistry.getResult(registry, installed));
  const read = registry.get(installations);
  assert.deepEqual(read.apps, apps);
  assert.ok(
    !client.calls.some((call) => call.functionId === "connect::keeper::status")
  );
  const { rows } = catalogue(data, steps.services, read.apps, read.keeper);
  assert.deepEqual(data.accounts, listed.accounts);
  const whatsapp = rows.find((row) => row.name === several.name);
  assert.deepEqual(whatsapp?.suites, []);
  assert.deepEqual(whatsapp?.steps, [several]);
  assert.deepEqual(
    rows.map((row) => row.name),
    [
      "1Password",
      "ASVZ",
      "AWS",
      "Dropout",
      "Exa",
      "Firecrawl",
      "GitHub",
      "GitLab",
      "Google Maps",
      "Jev",
      "Luma",
      "Nebula",
      "Old calendar",
      "Slack",
      "Tailscale",
      "WhatsApp",
      "Zoo",
    ]
  );
  assert.doesNotMatch(JSON.stringify(rows), /Home exit node|Cloudflare DNS/u);
  assert.deepEqual(
    rows
      .find((row) => row.name === "Luma")
      ?.suites[0]?.otherWays?.map((way) => way.id)
      .toSorted(),
    ["luma-api", "luma-feed"]
  );
  assert.equal(
    rows.find((row) => row.name === "Google Maps")?.suites[0]?.services.length,
    5
  );
  assert.deepEqual(
    rowsUnder(rows, "attention").map((row) => row.name),
    ["1Password"]
  );
  assert.deepEqual(
    rowsUnder(rows, "connected").map((row) => row.name),
    ["WhatsApp"]
  );
  for (const name of ["Exa", "Firecrawl", "Google Maps"]) {
    const suite = rows.find((row) => row.name === name)?.suites[0];
    assert.ok(suite);
    assert.equal(suiteLook(suite).label, "Key saved, not checked");
    assert.deepEqual(suite.accounts.map(accountTitle), [{ title: name }]);
  }
});

test("an older listing uses the vault check for one 1Password row", async ({
  onTestFinished,
}) => {
  const client = fakeConsole(
    answers([{ worker: vault.worker, needs: vault.needs }])
  );
  const registry = client.registry();
  onTestFinished(() => {
    registry.dispose();
  });
  registry.mount(installations);
  await Effect.runPromise(AtomRegistry.getResult(registry, installed));
  await Effect.runPromise(AtomRegistry.getResult(registry, keeperShown));
  const read = registry.get(installations);
  const { rows } = catalogue(listed, [], read.apps, read.keeper);
  assert.deepEqual(
    rows
      .filter((row) => row.name === "1Password")
      .map((row) => row.apps[0]?.status?.state),
    ["working"]
  );
  assert.equal(
    client.calls.filter((call) => call.functionId === "connect::keeper::status")
      .length,
    1
  );
});

test("one displayed service keeps both sign-ins and the steps, without a second installation row", () => {
  const services = [
    service("chat", "Chat", "web"),
    {
      ...service("chat-key", "CHAT", "key"),
      declared: { kind: "key", owner: "running", readers: "owner" },
    },
  ] as const;
  const { rows } = catalogue(
    { ...listed, services, unserved: [] },
    [{ ...several, name: "chat" }],
    [
      { worker: "chat", needs: ["account"] },
      { worker: chat.worker, needs: ["account"] },
    ],
    undefined
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.suites.length, 2);
  assert.equal(rows[0]?.steps[0]?.accounts.length, 3);
  assert.equal(rowsUnder(rows, "connected").length, 1);
  assert.equal(rowsUnder(rows, "available").length, 1);
});

test("accents and case sort by the words on screen, omitting apps without connection requirements", () => {
  const services = [service("first", "zebra", "web")];
  const workers: Installation[] = [
    { worker: "second", needs: ["account"], name: "Éclair" },
    { worker: "third", needs: ["account"], name: "Eclair" },
    { worker: "connect", needs: [] },
    { worker: "events", needs: [] },
    { worker: "last", needs: ["account"], name: "apple" },
  ];
  const { rows } = catalogue(
    { ...listed, services, unserved: [] },
    [{ ...chat, name: "Forest" }],
    workers,
    undefined
  );
  assert.deepEqual(
    rows.map((row) => row.name),
    ["apple", "Éclair", "Eclair", "Forest", "zebra"]
  );
});

test("a reported vault problem wins even beside an older successful check", () => {
  const { rows } = catalogue(listed, [], [vault], {
    keeper: "onepassword",
    state: "working",
  });
  const matches = rows.filter((row) => row.name === "1Password");
  assert.equal(matches.length, 1);
  assert.deepEqual(matches[0]?.apps, [vault]);
});

test("Google Health, Contacts and Photos use one Google sign-in, and a service marked not yet offers no start", () => {
  const google = groups.find((group) => group.suite === "google");
  assert.ok(google);
  const members = google.services.filter(({ id }) =>
    /^google-(?:health|contacts|photos)/u.test(id)
  );
  const { rows } = catalogue(
    {
      ...listed,
      services: [...listed.services, ...members],
    },
    [],
    members.map(({ id }) => ({ worker: id, needs: ["account"] })),
    undefined
  );
  const shared = rows.filter((row) => row.name === "Google");
  assert.equal(shared.length, 1);
  assert.equal(shared[0]?.suites.length, 1);
  assert.equal(shared[0]?.suites[0]?.services.length, members.length);
  const later = rows.find((row) => row.name === "Zoo")?.suites[0];
  assert.ok(later);
  assert.equal(rowOffers(later), "none");
  assert.equal(nextStep(later), "This sign-in isn't ready yet.");
});

test("a new sign-in kind stays visible once without borrowing another service's action", async ({
  onTestFinished,
}) => {
  const reply = answers([]);
  const future = {
    ...service("cloudflare", "Cloudflare", "key"),
    owner: "mcp-client",
    takes: "future_sign_in",
  };
  const client = fakeConsole((id) =>
    id === "connect::services::list"
      ? { services: [...listed.services, future] }
      : reply(id, {})
  );
  const registry = client.registry();
  onTestFinished(() => {
    registry.dispose();
  });
  const data = await Effect.runPromise(
    AtomRegistry.getResult(registry, snapshot)
  );
  const { rows } = catalogue(data, [], [], undefined);
  const matches = rows.filter((row) => row.name === "Cloudflare");
  assert.equal(matches.length, 1);
  assert.equal(matches[0]?.apps[0]?.status?.state, "cant_check");
  assert.ok(rows.some((row) => row.name === "AWS"));
});

test("the page keeps a supplied display name through the account read", async ({
  onTestFinished,
}) => {
  const reply = answers([]);
  const client = fakeConsole((id) =>
    id === "connect::accounts::list"
      ? {
          accounts: listed.accounts.map((account) =>
            account.service === "exa"
              ? { ...account, display_name: "Exa 2" }
              : account
          ),
        }
      : reply(id, {})
  );
  const registry = client.registry();
  onTestFinished(() => {
    registry.dispose();
  });
  const data = await Effect.runPromise(
    AtomRegistry.getResult(registry, snapshot)
  );
  const { rows } = catalogue(data, [], [], undefined);
  const exa = rows.find((row) => row.name === "Exa")?.suites[0];
  assert.deepEqual(exa?.accounts.map(accountTitle), [{ title: "Exa 2" }]);
});
