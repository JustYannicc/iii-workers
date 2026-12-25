// @vitest-environment happy-dom
// Accounts whose APIs are switched off at the provider, on the whole page: one press opens the page
// that switches them on, and from then on every account of that app is asked about until each works,
// the ones whose button was not pressed included.
import assert from "node:assert/strict";

import { fakeConsole } from "iii-effect-ui/testing";
import { act } from "react";
import { onTestFinished, test, vi } from "vitest";

import { checksFinished } from "../../src/contracts.ts";
import { answers, keyAccount, service } from "../service-answers.ts";
import { mountConnections } from "./connections-page.ts";

const START = Date.parse("2026-12-24T12:00:00Z");
const PAGE =
  "https://console.cloud.google.com/flows/enableapi?apiid=a,b&project=1";
const NAMES = ["main", "work"] as const;

/** The whole page with two accounts of one service, and what the provider says of each one's APIs. */
const mount = async () => {
  vi.useFakeTimers({
    now: START,
    toFake: ["Date", "setInterval", "clearInterval"],
  });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  /** The accounts whose APIs the provider still says are off, and those connect last heard so of. */
  const off = new Set<string>(NAMES);
  const heard = new Set<string>(NAMES);
  /** The accounts whose check fails at connect. */
  const failing = new Set<string>();
  let asked: string[] = [];
  const accountOf = (name: string) => {
    const { key_unchecked: _unchecked, ...account } = keyAccount("exa", name);
    return {
      ...account,
      ...(heard.has(name)
        ? { apis_off: { services: ["exa"], url: PAGE } }
        : undefined),
      default: name === "main",
      display_name: name,
      proof: "proved" as const,
      proved_at: new Date(START).toISOString(),
    };
  };
  const reply = answers([{ needs: ["account"], worker: "exa" }]);
  const client = fakeConsole((id, payload) => {
    if (id === "connect::services::list") {
      return { services: [service("exa", "Exa", "key")] };
    }
    if (id === "connect::accounts::list") {
      return { accounts: NAMES.map(accountOf) };
    }
    if (id === "connect::accounts::check") {
      const name = NAMES.find((each) =>
        JSON.stringify(payload).includes(`"${each}"`)
      );
      assert.ok(name !== undefined);
      asked.push(name);
      if (failing.has(name)) {
        throw new Error("connect is away");
      }
      if (!off.has(name)) {
        heard.delete(name);
      }
      return accountOf(name);
    }
    return reply(id, payload);
  });
  const { container } = await mountConnections(client);
  const line = (name: string) =>
    [...container.querySelectorAll("li li")].find((item) =>
      item.textContent.startsWith(name)
    ) ?? assert.fail(name);
  /** "Needs you", at the top of the page: its lines. */
  const needsYou = () => [
    ...([...container.querySelectorAll("h2")]
      .find((title) => title.textContent === "Needs you")
      ?.closest('[data-slot="card"]')
      ?.querySelectorAll("li") ?? []),
  ];
  /** What was asked since the last time, each pair in order of its name. */
  const askedNow = () => {
    const before = asked.toSorted((a, b) => a.localeCompare(b));
    asked = [];
    return before;
  };
  const press = async (name: string, within: Element = line(name)) => {
    const link = within.querySelector("a");
    assert.deepEqual(
      [link?.textContent, link?.href, link?.target],
      ["Switch on", PAGE, "_blank"]
    );
    link?.addEventListener("click", (event) => {
      event.preventDefault();
    });
    await act(async () => {
      link?.click();
      await Promise.resolve();
    });
  };
  /** Every row is read and drawn again, as after any check. */
  const redrawn = async () => {
    await act(async () => {
      await client.fire(checksFinished.id, {});
      await vi.advanceTimersByTimeAsync(0);
    });
  };
  return { askedNow, failing, line, needsYou, off, press, redrawn };
};

const goesBy = async (seconds: number) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(seconds * 1000);
  });
};

const comesBack = async () => {
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(0);
  });
};

test("one press serves every account of the app, and each turns to Connected by itself once it works", async () => {
  const { askedNow, line, off, press, redrawn } = await mount();
  for (const name of NAMES) {
    assert.match(line(name).textContent, /Error.*Exa can't work yet: its API/u);
  }
  // Nothing is asked until somebody went to switch them on.
  await goesBy(60);
  await comesBack();
  assert.deepEqual(askedNow(), []);
  await press("main");
  // A row drawn again meanwhile does not put it off.
  await goesBy(12);
  await redrawn();
  await goesBy(8);
  assert.deepEqual(askedNow(), ["main", "work"]);
  // The pressed one works first, and its button goes: the other is asked about all the same.
  off.delete("main");
  await comesBack();
  assert.deepEqual(askedNow(), ["main", "work"]);
  assert.match(line("main").textContent, /Connected/u);
  assert.match(line("work").textContent, /Error/u);
  off.delete("work");
  await goesBy(20);
  assert.deepEqual(askedNow(), ["work"]);
  assert.match(line("work").textContent, /Connected/u);
  await goesBy(120);
  assert.deepEqual(askedNow(), []);
});

test("pressing both, and a check that fails, stops nothing; a quarter of an hour later it is left to connect", async () => {
  const { askedNow, failing, press } = await mount();
  await press("main");
  await press("work");
  failing.add("main");
  await goesBy(20);
  assert.deepEqual(askedNow(), ["main", "work"]);
  await goesBy(20);
  assert.deepEqual(askedNow(), ["main", "work"]);
  await goesBy(15 * 60);
  assert.notDeepEqual(askedNow(), []);
  await goesBy(60);
  await comesBack();
  assert.deepEqual(askedNow(), []);
});

test("the list at the top has the same link, and pressing it there is followed by the same looks", async () => {
  const { askedNow, needsYou, off, press } = await mount();
  assert.deepEqual(
    needsYou().map((item) => item.querySelector("p")?.textContent),
    NAMES.map(
      (name) => `Exa (${name}) can't work yet: its API is switched off.`
    )
  );
  const [first] = needsYou();
  assert.ok(first);
  await press("main", first);
  off.delete("main");
  await goesBy(20);
  assert.deepEqual(askedNow(), ["main", "work"]);
  assert.deepEqual(
    needsYou().map((item) => item.querySelector("p")?.textContent),
    ["Exa (work) can't work yet: its API is switched off."]
  );
});
