// @vitest-environment happy-dom
// Plex's, Audible's and GitHub's sign-ins by code on their Connections rows: the code, what to do with it on
// the provider's page, the tab this page opens for it, and a console that tab came back to.
import assert from "node:assert/strict";

import { fakeConsole, typedFailure } from "iii-effect-ui/testing";
import { act } from "react";
import { test, vi } from "vitest";

import type { accountAttempt, codeSignIn } from "../../src/contracts.ts";
import { answers, service } from "../service-answers.ts";
import { mountConnections } from "./connections-page.ts";

type Attempt = typeof accountAttempt.output.Type;
type Started = typeof codeSignIn.output.Type;

const START = "connect::accounts::code-sign-in";
const ATTEMPT = "0b5f5c1e-3a52-4d0e-8a63-3f6f5f0c9a11";

const PLEX = {
  ...service("plex", "Plex", "sign_in"),
  sign_in_by_code: true as const,
};
const AUDIBLE = {
  ...service("audible", "Audible", "sign_in"),
  sign_in_by_code: true as const,
  sign_in_with: "Amazon",
};

// Declared, with a copy for its worker: connected from its row like any other.
const GITHUB = {
  ...service("github", "GitHub", "sign_in"),
  declared: {
    kind: "key" as const,
    owner: "running" as const,
    readers: "owner" as const,
  },
  acts_as_person: { deletes_repositories: true },
  sign_in_by_code: true as const,
};
/** Said on GitHub's row, and on no other's. */
const RIGHTS =
  "iii can then do everything you can on GitHub, deleting repositories included.";

const started = (use: Started["use"], link: string): Started => ({
  account: "main",
  attempt: ATTEMPT,
  code: "CB7XK",
  link,
  use,
});

const mounted = async (
  row: typeof PLEX | typeof AUDIBLE | typeof GITHUB,
  answer: Started | Error,
  context?: Readonly<Record<string, string>>
) => {
  const reply = answers([]);
  const ended = Promise.withResolvers<Attempt>();
  const client = fakeConsole(async (id, payload) => {
    switch (id) {
      case "connect::services::list": {
        return { services: [row] };
      }
      case "connect::accounts::list": {
        return { accounts: [] };
      }
      case "connect::mcp-accounts::list": {
        return { services: [] };
      }
      case START: {
        if (answer instanceof Error) {
          throw answer;
        }
        return answer;
      }
      case "connect::accounts::attempt": {
        return await ended.promise;
      }
      default: {
        return reply(id, payload);
      }
    }
  });
  const page = await mountConnections(client, { context, panels: true });
  const text = () => page.container.textContent;
  const end = async (status: Attempt) => {
    await act(async () => {
      ended.resolve(status);
      await ended.promise;
    });
  };
  return { ...page, end, text };
};

for (const [row, press, opens, use, link, does, says] of [
  [
    PLEX,
    "Connect Plex",
    "Open Plex's page",
    "if_asked",
    "https://app.example.com/auth#?code=CB7XK&forwardUrl=x",
    /allow this connection\. If it asks for a code, it is:CB7XK/u,
    /Allow the connection on Plex's page\. If it asks for a code, it is CB7XK\./u,
  ],
  [
    AUDIBLE,
    "Sign in with Amazon",
    "Open Amazon's page",
    "enter",
    "https://www.example.com/a/code",
    /sign in there and enter this code\.CB7XK/u,
    /Enter the code CB7XK on Amazon's page\./u,
  ],
  [
    GITHUB,
    "Connect GitHub",
    "Open GitHub's page",
    "enter",
    "https://github.com/login/device",
    /sign in there and enter this code\.CB7XK/u,
    /Enter the code CB7XK on GitHub's page\./u,
  ],
] as const) {
  test(`${row.name}'s code is on its row, and only the provider's page opens`, async () => {
    const page = await mounted(row, started(use, link));
    await vi.waitFor(() => {
      page.button(press);
    });
    assert.equal(page.button(press).querySelector("svg"), null);
    // What it gives iii, before the press and beside the code: both before anybody can approve it.
    assert.equal(page.text().includes(RIGHTS), row === GITHUB);
    assert.doesNotMatch(page.text(), /new tab/u);
    await page.press(press);
    const anchor = await vi.waitFor(() => {
      const found = page.container.querySelector<HTMLAnchorElement>(
        `a[aria-label="${opens}"]`
      );
      assert.ok(found, page.text());
      return found;
    });
    assert.match(page.text(), does);
    assert.equal(page.text().includes(RIGHTS), row === GITHUB);
    assert.match([...page.said.values()].join("\n"), says);
    assert.equal(anchor.getAttribute("href"), link);
    assert.deepEqual(page.tabs, []);
    assert.deepEqual(
      page.calls.find(({ functionId }) => functionId === START)?.payload,
      { console: "https://console.example.com/", service: row.id }
    );
    await act(async () => {
      anchor.click();
      await Promise.resolve();
    });
    // Opened by this page, so it can close itself, and cut from it before it goes anywhere.
    assert.deepEqual(
      page.tabs.map(({ opener, sent }) => ({ opener, sent })),
      [{ opener: null, sent: [link] }]
    );
    await page.end({ account: "main", service: row.id, state: "done" });
    await vi.waitFor(() => {
      assert.doesNotMatch(page.text(), /CB7XK/u);
    });
  });
}

test("a start Amazon refuses says why on the row, without a word of how connect works", async () => {
  const page = await mounted(
    AUDIBLE,
    typedFailure(START, {
      _tag: "SignInFailed",
      kind: "service",
      reason: "planted-words",
      said: { args: { service: "Audible" }, id: "amazon-sign-in.no-code" },
    })
  );
  await vi.waitFor(() => {
    page.button("Sign in with Amazon");
  });
  await page.press("Sign in with Amazon");
  await vi.waitFor(() => {
    assert.match(page.text(), /Amazon did not give a code for Audible/u);
  });
  assert.doesNotMatch(page.text(), /planted-words|Stop waiting/u);
});

test("a console Plex's tab came back to waits for the answer, with no code to show", async () => {
  const page = await mounted(PLEX, new Error("not started here"), {
    attempt: ATTEMPT,
    service: "plex",
  });
  await vi.waitFor(() => {
    assert.match(page.text(), /Waiting for Plex to confirm the sign-in\./u);
  });
  await page.end({
    reason: { key: "pin-sign-in.expired", text: "planted-words" },
    service: "plex",
    state: "failed",
  });
  await vi.waitFor(() => {
    assert.match(page.text(), /code ran out before it was confirmed at Plex/u);
  });
});

test("a console Plex's tab came back to says so when connect has forgotten the sign-in", async () => {
  const page = await mounted(PLEX, new Error("not started here"), {
    attempt: ATTEMPT,
    service: "plex",
  });
  await page.end({ service: "", state: "gone" });
  await vi.waitFor(() => {
    assert.match(page.text(), /This Plex sign-in is no longer open/u);
  });
});

test("an account whose stores are gone is told to connect again, not to try again", async () => {
  const page = await mounted(
    AUDIBLE,
    typedFailure(START, {
      _tag: "SignInFailed",
      kind: "not_set_up",
      reason: "planted-words",
      said: { args: { suite: "Audible" }, id: "sign-in.renew-no-store" },
    })
  );
  await vi.waitFor(() => {
    page.button("Sign in with Amazon");
  });
  await page.press("Sign in with Amazon");
  await vi.waitFor(() => {
    assert.match(page.text(), /no longer has a supported marketplace/u);
  });
});
