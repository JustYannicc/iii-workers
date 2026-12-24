// @vitest-environment happy-dom
// A sign-in that takes the place of a key kept here by somebody else needs connect's consent before
// it opens. On the whole page: the newest press counts, in iii's browser and in a tab of its own.
import assert from "node:assert/strict";

import * as Schema from "effect/Schema";
import { fakeConsole } from "iii-effect-ui/testing";
import { act } from "react";
import { test, vi } from "vitest";

import {
  accountAttempt,
  accountChanged,
  canSignInHereFn,
  replaceConsent,
  signInHereFn,
  signInTab,
} from "../../src/contracts.ts";
import { answers, service, withReadiness } from "../service-answers.ts";
import { mountConnections } from "./connections-page.ts";
import { dialog, dialogIsOpen, pressIn, send } from "./flow-dom.ts";

/** What connect answers: a consent's id is a UUID. */
const FIRST = "00000000-0000-4000-8000-000000000001";
const SECOND = "00000000-0000-4000-8000-000000000002";

const PROVIDER = "https://board.example.com";
const CALLBACK = "https://engine.example.com:3111/connect/callback";

/** Board's own page for the sign-in started as the `count`th. */
const pageOf = (count: number) => {
  const url = new URL("/authorize", PROVIDER);
  url.search = new URLSearchParams({
    client_id: "iii",
    code_challenge: "challenge",
    code_challenge_method: "S256",
    redirect_uri: CALLBACK,
    response_type: "code",
    state: `try-${count}`,
  }).toString();
  return url.href;
};

const readHere = Schema.decodeUnknownSync(signInHereFn.input);
const readTab = Schema.decodeUnknownSync(signInTab.input);

/** Board, with a key somebody else keeps where its copy goes, or none (`kept`). */
const draw = async (where: "iii's browser" | "a tab", kept = true) => {
  const asked: PromiseWithResolvers<{ consent: string }>[] = [];
  const started: (string | undefined)[] = [];
  const held: Promise<undefined>[] = [];
  let over = false;
  const reply = answers([]);
  const board = service("board", "Board", "sign_in");
  const declared = {
    kind: "key",
    owner: "running",
    readers: "owner",
    ...(kept && { kept_elsewhere: true }),
  };
  const client = fakeConsole(
    withReadiness(async (id, payload) => {
      switch (id) {
        case "connect::services::list": {
          return { services: [{ ...board, declared }] };
        }
        case "connect::accounts::list": {
          return { accounts: [] };
        }
        case "connect::clients::list": {
          return {
            clients: [
              {
                accounts_bound: [],
                default: true,
                name: "Board",
                redirect_uri: CALLBACK,
                secret_set: false,
                services: ["board"],
                state: "registers_itself",
                suite: "board",
              },
            ],
          };
        }
        case "connect::mcp-accounts::list": {
          return { services: [] };
        }
        case canSignInHereFn.id: {
          return { ready: where === "iii's browser" };
        }
        case replaceConsent.id: {
          const answer = Promise.withResolvers<{ consent: string }>();
          asked.push(answer);
          return await answer.promise;
        }
        case signInHereFn.id: {
          started.push(readHere(payload).replace);
          return {
            account: "main",
            attempt: `try-${started.length}`,
            expires_at: "2100-01-01T00:00:00Z",
            outcome: "opened",
            tab: `tab-${started.length}`,
          };
        }
        case signInTab.id: {
          const { confirm, replace } = readTab(payload);
          if (confirm === undefined) {
            return {
              account: "main",
              address: PROVIDER,
              callback: CALLBACK,
              client: "iii",
              confirm: "reviewed",
              moves: [],
              registration: null,
              service: "board",
              services: ["Board"],
            };
          }
          started.push(replace);
          const count = started.length;
          await held.shift();
          return {
            account: "main",
            attempt: `try-${count}`,
            service: "board",
            url: pageOf(count),
          };
        }
        case accountAttempt.id: {
          return over
            ? { account: "main", service: "board", state: "done" }
            : { service: "board", state: "waiting" };
        }
        default: {
          return reply(id, payload);
        }
      }
    })
  );
  const page = await mountConnections(client, { confirms: true, panels: true });
  await vi.waitFor(() => {
    page.button("Add account for Board");
  });
  /** Opens the form and presses its button, once it says where the sign-in goes. */
  const begin = async () => {
    await page.press("Add account for Board");
    await vi.waitFor(() => {
      assert.match(dialog().textContent, /You sign in at board\.example\.com/u);
    });
    await send(kept ? "Replace it" : "Sign in");
  };
  /** The same, once connect is asked for the consent it needs. */
  const replace = async () => {
    const before = asked.length;
    await begin();
    await vi.waitFor(() => {
      assert.equal(asked.length, before + 1);
    });
  };
  /** Connect says that the account of the sign-in that waits has connected. */
  const connects = async () => {
    over = true;
    await act(async () => {
      await client.fire(accountChanged.id, {
        account: "main",
        at: "2026-02-20T09:00:00Z",
        message: "Board is connected.",
        service: "board",
        status: "connected",
      });
    });
  };
  return { ...page, asked, begin, connects, held, replace, started };
};

const answered = async (what: () => void) => {
  await act(async () => {
    what();
    await Promise.resolve();
  });
};

test("a second Replace it before connect answered the first opens one sign-in in iii's browser, its own", async () => {
  const page = await draw("iii's browser");
  await page.replace();
  assert.equal(dialogIsOpen(), false);
  await page.replace();
  await answered(() => {
    page.asked[1]?.resolve({ consent: SECOND });
  });
  await vi.waitFor(() => {
    assert.deepEqual(page.started, [SECOND]);
  });
  // Answered late, the first opens nothing beside it.
  await answered(() => {
    page.asked[0]?.resolve({ consent: FIRST });
  });
  assert.deepEqual(page.started, [SECOND]);
  assert.equal(page.opened.length, 1);
  assert.equal(dialogIsOpen(), false);
});

test("Try again before connect answered opens one sign-in, in the tab of the last press", async () => {
  const page = await draw("a tab");
  await page.replace();
  await pressIn(dialog(), "Try again");
  await vi.waitFor(() => {
    assert.equal(page.asked.length, 2);
  });
  await answered(() => {
    page.asked[1]?.resolve({ consent: SECOND });
  });
  await vi.waitFor(() => {
    assert.deepEqual(page.started, [SECOND]);
  });
  await answered(() => {
    page.asked[0]?.resolve({ consent: FIRST });
  });
  await vi.waitFor(() => {
    assert.deepEqual(
      page.tabs.map(({ closed, sent }) => [closed, sent.length]),
      [
        [true, 0],
        [false, 1],
      ]
    );
  });
  assert.deepEqual(page.started, [SECOND]);
  assert.match(
    dialog().textContent,
    /Sign in at Board in the tab that opened/u
  );
});

for (const kept of [true, false]) {
  test(`after Cancel while the tab still opens, the next ${kept ? "Replace it" : "Sign in"} opens, and the late answer nothing`, async () => {
    const page = await draw("a tab", kept);
    const slow = Promise.withResolvers<undefined>();
    page.held.push(slow.promise);
    const start = async (consent: string) => {
      const before = page.started.length;
      if (kept) {
        await page.replace();
        await answered(() => {
          page.asked.at(-1)?.resolve({ consent });
        });
      } else {
        await page.begin();
      }
      await vi.waitFor(() => {
        assert.equal(page.started.length, before + 1);
      });
    };
    await start(FIRST);
    await pressIn(dialog(), "Cancel");
    await start(SECOND);
    await answered(() => {
      slow.resolve(undefined);
    });
    await vi.waitFor(() => {
      assert.deepEqual(
        page.tabs.map(({ closed, sent }) => [closed, sent]),
        [
          [true, []],
          [false, [pageOf(2)]],
        ]
      );
    });
    assert.match(
      dialog().textContent,
      /Sign in at Board in the tab that opened/u
    );
  });
}

test("a sign-in the person gave up opens nothing when its answer comes", async () => {
  const page = await draw("a tab", false);
  const slow = Promise.withResolvers<undefined>();
  page.held.push(slow.promise);
  await page.begin();
  await vi.waitFor(() => {
    assert.equal(page.started.length, 1);
  });
  await pressIn(dialog(), "Cancel");
  await answered(() => {
    slow.resolve(undefined);
  });
  await vi.waitFor(() => {
    assert.deepEqual(
      page.tabs.map(({ closed, sent }) => [closed, sent]),
      [[true, []]]
    );
  });
  assert.equal(dialogIsOpen(), false);
});

test("one given up opens nothing either once the newer one has connected", async () => {
  const page = await draw("a tab", false);
  const slow = Promise.withResolvers<undefined>();
  page.held.push(slow.promise);
  await page.begin();
  await vi.waitFor(() => {
    assert.equal(page.started.length, 1);
  });
  await pressIn(dialog(), "Cancel");
  await page.begin();
  await vi.waitFor(() => {
    assert.deepEqual(page.tabs[1]?.sent, [pageOf(2)]);
  });
  await page.connects();
  await vi.waitFor(() => {
    assert.match([...page.said.values()].at(-1) ?? "", /connected/u);
  });
  await answered(() => {
    slow.resolve(undefined);
  });
  await vi.waitFor(() => {
    assert.deepEqual(
      page.tabs.map(({ closed, sent }) => [closed, sent]),
      [
        [true, []],
        [false, [pageOf(2)]],
      ]
    );
  });
});

test("a private tab is offered only once there is a sign-in it can take the place of", async () => {
  const page = await draw("iii's browser");
  const offer = "Use a private tab for the Board sign-in";
  await page.replace();
  assert.throws(() => page.button(offer));
  await answered(() => {
    page.asked[0]?.resolve({ consent: FIRST });
  });
  await vi.waitFor(() => {
    assert.equal(page.button(offer).disabled, false);
  });
});
