// @vitest-environment happy-dom
import assert from "node:assert/strict";

import { Effect, Schema } from "effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { fakeConsole } from "iii-effect-ui/testing";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { onTestFinished, test } from "vitest";

import { accountAttempt, signInTab } from "../../src/contracts.ts";
import { sample } from "../../ui/fixtures/sample.ts";
import { openProvider } from "../../ui/src/provider-tab.ts";
import { RowDialogs } from "../../ui/src/row-dialogs.ts";
import type { Opener } from "../../ui/src/sign-in-tab.ts";
import { problems, startSignIn, waitState } from "../../ui/src/state.ts";
import { SuiteView } from "../../ui/src/suite-view.tsx";
import { suitesOf } from "../../ui/src/suites.ts";
import { answers } from "../service-answers.ts";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const address = "https://accounts.google.com";
const callback = "https://auth.example.com/connect/callback";
const consent = new URL("/o/oauth2/v2/auth", address);
consent.search = new URLSearchParams({
  client_id: "work-app",
  redirect_uri: callback,
  response_type: "code",
  code_challenge: "challenge",
  code_challenge_method: "S256",
  state: "one-attempt",
}).toString();

const unexpected = (): never =>
  assert.fail("Unexpected action on the account row");

const click = async (
  accepted: boolean,
  url = consent.href,
  pick = false,
  ordinary = true
) => {
  const prompts: string[] = [];
  let allow = accepted;
  const visits: string[] = [];
  const tabs: { closed: boolean; opener: unknown }[] = [];
  const browser: Opener = {
    host: "console.example.com",
    open: () => {
      const tab = {
        closed: false,
        opener: {},
        close: () => {
          tab.closed = true;
        },
        location: {
          replace: (next: string) => {
            visits.push(next);
          },
        },
      };
      tabs.push(tab);
      return tab;
    },
  };
  const other = answers([]);
  const host = fakeConsole((id, payload) => {
    if (id === accountAttempt.id) {
      return { state: "waiting", service: "gmail" };
    }
    if (id !== signInTab.id) {
      return other(id, payload);
    }
    const input = Schema.decodeUnknownSync(signInTab.input)(payload);
    if (input.confirm === undefined) {
      return {
        address,
        callback,
        account: "main",
        client: "Office",
        registration: { ref: "workref", id: "work-app" },
        confirm: "reviewed",
        service: "gmail",
        moves: [
          {
            name: "Drive",
            from: "https://old.example.com",
            to: "https://new.example.com",
          },
        ],
        services: ["Gmail", "Drive"],
      };
    }
    return {
      account: "main",
      service: "gmail",
      attempt: "provider-attempt",
      url,
    };
  });
  const registry = host.registry();
  registry.mount(waitState);
  const [app] = sample.clients;
  assert.ok(app);
  const first = (client: string) =>
    ordinary
      ? [
          {
            account: "main",
            service: "gmail",
            address,
            callback,
            client,
            registration: {
              ref: client === "Office" ? "workref" : "legacy",
              id: "work-app",
            },
            confirm: client,
            moves: [],
            services: ["Gmail"],
          },
        ]
      : [];
  const primary = {
    ...app,
    accounts_bound: [],
    client_id: "work-app",
    redirect_uri: callback,
    next_redirect_uri: "https://later.example.com/connect/callback",
    first_sign_ins: first("Google"),
  };
  const office = {
    ...primary,
    default: false,
    client_ref: "workref",
    client_id: "work-app",
    name: "Office",
    first_sign_ins: first("Office"),
  };
  // One service, so its first click confirms on the row; several open the checklist instead.
  const google = suitesOf(
    sample.services.filter(({ id }) => id !== "google-drive"),
    [],
    [primary, office]
  ).find((suite) => suite.id === "google");
  assert.ok(google?.givenApp);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  onTestFinished(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    registry.dispose();
  });
  const confirm = async ({
    title,
    description,
  }: {
    title: string;
    description?: unknown;
  }) => {
    assert.equal(tabs.length, accepted ? prompts.length / 2 : 0);
    prompts.push(title, String(description));
    return await Promise.resolve(allow);
  };
  act(() => {
    root.render(
      createElement(
        RowDialogs,
        { value: { confirm, ConfirmDialog: () => null } },
        createElement(SuiteView, {
          suite: google,
          fallen: false,
          openTab: unexpected,
          waiting: false,
          undo: undefined,
          problem: null,
          give: {
            consent: unexpected,
            forgetInput: unexpected,
            giveInput: unexpected,
            linkKey: unexpected,
            pending: () => false,
            putAwayInputs: () => assert.fail("nothing is put away"),
            removeApp: unexpected,
            saveApp: unexpected,
            saveAppAndSignIn: unexpected,
          },
          manage: {
            bringIn: unexpected,
            checkAgain: unexpected,
            finishSignIn: unexpected,
            checkImport: unexpected,
            discard: unexpected,
            label: unexpected,
            leaveOut: unexpected,
            makeDefault: unexpected,
            remove: unexpected,
            rename: unexpected,
          },
          onStart: (suite, action) => {
            registry.set(startSignIn, { action, suite, browser, confirm });
          },
          onStopWaiting: unexpected,
          renderWay: unexpected,
        })
      )
    );
  });
  if (pick) {
    const picker = container.querySelector<HTMLElement>('[role="combobox"]');
    assert.ok(picker);
    act(() => {
      picker.click();
    });
    const option = [
      ...document.querySelectorAll<HTMLElement>('[role="option"]'),
    ].find((item) => item.textContent === "Office");
    assert.ok(option);
    act(() => {
      option.click();
    });
    assert.match(picker.textContent, /Office/u);
  }
  if (ordinary) {
    assert.ok(
      container.textContent.includes(
        `Gmail · ${pick ? "Office" : "Google"} · ${address}`
      ),
      container.textContent
    );
  }
  const button = [...container.querySelectorAll("button")].find(
    (item) => item.textContent === "Connect Google"
  );
  assert.ok(button);
  await act(async () => {
    button.click();
    await Effect.runPromise(
      AtomRegistry.getResult(registry, startSignIn, { suspendOnWaiting: true })
    );
  });
  assert.ok(!prompts.join(" ").includes("later.example.com"));
  if (ordinary) {
    assert.ok(prompts.join(" ").includes(callback));
    assert.ok(prompts.join(" ").includes("work-app"));
  } else {
    assert.match(
      prompts.join(" "),
      /accounts\.google\.com.*Gmail, Drive using Office.*new\.example\.com/u
    );
  }
  assert.ok(
    !host.calls.some(
      ({ functionId }) => functionId === "connect::accounts::sign-in"
    )
  );
  return {
    visits,
    tabs,
    prompts,
    afterCancel: async () => {
      const picker = container.querySelector<HTMLElement>('[role="combobox"]');
      assert.ok(picker);
      assert.match(picker.textContent, /Office/u);
      allow = true;
      await act(async () => {
        button.click();
        await Effect.runPromise(
          AtomRegistry.getResult(registry, startSignIn, {
            suspendOnWaiting: true,
          })
        );
      });
      assert.match(picker.textContent, /Automatic/u);
      return host.calls
        .filter(({ functionId }) => functionId === signInTab.id)
        .map(({ payload }) => payload);
    },
    retry: async (stop: boolean) => {
      const retry = registry.get(waitState).waiting[0]?.retry;
      assert.ok(retry);
      await act(async () => {
        if (stop) {
          registry.set(waitState, { type: "stop", suite: google.id });
          button.click();
        } else {
          registry.set(startSignIn, {
            action: retry,
            suite: google,
            browser,
            confirm,
          });
        }
        await Effect.runPromise(
          AtomRegistry.getResult(registry, startSignIn, {
            suspendOnWaiting: true,
          })
        );
      });
    },
    waiting: registry.get(waitState).waiting,
    problem: registry.get(problems).google,
    requests: host.calls
      .filter(({ functionId }) => functionId === signInTab.id)
      .map(({ payload }) => payload),
  };
};

test("cancel on the first click opens no tab and requests no provider URL", async () => {
  const result = await click(false);
  assert.deepEqual(result.tabs, []);
  assert.deepEqual(result.requests, []);
  assert.deepEqual(result.waiting, []);
});

test("confirming the active callback opens just the official consent URL in one detached tab", async () => {
  const result = await click(true);
  assert.deepEqual(result.visits, [consent.href]);
  assert.equal(result.tabs.length, 1);
  assert.equal(result.tabs[0]?.opener, null);
  assert.equal(result.waiting[0]?.attempt, "provider-attempt");
  assert.deepEqual(result.requests, [{ service: "gmail", confirm: "Google" }]);
});

test.each([true, false])(
  "an external sign-in without a callback asks again on retry (stop first: %s)",
  async (stop) => {
    const result = await click(true, consent.href, !stop);
    assert.equal(result.waiting[0]?.attempt, "provider-attempt");
    await result.retry(stop);
    assert.equal(result.tabs.length, 2);
    assert.ok(result.prompts[3]?.includes(callback) === true);
  }
);

test("cancel keeps the chosen client for the next click until its tab opens", async () => {
  const result = await click(false, consent.href, true);
  assert.deepEqual(result.tabs, []);
  assert.deepEqual(await result.afterCancel(), [
    { service: "gmail", client_ref: "workref", confirm: "Office" },
  ]);
  assert.deepEqual(result.visits, [consent.href]);
});

test("a named app picked on the row survives confirmation", async () => {
  const result = await click(true, consent.href, true);
  assert.deepEqual(result.requests, [
    { service: "gmail", client_ref: "workref", confirm: "Office" },
  ]);
  assert.deepEqual(result.visits, [consent.href]);
});

test("cancel opens no tab and leaves no pending sign-in", async () => {
  const result = await click(false, consent.href, false, false);
  assert.deepEqual(result.tabs, []);
  assert.deepEqual(result.waiting, []);
  assert.equal(result.requests.length, 1);
  assert.equal(result.problem, undefined);
});

test.each([
  "https://auth.example.com/connect/start?service=gmail",
  consent.href.replace("work-app", "another-app"),
  consent.href.replace(address, "https://other.example.com"),
  consent.href.replace("auth.example.com", "wrong.example.com"),
])("a changed or intermediate destination never opens (%s)", async (url) => {
  const result = await click(true, url);
  assert.deepEqual(result.visits, []);
  assert.equal(result.tabs[0]?.closed, true);
  assert.deepEqual(result.waiting, []);
  assert.ok(result.problem !== undefined);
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
    confirm: async ({ title }: { title: string }) => {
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
