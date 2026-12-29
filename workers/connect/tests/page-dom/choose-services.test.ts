// @vitest-environment happy-dom
// The checklist on the Connections page, pressed as a person would: what it shows, the one
// sign-in it starts, and what an account that has only some of the services offers.
import assert from "node:assert/strict";

import { Schema } from "effect";
import { fakeConsole } from "iii-effect-ui/testing";
import { act } from "react";
import { beforeEach, onTestFinished, test, vi } from "vitest";

import type { accountAttempt } from "../../src/contracts.ts";
import {
  attemptEnded,
  canSignInHereFn,
  checksFinished,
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
import { lineOf } from "./flow-dom.ts";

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
  assert.ok(found, "the dialog is open");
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
  accounts: readonly Account[];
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
  offered: readonly ServiceEntry[] = SERVICES,
  clients: readonly (typeof sample.clients)[number][] = sample.clients.slice(
    0,
    1
  )
) => {
  const now: Told = {
    accounts,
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
        return { accounts: now.accounts };
      }
      case "connect::clients::list": {
        return { clients };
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
    /** Connect's accounts are these from now on, as after a sign-in in another window. */
    changed: async (to: readonly Account[]) => {
      now.accounts = to;
      await act(async () => {
        await client.fire(checksFinished.id, {});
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
    /** Opens an account's list of what it may do, from its menu. */
    mayDo: async (who: string) => {
      await page.press(`More for ${who}`);
      const item = [
        ...document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
      ].find(({ textContent }) => textContent === "What it may do");
      assert.ok(item);
      await act(async () => {
        item.click();
        await Promise.resolve();
      });
      assert.match(sheet().textContent, /What it may do/u);
    },
    /** Presses a button of the open dialog. */
    go: async (name: string) => {
      const button = [...sheet().querySelectorAll("button")].find(
        ({ textContent }) => textContent === name
      );
      assert.ok(button, name);
      await act(async () => {
        button.click();
        await Promise.resolve();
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
        assert.match(document.body.textContent, what);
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

test("adding an account shows every service ticked, says where it goes, and one press starts one sign-in", async () => {
  const page = await mount();
  await page.press("Add account for Google");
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
      client_ref: "legacy",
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
  await page.press("Add account for Google");
  await page.tick("Gmail");
  await page.tick("Google Admin");
  await page.tick("Google Drive");
  await page.submit();
  assert.match(sheet().textContent, /Tick at least one thing it may do/u);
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

test("an account with Gmail alone gets everything else in one press, which says what follows", async () => {
  const page = await mount([account({})], EVERYTHING);
  // Nothing is left out silently: the row says what is off.
  assert.match(
    page.container.textContent,
    /Google Admin, Google Drive, Projects and 2 more are off\./u
  );
  // Its app and address have just worked for this account.
  assert.ok(!page.container.textContent.includes(callback));
  await page.mayDo("ada@example.com at Google");
  await page.settled("You sign in at accounts.google.com");
  await page.settled("Google shows 3 pages, one after the other");
  await page.go("Sign in to add");
  await vi.waitFor(() => {
    assert.equal(page.inPanel.length, 1);
  });
  const [sent] = page.inPanel;
  assert.deepEqual(
    { ...sent, services: sent?.services?.toSorted() },
    {
      account: "main",
      client_ref: "legacy",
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
  await page.press("Add account for Google");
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
  await page.mayDo("ada@example.com at Google");
  assert.deepEqual(boxes(), [
    "Gmail: ticked",
    "Google Admin: ticked",
    "Google Drive: ticked",
    "Projects: ticked",
    "APIs: ticked",
    "Sleep: ticked",
  ]);
  await page.settled("You sign in at accounts.google.com");
  assert.doesNotMatch(sheet().textContent, /one after the other/u);
  await page.go("Sign in to add");
  await vi.waitFor(() => {
    assert.equal(page.inPanel.length, 1);
  });
  assert.deepEqual(page.inPanel[0]?.services, ["google-health"]);
  assert.equal(page.inPanel[0]?.service, "gmail");
  // An account of these is added on Google's row alone; the chat's own row has its button.
  const adds = [...page.container.querySelectorAll("button")].flatMap(
    (each) => {
      const label = each.getAttribute("aria-label") ?? "";
      return label.startsWith("Add account") ? [label] : [];
    }
  );
  assert.deepEqual(adds, [
    "Add account for 1Password",
    "Add account for Google",
    "Add account for WhatsApp",
  ]);
});

test("taking out the last service of a sign-in kept apart says that this sign-in is deleted, and only then", async () => {
  const all = ["gmail", "google-admin", "google-drive"];
  const page = await mount(
    [
      account({ services: all }),
      account({
        service: "google-cloud",
        services: ["google-cloud", "google-cloud-enable"],
      }),
      // On there though its worker is stopped: that sign-in stays for it.
      account({
        service: "google-health",
        services: ["google-health", "google-health-of-before"],
      }),
    ],
    EVERYTHING
  );
  await page.mayDo("ada@example.com at Google");
  await page.tick("Google Drive");
  await page.tick("Projects");
  await page.tick("Sleep");
  assert.match(
    sheet().textContent,
    /Google Drive, Projects and Sleep stop here as soon as you save\. Google may/u
  );
  await page.tick("APIs");
  assert.match(
    sheet().textContent,
    /as soon as you save\. The separate sign-in for Google Cloud is deleted here too\. Google may/u
  );
  await page.tick("Projects");
  assert.doesNotMatch(sheet().textContent, /separate sign-in/u);
});

test("what an account can never use is said once, and not offered again", async () => {
  const page = await mount([
    account({
      not_for_account: ["google-admin"],
      services: ["gmail", "google-drive"],
    }),
  ]);
  assert.doesNotMatch(page.container.textContent, /Google Admin/u);
  await page.mayDo("ada@example.com at Google");
  assert.equal(
    sheet().textContent.match(/Can't be used with this account/gu)?.length,
    1
  );
  assert.deepEqual(boxes(), [
    "Gmail: ticked",
    "Google Admin: unticked",
    "Google Drive: ticked",
  ]);
  assert.doesNotMatch(sheet().textContent, /Sign in to add/u);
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
  await cloudOnly.mayDo("ada@example.com at Google");
  await cloudOnly.settled("Google shows 3 pages");
  await cloudOnly.go("Cancel");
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
  await personal.mayDo(`ada@${PRIVATE_MAIL} at Google`);
  assert.match(sheet().textContent, /Can't be used with this account/u);
  assert.ok(boxes().includes("Google Admin: unticked"));
  assert.doesNotMatch(sheet().textContent, /Sign in to add/u);
});

test("the list in the menu adds what is ticked in one sign-in", async () => {
  const page = await mount([account({})]);
  assert.doesNotMatch(page.container.textContent, /Turn on/u);
  await page.mayDo("ada@example.com at Google");
  assert.deepEqual(boxes(), [
    "Gmail: ticked",
    "Google Admin: ticked",
    "Google Drive: ticked",
  ]);
  await page.settled(callback);
  await page.go("Sign in to add");
  await vi.waitFor(() => {
    assert.equal(page.inPanel.length, 1);
  });
  assert.deepEqual(page.inPanel[0], {
    account: "main",
    client_ref: "legacy",
    confirm: "reviewed",
    left_out: [],
    service: "google-admin",
    services: ["google-admin", "google-drive"],
  });
});

test("leaving the rest out is saved without a trip to the provider", async () => {
  const page = await mount([account({})]);
  await page.mayDo("ada@example.com at Google");
  await page.tick("Google Admin");
  await page.tick("Google Drive");
  await page.go("Save");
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

test("taking out what is on turns it off, says so before, and never leaves nothing on", async () => {
  const page = await mount([
    account({
      services: ["gmail", "google-admin"],
      left_out: ["google-drive"],
    }),
  ]);
  await page.mayDo("ada@example.com at Google");
  await page.tick("Google Admin");
  assert.match(
    sheet().textContent,
    /Google Admin stops here as soon as you save\. Google may still list iii as allowed\./u
  );
  await page.tick("Gmail");
  assert.match(sheet().textContent, /One thing has to stay on/u);
  const save = [...sheet().querySelectorAll("button")].find(
    ({ textContent }) => textContent === "Save"
  );
  assert.equal(save?.disabled, true);
  await page.tick("Gmail");
  await page.go("Save");
  await vi.waitFor(() => {
    assert.deepEqual(
      page.calls
        .filter(({ functionId }) => functionId === leaveOutServices.id)
        .map(({ payload }) => payload),
      [
        {
          account: "main",
          left_out: ["google-drive", "google-admin"],
          service: "google",
        },
      ]
    );
  });
  assert.deepEqual(page.inPanel, []);
});

test("What it may do says what to do there, and closing it without Save changes nothing", async () => {
  const page = await mount([
    account({ services: ["gmail", "google-admin", "google-drive"] }),
  ]);
  await page.mayDo("ada@example.com at Google");
  assert.match(sheet().textContent, /Untick what iii should not use\./u);
  await page.tick("Google Admin");
  await page.go("Cancel");
  await page.mayDo("ada@example.com at Google");
  assert.deepEqual(boxes(), [
    "Gmail: ticked",
    "Google Admin: ticked",
    "Google Drive: ticked",
  ]);
  assert.equal(
    page.calls.some(({ functionId }) => functionId === leaveOutServices.id),
    false
  );
});

test("an account whose other services were left out looks finished", async () => {
  const page = await mount([
    account({ left_out: ["google-admin", "google-drive"] }),
  ]);
  assert.doesNotMatch(
    page.container.textContent,
    /Google Admin|Google Drive|\boff\b/u
  );
  const line = lineOf(page.container, "ada@example.com").textContent;
  assert.match(line, /^ada@example\.comConnected/u);
  assert.doesNotMatch(line, /Google|\boff\b/u);
});

test("what Google did not grant is named on the row beside the way to add it", async () => {
  const page = await mount([account({ withheld: ["google-drive"] })]);
  assert.match(
    page.container.textContent,
    /Google Admin and Google Drive are off\./u
  );
  await page.mayDo("ada@example.com at Google");
  assert.equal(box("Google Drive").checked, true);
  assert.equal(
    sheet().textContent.match(/Google did not allow it at the last sign-in/gu)
      ?.length,
    1
  );
});

test("while a sign-in waits the row names the likely reason for a refusal and goes on without it in one press", async () => {
  const page = await mount();
  await page.press("Add account for Google");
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
    page.inPanel.map(({ left_out, services }) => ({
      left_out: left_out?.toSorted(),
      services,
    })),
    [
      { left_out: ["google-drive"], services: ["gmail", "google-admin"] },
      { left_out: ["google-admin", "google-drive"], services: ["gmail"] },
    ]
  );
  assert.deepEqual(page.prompts, []);
});

test("with no likely reason the checklist opens again with the same ticks", async () => {
  const page = await mount();
  await page.press("Add account for Google");
  await page.tick("Google Admin");
  await page.settled(callback);
  await page.submit();
  await page.shows(/choose less/u);
  await page.press("Choose less");
  assert.deepEqual(boxes(), [
    "Gmail: ticked",
    "Google Admin: unticked",
    "Google Drive: ticked",
  ]);
});

test("adding again with less keeps what is on ticked and locked, says where it goes off, and asks for something new", async () => {
  const page = await mount(
    // Google Admin, which not every account can use, is on: it is no reason for a refusal.
    [account({ services: ["gmail", "google-admin"] })],
    EVERYTHING
  );
  await page.mayDo("ada@example.com at Google");
  await page.settled("You sign in at accounts.google.com");
  await page.go("Sign in to add");
  await page.shows(/choose less/u);
  await page.press("Choose less");
  assert.deepEqual(boxes(), [
    "Gmail: ticked, fixed",
    "Google Admin: ticked, fixed",
    "Google Drive: ticked",
    "Projects: ticked",
    "APIs: ticked",
    "Sleep: ticked",
  ]);
  assert.match(sheet().textContent, /Gmail[^.]*Already on\./u);
  assert.match(
    sheet().textContent,
    /What is already on stays on\. To turn it off, choose “What it may do” in the account's menu\./u
  );
  for (const name of ["Google Drive", "Projects", "APIs", "Sleep"]) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other, as a person does
    await page.tick(name);
  }
  await page.submit();
  assert.match(sheet().textContent, /Tick at least one thing to add\./u);
  assert.equal(page.inPanel.length, 1, "what is on is not signed in for again");
  await page.tick("Google Drive");
  await page.settled("You sign in at accounts.google.com");
  await page.submit();
  await vi.waitFor(() => {
    assert.equal(page.inPanel.length, 2);
  });
  assert.deepEqual(page.inPanel[1]?.services, ["google-drive"]);
  assert.deepEqual(page.inPanel[1]?.left_out?.toSorted(), [
    "google-cloud",
    "google-cloud-enable",
    "google-health",
  ]);
});

test("after a refusal only what was to be added can be taken out, and the menu still turns off what is on", async () => {
  const page = await mount([account({})]);
  await page.mayDo("ada@example.com at Google");
  await page.settled(callback);
  await page.go("Sign in to add");
  await page.shows(/likely reason/u);
  await page.ended("failed", true);
  await page.go("Take out Google Admin");
  assert.deepEqual(boxes(), [
    "Gmail: ticked, fixed",
    "Google Admin: unticked",
    "Google Drive: ticked",
  ]);
  await page.go("Cancel");
  await page.mayDo("ada@example.com at Google");
  assert.equal(boxes()[0], "Gmail: ticked");
});

test("what was turned on in another window meanwhile is not offered to be taken out", async () => {
  const page = await mount([account({})]);
  await page.mayDo("ada@example.com at Google");
  await page.settled(callback);
  await page.go("Sign in to add");
  await page.shows(/likely reason/u);
  await page.ended("failed", true);
  await page.tick("Google Drive");
  assert.match(sheet().textContent, /Take out Google Admin/u);
  await page.changed([account({ services: ["gmail", "google-admin"] })]);
  await vi.waitFor(() => {
    assert.deepEqual(boxes(), [
      "Gmail: ticked, fixed",
      "Google Admin: ticked, fixed",
      "Google Drive: unticked",
    ]);
  });
  assert.doesNotMatch(sheet().textContent, /Take out|likely reason/u);
});

test("once everything is on, turned on in another window, the form says so and starts nothing", async () => {
  const page = await mount(
    [account({ services: ["gmail", "google-admin"] })],
    EVERYTHING
  );
  await page.mayDo("ada@example.com at Google");
  await page.settled("You sign in at accounts.google.com");
  await page.go("Sign in to add");
  await page.shows(/choose less/u);
  await page.press("Choose less");
  await page.tick("Sleep");
  await page.changed([
    account({ services: ["gmail", "google-admin", "google-drive"] }),
    account({
      service: "google-cloud",
      services: ["google-cloud", "google-cloud-enable"],
    }),
    account({ service: "google-health", services: ["google-health"] }),
  ]);
  await vi.waitFor(() => {
    assert.ok(boxes().every((each) => each.endsWith(": ticked, fixed")));
  });
  assert.match(
    sheet().querySelector("summary")?.textContent ?? "",
    /Everything/u
  );
  await page.submit();
  assert.match(sheet().textContent, /Everything you can add is on already\./u);
  assert.doesNotMatch(sheet().textContent, /Tick at least one/u);
  assert.equal(page.inPanel.length, 1);
});

test("what an account was granted is told from everything the suite has", async () => {
  const page = await mount([account({ withheld: ["google-drive"] })]);
  // The row names only what is off, and Gmail is not among it.
  assert.match(
    page.container.textContent,
    /Google Admin and Google Drive are off\./u
  );
  assert.doesNotMatch(page.container.textContent, /Gmail/u);
  await page.mayDo("ada@example.com at Google");
  assert.match(sheet().textContent, /Gmail[^.]*Already on\./u);
  assert.equal(sheet().textContent.match(/Already on/gu)?.length, 1);
});

test("a sign-in that waits says the address its app must allow once, when nobody came back for a while", async () => {
  // Saved here, and no account yet: the service may lack the address.
  const page = await mount(
    [],
    SERVICES,
    sample.clients.slice(0, 1).map((client) => ({
      ...client,
      accounts_bound: [],
      redirect_uri: callback,
    }))
  );
  const said = () => page.container.textContent.split(callback).length - 1;
  await page.press("Add account for Google");
  await page.settled(callback);
  vi.useFakeTimers({ toFake: ["clearTimeout", "setTimeout"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  await page.submit();
  await page.shows(/Go on without Google Admin/u);
  await page.reviewedFor(["gmail", "google-drive"]);
  assert.equal(said(), 0);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(31_000);
  });
  await page.shows(/the app lacks this one/u);
  assert.equal(said(), 1);
});

test("what changed since the refused sign-in is on the page before the press that accepts it", async () => {
  const page = await mount();
  await page.press("Add account for Google");
  await page.settled(callback);
  await page.submit();
  page.now.callback = "https://moved.example.com/connect/callback";
  page.now.client = "Office";
  await page.shows(/Go on without Google Admin/u);
  await page.shows(/accounts\.google\.com with Office/u);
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
  await page.press("Add account for Google");
  await page.settled(callback);
});

test("a choice saved after a failed sign-in is what the checklist opens with", async () => {
  const page = await mount([account({})]);
  await page.mayDo("ada@example.com at Google");
  await page.settled(callback);
  await page.go("Sign in to add");
  await page.shows(/likely reason/u);
  await page.ended("failed", true);
  // The dialog takes over from the row: why it may be, and the same ticks to try again with less.
  assert.doesNotMatch(page.container.textContent, /in the tab that opened/u);
  assert.match(sheet().textContent, /likely reason is Google Admin/u);
  assert.equal(box("Google Admin").checked, true);
  await page.go("Take out Google Admin");
  assert.equal(box("Google Admin").checked, false);
  assert.doesNotMatch(sheet().textContent, /likely reason/u);
  await page.go("Cancel");
  await page.mayDo("ada@example.com at Google");
  assert.deepEqual(boxes().slice(1), [
    "Google Admin: ticked",
    "Google Drive: ticked",
  ]);
  await page.tick("Google Admin");
  await page.tick("Google Drive");
  await page.go("Save");
  // Saved: nothing of the failed sign-in is offered any more.
  await vi.waitFor(async () => {
    await act(async () => {
      await Promise.resolve();
    });
    assert.doesNotMatch(document.body.textContent, /likely reason/u);
  });
});

test("a sign-in the person declined is not called a refusal of Google's", async () => {
  const page = await mount();
  await page.press("Add account for Google");
  await page.settled(callback);
  await page.submit();
  await page.shows(/likely reason/u);
  await page.ended("declined");
  assert.doesNotMatch(document.body.textContent, /likely reason/u);
});

test("a sign-in connect itself ended is not called a refusal of Google's", async () => {
  const page = await mount();
  await page.press("Add account for Google");
  await page.settled(callback);
  await page.submit();
  await page.shows(/likely reason/u);
  await page.ended("failed");
  assert.doesNotMatch(document.body.textContent, /likely reason/u);
  // The checklist still opens with what was ticked.
  await page.go("Cancel");
  await page.press("Add account for Google");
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
  await page.mayDo("ada@example.com at Google");
  await page.settled("You sign in at accounts.google.com");
  assert.match(sheet().textContent, /ada@example\.com/u);
  await page.go("Sign in to add");
  await page.shows(/likely reason/u);
  await page.mayDo("work@example.com at Google");
  await page.tick("Google Admin");
  await page.tick("Google Drive");
  await page.go("Save");
  await vi.waitFor(() => {
    assert.ok(
      page.calls.some(({ functionId }) => functionId === leaveOutServices.id)
    );
  });
  assert.match(page.container.textContent, /likely reason/u);
});

test.for([
  ["sign-in.not-completed", true],
  ["sign-in.app-lacks-rights", false],
] as const)(
  "a refusal (%s) is offered with less when the page learns of it before the panel's ending",
  async ([reason, guesses]) => {
    const page = await mount();
    /** Where connect said why, the form names no other reason beside it. */
    const offered = () => {
      assert.match(sheet().textContent, /Take out Google Admin/u);
      assert.equal(
        /likely reason is Google Admin/u.test(sheet().textContent),
        guesses
      );
    };
    await page.press("Add account for Google");
    await page.settled(callback);
    await page.submit();
    await page.shows(/in the tab that opened/u);
    // Connect says the attempt ended first; its row then waits for nothing any more.
    await page.cameBack(reason);
    await vi.waitFor(async () => {
      await act(async () => {
        await Promise.resolve();
      });
      assert.doesNotMatch(document.body.textContent, /in the tab that opened/u);
    });
    offered();
    await page.ended("failed", true);
    offered();
  }
);

test("an ending of connect's own is no refusal in that order either", async () => {
  const page = await mount();
  await page.press("Add account for Google");
  await page.settled(callback);
  await page.submit();
  await page.shows(/likely reason/u);
  await page.cameBack("sign-in.already-connected");
  await vi.waitFor(async () => {
    await act(async () => {
      await Promise.resolve();
    });
    assert.doesNotMatch(document.body.textContent, /likely reason/u);
  });
  await page.ended("failed");
  assert.doesNotMatch(document.body.textContent, /likely reason/u);
});
