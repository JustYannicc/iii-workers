// @vitest-environment happy-dom
// Connections open in two panes of one console: a sign-in begun in one copy is the same one in the
// other, which shows it waiting and begins no second one, and it is still there when the page is
// opened again before it ended. What a person types stays in its own copy.
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";

import type * as Schema from "effect/Schema";
import { fakeConsole } from "iii-effect-ui/testing";
import { act } from "react";
import { test, vi } from "vitest";

import { attemptEnded } from "../../src/contracts.ts";
import {
  answers,
  keyAccount,
  service,
  withReadiness,
} from "../service-answers.ts";
import { mountConnections, searchList } from "./connections-page.ts";
import { dialog, pressIn } from "./flow-dom.ts";

const AGAIN = "connect::mcp-accounts::sign-in-again";
const ATTEMPT = "0b5f5c1e-3a52-4d0e-8a63-3f6f5f0c9a11";
const WAITS = /in the tab that opened/u;
/** Longer than a closed page's store waits for the next copy. */
const A_WHILE_MS = 700;

const until = async (check: () => void) => {
  // Outside act, which would hold back what the page draws until it ends.
  await vi.waitFor(check, { timeout: 5000 });
};

/** The time itself is what is tested: nothing says that a store did not end. */
const aWhile = async () => {
  await sleep(A_WHILE_MS);
};

const console = () => {
  let state: "connected" | "sign_in_again" = "sign_in_again";
  let attempt: Schema.Json = { service: "cloud", state: "waiting" };
  const unasked = answers([]);
  const client = fakeConsole(
    withReadiness(async (id, payload) => {
      switch (id) {
        case "connect::accounts::list": {
          return { accounts: [keyAccount("music", "songs")] };
        }
        case "connect::services::list": {
          return {
            services: [
              service("cloud", "Cloud", "mcp_client"),
              service("music", "Music", "sign_in"),
            ],
          };
        }
        case "connect::mcp-accounts::list": {
          return {
            services: [
              {
                accounts: [
                  {
                    by: "connect",
                    label: "clouds",
                    server: "cloud-clouds",
                    state,
                    ...(state === "connected" && {
                      proof: "proved",
                      proved_at: new Date().toISOString(),
                    }),
                  },
                ],
                guard: "ready",
                guard_glob: "mcp::cloud-*::*",
                mcp_client: "ready",
                service: "cloud",
              },
            ],
          };
        }
        case AGAIN: {
          return {
            attempt: ATTEMPT,
            authorize_url: "https://login.example.com/authorize",
          };
        }
        case "connect::accounts::attempt": {
          return attempt;
        }
        default: {
          return await unasked(id, payload);
        }
      }
    })
  );
  return {
    /** How many sign-ins were begun. */
    begun: () =>
      client.calls.filter(({ functionId }) => functionId === AGAIN).length,
    finish: async () => {
      state = "connected";
      attempt = { account: "clouds", service: "cloud", state: "done" };
      await act(async () => {
        await client.fire(attemptEnded.id, { attempt: ATTEMPT });
        await client.fire("connect::mcp-accounts::on-changed", {});
      });
    },
    open: async () => {
      const page = await mountConnections(client);
      return { ...page, text: () => page.container.textContent };
    },
  };
};

type Page = Awaited<ReturnType<ReturnType<typeof console>["open"]>>;

/** Begins the account's sign-in on this copy, as far as the tab that opened. */
const begin = async (page: Page) => {
  await until(() => {
    assert.equal(page.button("Sign in again: clouds").disabled, false);
  });
  await page.press("Sign in again: clouds");
  await pressIn(dialog(), "Sign in");
  await until(() => {
    assert.match(dialog().textContent, WAITS);
  });
};

test("a sign-in begun in one pane is the one the other shows, and ends in both", async () => {
  const engine = console();
  const one = await engine.open();
  const other = await engine.open();
  await begin(one);
  await until(() => {
    assert.match(other.text(), WAITS);
  });
  assert.equal(engine.begun(), 1);
  await engine.finish();
  await until(() => {
    assert.doesNotMatch(other.text(), WAITS);
    assert.match(other.text(), /cloudsConnected/u);
    assert.match(one.text(), /cloudsConnected/u);
  });
});

test("a pane opened after a sign-in began shows it, also once the one it began in is closed", async () => {
  const engine = console();
  const one = await engine.open();
  await begin(one);
  const other = await engine.open();
  assert.match(other.text(), WAITS);
  one.unmount();
  await aWhile();
  assert.match(other.text(), WAITS);
  assert.equal(engine.begun(), 1);
});

test("the page opened again before a sign-in ended still shows it, and after it ended nothing of it", async () => {
  const engine = console();
  const first = await engine.open();
  await begin(first);
  first.unmount();
  await aWhile();
  const back = await engine.open();
  assert.match(back.text(), WAITS);
  assert.equal(engine.begun(), 1);
  back.unmount();
  await engine.finish();
  const last = await engine.open();
  await until(() => {
    assert.match(last.text(), /cloudsConnected/u);
  });
  assert.doesNotMatch(last.text(), WAITS);
});

test("what is searched in one copy stays there", async () => {
  const engine = console();
  const one = await engine.open();
  const other = await engine.open();
  await until(() => {
    searchList(one.container);
    searchList(other.container);
  });
  searchList(one.container).find("music");
  assert.equal(searchList(one.container).search.value, "music");
  assert.equal(searchList(other.container).search.value, "");
});
