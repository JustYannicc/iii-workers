// @vitest-environment happy-dom
import assert from "node:assert/strict";

import { fakeConsole, typedFailure } from "iii-effect-ui/testing";
import { act } from "react";
import { onTestFinished, test, vi } from "vitest";

import {
  mcpAccountsCheck,
  mcpAccountsList,
  mcpAccountsManage,
} from "../../src/contracts.ts";
import type { ManualAccount } from "../../ui/src/mcp-accounts.ts";
import { answers, apps } from "../service-answers.ts";
import { mountConnections, searchList } from "./connections-page.ts";
import {
  buttonIn,
  choose,
  dialog,
  dialogIsOpen,
  findButton,
  fix,
  has,
  isOff,
  lineOf,
  pressIn,
} from "./flow-dom.ts";

const work: ManualAccount = {
  server: "notes-work",
  revision: "a".repeat(64),
  auth: "oauth",
  approved: true,
  pending: false,
  actions: ["sign_in"],
  state: "sign_in_again",
};
const home: ManualAccount = {
  ...work,
  server: "notes-home",
  revision: "b".repeat(64),
};
const connected: ManualAccount = {
  ...work,
  proof: "proved",
  proved_at: "2026-01-01T00:00:00.000Z",
  state: "connected",
  revision: "c".repeat(64),
  actions: ["sign_in", "sign_out"],
};
const answer = answers(apps);

const draw = async (
  rows: readonly ManualAccount[],
  manage?: Parameters<typeof fakeConsole>[0]
) => {
  let current = rows;
  let available = true;
  const client = fakeConsole((id, payload) => {
    if (id === mcpAccountsList.id) {
      return {
        services: [],
        manual_status: available ? "ready" : "cant_check",
        manual: current,
      };
    }
    if (id === mcpAccountsCheck.id) {
      return { checked: false };
    }
    if (id === mcpAccountsManage.id) {
      assert.ok(manage);
      return manage(id, payload);
    }
    return answer(id, payload);
  });
  const page = await mountConnections(client, { panels: true });
  const reads = () =>
    page.calls.filter(({ functionId }) => functionId === mcpAccountsList.id)
      .length;
  const refresh = async (next: readonly ManualAccount[], ready = true) => {
    current = next;
    available = ready;
    const before = reads();
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      // The return is read a moment after the browser tells of it.
      await vi.waitFor(() => {
        assert.equal(reads(), before + 1);
      });
    });
  };
  const writes = () =>
    page.calls
      .filter(({ functionId }) => functionId === mcpAccountsManage.id)
      .map(({ payload }) => payload);
  return {
    ...page,
    recover: () => {
      available = true;
    },
    refresh,
    writes,
    /** Presses an account's one button. */
    fix: async (server: string, does: string) => {
      await fix(page.container, server, does);
    },
    /** Remove on its menu, agreed to: it signs the server's account out. */
    signOut: async (server: string) => {
      await choose(page.container, server, "Remove");
      assert.match(
        dialog().textContent,
        /signs .* out, and ends a sign-in that is still open\. It stays set up/u
      );
      await pressIn(dialog(), "Remove");
    },
    update: (next: readonly ManualAccount[]) => {
      current = next;
    },
    ...searchList(page.container),
  };
};

test("two searchable MCP accounts open separate consent tabs even when replies arrive in reverse order", async () => {
  const first = Promise.withResolvers<{ authorize_url: string }>();
  const second = Promise.withResolvers<{ authorize_url: string }>();
  const replies = [first, second];
  const page = await draw(
    [work, home],
    async () => await replies.shift()?.promise
  );
  page.find("  NoTeS-  ");
  assert.equal(page.list()?.children.length, 2);
  assert.equal(has(page.container, "li input, form"), false);
  await page.fix("notes-work", "Sign in again");
  assert.match(
    dialog().textContent,
    /notes-work.*Sign in at notes-work \(MCP\) in the tab that opened\./u
  );
  assert.equal(page.button("Sign in again: notes-work").disabled, true);
  await page.fix("notes-home", "Sign in again");
  assert.deepEqual(
    page.tabs.map(({ opener }) => opener),
    [null, null]
  );
  assert.deepEqual(
    page.writes(),
    [work, home].map(({ server, revision }) => ({
      action: "sign_in",
      server,
      revision,
    }))
  );
  const one = "https://login.example.com/authorize?server=work";
  const two = "https://login.example.com/authorize?server=home";
  await act(async () => {
    second.resolve({ authorize_url: two });
    await second.promise;
  });
  assert.deepEqual(
    page.tabs.map(({ sent }) => sent),
    [[], [two]]
  );
  await act(async () => {
    first.resolve({ authorize_url: one });
    await first.promise;
  });
  assert.deepEqual(
    page.tabs.map(({ sent }) => sent),
    [[one], [two]]
  );
  assert.doesNotMatch(
    page.container.innerHTML,
    /login\.example\.com|Allow agent/u
  );
  await page.refresh([connected, home]);
  page.find("notes-work");
  assert.equal(page.list()?.children.length, 1);
  assert.match(lineOf(page.container, "notes-work").textContent, /Connected/u);
  assert.equal(
    await isOff(page.container, "notes-work", "Sign in again"),
    false
  );
  assert.equal(await isOff(page.container, "notes-work", "Remove"), false);
  // Its name is its server's, in the settings.
  assert.equal(await isOff(page.container, "notes-work", "Rename"), true);
});

/** The page after a sign-in to notes-work that was open and is so no more, on a clock of its own. */
const signInClosed = async () => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const page = await draw([work], () => ({
    authorize_url: "https://login.example.com/authorize",
  }));
  page.update([
    {
      ...work,
      actions: ["sign_out"],
      pending: true,
      revision: "d".repeat(64),
    },
  ]);
  await page.fix("notes-work", "Sign in again");
  await vi.waitFor(() => {
    assert.match(dialog().textContent, /in the tab that opened/u);
  });
  await page.refresh([work]);
  await vi.waitFor(() => {
    assert.match(dialog().textContent, /Checking that it works/u);
  });
  return page;
};

test("a sign-in its client closed is checked while it connects with it, and never called failed meanwhile", async () => {
  const page = await signInClosed();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5000);
  });
  assert.doesNotMatch(dialog().textContent, /not finished|didn't work/u);
  page.update([connected]);
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(2000);
  });
  await vi.waitFor(() => {
    assert.match(dialog().textContent, /Connected.*notes-work/u);
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(30_000);
  });
  assert.match(dialog().textContent, /Connected.*notes-work/u);
});

const passes = async (time: number) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(time);
  });
};

/** The person comes back a while after the last time, which would count as one, and it is read. */
const arrives = async (
  page: Awaited<ReturnType<typeof draw>>,
  next: ManualAccount
) => {
  await passes(1500);
  page.update([next]);
  act(() => {
    window.dispatchEvent(new Event("focus"));
  });
  await passes(3000);
};

const connecting: ManualAccount = {
  ...work,
  actions: ["sign_out"],
  state: "connecting",
};

test("a server that takes long to connect is waited for, and only then can the sign-in have failed", async () => {
  const page = await signInClosed();
  await arrives(page, connecting);
  await passes(55_000);
  assert.match(dialog().textContent, /Checking that it works/u);
  // It gave up: from here on the sign-in has as long as any other.
  await arrives(page, work);
  await passes(15_000);
  assert.match(dialog().textContent, /Checking that it works/u);
  await passes(5000);
  assert.match(dialog().textContent, /The sign-in was not finished\./u);
});

test("a sign-in called unfinished is checked again once its client connects after all", async () => {
  const page = await signInClosed();
  await passes(20_000);
  assert.match(dialog().textContent, /The sign-in was not finished\./u);
  await arrives(page, connecting);
  assert.match(dialog().textContent, /Checking that it works/u);
  await arrives(page, connected);
  assert.match(dialog().textContent, /Connected.*notes-work/u);
});

test("a sign-in that closed and connected nothing was not finished", async () => {
  await signInClosed();
  await passes(15_000);
  assert.match(dialog().textContent, /Checking that it works/u);
  await passes(5000);
  assert.match(dialog().textContent, /The sign-in was not finished\./u);
});

test("sign-out uses the displayed revision and leaves the other account alone", async () => {
  const page = await draw([connected, home], () => ({}));
  page.update([work, home]);
  await page.signOut("notes-work");
  assert.deepEqual(page.writes(), [
    { action: "sign_out", server: work.server, revision: connected.revision },
  ]);
  assert.equal(page.button("Sign in again: notes-work").disabled, false);
  assert.equal(page.button("Sign in again: notes-home").disabled, false);
  assert.deepEqual(page.tabs, []);
});

test.each(["bearer", "header", "client_credentials"] as const)(
  "a %s entry retries in place and opens its own native settings",
  async (auth) => {
    const entry: ManualAccount = { ...work, auth, actions: ["reconnect"] };
    const page = await draw([entry], () => ({}));
    page.find("notes-work");
    assert.doesNotMatch(page.list()?.textContent ?? "", /Sign in|agent/iu);
    assert.match(
      page.list()?.textContent ?? "",
      /Error.*Its saved key isn't accepted/u
    );
    assert.equal(has(page.container, "li input, form"), false);
    await page.fix("notes-work", "Try again");
    assert.deepEqual(page.writes(), [
      { action: "reconnect", revision: work.revision, server: work.server },
    ]);
    assert.deepEqual(page.tabs, []);
    await page.press("Open settings for notes-work");
    assert.deepEqual(page.opened, [
      { pageId: "mcp-client-servers", context: { server: work.server } },
    ]);
    page.update([
      {
        ...entry,
        proof: "proved",
        proved_at: "2026-01-01T00:00:00.000Z",
        state: "connected",
      },
    ]);
    await act(async () => {
      page.search.focus();
      await Promise.resolve();
    });
    assert.match(page.list()?.textContent ?? "", /Connected/u);
  }
);

test("unapproved, conflicting and unsupported servers leave their configuration alone", async () => {
  const page = await draw([
    { ...work, actions: [], state: "unapproved", approved: false },
    { ...home, actions: [], blocked: "conflict" },
    { ...connected, server: "1password", actions: [], blocked: "unsupported" },
  ]);
  page.find("notes-");
  assert.match(
    page.list()?.textContent ?? "",
    /Two connections use this name.*Approve it in its settings before connecting/u
  );
  // Each has its settings to go to, and nothing here that would change it.
  for (const server of ["notes-work", "notes-home"]) {
    assert.equal(page.button(`Open settings for ${server}`).disabled, false);
  }
  page.find("1password");
  assert.equal(page.list()?.children.length, 2);
  assert.ok(
    has(page.container, '[aria-label="Sign in again: Account at 1Password"]')
  );
  assert.match(
    page.list()?.textContent ?? "",
    /Change it in its settings\..*This can't be managed here yet\./u
  );
  assert.equal(await isOff(page.container, "1password", "Sign in again"), true);
  assert.equal(await isOff(page.container, "1password", "Remove"), true);
  assert.deepEqual(page.writes(), []);
});

test("Check now asks a server set up by hand at the revision shown", async () => {
  const page = await draw([connected, { ...home, state: "sign_in_again" }]);
  page.find("notes-");
  assert.match(
    lineOf(page.container, "notes-work").textContent,
    /ConnectedChecked/u
  );
  await page.press("Check now: notes-work");
  assert.deepEqual(
    page.calls
      .filter(({ functionId }) => functionId === mcpAccountsCheck.id)
      .map(({ payload }) => payload),
    [{ revision: connected.revision, server: "notes-work" }]
  );
  await vi.waitFor(() => {
    assert.match(
      lineOf(page.container, "notes-work").textContent,
      /Couldn't check just now/u
    );
  });
  assert.throws(() => page.button("Check now: notes-home"));
});

test("a stale sign-in closes its tab, reports the refusal and reloads the server", async () => {
  const page = await draw([work], (id) => {
    throw typedFailure(id, { _tag: "McpAccountRefused", code: "changed" });
  });
  page.update([{ ...work, actions: [], blocked: "conflict" }]);
  await page.fix("notes-work", "Sign in again");
  assert.equal(page.tabs[0]?.closed, true);
  assert.deepEqual(page.tabs[0]?.sent, []);
  assert.match(dialog().textContent, /This connection changed/u);
  // It is not offered any more: the dialog starts no other.
  assert.equal(buttonIn(dialog(), "Sign in").disabled, true);
  await pressIn(dialog(), "Cancel");
  assert.equal(dialogIsOpen(), false);
  assert.equal(has(document, '[role="alert"]'), false);
  assert.match(page.container.textContent, /Two connections use this name/u);
  assert.equal(
    page.calls.filter(({ functionId }) => functionId === mcpAccountsList.id)
      .length,
    2
  );
});

test("a failed inventory leaves its rows and none of their actions until a fresh read", async () => {
  const page = await draw([work]);
  await page.refresh([work], false);
  assert.match(page.container.textContent, /Couldn't check MCP accounts/u);
  assert.match(
    lineOf(page.container, "notes-work").textContent,
    /Can't check this right now/u
  );
  assert.equal(
    await isOff(page.container, "notes-work", "Sign in again"),
    true
  );
  assert.equal(await isOff(page.container, "notes-work", "Remove"), true);
  const fixes = findButton(page.container, "Sign in again: notes-work");
  assert.equal(fixes?.disabled ?? true, true);
  assert.deepEqual(page.writes(), []);
  page.recover();
  await page.press("Check MCP accounts");
  await vi.waitFor(() => {
    assert.equal(page.button("Sign in again: notes-work").disabled, false);
  });
});

test("pending consent and a missing guard keep only the removal connect offers", async () => {
  const page = await draw(
    [
      { ...work, pending: true, actions: ["sign_out"] },
      {
        ...home,
        state: "connected",
        blocked: "guard_missing",
        actions: ["sign_out"],
      },
    ],
    () => ({})
  );
  page.find("notes-");
  assert.match(
    page.list()?.textContent ?? "",
    /You can't sign in here yet.*A sign-in is open in another tab\. Remove cancels it\./u
  );
  assert.equal(page.button("Sign in again: notes-work").disabled, true);
  assert.equal(
    findButton(page.container, "Sign in again: notes-home") === undefined,
    true
  );
  await page.signOut("notes-home");
  assert.deepEqual(page.writes(), [
    { action: "sign_out", server: home.server, revision: home.revision },
  ]);
  assert.deepEqual(page.tabs, []);
});

test("a failed consent handoff closes the empty tab and leaves its address out of the page", async () => {
  const page = await draw([work], () => ({
    authorize_url: "http://unusable.example.org/authorize",
  }));
  await page.fix("notes-work", "Sign in again");
  assert.equal(page.tabs[0]?.closed, true);
  assert.deepEqual(page.tabs[0]?.sent, []);
  assert.match(dialog().textContent, /isn't an https address/u);
  assert.doesNotMatch(document.body.innerHTML, /unusable\.example/u);
});

test("a refused removal stays visible after the row leaves Connected", async () => {
  const page = await draw([connected], (id) => {
    throw typedFailure(id, { _tag: "McpAccountRefused", code: "changed" });
  });
  page.find("notes-work");
  const tab = [
    ...page.container.querySelectorAll<HTMLElement>('[role="tab"]'),
  ].find((item) => item.textContent.startsWith("Connected"));
  assert.ok(tab);
  act(() => {
    tab.click();
  });
  page.update([work]);
  await page.signOut("notes-work");
  assert.doesNotMatch(page.container.textContent, /Needs sign-in/u);
  assert.match(
    page.container.querySelector('[role="alert"]')?.textContent ?? "",
    /notes-work · This connection changed/u
  );
  await page.press("Dismiss error for notes-work");
  assert.equal(has(page.container, '[role="alert"]'), false);
});

test("a public server says it works like any account, and offers no sign-in, no removal and no key", async () => {
  const page = await draw(
    [
      { ...connected, actions: ["reconnect"], agents: "nothing", auth: "none" },
      {
        ...home,
        actions: ["reconnect"],
        auth: "none",
        state: "unavailable",
      },
    ],
    () => ({})
  );
  page.find("notes-");
  assert.match(
    lineOf(page.container, "notes-work").textContent,
    /ConnectedChecked/u
  );
  assert.equal(
    await isOff(page.container, "notes-work", "Sign in again"),
    true
  );
  assert.match(document.body.textContent, /This server needs no sign-in\./u);
  assert.equal(await isOff(page.container, "notes-work", "Remove"), true);
  await choose(page.container, "notes-work", "What it may do");
  assert.match(dialog().textContent, /Agents can't use this account\./u);
  await pressIn(dialog(), "Done");
  await page.fix("notes-home", "Try again");
  assert.deepEqual(page.writes(), [
    { action: "reconnect", revision: home.revision, server: "notes-home" },
  ]);
});

test("another worker's server says who has to act, with no button that would not help", async () => {
  const theirs = { ...work, actions: [], owner: "another_worker" } as const;
  const page = await draw([
    theirs,
    { ...theirs, server: "notes-home", state: "connected" },
  ]);
  page.find("notes-");
  assert.match(
    lineOf(page.container, "notes-work").textContent,
    /Another part of iii set it up and has to sign it in\./u
  );
  assert.equal(
    findButton(page.container, "Sign in again: notes-work"),
    undefined
  );
  assert.equal(findButton(page.container, "Try again: notes-work"), undefined);
  assert.match(lineOf(page.container, "notes-home").textContent, /Connected/u);
  assert.equal(findButton(page.container, "Check now: notes-home"), undefined);
  assert.equal(
    findButton(page.container, "Open settings for notes-home"),
    undefined
  );
  assert.equal(await isOff(page.container, "notes-home", "Remove"), true);
  assert.match(
    document.body.textContent,
    /This is up to the part of iii that set it up\./u
  );
});

test("a sign-in nobody finished goes from the row when it ends, though nothing tells the page", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const minutes = 60_000;
  const page = await draw([
    {
      ...work,
      actions: ["sign_out"],
      pending: true,
      pending_until: new Date(Date.now() + 10 * minutes).toISOString(),
    },
  ]);
  page.find("notes-");
  const line = () => lineOf(page.container, "notes-work").textContent;
  assert.match(line(), /A sign-in is open in another tab/u);
  page.update([work]);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(9 * minutes);
  });
  assert.match(line(), /A sign-in is open in another tab/u);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(minutes + 2000);
  });
  assert.doesNotMatch(line(), /A sign-in is open in another tab/u);
});

test("a browser whose clock is behind still reads again once no sign-in can be open", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const minutes = 60_000;
  const page = await draw([
    {
      ...work,
      actions: ["sign_out"],
      pending: true,
      pending_until: new Date(Date.now() + 70 * minutes).toISOString(),
    },
  ]);
  page.find("notes-");
  page.update([work]);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(11 * minutes + 1000);
  });
  assert.doesNotMatch(
    lineOf(page.container, "notes-work").textContent,
    /A sign-in is open in another tab/u
  );
});

test("a server set up without a sign-in that wants one is never said to need none", async () => {
  const page = await draw([
    { ...work, actions: ["reconnect"], auth: "none" },
    { ...connected, auth: "none", proof: "refused", server: "notes-home" },
  ]);
  page.find("notes-");
  assert.match(
    lineOf(page.container, "notes-work").textContent,
    /This server wants a sign-in or a key\. Add it in its settings\./u
  );
  assert.equal(
    await isOff(page.container, "notes-work", "Sign in again"),
    true
  );
  assert.doesNotMatch(document.body.textContent, /needs no sign-in/u);
  assert.equal(
    await isOff(page.container, "notes-home", "Sign in again"),
    true
  );
  assert.doesNotMatch(document.body.textContent, /needs no sign-in/u);
});
