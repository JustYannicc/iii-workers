// @vitest-environment happy-dom
// Plex's, Audible's and GitHub's sign-ins by code: the code in the dialog, what to do with it on the
// provider's page, the tab this page opens for it, and a console that tab came back to.
import assert from "node:assert/strict";

import { fakeConsole, typedFailure } from "iii-effect-ui/testing";
import { act } from "react";
import { test, vi } from "vitest";

import type { accountAttempt, codeSignIn } from "../../src/contracts.ts";
import { answers, keyAccount, service } from "../service-answers.ts";
import { mountConnections } from "./connections-page.ts";
import { findButton, isOff, lineOf } from "./flow-dom.ts";
import {
  dialog,
  dialogButtons,
  dialogText,
  pressInDialog,
} from "./one-dialog.ts";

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
/** Said in GitHub's dialog, and in no other's. */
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
    "Add account for Plex",
    "Open Plex's page",
    "if_asked",
    "https://app.example.com/auth#?code=CB7XK&forwardUrl=x",
    /allow this connection\. If it asks for a code, it is:CB7XK/u,
    /Allow the connection on Plex's page\. If it asks for a code, it is CB7XK\./u,
  ],
  [
    AUDIBLE,
    "Add account for Audible",
    "Open Amazon's page",
    "enter",
    "https://www.example.com/a/code",
    /sign in there and enter this code\.CB7XK/u,
    /Enter the code CB7XK on Amazon's page\./u,
  ],
  [
    GITHUB,
    "Add account for GitHub",
    "Open GitHub's page",
    "enter",
    "https://github.com/login/device",
    /sign in there and enter this code\.CB7XK/u,
    /Enter the code CB7XK on GitHub's page\./u,
  ],
] as const) {
  test(`${row.name}'s code is in the dialog, and only the provider's page opens`, async () => {
    const page = await mounted(row, started(use, link));
    await vi.waitFor(() => {
      page.button(press);
    });
    await page.press(press);
    // What it gives iii is read before there is a code anybody could approve, and beside the code.
    if (row === GITHUB) {
      assert.ok(dialogText().includes(RIGHTS), dialogText());
      assert.equal(
        page.calls.some(({ functionId }) => functionId === START),
        false
      );
      await pressInDialog("Sign in");
    }
    const anchor = await vi.waitFor(() => {
      const found = dialog().querySelector<HTMLAnchorElement>(
        `a[aria-label="${opens}"]`
      );
      assert.ok(found, dialogText());
      return found;
    });
    assert.match(dialogText(), does);
    assert.equal(dialogText().includes(RIGHTS), row === GITHUB);
    assert.ok(dialogButtons().includes("Copy the code"));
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
    // It ends by itself.
    await vi.waitFor(() => {
      assert.doesNotMatch(dialogText(), /CB7XK/u);
    });
  });
}

for (const [row, use, key, says] of [
  [
    PLEX,
    "if_asked",
    "pin-sign-in.expired",
    /The code ran out before it was confirmed at Plex\./u,
  ],
  [
    AUDIBLE,
    "enter",
    "amazon-sign-in.expired",
    /The code ran out before it was entered at Amazon\./u,
  ],
  [
    GITHUB,
    "enter",
    "pin-sign-in.expired",
    /The code ran out before it was confirmed at GitHub\./u,
  ],
] as const) {
  test(`${row.name}'s code that ran out is said in the dialog, and Sign in starts anew`, async () => {
    const page = await mounted(
      row,
      started(use, "https://www.example.com/code")
    );
    await vi.waitFor(() => {
      page.button(`Add account for ${row.name}`);
    });
    await page.press(`Add account for ${row.name}`);
    if (row === GITHUB) {
      await pressInDialog("Sign in");
    }
    await vi.waitFor(() => {
      assert.match(dialogText(), /CB7XK/u);
    });
    await page.end({
      reason: { key, text: "planted-words" },
      service: row.id,
      state: "failed",
    });
    await vi.waitFor(() => {
      assert.match(dialogText(), says);
    });
    assert.doesNotMatch(document.body.textContent, /CB7XK|planted-words/u);
    assert.equal(dialog().querySelector("a[href]") === null, true);
    await pressInDialog("Sign in");
    assert.equal(
      page.calls.filter(({ functionId }) => functionId === START).length,
      2
    );
  });
}

test("a start Amazon refuses says why in the dialog, without a word of how connect works", async () => {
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
    page.button("Add account for Audible");
  });
  await page.press("Add account for Audible");
  await vi.waitFor(() => {
    assert.match(dialogText(), /Amazon did not give a code for Audible/u);
  });
  assert.doesNotMatch(document.body.textContent, /planted-words/u);
  // Said once: the row behind the dialog does not repeat it, nor once the dialog is closed.
  assert.doesNotMatch(page.text(), /did not give a code/u);
  assert.ok(dialogButtons().includes("Sign in"));
  await pressInDialog("Cancel");
  assert.doesNotMatch(page.text(), /did not give a code/u);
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
    page.button("Add account for Audible");
  });
  await page.press("Add account for Audible");
  await vi.waitFor(() => {
    assert.match(
      dialogText(),
      /no longer has a supported marketplace\. Remove it, then connect it again\./u
    );
  });
});

/** An account of GitHub's that works, `work` the default. */
const kept = (account: string, name: string) => ({
  ...keyAccount("github", account),
  default: account === "work",
  identity: { id: name, name },
  named: true,
  proof: "proved" as const,
});

test("a key kept for one GitHub account that connect cannot replace is said on its line, which offers no sign-in", async () => {
  const reply = answers([]);
  const client = fakeConsole(async (id, payload) => {
    switch (id) {
      case "connect::services::list": {
        const declared = {
          ...GITHUB.declared,
          kept_unreadable_accounts: ["work"],
        };
        return { services: [{ ...GITHUB, declared }] };
      }
      case "connect::accounts::list": {
        return { accounts: [kept("work", "ada"), kept("home", "grace")] };
      }
      default: {
        return await reply(id, payload);
      }
    }
  });
  const page = await mountConnections(client);
  await vi.waitFor(() => {
    lineOf(page.container, "work");
  });
  const line = lineOf(page.container, "work");
  assert.match(
    line.textContent,
    /Error.*A key for GitHub is already kept on this server, and this page can't replace it\. Whoever runs this server needs to remove it first\./u
  );
  assert.doesNotMatch(document.body.textContent, /to replace it/u);
  assert.equal(findButton(line, "Sign in again: work") === undefined, true);
  assert.equal(await isOff(page.container, "work", "Sign in again"), true);
  await page.press("More for work");
  assert.equal(await isOff(page.container, "home", "Sign in again"), false);
});
