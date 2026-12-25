// @vitest-environment happy-dom
// From the yes to a removal until its answer, the account's row says that it goes on and offers
// nothing to press, and the list at the top asks nothing for it. One that did not go through leaves
// the row as it was, with why.
import assert from "node:assert/strict";

import { fakeConsole, typedFailure } from "iii-effect-ui/testing";
import { act } from "react";
import { test, vi } from "vitest";

import { checksFinished, ServiceUnavailable } from "../../src/contracts.ts";
import { answers, service } from "../service-answers.ts";
import { mountConnections, searchList } from "./connections-page.ts";
import { pressInDialog, pressInMenu } from "./one-dialog.ts";

const ID = "mail";
const NAMES = ["work", "home"];

/** What connect says of an account whose removal goes on. */
interface Going {
  removing?: true;
}

interface Given {
  /** What connect's list says of "work" besides. */
  readonly more?: object;
  /** Whether the list cannot be read any more once the account is gone. */
  readonly listFails?: boolean;
  readonly status?: "connected" | "needs_sign_in";
  readonly takes?: "sign_in" | "web";
}

/** The page with two accounts, the removal of "work" waiting for `answer`. */
const opened = async ({
  listFails = false,
  more = {},
  status = "needs_sign_in",
  takes = "sign_in",
}: Given = {}) => {
  const answer = Promise.withResolvers<object>();
  const row = service(ID, "Mail", takes);
  let there = NAMES;
  const reply = answers([]);
  const client = fakeConsole(async (id, payload) => {
    switch (id) {
      case "connect::accounts::removal-costs": {
        return { complete: true, says: [] };
      }
      case "connect::accounts::remove": {
        const removed = await answer.promise;
        there = ["home"];
        return removed;
      }
      case "connect::mcp-accounts::list": {
        return { services: [] };
      }
      case "connect::services::list": {
        return { services: [{ ...row, accounts: there }] };
      }
      case "connect::accounts::list": {
        if (listFails && there.length === 1) {
          throw new Error("connect is away");
        }
        return {
          accounts: there.map((account) => ({
            account,
            connected_at: "2026-01-01T00:00:00Z",
            default: account === "home",
            identity: { id: account, name: account },
            labels: [],
            named: true,
            scopes: [],
            service: ID,
            services: [ID],
            sign_in_url: row.sign_in_url,
            status: "connected",
            ...(account === "work" ? { status, ...more } : undefined),
          })),
        };
      }
      default: {
        return reply(id, payload);
      }
    }
  });
  const page = await mountConnections(client);
  searchList(page.container).find("Mail");
  await vi.waitFor(() => {
    assert.equal(page.button("More for home").disabled, false);
  });
  const line = (name: string) =>
    [...page.container.querySelectorAll("section li")].find((each) =>
      each.textContent.startsWith(name)
    );
  return {
    answer,
    /** Whether the list at the top asks for something. */
    asksAbove: () =>
      [...page.container.querySelectorAll("h2")].some(
        ({ textContent }) => textContent === "Needs you"
      ),
    client,
    line,
    page,
    pressable: (name: string) =>
      line(name)?.querySelectorAll("button, a").length,
    /** The buttons on the service's row that belong to no account's line, such as a strip's. */
    beside: () => {
      const section = line("work")?.closest("section");
      const accounts = line("work")?.closest("ul");
      return [...(section?.querySelectorAll("button") ?? [])].flatMap((each) =>
        accounts?.contains(each) === true ? [] : [each.textContent]
      );
    },
  };
};

/** The same once the person has said yes to the removal of "work". */
const removing = async (given: Given = {}) => {
  const at = await opened(given);
  const before = {
    above: at.asksAbove(),
    beside: at.beside(),
    pressable: at.pressable("work"),
    says: at.line("work")?.textContent,
  };
  await pressInMenu(at.page.press, "work", "Remove");
  await vi.waitFor(async () => {
    await pressInDialog("Remove");
  });
  await vi.waitFor(() => {
    assert.match(at.line("work")?.textContent ?? "", /Removing…/u);
  });
  return { ...at, before };
};

const goesThrough = async (answer: PromiseWithResolvers<object>) => {
  await act(async () => {
    answer.resolve({ account: "work", service: ID });
    await answer.promise;
  });
};

test("a row whose account is being removed says so and offers nothing, and the others stay as they are", async () => {
  const { answer, asksAbove, before, line, pressable } = await removing();
  assert.equal(before.above, true);
  assert.ok((before.pressable ?? 0) > 1);
  assert.equal(line("work")?.textContent, "workRemoving…");
  assert.equal(pressable("work"), 0);
  assert.ok((pressable("home") ?? 0) > 0);
  assert.equal(asksAbove(), false);
  // From here on the row is never seen with its buttons again: it goes with the list.
  const seen: (number | undefined)[] = [];
  const watch = new MutationObserver(() => {
    seen.push(pressable("work"));
  });
  watch.observe(document.body, { childList: true, subtree: true });
  await goesThrough(answer);
  await vi.waitFor(() => {
    // Never an element: a failure would print the whole page.
    assert.ok(line("work") === undefined, "the row is still there");
  });
  watch.disconnect();
  assert.deepEqual(
    seen.filter((count) => count !== undefined && count > 0),
    []
  );
  assert.equal(asksAbove(), false);
});

test("a removal that did not go through leaves the row as it was, with why", async () => {
  const { answer, asksAbove, before, line, page, pressable } = await removing();
  await act(async () => {
    answer.reject(
      typedFailure(
        "connect::accounts::remove",
        new ServiceUnavailable({ reason: "its session stays", service: ID })
      )
    );
    await answer.promise.catch(() => null);
  });
  await vi.waitFor(() => {
    assert.equal(line("work")?.textContent, before.says);
  });
  assert.equal(pressable("work"), before.pressable);
  await vi.waitFor(() => {
    assert.equal(asksAbove(), true);
  });
  assert.match(page.container.textContent, /It didn't go through/u);
});

test("a removed account whose list cannot be read again offers nothing for as long as it stands there", async () => {
  const { answer, client, line, pressable } = await removing({
    listFails: true,
  });
  const reads = () =>
    client.calls.filter(
      ({ functionId }) => functionId === "connect::accounts::list"
    ).length;
  const before = reads();
  await goesThrough(answer);
  await vi.waitFor(() => {
    assert.ok(reads() > before);
  });
  assert.equal(line("work")?.textContent, "workRemoving…");
  assert.equal(pressable("work"), 0);
});

test("a removal that goes on when the page opens, as after it was closed or in another window, is shown too", async () => {
  const { asksAbove, line, pressable } = await opened({
    more: { removing: true },
  });
  assert.equal(line("work")?.textContent, "workRemoving…");
  assert.equal(pressable("work"), 0);
  assert.equal(asksAbove(), false);
});

test("a window that was open before follows a removal asked for in another: it shows it, and gets its buttons back when that fails", async () => {
  const more: Going = {};
  const { client, line, pressable } = await opened({ more });
  const before = {
    pressable: pressable("work"),
    says: line("work")?.textContent,
  };
  assert.ok((before.pressable ?? 0) > 1);
  const told = async () => {
    await act(async () => {
      await client.fire(checksFinished.id, {});
    });
  };
  more.removing = true;
  await told();
  await vi.waitFor(() => {
    assert.equal(line("work")?.textContent, "workRemoving…");
  });
  assert.equal(pressable("work"), 0);
  delete more.removing;
  await told();
  // The page reads again at most once a second.
  await vi.waitFor(
    () => {
      assert.equal(line("work")?.textContent, before.says);
    },
    { timeout: 4000 }
  );
  assert.equal(pressable("work"), before.pressable);
});

test("an open sign-in of the account offers nothing either while it is being removed", async () => {
  const { before, beside } = await removing({
    more: {
      reason: "It has not been signed in yet.",
      signing_in: { first: true, id: "sign-in-1" },
    },
    takes: "web",
  });
  assert.ok(before.beside.includes("Cancel"), before.beside.join(", "));
  assert.deepEqual(beside(), ["Add account"]);
});
