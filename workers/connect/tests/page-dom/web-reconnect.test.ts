// @vitest-environment happy-dom
import assert from "node:assert/strict";

import { Effect, Exit, Option } from "effect";
import { fakeConsole } from "iii-effect-ui/testing";
import { act } from "react";
import { onTestFinished, test, vi } from "vitest";

import { modifyAccount, services } from "../../src/accounts.ts";
import { listAccountsLive } from "../../src/functions.ts";
import { applyWebState } from "../../src/web-accounts.ts";
import { keepWaitingWebAccount } from "../../src/web-session-custody.ts";
import { makeWorld, open } from "../harness.ts";
import { answers, service } from "../service-answers.ts";
import { mountConnections, searchList } from "./connections-page.ts";

const site = "network";
const network = {
  api: { base_url: "https://network.example.com" },
  auth: { site, type: "web_session" as const },
  id: site,
  name: "Network",
};
const key = { service: site, account: "home" };
const checked = "2026-01-01T00:00:00Z";

test("Connections keeps a saved account on Connected through Stop waiting and expiry until a real sign-out", async () => {
  const world = makeWorld();
  const { run, close } = open(world);
  onTestFinished(close);
  const prepared = await run(
    Effect.gen(function* saved() {
      yield* services.set(site, network);
      yield* keepWaitingWebAccount(network, site, key.account, true);
      yield* modifyAccount(key, (row) =>
        Option.some({ ...row, web_session_at: checked })
      );
      yield* applyWebState({
        site,
        account: key.account,
        state: "connected",
        checked_at: checked,
      });
    })
  );
  assert.ok(Exit.isSuccess(prepared));
  const reply = answers([]);
  let tries = 0;
  const expired = Promise.withResolvers<object>();
  const client = fakeConsole(async (id, payload) => {
    switch (id) {
      case "connect::mcp-accounts::list": {
        return { services: [] };
      }
      case "connect::services::list": {
        return {
          services: [
            { ...service(site, "Network", "web"), accounts: ["home"] },
          ],
        };
      }
      case "connect::accounts::list": {
        const listed = await run(listAccountsLive.handler({}));
        assert.ok(Exit.isSuccess(listed));
        return listed.value;
      }
      case "connect::accounts::web-sign-in": {
        tries += 1;
        const attempt = `tab-${tries}`;
        const marked = await run(
          modifyAccount(key, (row) =>
            Option.some({ ...row, web_pending: attempt })
          )
        );
        assert.ok(Exit.isSuccess(marked));
        return { account: "home", state: "signing_in", tab: attempt, attempt };
      }
      case "connect::accounts::attempt": {
        return tries === 1
          ? { service: site, state: "waiting" }
          : await expired.promise;
      }
      default: {
        return reply(id, payload);
      }
    }
  });
  const page = await mountConnections(client, { panels: true });
  const { list, find } = searchList(page.container);
  find("Network");
  const saved = () => {
    const item = page.button("More for home at Network").closest("li");
    assert.ok(item);
    assert.match(item.textContent, /Connected/u);
    assert.doesNotMatch(list()?.textContent ?? "", /Needs sign-in/u);
  };
  const retry = async () => {
    await page.press("More for home at Network");
    const menu = [
      ...document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
    ].find((e) => e.textContent === "Reconnect");
    assert.ok(menu, document.body.textContent);
    await act(async () => {
      menu.click();
      await Promise.resolve();
    });
    await vi.waitFor(() => {
      assert.match(list()?.textContent ?? "", /Stop waiting/u);
    });
    saved();
  };
  await vi.waitFor(saved);
  await retry();
  await page.press("Stop waiting for the Network sign-in");
  assert.doesNotMatch(list()?.textContent ?? "", /Stop waiting/u);
  saved();
  await retry();
  await act(async () => {
    expired.resolve({
      service: site,
      state: "failed",
      reason: { key: "sign-in.expired", text: "Expired" },
    });
    await Promise.resolve();
  });
  await vi.waitFor(() => {
    assert.match(list()?.textContent ?? "", /sign-in expired/u);
  });
  assert.doesNotMatch(list()?.textContent ?? "", /Stop waiting/u);
  saved();
  const signedOut = await run(
    applyWebState({
      site,
      account: "home",
      state: "needs_person",
      why: "signed_out",
      checked_at: "2026-01-02T00:00:00Z",
    })
  );
  assert.ok(Exit.isSuccess(signedOut));
  await act(async () => {
    await client.fire("connect::accounts::on-changed", world.events.at(-1));
  });
  await vi.waitFor(() => {
    assert.match(list()?.textContent ?? "", /Needs sign-in/u);
  });
});

test("Reopen keeps the explicit Reconnect choice when the account still needs sign-in", async () => {
  const reply = answers([]);
  const starts: unknown[] = [];
  const row = service(site, "Network", "web");
  const client = fakeConsole((id, payload) => {
    switch (id) {
      case "connect::mcp-accounts::list": {
        return { services: [] };
      }
      case "connect::services::list": {
        return { services: [{ ...row, accounts: ["home"] }] };
      }
      case "connect::accounts::list": {
        return {
          accounts: [
            {
              ...key,
              connected_at: checked,
              default: true,
              identity: { id: "network:home", name: "home" },
              labels: [],
              named: true,
              scopes: [],
              services: [site],
              sign_in_url: row.sign_in_url,
              status: "needs_sign_in",
            },
          ],
        };
      }
      case "connect::accounts::web-sign-in": {
        starts.push(payload);
        const tab = `try-${starts.length}`;
        return { account: key.account, attempt: tab, tab, state: "signing_in" };
      }
      case "connect::accounts::attempt": {
        return starts.length === 1
          ? {
              service: site,
              state: "failed",
              reason: {
                key: "web-accounts.reason.signed-out",
                text: "Signed out",
              },
            }
          : { service: site, state: "waiting" };
      }
      default: {
        return reply(id, payload);
      }
    }
  });
  const page = await mountConnections(client, { panels: true });
  searchList(page.container).find("Network");
  await page.press("Sign in again for home at Network");
  const label = "Reopen the sign-in for home at Network";
  await vi.waitFor(() => {
    assert.equal(page.button(label).disabled, false);
  });
  await page.press(label);
  const expected = { ...key, again: true };
  assert.deepEqual(starts, [expected, expected]);
  assert.equal(page.button("Continue the Network sign-in").disabled, false);
});
