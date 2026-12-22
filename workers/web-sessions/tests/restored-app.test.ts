import assert from "node:assert/strict";

import { Effect } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import { check, listAccounts, register, run } from "../src/contracts.ts";
import { saveAccount } from "../src/records.ts";
import { fakeBrowser } from "../src/testing/fake-browser.ts";
import { harness, sweepNow } from "./harness.ts";

const app = "https://app.example.com";
const provider = "https://login.example.com";
const who = { account: "personal", site: "stand-in" };
const site = {
  endpoints: [],
  id: who.site,
  name: "App",
  origins: [app, provider],
  pages: ["/"],
  signed_in: { css: "main", path: "/" },
};

const memberApp = () => {
  const visits: string[] = [];
  const browser = fakeBrowser({
    beforeProbe: async (url, tab) => {
      if (url.href !== `${app}/`) {
        return;
      }
      const local = await Effect.runPromise(tab.storage("local", app));
      return local?.access_token === "valid" ? undefined : `${provider}/login`;
    },
    send: async (url) => {
      visits.push(url.href);
      return await Promise.resolve(
        new Response(url.href === `${app}/` ? "<main>Members</main>" : "")
      );
    },
  });
  const h = harness({ browser, settings: { pace_ms: 0 } });
  h.kept.set(`${who.site}/${who.account}`, {
    cookies: [],
    hosts: site.origins,
    saved_at: "",
    session_storage: { [provider]: { state: "previous" } },
    storage: { [app]: { access_token: "valid" } },
  });
  const connected = Effect.gen(function* setup() {
    yield* call(register, site);
    yield* saveAccount({ ...who, state: "connected" });
  });
  return { connected, h, visits };
};

test("the app sees its saved token on the first home load", async () => {
  const { connected, h, visits } = memberApp();
  const result = await h.run(connected.pipe(Effect.andThen(call(check, who))));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.state, "connected");
  assert.deepEqual(visits, [
    `${app}/robots.txt`,
    `${provider}/robots.txt`,
    `${app}/`,
    `${provider}/`,
  ]);
  const saved = h.kept.get(`${who.site}/${who.account}`);
  assert.equal(saved?.session_storage?.[provider]?.state, "previous");
});

test("keep-alive restores both origins before checking the app", async () => {
  const { connected, h, visits } = memberApp();
  const result = await h.run(
    Effect.gen(function* sweep() {
      yield* connected;
      const due = yield* call(sweepNow, {});
      const { accounts } = yield* call(listAccounts, {});
      return { account: accounts[0], due };
    })
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success.due.checked, 1);
  assert.equal(result.success.account?.state, "connected");
  assert.ok(result.success.account.checked_at !== undefined);
  assert.ok(!visits.includes(`${provider}/login`));
});

test("a run starting with a read opens the app after restoring the stores", async () => {
  const { connected, h, visits } = memberApp();
  const result = await h.run(
    connected.pipe(
      Effect.andThen(
        call(run, {
          ...who,
          intent: "read",
          steps: [
            { as: "page", do: "read", fields: { title: { css: "main" } } },
          ],
        })
      )
    )
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success.results.page, { title: "Members" });
  assert.deepEqual(visits, [
    `${app}/robots.txt`,
    `${provider}/robots.txt`,
    `${app}/`,
  ]);
});
