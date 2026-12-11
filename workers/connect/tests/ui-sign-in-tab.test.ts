// Opening a sign-in in its own tab, with a stand-in for the browser: the tab opens before the
// link is asked for, loses its opener, goes only to a web address the browser can reach, and is
// closed again when it cannot go anywhere.
import assert from "node:assert/strict";
import { test } from "node:test";

import type { ConnectApi } from "../ui/src/api.ts";
import { openSignIn, whyNotOpen } from "../ui/src/sign-in-tab.ts";
import type { Opener, SignInTab } from "../ui/src/sign-in-tab.ts";
import type { SignInInput } from "../ui/src/types.ts";

const BASE = "https://engine.example.com:3111";

const browser = (
  host = "console.example.com",
  blocked = false
): Opener & { readonly tabs: (SignInTab & { at: string | null })[] } => {
  const tabs: (SignInTab & { at: string | null })[] = [];
  return {
    host,
    open: () => {
      if (blocked) {
        return null;
      }
      const tab = {
        at: null as string | null,
        close: () => {
          tab.closed = true;
        },
        closed: false,
        location: {
          replace: (url: string) => {
            tab.at = url;
          },
        },
        opener: {} as unknown,
      };
      tabs.push(tab);
      return tab;
    },
    tabs,
  };
};

const api = (url: string, seen: SignInInput[] = []): ConnectApi => ({
  read: async () => await Promise.reject(new Error("not read here")),
  signIn: async (input) => {
    seen.push(input);
    return await Promise.resolve({
      account: input.account ?? "main",
      service: input.service,
      url,
    });
  },
  watch: () => () => {
    // Nothing to stop: no events are watched here.
  },
});

await test("a sign-in connect links to opens in a tab cut from the console", async () => {
  const seen: SignInInput[] = [];
  const at = browser();
  const account = await openSignIn(
    { input: { service: "todoist" }, kind: "sign-in" },
    api(`${BASE}/connect/start?service=todoist&account=main`, seen),
    at
  );
  assert.equal(account, "main");
  assert.deepEqual(seen, [{ service: "todoist" }]);
  assert.equal(at.tabs.length, 1);
  assert.equal(at.tabs[0]?.opener, null);
  assert.equal(
    at.tabs[0]?.at,
    `${BASE}/connect/start?service=todoist&account=main`
  );
});

await test("a page link opens without asking connect", async () => {
  const seen: SignInInput[] = [];
  const at = browser();
  const account = await openSignIn(
    { kind: "page", url: `${BASE}/connect#notes` },
    api("unused", seen),
    at
  );
  assert.equal(account, undefined);
  assert.deepEqual(seen, []);
  assert.equal(at.tabs[0]?.at, `${BASE}/connect#notes`);
});

await test("a blocked tab, a link nobody can open, or a tab closed early says why and leaves no tab", async () => {
  await assert.rejects(
    openSignIn(
      { kind: "page", url: `${BASE}/connect#notes` },
      api(""),
      browser("console.example.com", true)
    ),
    /did not open a new tab/u
  );
  const refused = [
    "data:text/html,hello",
    "engine.example.com/connect",
    "http://engine.example.com:3111/connect/start?service=todoist&account=main",
    "http://127.0.0.1:3111/connect/start?service=todoist&account=main",
  ].map((url) => ({ at: browser(), url }));
  await Promise.all(
    refused.map(async ({ at, url }) => {
      await assert.rejects(
        openSignIn(
          { input: { service: "todoist" }, kind: "sign-in" },
          api(url),
          at
        )
      );
    })
  );
  for (const { at } of refused) {
    assert.equal(at.tabs[0]?.closed, true);
    assert.equal(at.tabs[0]?.at, null);
  }
  const early = browser();
  const closing: ConnectApi = {
    ...api(`${BASE}/connect/start`),
    signIn: async (input) => {
      early.tabs[0]?.close();
      return await api(`${BASE}/connect/start`).signIn(input);
    },
  };
  await assert.rejects(
    openSignIn(
      { input: { service: "todoist" }, kind: "sign-in" },
      closing,
      early
    ),
    /closed before it opened/u
  );
});

await test("loopback links are refused only for a console on another machine", () => {
  const loopback = "http://127.0.0.1:3111/connect#todoist";
  const remote = whyNotOpen(loopback, "console.example.com");
  assert.ok("why" in remote);
  assert.match(remote.why, /Set public_url/u);
  assert.deepEqual(whyNotOpen(loopback, "127.0.0.1"), { href: loopback });
  const plain = whyNotOpen(
    "http://engine.example.com:3111/connect#todoist",
    "console.example.com"
  );
  assert.ok("why" in plain);
  assert.match(plain.why, /not https/u);
});
