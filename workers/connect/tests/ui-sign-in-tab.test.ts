// Opening a sign-in in its own tab, with a stand-in for the browser: the tab opens before the
// link is asked for, loses its opener, goes only to a web address the browser can reach, and is
// closed again when it cannot go anywhere.
import assert from "node:assert/strict";

import { test } from "vitest";

import { openSignIn, whyNotOpen } from "../ui/src/sign-in-tab.ts";
import type { Opener, SignInLinks, SignInTab } from "../ui/src/sign-in-tab.ts";
import type { SignInInput } from "../ui/src/suites.ts";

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

const api = (url: string, seen: SignInInput[] = []): SignInLinks => ({
  signIn: async (input) => {
    seen.push(input);
    return await Promise.resolve({
      account: input.account ?? "main",
      attempt: "example-attempt",
      service: input.service,
      url,
    });
  },
});

test("a sign-in connect links to opens in a tab cut from the console", async () => {
  const seen: SignInInput[] = [];
  const at = browser();
  const account = await openSignIn(
    { input: { service: "todoist" }, kind: "sign-in" },
    api(`${BASE}/connect/start?service=todoist&account=main`, seen),
    at
  );
  assert.deepEqual(account, { account: "main", attempt: "example-attempt" });
  assert.deepEqual(seen, [{ service: "todoist" }]);
  assert.equal(at.tabs.length, 1);
  assert.equal(at.tabs[0]?.opener, null);
  assert.equal(
    at.tabs[0]?.at,
    `${BASE}/connect/start?service=todoist&account=main`
  );
});

test("a blocked tab, a link nobody can open, or a tab closed early says why and leaves no tab", async () => {
  await assert.rejects(
    openSignIn(
      { input: { service: "notes" }, kind: "sign-in" },
      api(""),
      browser("console.example.com", true)
    ),
    /did not open a new tab/u
  );
  const refused = [
    "data:text/html,hello",
    "engine.example.com/connect/start?service=todoist",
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
  const closing: SignInLinks = {
    ...api(`${BASE}/connect/start?service=todoist`),
    signIn: async (input) => {
      early.tabs[0]?.close();
      return await api(`${BASE}/connect/start?service=todoist`).signIn(input);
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

test("loopback links are refused only for a console on another machine", () => {
  const loopback = "http://127.0.0.1:3111/connect/start?service=todoist";
  const remote = whyNotOpen(loopback, "console.example.com");
  assert.ok("why" in remote);
  assert.match(remote.why, /only works on the server itself/u);
  assert.deepEqual(whyNotOpen(loopback, "127.0.0.1"), { href: loopback });
  const plain = whyNotOpen(
    "http://engine.example.com:3111/connect/start?service=todoist",
    "console.example.com"
  );
  assert.ok("why" in plain);
  assert.match(plain.why, /isn't an https address/u);
});

test("why a link cannot open is a fixed sentence: it never quotes the link or its host", () => {
  const planted = "k-planted-0123456789abcdef";
  const reasons = [
    whyNotOpen(`not an address ${planted}`, "console.example.com"),
    whyNotOpen(
      `http://${planted}.example.com/connect/start?key=${planted}`,
      "console.example.com"
    ),
    whyNotOpen(`http://127.0.0.1:3111/${planted}`, "console.example.com"),
  ];
  for (const reason of reasons) {
    assert.ok("why" in reason);
    assert.equal(reason.why.includes(planted), false, reason.why);
    assert.equal(reason.why.includes("127.0.0.1"), false, reason.why);
  }
});

test("old overview links give directions, while a prefixed start link and a console attempt open", () => {
  for (const path of [
    "/connect",
    "/connect#notes",
    "/connect/?service=notes",
    "/connect/start",
    "/connect/start?suite=notes",
    "/authorize?server=cloudflare-home",
  ]) {
    const refused = whyNotOpen(new URL(path, BASE).href, "console.example.com");
    assert.ok("why" in refused);
    assert.match(refused.why, /Connections page/u);
  }
  for (const path of [
    "/prefix/connect/start?service=notes",
    "/connect/start?attempt=abc",
  ]) {
    const { href } = new URL(path, BASE);
    assert.deepEqual(whyNotOpen(href, "console.example.com"), { href });
  }
});
