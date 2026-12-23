// @vitest-environment happy-dom
// The checklist on the Connections page, pressed as a person would: what it shows, the one
// sign-in it starts, and what an account that has only some of the services offers.
import assert from "node:assert/strict";

import { Schema } from "effect";
import { fakeConsole } from "iii-effect-ui/testing";
import { act } from "react";
import { beforeEach, test, vi } from "vitest";

import type { accountAttempt } from "../../src/contracts.ts";
import {
  attemptEnded,
  canSignInHereFn,
  leaveOutServices,
  signInEnded,
  signInHereFn,
  signInTab,
} from "../../src/contracts.ts";
import { sample } from "../../ui/fixtures/sample.ts";
import {
  confirmationFor,
  rememberConfirmation,
} from "../../ui/src/redirect-confirmation.ts";
import type { Account, ServiceEntry } from "../../ui/src/suites.ts";
import { answers } from "../service-answers.ts";
import { mountConnections } from "./connections-page.ts";

const address = "https://accounts.google.com";
const callback = "https://auth.example.com/connect/callback";
beforeEach(() => {
  sessionStorage.clear();
});

const entry = (
  id: string,
  name: string,
  more: Partial<ServiceEntry> = {}
): ServiceEntry => ({
  accounts: [],
  id,
  name,
  sign_in_url: `https://engine.example.com/connect/start?service=${id}`,
  suite: "google",
  suite_name: "Google",
  takes: "sign_in",
  ...more,
});
const SERVICES = [
  entry("gmail", "Gmail", { about: "Read and send mail" }),
  entry("google-admin", "Google Admin", {
    limited_to: "Only for Workspace administrators",
  }),
  entry("google-drive", "Google Drive"),
];
const [, main] = sample.accounts;
/** What private Google accounts end in, which no Workspace manages. */
const PRIVATE_MAIL = "gmail.com";
const account = (more: Partial<Account>): Account => {
  assert.ok(main);
  return { ...main, services: ["gmail"], ...more };
};

const sheet = () => {
  const found = document.querySelector<HTMLElement>('[role="dialog"]');
  assert.ok(found, "the checklist is open");
  return found;
};

/** The sheet's checkbox called `name`. */
const box = (name: string) => {
  const label = [...sheet().querySelectorAll("label")].find(
    (each) => each.textContent === name
  );
  const input = sheet().querySelector<HTMLInputElement>(
    `[id="${label?.htmlFor ?? ""}"]`
  );
  assert.ok(input, name);
  return input;
};

const boxes = () =>
  [...sheet().querySelectorAll("label")].flatMap(({ textContent }) => {
    const { checked, disabled, type } = box(textContent);
    const state = checked ? "ticked" : "unticked";
    return type === "checkbox"
      ? [`${textContent}: ${state}${disabled ? ", fixed" : ""}`]
      : [];
  });

/** What connect says now: how the attempt stands, and where the next sign-in would go. */
interface Told {
  attempt: typeof accountAttempt.output.Type;
  callback: string;
  client: string;
}

/**
 * The page over a Connect whose sign-ins open in iii's browser, so what each asks for is a call
 * the test can read. The tab of a person's own is provider-tab.test.ts's.
 */
const mount = async (
  accounts: readonly Account[] = [],
  offered: readonly ServiceEntry[] = SERVICES
) => {
  const now: Told = {
    attempt: { service: "gmail", state: "waiting" },
    callback,
    client: "Google",
  };
  const inPanel: (typeof signInHereFn.input.Type)[] = [];
  const reviewed: (readonly string[] | undefined)[] = [];
  const other = answers([]);
  const client = fakeConsole((id, payload) => {
    switch (id) {
      case "connect::accounts::list": {
        return { accounts };
      }
      case "connect::clients::list": {
        return { clients: sample.clients.slice(0, 1) };
      }
      case "connect::services::list": {
        return { services: offered };
      }
      case "connect::accounts::attempt": {
        return now.attempt;
      }
      case canSignInHereFn.id: {
        return { ready: true };
      }
      case signInHereFn.id: {
        inPanel.push(Schema.decodeUnknownSync(signInHereFn.input)(payload));
        return {
          account: "main",
          attempt: "one-attempt",
          expires_at: new Date(Date.now() + 600_000).toISOString(),
          outcome: "opened",
          tab: "tab-1",
        };
      }
      case leaveOutServices.id: {
        return accounts[0];
      }
      case signInTab.id: {
        const input = Schema.decodeUnknownSync(signInTab.input)(payload);
        reviewed.push(input.services);
        return {
          account: input.account ?? "main",
          address,
          callback: now.callback,
          client: now.client,
          confirm: "reviewed",
          moves: [],
          registration: { id: "google-app", ref: "legacy" },
          service: input.service,
          services: input.services ?? [],
        };
      }
      default: {
        return other(id, payload);
      }
    }
  });
  const page = await mountConnections(client, { panels: true });
  return {
    ...page,
    /** Connect's word that the sign-in's tab came back: the page asks at once how it ended. */
    cameBack: async (reason: string) => {
      now.attempt = {
        reason: { key: reason, text: "It failed." },
        service: "gmail",
        state: "failed",
      };
      await act(async () => {
        await client.fire(attemptEnded.id, { attempt: "one-attempt" });
      });
    },
    /** Connect's word that the sign-in in the panel ended without connecting. */
    ended: async (outcome: "declined" | "failed", notCompleted = false) => {
      await act(async () => {
        await client.fire(signInEnded.id, {
          account: "main",
          ...(notCompleted ? { not_completed: true } : undefined),
          outcome,
          service: "google",
          tab: "tab-1",
        });
      });
    },
    now,
    inPanel,
    settled: async (text: string | RegExp) => {
      await vi.waitFor(async () => {
        await act(async () => {
          await Promise.resolve();
        });
        const shown = sheet().textContent;
        assert.ok(
          text instanceof RegExp ? text.test(shown) : shown.includes(text),
          shown
        );
      });
    },
    /** Connect has said where the sign-in for exactly these services would go. */
    reviewedFor: async (services: readonly string[]) => {
      await vi.waitFor(async () => {
        await act(async () => {
          await Promise.resolve();
        });
        assert.deepEqual(reviewed.at(-1), services);
      });
    },
    shows: async (what: RegExp) => {
      await vi.waitFor(async () => {
        await act(async () => {
          await Promise.resolve();
        });
        assert.match(page.container.textContent, what);
      });
    },
    submit: async () => {
      await act(async () => {
        const button = sheet().querySelector<HTMLButtonElement>(
          'button[type="submit"]'
        );
        assert.ok(button);
        button.click();
        await Promise.resolve();
      });
    },
    tick: async (name: string) => {
      await act(async () => {
        box(name).click();
        await Promise.resolve();
      });
    },
  };
};

test("Connect shows every service ticked, says where it goes, and one press starts one sign-in", async () => {
  const page = await mount();
  await page.press("Connect Google");
  assert.deepEqual(boxes(), [
    "Gmail: ticked",
    "Google Admin: ticked",
    "Google Drive: ticked",
  ]);
  assert.match(sheet().textContent, /Read and send mail/u);
  assert.match(sheet().textContent, /Only for Workspace administrators/u);
  assert.deepEqual(
    page.inPanel,
    [],
    "nothing starts before the person goes on"
  );

  await page.tick("Google Admin");
  await page.settled(callback);
  assert.match(sheet().textContent, /accounts\.google\.com/u);
  await page.submit();
  await vi.waitFor(() => {
    assert.equal(page.opened.length, 1);
  });
  assert.deepEqual(page.inPanel, [
    {
      confirm: "reviewed",
      left_out: ["google-admin"],
      service: "gmail",
      services: ["gmail", "google-drive"],
    },
  ]);
  assert.deepEqual(page.prompts, [], "the checklist was the confirmation");
});

test("with nothing ticked the checklist says so and stays", async () => {
  const page = await mount();
  await page.press("Connect Google");
  await page.tick("Gmail");
  await page.tick("Google Admin");
  await page.tick("Google Drive");
  await page.submit();
  assert.match(sheet().textContent, /Tick at least one service/u);
  assert.deepEqual(page.inPanel, []);
});

/** Kept apart from Google's sign-in by connect, as Google Cloud is. */
const beside = (id: string, name: string, suite: string, called: string) =>
  entry(id, name, {
    apart: { because: `${called} is asked for alone.`, with: "google" },
    suite,
    suite_name: called,
  });
const EVERYTHING = [
  ...SERVICES,
  beside("google-cloud", "Projects", "google-cloud", "Google Cloud"),
  beside("google-cloud-enable", "APIs", "google-cloud", "Google Cloud"),
  beside("google-health", "Sleep", "google-health", "Google Health"),
];

test("an account with Gmail alone gets everything else in one press on its row, which says what follows", async () => {
  const page = await mount([account({})], EVERYTHING);
  await page.shows(
    /Opens accounts\.google\.com\. It shows 3 pages, one after the other/u
  );
  // Its app and address have just worked for this account.
  assert.ok(!page.container.textContent.includes(callback));
  await page.press("Add all 5 services for ada@example.com");
  await vi.waitFor(() => {
    assert.equal(page.inPanel.length, 1);
  });
  const [sent] = page.inPanel;
  assert.deepEqual(
    { ...sent, services: sent?.services?.toSorted() },
    {
      account: "main",
      confirm: "reviewed",
      left_out: [],
      service: "google-admin",
      services: [
        "google-admin",
        "google-cloud",
        "google-cloud-enable",
        "google-drive",
        "google-health",
      ],
    }
  );
  assert.deepEqual(page.prompts, []);
});

test("the list says why the provider shows more than one page", async () => {
  const page = await mount([], EVERYTHING);
  await page.press("Connect Google");
  await page.settled("Google shows 3 pages, one after the other");
  await page.settled("Google Cloud gets its own page. Google Cloud is asked");
  await page.settled("Google Health gets its own page. Google Health is asked");
});

test("what is kept apart is one list with the rest, and only what is missing is asked for", async () => {
  const cloud = account({
    service: "google-cloud",
    services: ["google-cloud", "google-cloud-enable"],
  });
  const page = await mount(
    [account({ services: ["gmail", "google-admin", "google-drive"] }), cloud],
    EVERYTHING
  );
  await page.shows(/Opens accounts\.google\.com\./u);
  assert.doesNotMatch(page.container.textContent, /one after the other/u);
  await page.press("Add Sleep for ada@example.com");
  await vi.waitFor(() => {
    assert.equal(page.inPanel.length, 1);
  });
  assert.deepEqual(page.inPanel[0]?.services, ["google-health"]);
  assert.equal(page.inPanel[0]?.service, "gmail");
  // An account is added on Google's row alone.
  assert.match(page.container.textContent, /Add another Google account/u);
  assert.doesNotMatch(page.container.textContent, /another Google Cloud/u);
});

test("what an account can never use is said once, and not offered again", async () => {
  const page = await mount([
    account({
      not_for_account: ["google-admin"],
      services: ["gmail", "google-drive"],
    }),
  ]);
  assert.match(
    page.container.textContent,
    /Google Admin can't be used with this account, so it is off\./u
  );
  assert.doesNotMatch(page.container.textContent, /Add Google/u);
});

test("an account that has to be signed in again gets Google's own page too, and one at a private address is not offered what it can never use", async () => {
  const cloudOnly = await mount(
    [
      account({
        services: ["gmail", "google-admin", "google-drive"],
        status: "needs_sign_in",
      }),
    ],
    EVERYTHING
  );
  await cloudOnly.shows(/It shows 3 pages/u);
  assert.ok(main);
  const personal = await mount(
    [
      account({
        identity: { ...main.identity, name: `ada@${PRIVATE_MAIL}` },
        services: ["gmail", "google-drive"],
      }),
    ],
    SERVICES.map((each) =>
      each.id === "google-admin" ? { ...each, not_for: [PRIVATE_MAIL] } : each
    )
  );
  await personal.shows(/Google Admin can't be used with this account/u);
  assert.doesNotMatch(personal.container.textContent, /Add Google/u);
});

test("the list beside the button adds what is ticked in one sign-in", async () => {
  const page = await mount([account({})]);
  assert.doesNotMatch(page.container.textContent, /Turn on/u);
  await page.press("Choose services for ada@example.com");
  assert.deepEqual(boxes(), [
    "Gmail: ticked, fixed",
    "Google Admin: ticked",
    "Google Drive: ticked",
  ]);
  await page.settled(callback);
  await page.submit();
  await vi.waitFor(() => {
    assert.equal(page.inPanel.length, 1);
  });
  assert.deepEqual(page.inPanel[0], {
    account: "main",
    confirm: "reviewed",
    left_out: [],
    service: "google-admin",
    services: ["google-admin", "google-drive"],
  });
});

test("leaving the rest out is saved without a trip to the provider", async () => {
  const page = await mount([account({})]);
  await page.press("Choose services for ada@example.com");
  await page.tick("Google Admin");
  await page.tick("Google Drive");
  await page.submit();
  await vi.waitFor(() => {
    assert.deepEqual(
      page.calls
        .filter(({ functionId }) => functionId === leaveOutServices.id)
        .map(({ payload }) => payload),
      [
        {
          account: "main",
          left_out: ["google-admin", "google-drive"],
          service: "google",
        },
      ]
    );
  });
  assert.deepEqual(page.inPanel, []);
});

test("an account whose other services were left out looks finished", async () => {
  const page = await mount([
    account({ left_out: ["google-admin", "google-drive"] }),
  ]);
  assert.doesNotMatch(
    page.container.textContent,
    /Add \d|Add Google|not connected at the last/u
  );
  assert.match(page.container.textContent, /ada@example\.com/u);
});

test("what Google did not grant is named on the row beside the way to add it", async () => {
  const page = await mount([account({ withheld: ["google-drive"] })]);
  assert.match(
    page.container.textContent,
    /Google Drive was not connected at the last sign-in, so it is off/u
  );
  await page.press("Choose services for ada@example.com");
  assert.equal(box("Google Drive").checked, true);
});

test("while a sign-in waits the row names the likely reason for a refusal and goes on without it in one press", async () => {
  const page = await mount();
  await page.press("Connect Google");
  await page.tick("Google Drive");
  await page.settled(callback);
  await page.submit();
  await page.shows(/likely reason is Google Admin/u);
  await page.reviewedFor(["gmail"]);
  await page.press("Go on without Google Admin");
  await vi.waitFor(() => {
    assert.equal(page.inPanel.length, 2);
  });
  assert.deepEqual(
    page.inPanel.map(({ left_out, services }) => ({ left_out, services })),
    [
      { left_out: ["google-drive"], services: ["gmail", "google-admin"] },
      { left_out: ["google-drive", "google-admin"], services: ["gmail"] },
    ]
  );
  assert.deepEqual(page.prompts, []);
});

test("with no likely reason the checklist opens again with the same ticks", async () => {
  const page = await mount();
  await page.press("Connect Google");
  await page.tick("Google Admin");
  await page.settled(callback);
  await page.submit();
  await page.shows(/choose fewer services/u);
  await page.press("Choose fewer services");
  assert.deepEqual(boxes(), [
    "Gmail: ticked",
    "Google Admin: unticked",
    "Google Drive: ticked",
  ]);
});

test("the row lists what an account was granted, not everything the suite has", async () => {
  const page = await mount([account({ withheld: ["google-drive"] })]);
  const text = page.container.textContent;
  // Drive is named once, as not granted; Admin nowhere.
  assert.equal(text.match(/Google Drive/gu)?.length, 1);
  assert.doesNotMatch(text, /Google Admin/u);
  assert.match(text, /Gmail/u);
});

test("what changed since the refused sign-in is on the page before the press that accepts it", async () => {
  const page = await mount();
  await page.press("Connect Google");
  await page.settled(callback);
  await page.submit();
  page.now.callback = "https://moved.example.com/connect/callback";
  page.now.client = "Office";
  await page.shows(/Go on without Google Admin/u);
  await page.shows(/with the app Office/u);
  await page.shows(/https:\/\/moved\.example\.com\/connect\/callback/u);
});

test("the address it comes back to is shown even once this tab has confirmed it before", async () => {
  const known = confirmationFor("google", {
    account: "main",
    address,
    callback,
    client: "Google",
    confirm: "reviewed",
    moves: [],
    registration: { id: "google-app", ref: "legacy" },
    service: "gmail",
    services: [],
  });
  assert.ok(known);
  rememberConfirmation(known);
  const page = await mount();
  await page.press("Connect Google");
  await page.settled(callback);
});

test("a choice saved after a failed sign-in is what the checklist opens with", async () => {
  const page = await mount([account({})]);
  await page.press("Choose services for ada@example.com");
  await page.settled(callback);
  await page.submit();
  await page.shows(/likely reason/u);
  await page.ended("failed", true);
  assert.doesNotMatch(page.container.textContent, /Finish in the/u);
  assert.match(page.container.textContent, /likely reason is Google Admin/u);
  await page.press("Choose services for ada@example.com");
  assert.deepEqual(boxes().slice(1), [
    "Google Admin: ticked",
    "Google Drive: ticked",
  ]);
  await page.tick("Google Admin");
  await page.tick("Google Drive");
  await page.submit();
  // Saved: nothing of the failed sign-in is offered any more.
  await vi.waitFor(async () => {
    await act(async () => {
      await Promise.resolve();
    });
    assert.doesNotMatch(page.container.textContent, /likely reason/u);
  });
});

test("a sign-in the person declined is not called a refusal of Google's", async () => {
  const page = await mount();
  await page.press("Connect Google");
  await page.settled(callback);
  await page.submit();
  await page.shows(/likely reason/u);
  await page.ended("declined");
  assert.doesNotMatch(page.container.textContent, /likely reason/u);
});

test("a sign-in connect itself ended is not called a refusal of Google's", async () => {
  const page = await mount();
  await page.press("Connect Google");
  await page.settled(callback);
  await page.submit();
  await page.shows(/likely reason/u);
  await page.ended("failed");
  assert.doesNotMatch(page.container.textContent, /likely reason/u);
  // The checklist still opens with what was ticked.
  await page.press("Connect Google");
  assert.equal(box("Google Admin").checked, true);
});

test("the choice of one account leaves another's waiting sign-in alone", async () => {
  const page = await mount([
    account({}),
    account({
      account: "work",
      default: false,
      display_name: "Work",
      identity: { id: "u2", name: "work@example.com" },
    }),
  ]);
  await page.press("Choose services for ada@example.com");
  await page.settled(/for ada@example\.com\./u);
  await page.submit();
  await page.shows(/likely reason/u);
  await page.press("Choose services for Work");
  await page.tick("Google Admin");
  await page.tick("Google Drive");
  await page.submit();
  await vi.waitFor(() => {
    assert.ok(
      page.calls.some(({ functionId }) => functionId === leaveOutServices.id)
    );
  });
  assert.match(page.container.textContent, /likely reason/u);
});

test("a refusal is offered with less when the page learns of it before the panel's ending", async () => {
  const page = await mount();
  await page.press("Connect Google");
  await page.settled(callback);
  await page.submit();
  await page.shows(/Finish in the/u);
  // Connect says the attempt ended first; its row then waits for nothing any more.
  await page.cameBack("sign-in.not-completed");
  await vi.waitFor(async () => {
    await act(async () => {
      await Promise.resolve();
    });
    assert.doesNotMatch(page.container.textContent, /Finish in the/u);
  });
  assert.match(page.container.textContent, /likely reason is Google Admin/u);
  await page.ended("failed", true);
  assert.match(page.container.textContent, /likely reason is Google Admin/u);
});

test("an ending of connect's own is no refusal in that order either", async () => {
  const page = await mount();
  await page.press("Connect Google");
  await page.settled(callback);
  await page.submit();
  await page.shows(/likely reason/u);
  await page.cameBack("sign-in.already-connected");
  await vi.waitFor(async () => {
    await act(async () => {
      await Promise.resolve();
    });
    assert.doesNotMatch(page.container.textContent, /likely reason/u);
  });
  await page.ended("failed");
  assert.doesNotMatch(page.container.textContent, /likely reason/u);
});
