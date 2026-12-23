// @vitest-environment happy-dom
import assert from "node:assert/strict";

import { fakeConsole, typedFailure } from "iii-effect-ui/testing";
import { act } from "react";
import { test, vi } from "vitest";

import { mcpAccountsList, mcpAccountsManage } from "../../src/contracts.ts";
import type { ManualAccount } from "../../ui/src/mcp-accounts.ts";
import { answers, apps } from "../service-answers.ts";
import { mountConnections, searchList } from "./connections-page.ts";

const work: ManualAccount = {
  server: "notes-work",
  revision: "a".repeat(64),
  auth: "oauth",
  approved: true,
  pending: false,
  actions: ["sign_in"],
  state: "sign_in_again",
};
const home: ManualAccount = {
  ...work,
  server: "notes-home",
  revision: "b".repeat(64),
};
const connected: ManualAccount = {
  ...work,
  state: "connected",
  revision: "c".repeat(64),
  actions: ["sign_in", "sign_out"],
};
const answer = answers(apps);

const draw = async (
  rows: readonly ManualAccount[],
  manage?: Parameters<typeof fakeConsole>[0]
) => {
  let current = rows;
  let available = true;
  const client = fakeConsole((id, payload) => {
    if (id === mcpAccountsList.id) {
      return {
        services: [],
        manual_status: available ? "ready" : "cant_check",
        manual: current,
      };
    }
    if (id === mcpAccountsManage.id) {
      assert.ok(manage);
      return manage(id, payload);
    }
    return answer(id, payload);
  });
  const page = await mountConnections(client, { panels: true });
  const reads = () =>
    page.calls.filter(({ functionId }) => functionId === mcpAccountsList.id)
      .length;
  const refresh = async (next: readonly ManualAccount[], ready = true) => {
    current = next;
    available = ready;
    const before = reads();
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      // The return is read a moment after the browser tells of it.
      await vi.waitFor(() => {
        assert.equal(reads(), before + 1);
      });
    });
  };
  const writes = () =>
    page.calls
      .filter(({ functionId }) => functionId === mcpAccountsManage.id)
      .map(({ payload }) => payload);
  return {
    ...page,
    refresh,
    writes,
    update: (next: readonly ManualAccount[]) => {
      current = next;
    },
    ...searchList(page.container),
  };
};

test("two searchable MCP accounts open separate consent tabs even when replies arrive in reverse order", async () => {
  const first = Promise.withResolvers<{ authorize_url: string }>();
  const second = Promise.withResolvers<{ authorize_url: string }>();
  const replies = [first, second];
  const page = await draw(
    [work, home],
    async () => await replies.shift()?.promise
  );
  page.find("  NoTeS-  ");
  assert.equal(page.list()?.children.length, 2);
  assert.equal(page.list()?.querySelector("input, form"), null);
  await page.press("Connect notes-work");
  assert.equal(page.button("Connect notes-work").disabled, true);
  await page.press("Connect notes-home");
  assert.deepEqual(
    page.tabs.map(({ opener }) => opener),
    [null, null]
  );
  assert.deepEqual(
    page.writes(),
    [work, home].map(({ server, revision }) => ({
      action: "sign_in",
      server,
      revision,
    }))
  );
  const one = "https://login.example.com/authorize?server=work";
  const two = "https://login.example.com/authorize?server=home";
  await act(async () => {
    second.resolve({ authorize_url: two });
    await second.promise;
  });
  assert.deepEqual(
    page.tabs.map(({ sent }) => sent),
    [[], [two]]
  );
  await act(async () => {
    first.resolve({ authorize_url: one });
    await first.promise;
  });
  assert.deepEqual(
    page.tabs.map(({ sent }) => sent),
    [[one], [two]]
  );
  assert.doesNotMatch(
    page.container.innerHTML,
    /login\.example\.com|Allow agent|Remove notes/u
  );
  await page.refresh([connected, home]);
  page.find("notes-work");
  assert.equal(page.list()?.children.length, 1);
  assert.match(
    page.list()?.textContent ?? "",
    /Connected.*Sign in again.*Sign out/u
  );
});

test("sign-out uses the displayed revision and leaves the other account alone", async () => {
  const page = await draw([connected, home], () => ({}));
  page.update([work, home]);
  await page.press("Sign out notes-work");
  assert.deepEqual(page.writes(), [
    { action: "sign_out", server: work.server, revision: connected.revision },
  ]);
  assert.equal(page.button("Connect notes-work").disabled, false);
  assert.equal(page.button("Connect notes-home").disabled, false);
  assert.deepEqual(page.tabs, []);
});

test.each(["bearer", "header", "client_credentials"] as const)(
  "a %s entry retries in place and opens its own native settings",
  async (auth) => {
    const entry: ManualAccount = { ...work, auth, actions: ["reconnect"] };
    const page = await draw([entry], () => ({}));
    page.find("notes-work");
    assert.doesNotMatch(
      page.list()?.textContent ?? "",
      /Sign in|Sign out|Remove|Allow agent/iu
    );
    assert.equal(page.list()?.querySelector("input,form"), null);
    await page.press("Reconnect notes-work");
    assert.deepEqual(page.writes(), [
      { action: "reconnect", revision: work.revision, server: work.server },
    ]);
    assert.deepEqual(page.tabs, []);
    await page.press("Open settings for notes-work");
    assert.deepEqual(page.opened, [
      { pageId: "mcp-client-servers", context: { server: work.server } },
    ]);
    page.update([{ ...entry, state: "connected" }]);
    await act(async () => {
      page.search.focus();
      await Promise.resolve();
    });
    assert.match(page.list()?.textContent ?? "", /Connected/u);
  }
);

test("unapproved, conflicting and unsupported servers leave their configuration alone", async () => {
  const page = await draw([
    { ...work, actions: [], state: "unapproved", approved: false },
    { ...home, actions: [], blocked: "conflict" },
    { ...connected, server: "1password", actions: [], blocked: "unsupported" },
  ]);
  page.find("notes-");
  assert.equal(page.list()?.querySelectorAll("button").length, 2);
  assert.match(
    page.list()?.textContent ?? "",
    /Two connections use this name.*Needs approval/u
  );
  page.find("1password");
  assert.equal(page.list()?.children.length, 2);
  assert.ok(
    page
      .list()
      ?.querySelector('a[href="#/configuration/workers/sample-backend/vault"]')
  );
  assert.match(
    page.list()?.textContent ?? "",
    /This can't be managed here yet\. Open its settings to change it\./u
  );
  assert.deepEqual(page.writes(), []);
});

test("a stale sign-in closes its tab, reports the refusal and reloads the server", async () => {
  const page = await draw([work], (id) => {
    throw typedFailure(id, { _tag: "McpAccountRefused", code: "changed" });
  });
  page.update([{ ...work, actions: [], blocked: "conflict" }]);
  await page.press("Connect notes-work");
  assert.equal(page.tabs[0]?.closed, true);
  assert.deepEqual(page.tabs[0]?.sent, []);
  assert.match(
    page.container.textContent,
    /Two connections use this name.*This connection changed/u
  );
  await page.press("Dismiss error for notes-work");
  assert.equal(page.container.querySelector('[role="alert"]'), null);
  assert.match(page.container.textContent, /Two connections use this name/u);
  assert.equal(
    page.calls.filter(({ functionId }) => functionId === mcpAccountsList.id)
      .length,
    2
  );
});

test("a failed inventory hides stale actions until a fresh read", async () => {
  const page = await draw([work]);
  await page.refresh([work], false);
  assert.match(page.container.textContent, /Couldn't check MCP accounts/u);
  assert.doesNotMatch(page.container.textContent, /notes-work/u);
  assert.deepEqual(page.writes(), []);
});

test("pending consent and a missing guard keep only the sign-out offered by Connect", async () => {
  const page = await draw(
    [
      { ...work, pending: true, actions: ["sign_out"] },
      {
        ...home,
        state: "connected",
        blocked: "guard_missing",
        actions: ["sign_out"],
      },
    ],
    () => ({})
  );
  page.find("notes-");
  assert.match(
    page.list()?.textContent ?? "",
    /You can't sign in here yet.*Sign-in in progress/u
  );
  assert.equal(page.list()?.querySelectorAll("button").length, 4);
  await page.press("Sign out notes-home");
  assert.deepEqual(page.writes(), [
    { action: "sign_out", server: home.server, revision: home.revision },
  ]);
  assert.deepEqual(page.tabs, []);
});

test("a failed consent handoff closes the empty tab and leaves its address out of the page", async () => {
  const page = await draw([work], () => ({
    authorize_url: "http://unusable.example.org/authorize",
  }));
  await page.press("Connect notes-work");
  assert.equal(page.tabs[0]?.closed, true);
  assert.deepEqual(page.tabs[0]?.sent, []);
  assert.match(page.container.textContent, /isn't an https address/u);
  assert.doesNotMatch(page.container.innerHTML, /unusable\.example/u);
});

test("a refused sign-out stays visible after the row leaves Connected", async () => {
  const page = await draw([connected], (id) => {
    throw typedFailure(id, { _tag: "McpAccountRefused", code: "changed" });
  });
  page.find("notes-work");
  const tab = [
    ...page.container.querySelectorAll<HTMLElement>('[role="tab"]'),
  ].find((item) => item.textContent.startsWith("Connected"));
  assert.ok(tab);
  act(() => {
    tab.click();
  });
  page.update([work]);
  await page.press("Sign out notes-work");
  assert.doesNotMatch(page.container.textContent, /Sign out|Needs sign-in/u);
  assert.match(
    page.container.querySelector('[role="alert"]')?.textContent ?? "",
    /notes-work · This connection changed/u
  );
  await page.press("Dismiss error for notes-work");
  assert.equal(page.container.querySelector('[role="alert"]'), null);
});
