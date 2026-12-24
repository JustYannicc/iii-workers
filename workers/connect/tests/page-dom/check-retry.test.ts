// @vitest-environment happy-dom
// When an account was last checked, on its row in the whole page: said in plain words and kept true
// while the page is open, still connected while its service is merely away, and checked again with
// Check now.
import assert from "node:assert/strict";

import * as Schema from "effect/Schema";
import { fakeConsole } from "iii-effect-ui/testing";
import { act } from "react";
import { onTestFinished, test, vi } from "vitest";

import { checksFinished } from "../../src/contracts.ts";
import type { Account } from "../../ui/src/suites.ts";
import { answers, keyAccount, service } from "../service-answers.ts";
import { mountConnections } from "./connections-page.ts";

const START = Date.parse("2026-12-23T12:00:00Z");
const before = (minutes: number) =>
  new Date(START - minutes * 60_000).toISOString();

/** How the account stands, and how once it is checked. */
interface Now {
  checked: Partial<Account>;
  stands: Partial<Account>;
}

/** The whole page with one Exa account that reads as `stands` says, at a time the test moves. */
const mount = async (stands: Partial<Account>) => {
  vi.useFakeTimers({
    now: START,
    toFake: ["Date", "setInterval", "clearInterval"],
  });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const { key_unchecked: _unchecked, ...accepted } = keyAccount("exa");
  const now: Now = { checked: {}, stands };
  const checks: unknown[] = [];
  const reply = answers([{ worker: "exa", needs: ["account"] }]);
  const client = fakeConsole((id, payload) => {
    if (id === "connect::services::list") {
      return { services: [service("exa", "Exa", "key")] };
    }
    if (id === "connect::accounts::list") {
      return { accounts: [{ ...accepted, ...now.stands }] };
    }
    if (id === "connect::accounts::check") {
      checks.push(payload);
      now.stands = now.checked;
      return { ...accepted, ...now.stands };
    }
    return reply(id, payload);
  });
  const page = await mountConnections(client);
  /** The words of the account's own line, its badge and buttons among them. */
  const line = () =>
    // 1Password's account, which nobody can check here, stands above it.
    [...page.container.querySelectorAll("li li")].find(
      (item) =>
        item.closest("section")?.querySelector("h3")?.textContent === "Exa"
    )?.textContent ?? "";
  const reads = () =>
    client.calls.filter(
      ({ functionId }) => functionId === "connect::accounts::list"
    ).length;
  const finished = async (next: Partial<Account>) => {
    now.stands = next;
    const until = reads() + 1;
    await act(async () => {
      await client.fire(checksFinished.id, {});
      // A second one within a second is read when that second is over.
      await vi.waitFor(
        () => {
          assert.equal(reads(), until);
        },
        { timeout: 5000 }
      );
    });
  };
  return { checks, finished, line, now, page };
};

test("an account just connected says Checking until its service answered, then when that was", async () => {
  const { finished, line } = await mount({ proof: "checking" });
  assert.match(line(), /Checking/u);
  assert.doesNotMatch(line(), /Connected|Check now/u);
  await finished({ proof: "proved", proved_at: before(0) });
  assert.match(line(), /Connected/u);
  assert.match(line(), /Checked just now/u);
});

test("the time since the last check stays true while the page is open", async () => {
  const { line } = await mount({ proof: "proved", proved_at: before(5) });
  assert.match(line(), /Checked 5 minutes ago/u);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2 * 60_000);
  });
  assert.match(line(), /Checked 7 minutes ago/u);
});

test("a service that is away takes nothing back: still connected, with when it last answered", async () => {
  const { line } = await mount({
    check_pending: true,
    proof: "unreachable",
    proved_at: before(180),
  });
  assert.match(line(), /Connected/u);
  assert.match(line(), /Couldn't check just now\. Last checked 3 hours ago\./u);
});

test("one that never answered is neither connected nor said to need anything", async () => {
  const { line } = await mount({ check_pending: true, proof: "unreachable" });
  assert.doesNotMatch(line(), /Connected|Needs/u);
  assert.match(line(), /Checking/u);
  assert.match(
    line(),
    /Exa hasn't confirmed this account yet\. iii keeps trying\./u
  );
});

test("what its service answered is for agents: the row says only that it isn't confirmed, and what follows", async () => {
  const { finished, line } = await mount({
    check_pending: true,
    last_error: "Exa answered HTTP 429, too many requests",
    proof: "unreachable",
  });
  assert.match(line(), /Checking/u);
  assert.match(
    line(),
    /Exa hasn't confirmed this account yet\. iii keeps trying\./u
  );
  assert.doesNotMatch(line(), /HTTP|429/u);
  await finished({
    check_ended: true,
    last_error: "Exa answered HTTP 404, not found",
    proof: "unreachable",
  });
  assert.match(line(), /Exa hasn't confirmed this account\. Check it now\./u);
  assert.doesNotMatch(line(), /HTTP|404|Checking|keeps trying/u);
  assert.match(line(), /Check now/u);
});

test("Check now asks connect for that one account, and the row says what came of it", async () => {
  const { checks, line, now, page } = await mount({
    proof: "proved",
    proved_at: before(600),
  });
  now.checked = { proof: "proved", proved_at: before(0) };
  assert.match(line(), /Checked 10 hours ago/u);
  await page.press("Check now: Account at Exa");
  await vi.waitFor(() => {
    assert.match(line(), /Checked just now/u);
  });
  assert.deepEqual(checks, [{ account: "exa", service: "exa" }]);
});

test("an account its service refuses says so, what iii does and what the person can; one not paid for too", async () => {
  const { finished, line } = await mount({
    last_error: "Exa knows this account but doesn't allow what it needs.",
    proof: "refused",
    proved_at: before(60),
  });
  assert.match(line(), /Error/u);
  assert.match(
    line(),
    /Exa refuses this key\. iii asks again by itself\. If it stays this way, paste a new key\./u
  );
  assert.match(line(), /Last worked 1 hour ago\./u);
  assert.match(line(), /Sign in again/u);
  await finished({ last_error: "Exa wants it paid for.", proof: "unpaid" });
  assert.match(
    line(),
    /Error.*Exa wants a payment before it answers\. Sort that out at Exa\. iii asks again by itself\./u
  );
  assert.doesNotMatch(line(), /Sign in again/u);
});

test("two accounts checked at once each wait for their own answer", async () => {
  const { key_unchecked: _unchecked, ...accepted } = keyAccount("exa");
  const waits = new Map<string, () => void>();
  const reply = answers([{ worker: "exa", needs: ["account"] }]);
  const rows = ["home", "work"].map((account) => ({
    ...accepted,
    account,
    default: account === "home",
    named: true,
    proof: "proved" as const,
    proved_at: before(60),
  }));
  const client = fakeConsole(async (id, payload) => {
    if (id === "connect::services::list") {
      return { services: [service("exa", "Exa", "key")] };
    }
    if (id === "connect::accounts::list") {
      return { accounts: rows };
    }
    if (id === "connect::accounts::check") {
      const { account } = Schema.decodeUnknownSync(
        Schema.Struct({ account: Schema.String })
      )(payload);
      const { promise, resolve } = Promise.withResolvers<undefined>();
      waits.set(account, () => {
        resolve(undefined);
      });
      await promise;
      return rows.find((each) => each.account === account);
    }
    return reply(id, payload);
  });
  const page = await mountConnections(client);
  const button = (account: string) => page.button(`Check now: ${account}`);
  await page.press("Check now: home");
  await page.press("Check now: work");
  await vi.waitFor(() => {
    assert.equal(waits.size, 2);
  });
  await act(async () => {
    waits.get("home")?.();
    await Promise.resolve();
  });
  await vi.waitFor(() => {
    assert.equal(button("home").disabled, false);
  });
  assert.equal(button("work").disabled, true, "work is still being checked");
  await act(async () => {
    waits.get("work")?.();
    await Promise.resolve();
  });
  await vi.waitFor(() => {
    assert.equal(button("work").disabled, false);
  });
});

const goesBy = async (seconds: number) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(seconds * 1000);
  });
};

test("Switch on opens the provider's page, and the row turns to Connected by itself once it is done", async () => {
  const url =
    "https://console.cloud.google.com/flows/enableapi?apiid=a&project=1";
  const off: Partial<Account> = {
    apis_off: { services: ["exa"], url },
    proof: "proved",
    proved_at: before(5),
  };
  const { checks, line, now, page } = await mount(off);
  assert.match(line(), /Error/u);
  assert.match(line(), /Exa can't work yet: its API is switched off/u);
  assert.doesNotMatch(line(), /Connected/u);
  const link = page.container.querySelector<HTMLAnchorElement>(
    `a[href="${url}"]`
  );
  assert.equal(link?.target, "_blank");
  // Nothing is asked of the account until the person went to switch it on.
  await goesBy(60);
  assert.equal(checks.length, 0);
  link?.addEventListener("click", (event) => {
    event.preventDefault();
  });
  await act(async () => {
    link?.click();
    await Promise.resolve();
  });
  // The provider still says off for a while: it is asked again, and nothing is said aloud.
  now.checked = off;
  await goesBy(20);
  assert.equal(checks.length, 1);
  assert.match(line(), /Error/u);
  now.checked = { proof: "proved", proved_at: before(0) };
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
    await vi.waitFor(() => {
      assert.match(line(), /Connected/u);
    });
  });
  assert.equal(checks.length, 2);
  await goesBy(120);
  assert.equal(checks.length, 2);
});
