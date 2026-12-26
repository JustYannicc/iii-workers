// @vitest-environment happy-dom
// A sign-in that opens at the provider, in a tab of the person's own: what the dialog says of where
// it goes, the one tab the press opens, and that no other address than that one is ever opened.
import assert from "node:assert/strict";

import { Schema } from "effect";
import { fakeConsole } from "iii-effect-ui/testing";
import { act } from "react";
import { onTestFinished, test, vi } from "vitest";

import { accountAttempt, signInTab } from "../../src/contracts.ts";
import { sample } from "../../ui/fixtures/sample.ts";
import { openProvider } from "../../ui/src/provider-tab.ts";
import type { ConfirmProvider } from "../../ui/src/provider-tab.ts";
import type { Opener } from "../../ui/src/sign-in-tab.ts";
import { answers, withReadiness } from "../service-answers.ts";
import { mountConnections, searchList } from "./connections-page.ts";
import { dialog, pressIn, send } from "./flow-dom.ts";

const address = "https://accounts.google.com";
const callback = "https://auth.example.com/connect/callback";
const consent = new URL("/o/oauth2/v2/auth", address);
consent.search = new URLSearchParams({
  client_id: "work-app",
  code_challenge: "challenge",
  code_challenge_method: "S256",
  redirect_uri: callback,
  response_type: "code",
  state: "one-attempt",
}).toString();

const unexpected = (): never => assert.fail("Unexpected action");

const MOVE = {
  from: "https://old.example.com",
  name: "Drive",
  to: "https://new.example.com",
};

/** The dialog for a first Google account, with two apps to choose from. */
const opened = async (
  url = consent.href,
  moves = [MOVE].slice(1),
  /** Until this settles, connect has not said where a sign-in goes. */
  looked?: Promise<undefined>
) => {
  sessionStorage.clear();
  const other = answers([]);
  const [app] = sample.clients;
  assert.ok(app);
  const primary = {
    ...app,
    accounts_bound: [],
    client_id: "work-app",
    next_redirect_uri: "https://later.example.com/connect/callback",
    redirect_uri: callback,
  };
  const office = {
    ...primary,
    client_ref: "workref",
    default: false,
    name: "Office",
  };
  const client = fakeConsole(
    withReadiness(async (id, payload) => {
      switch (id) {
        case "connect::services::list": {
          return {
            services: sample.services.filter(
              ({ id: each }) => each === "gmail"
            ),
          };
        }
        case "connect::accounts::list": {
          return { accounts: [] };
        }
        case "connect::clients::list": {
          return { clients: [primary, office] };
        }
        case "connect::mcp-accounts::list":
        case "connect::steps::list": {
          return { services: [] };
        }
        case "connect::accounts::can-sign-in-here": {
          return { ready: false };
        }
        case accountAttempt.id: {
          return { service: "gmail", state: "waiting" };
        }
        case signInTab.id: {
          const input = Schema.decodeUnknownSync(signInTab.input)(payload);
          const ref = input.client_ref ?? "legacy";
          await looked;
          return input.confirm === undefined
            ? {
                account: "main",
                address,
                callback,
                client: ref === "workref" ? "Office" : "Google",
                confirm: `reviewed-${ref}`,
                moves,
                registration: { id: "work-app", ref },
                service: "gmail",
                services: ["Gmail"],
              }
            : {
                account: "main",
                attempt: "provider-attempt",
                service: "gmail",
                url,
              };
        }
        default: {
          return other(id, payload);
        }
      }
    })
  );
  const page = await mountConnections(client);
  searchList(page.container).find("Google");
  await page.press("Add account for Google");
  if (looked === undefined) {
    await vi.waitFor(() => {
      assert.match(
        dialog().textContent,
        /You sign in at accounts\.google\.com/u
      );
    });
  }
  return {
    ...page,
    /** What connect was asked to start, the questions of where it would go aside. */
    started: () =>
      client.calls
        .filter(({ functionId }) => functionId === signInTab.id)
        .map(({ payload }) =>
          Schema.decodeUnknownSync(signInTab.input)(payload)
        )
        .filter(({ confirm }) => confirm !== undefined),
  };
};

const pickOffice = async () => {
  const picker = dialog().querySelector<HTMLElement>('[role="combobox"]');
  assert.ok(picker);
  await act(async () => {
    picker.click();
    await Promise.resolve();
  });
  const office = [
    ...document.querySelectorAll<HTMLElement>('[role="option"]'),
  ].find(({ textContent }) => textContent.startsWith("Office"));
  assert.ok(office);
  await act(async () => {
    office.click();
    await Promise.resolve();
  });
  await vi.waitFor(() => {
    assert.match(dialog().textContent, /with Office/u);
  });
};

test("the dialog says where it goes before anything opens, and Cancel starts nothing", async () => {
  const { container, prompts, started, tabs } = await opened(consent.href, [
    MOVE,
  ]);
  const said = dialog().textContent;
  assert.match(said, /You sign in at accounts\.google\.com with Google/u);
  assert.ok(said.includes(callback));
  assert.match(
    said,
    /Drive moved from https:\/\/old\.example\.com to https:\/\/new\.example\.com/u
  );
  // The address planned for later is nobody's to allow yet.
  assert.doesNotMatch(said, /later\.example\.com/u);
  await pressIn(dialog(), "Cancel");
  assert.deepEqual(tabs, []);
  assert.deepEqual(started(), []);
  assert.deepEqual(prompts, []);
  assert.doesNotMatch(container.textContent, /in the tab that opened/u);
});

test("a sign-in the person says no to, asked after the press, is said to be unfinished", async () => {
  const looked = Promise.withResolvers<undefined>();
  const { prompts, started, tabs } = await opened(
    consent.href,
    [MOVE],
    looked.promise
  );
  await send();
  await act(async () => {
    looked.resolve(undefined);
    await looked.promise;
  });
  await vi.waitFor(() => {
    assert.match(dialog().textContent, /The sign-in was not finished\./u);
  });
  assert.equal(prompts.length, 1);
  assert.deepEqual(started(), []);
  assert.deepEqual(
    tabs.flatMap(({ sent }) => sent),
    []
  );
});

test("saying no to a sign-in that was cancelled before leaves nothing on the row", async () => {
  const looked = Promise.withResolvers<undefined>();
  const { container, prompts, tabs } = await opened(
    consent.href,
    [MOVE],
    looked.promise
  );
  await send();
  await pressIn(dialog(), "Cancel");
  await act(async () => {
    looked.resolve(undefined);
    await looked.promise;
  });
  await vi.waitFor(() => {
    assert.equal(
      tabs.every(({ closed }) => closed),
      true
    );
  });
  assert.ok(prompts.length <= 1);
  assert.doesNotMatch(container.textContent, /not finished|didn't/u);
});

test("one press opens just the provider's page, in one detached tab, through the app picked", async () => {
  const { prompts, started, tabs } = await opened();
  await pickOffice();
  await send();
  await vi.waitFor(() => {
    assert.deepEqual(tabs[0]?.sent, [consent.href]);
  });
  assert.equal(tabs.length, 1);
  assert.equal(tabs[0]?.opener, null);
  assert.deepEqual(prompts, []);
  const [start, ...others] = started();
  assert.deepEqual(others, []);
  assert.equal(start?.client_ref, "workref");
  assert.equal(start.confirm, "reviewed-workref");
  assert.match(dialog().textContent, /in the tab that opened/u);
  // The same sign-in once more, for a tab that was closed: said on the page, so nothing is asked.
  await pressIn(dialog(), "Try again");
  await vi.waitFor(() => {
    assert.deepEqual(tabs[1]?.sent, [consent.href]);
  });
  assert.deepEqual(
    started().map(({ client_ref: ref }) => ref),
    ["workref", "workref"]
  );
});

test.for([
  "https://auth.example.com/connect/start?service=gmail",
  consent.href.replace("work-app", "another-app"),
  consent.href.replace(address, "https://other.example.com"),
  consent.href.replace("auth.example.com", "wrong.example.com"),
])("a changed or intermediate destination never opens (%s)", async (url) => {
  const { tabs } = await opened(url);
  await send();
  await vi.waitFor(() => {
    assert.ok(dialog().querySelector('[role="alert"]'), "why is said");
  });
  assert.deepEqual(
    tabs.map(({ closed, sent }) => ({ closed, sent })),
    [{ closed: true, sent: [] }]
  );
  assert.doesNotMatch(dialog().textContent, /in the tab that opened/u);
});

test("a sign-in confirmed on the checklist opens one tab with no further question", async () => {
  const asked: string[] = [];
  const visits: string[] = [];
  const inputs: (typeof signInTab.input.Type)[] = [];
  const review = {
    account: "main",
    address,
    callback,
    client: "Office",
    confirm: "reviewed",
    moves: [],
    registration: { id: "work-app", ref: "workref" },
    service: "gmail",
    services: ["Gmail", "Drive"],
  };
  const input = {
    left_out: ["google-admin"],
    service: "gmail",
    services: ["gmail", "google-drive"],
  };
  const provider = {
    ask: async (given: typeof signInTab.input.Type) => {
      inputs.push(given);
      return await Promise.resolve({
        account: "main",
        attempt: "provider-attempt",
        service: "gmail",
        url: consent.href,
      });
    },
    confirm: async (words: Parameters<ConfirmProvider>[0]) => {
      const { title } = words(false);
      asked.push(title);
      return await Promise.resolve(false);
    },
    suite: "google",
  };
  const browser: Opener = {
    console: "https://console.example.com/",
    host: "console.example.com",
    open: () => ({
      close: unexpected,
      closed: false,
      location: {
        replace: (next: string) => {
          visits.push(next);
        },
      },
      opener: {},
    }),
  };
  sessionStorage.clear();
  const action = { first: review, input, kind: "sign-in" as const };
  await openProvider({ ...action, confirmed: true }, browser, provider);
  assert.deepEqual(asked, []);
  assert.deepEqual(visits, [consent.href]);
  // The console's address goes with it: without that the tab would end on connect's own page.
  assert.deepEqual(inputs, [
    {
      ...input,
      confirm: "reviewed",
      console: "https://console.example.com/",
    },
  ]);

  // Without the checklist's word, a client's address is still asked about first.
  const refused = await openProvider(action, browser, provider);
  assert.equal(refused, undefined);
  assert.equal(asked.length, 1);
  assert.equal(visits.length, 1);
});

test("a sign-in nobody comes back from says what to do after a while, and goes on waiting", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const { tabs } = await opened();
  await send();
  await vi.waitFor(() => {
    assert.equal(tabs[0]?.sent.length, 1);
  });
  assert.match(dialog().textContent, /This closes by itself/u);
  assert.doesNotMatch(dialog().textContent, /Still waiting/u);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(31_000);
  });
  assert.match(
    dialog().textContent,
    /Still waiting for Google\. If its page doesn't come back, try again\./u
  );
  assert.equal(dialog().querySelector('[role="alert"]'), null);
  // Another try waits anew.
  await pressIn(dialog(), "Try again");
  await vi.waitFor(() => {
    assert.equal(tabs[1]?.sent.length, 1);
    assert.doesNotMatch(dialog().textContent, /Still waiting/u);
  });
});
