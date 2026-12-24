// @vitest-environment happy-dom
// The line on an account's row while its service refused it or a limit is nearly used up: there
// without opening anything, gone by itself when the limit renews, and asked for once.
import assert from "node:assert/strict";

import { fakeConsole } from "iii-effect-ui/testing";
import { act } from "react";
import { onTestFinished, test, vi } from "vitest";

import { limitsChanged } from "../../src/contracts.ts";
import type { listLimits } from "../../src/contracts.ts";
import type { Account } from "../../ui/src/suites.ts";
import { answers, keyAccount, service } from "../service-answers.ts";
import { mountConnections } from "./connections-page.ts";

type Limits = typeof listLimits.output.Type;
type Entry = Limits["accounts"][number];

const START = Date.parse("2026-12-23T12:00:00Z");
const HOUR = 3_600_000;

const searches = (remaining: number) =>
  ({
    limit: 1000,
    name: "requests",
    observed_at: START,
    remaining,
    resets_at: START + HOUR,
    unit: "requests",
  }) as const;
const at = (id: string, more: Partial<Entry>): Entry => ({
  account: "main",
  readings: [],
  service: id,
  suite: id,
  ...more,
});

/** The whole page with one account of one sign-in, whose services said what `limits` holds. */
const mount = async (
  accounts: readonly Entry[],
  members = [service("exa", "Exa", "key")],
  stands: Partial<Account> = {}
) => {
  vi.useFakeTimers({ now: START, toFake: ["Date", "setInterval"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const limits = { accounts, asked: 0 };
  const suite = members[0]?.suite ?? "";
  const { key_unchecked: _unchecked, ...accepted } = keyAccount(suite, "main");
  const reply = answers([{ worker: "exa", needs: ["account"] }]);
  const client = fakeConsole((id, payload) => {
    if (id === "connect::services::list") {
      return { services: members };
    }
    if (id === "connect::accounts::list") {
      return {
        accounts: [
          {
            ...accepted,
            proof: "proved",
            proved_at: new Date(START).toISOString(),
            services: members.map((member) => member.id),
            ...stands,
          },
        ],
      };
    }
    if (id === "connect::limits") {
      limits.asked += 1;
      return { accounts: limits.accounts, low_percent: 10, services: [] };
    }
    return reply(id, payload);
  });
  const page = await mountConnections(client);
  const line = () =>
    [...page.container.querySelectorAll("li li")]
      .map((item) => item.textContent)
      .find((text) => !text.includes("1Password")) ?? "";
  return { client, limits, line };
};

test("nearly used up is said on the row until it renews, with nothing asked for that", async () => {
  const { limits, line } = await mount([
    at("exa", { readings: [searches(90)] }),
  ]);
  await vi.waitFor(() => {
    assert.match(line(), /90 of 1.000 requests left · Renews /u);
  });
  assert.match(line(), /Connected/u);
  const { asked } = limits;
  await act(async () => {
    vi.advanceTimersByTime(HOUR + 60_000);
    await Promise.resolve();
  });
  assert.doesNotMatch(line(), /requests left/u);
  assert.equal(limits.asked, asked);
});

test("a limit with enough left says nothing, and a refusal shows as soon as connect tells the page", async () => {
  const { client, limits, line } = await mount([
    at("exa", { readings: [searches(900)] }),
  ]);
  await vi.waitFor(() => {
    assert.match(line(), /Connected/u);
    assert.ok(limits.asked > 0);
  });
  assert.doesNotMatch(line(), /requests/u);
  limits.accounts = [
    at("exa", { refused_at: START, retry_at: START + 600_000 }),
  ];
  await act(async () => {
    await client.fire(limitsChanged.id, {});
  });
  await vi.waitFor(() => {
    assert.match(line(), /Too many requests\. Try again after /u);
  });
});

const office = ["Mail", "Files"].map((name) => ({
  ...service(name.toLowerCase(), name, "key"),
  suite: "office",
  suite_name: "Office",
}));

test("one sign-in for several services names the one that stops it first", async () => {
  const { line } = await mount(
    [
      { ...at("mail", { readings: [searches(90)] }), suite: "office" },
      { ...at("files", { readings: [searches(5)] }), suite: "office" },
    ],
    office
  );
  await vi.waitFor(() => {
    assert.match(line(), /Files · 5 of 1.000 requests left/u);
  });
  assert.doesNotMatch(line(), /Mail · /u);
});

test("a refused service comes before one with little left", async () => {
  const { line } = await mount(
    [
      { ...at("mail", { readings: [searches(0)] }), suite: "office" },
      {
        ...at("files", { refused_at: START, retry_at: START + HOUR }),
        suite: "office",
      },
    ],
    office
  );
  await vi.waitFor(() => {
    assert.match(line(), /Files · Too many requests\. Try again after /u);
  });
  assert.doesNotMatch(line(), /Mail · /u);
});

test("an account that needs its person says that, not its limits", async () => {
  const { limits, line } = await mount(
    [at("exa", { readings: [searches(5)] })],
    undefined,
    { reason: "The key was refused.", status: "needs_sign_in" }
  );
  await vi.waitFor(() => {
    assert.ok(limits.asked > 0);
    assert.match(line(), /Needs sign-in/u);
  });
  assert.doesNotMatch(line(), /requests left/u);
});
