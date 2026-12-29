// @vitest-environment happy-dom
// A connected account asks for nothing it does not need: the whole Connections page, drawn over an
// in-memory console, with an account whose services may ask for a file or a password.
import assert from "node:assert/strict";

import { fakeConsole, typedFailure } from "iii-effect-ui/testing";
import { act } from "react";
import { test, vi } from "vitest";

import type { Account, ServiceEntry } from "../../ui/src/suites.ts";
import { mountConnections } from "./connections-page.ts";
import { buttonIn, dialog as opened, findButton, pressIn } from "./flow-dom.ts";

const BASE = "https://engine.example.com:3111";

const certificate = {
  kind: "file",
  label: "Your certificate",
  name: "certificate",
  once: true,
  purpose: "Only for signed mail.",
} as const;
const password = {
  kind: "text",
  label: "Its password",
  name: "password",
} as const;

const mail = (
  inputs: NonNullable<ServiceEntry["inputs"]> = [certificate, password]
): ServiceEntry => ({
  accounts: ["main"],
  id: "notes",
  inputs,
  name: "Notes",
  sign_in_url: `${BASE}/connect/start?service=notes`,
  suite: "notes",
  suite_name: "Notes",
  takes: "key",
});

const ada: Account = {
  account: "main",
  connected_at: "2026-02-20T09:00:00Z",
  default: true,
  identity: { id: "u1", name: "ada@example.com" },
  labels: [],
  scopes: [],
  service: "notes",
  services: ["notes"],
  sign_in_url: `${BASE}/connect/start?service=notes&account=main`,
  proof: "proved",
  status: "connected",
};

/** The page over one service and one account, which a test may change between reads. */
const page = async (service: ServiceEntry, first: Account) => {
  const lists = { account: first };
  const client = fakeConsole((id) => {
    switch (id) {
      case "connect::services::list": {
        return { services: [service] };
      }
      case "connect::accounts::list": {
        return { accounts: [lists.account] };
      }
      case "connect::clients::list": {
        return { clients: [] };
      }
      case "connect::steps::list": {
        return { services: [] };
      }
      case "connect::connections::list": {
        return { workers: [] };
      }
      case "connect::inputs::set":
      case "connect::inputs::remove": {
        return { account: "main", input: "certificate", service: "notes" };
      }
      default: {
        return {};
      }
    }
  });
  const drawn = await mountConnections(client);
  const text = () => drawn.container.textContent ?? "";
  const menu = async () => {
    const trigger = drawn.button("More for ada@example.com at Notes");
    await act(async () => {
      trigger.click();
      await Promise.resolve();
    });
    return [...document.querySelectorAll('[role="menuitem"]')];
  };
  const choose = async (label: string) => {
    const items = await menu();
    const item = items.find((each) => each.textContent === label);
    assert.ok(item instanceof HTMLElement, label);
    await act(async () => {
      item.click();
      await Promise.resolve();
    });
  };
  const change = async (account: Account) => {
    lists.account = account;
    const before = client.calls.length;
    await act(async () => {
      await client.fire("connect::inputs::on-changed", {
        account: "main",
        input: "certificate",
        service: "notes",
        status: "asked",
      });
      await vi.waitFor(() => {
        assert.ok(
          client.calls
            .slice(before)
            .some(({ functionId }) => functionId === "connect::accounts::list")
        );
      });
    });
  };
  return { ...drawn, change, choose, menu, text };
};

const dialog = () => document.querySelector('[role="dialog"]');

test("a connected account shows no input and no warning, on its row or in its menu", async () => {
  const { choose, container, text } = await page(mail(), ada);
  assert.match(text(), /ada@example\.comConnected/u);
  assert.doesNotMatch(text(), /certificate|Its password|Not given/u);
  assert.equal(container.querySelectorAll("form").length, 0);
  await choose("What it may do");
  assert.doesNotMatch(
    dialog()?.textContent ?? "",
    /certificate|password|INPUT__|secret:\/\//u
  );
});

test("an open page asks once a request was refused, saying what was tried; Not now puts only that away", async () => {
  const { calls, change, press, text } = await page(mail(), ada);
  await change({
    ...ada,
    inputs_asked: [{ doing: "add a certificate", input: "notes:certificate" }],
  });
  const why =
    /Something tried to add a certificate and was stopped\. It needs this from you\./u;
  assert.match(text(), /ada@example\.comError/u);
  assert.match(text(), why);
  await press("Give it: ada@example.com at Notes");
  const said = dialog()?.textContent ?? "";
  assert.match(said, why);
  assert.match(said, /Your certificate/u);
  assert.doesNotMatch(said, /Its password/u);
  const later = document.querySelector<HTMLElement>(
    '[aria-label="Not now: stop asking ada@example.com for this"]'
  );
  assert.ok(later);
  await act(async () => {
    later.click();
    await Promise.resolve();
  });
  assert.deepEqual(
    calls
      .filter(({ functionId }) => functionId === "connect::inputs::remove")
      .map(({ payload }) => payload),
    [
      {
        account: "main",
        asked_only: true,
        input: "certificate",
        service: "notes",
      },
    ]
  );
});

/** The account asked for its password by a request that does `doing`. */
const wanted = (doing: string): Account => ({
  ...ada,
  inputs_asked: [{ doing, input: "notes:password" }],
});

test("what is typed stays when another refused request changes why it is asked", async () => {
  const { change, press } = await page(mail(), wanted("add a user"));
  await press("Give it: ada@example.com at Notes");
  const field = () => dialog()?.querySelector("input[type=password]");
  const before = field();
  assert.ok(before instanceof HTMLInputElement);
  before.value = "half-typed";
  await change(wanted("change a user"));
  assert.match(
    dialog()?.textContent ?? "",
    /Something tried to change a user/u
  );
  // Compared as a boolean: a failed comparison of two nodes prints the whole page.
  assert.ok(field() === before, "the same field is there");
  assert.equal(before.value, "half-typed");
});

test("a dialog the menu opened stays when the account starts needing its key", async () => {
  const { change, choose } = await page(mail(), ada);
  await choose("What it may do");
  const open = dialog();
  assert.ok(open);
  await change({ ...ada, status: "needs_sign_in" });
  assert.ok(dialog() === open, "the same dialog is open");
});

test("an input the service cannot work without is asked for at once, until it is given", async () => {
  const needed = mail([{ ...password, needed: "always" }]);
  const { change, press, text } = await page(needed, ada);
  assert.match(text(), /Notes can't work without this\./u);
  assert.match(text(), /ada@example\.comError/u);
  await press("Give it: ada@example.com at Notes");
  assert.doesNotMatch(dialog()?.textContent ?? "", /Not now/u);
  await change({ ...ada, inputs: ["notes:password"] });
  assert.equal(dialog(), null);
  assert.doesNotMatch(text(), /can't work without this/u);
});

test("a key is replaced through Sign in again, on its own account", async () => {
  const { calls, choose } = await page(mail(), ada);
  await choose("Sign in again");
  const open = dialog();
  assert.match(open?.textContent ?? "", /^ada@example\.com/u);
  const field = open?.querySelector("input[type=password]");
  assert.ok(field instanceof HTMLInputElement);
  field.value = "new-key";
  await act(async () => {
    open?.querySelector("form")?.requestSubmit();
    await Promise.resolve();
  });
  assert.deepEqual(
    calls
      .filter(
        ({ functionId }) => functionId === "connect::accounts::link-new-key"
      )
      .map(({ payload }) => payload),
    [{ account: "main", key: "new-key", service: "notes" }]
  );
});

/** The page over these services and accounts, whose deletes connect answers as `remove` says. */
const kept = async ({
  accounts,
  remove = () => ({}),
  services: listed,
}: {
  readonly accounts: readonly Account[];
  readonly remove?: () => object;
  readonly services: readonly ServiceEntry[];
}) => {
  const lists = { accounts };
  const client = fakeConsole((id) => {
    switch (id) {
      case "connect::services::list": {
        return { services: listed };
      }
      case "connect::accounts::list": {
        return { accounts: lists.accounts };
      }
      case "connect::clients::list": {
        return { clients: [] };
      }
      case "connect::steps::list": {
        return { services: [] };
      }
      case "connect::connections::list": {
        return { workers: [] };
      }
      case "connect::inputs::remove": {
        return remove();
      }
      default: {
        return {};
      }
    }
  });
  const drawn = await mountConnections(client);
  /** Opens "What it may do" of an account, by the name its row shows. */
  const uses = async (who: string) => {
    await drawn.press(`More for ${who}`);
    const item = [
      ...document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
    ].find(({ textContent }) => textContent === "What it may do");
    assert.ok(item, "the menu offers it");
    await act(async () => {
      item.click();
      await Promise.resolve();
    });
  };
  /** What connect was asked to delete. */
  const deleted = () =>
    client.calls
      .filter(({ functionId }) => functionId === "connect::inputs::remove")
      .map(({ payload }) => payload);
  /** Connect's own word that an input went, as another open window hears it. */
  const gone = async (left: readonly Account[]) => {
    lists.accounts = left;
    await act(async () => {
      await client.fire("connect::inputs::on-changed", {
        account: "main",
        input: "certificate",
        service: "notes",
        status: "not_given",
      });
    });
  };
  return { ...drawn, deleted, gone, lists, uses };
};

const signing = {
  ...certificate,
  does: ["add a certificate", "sign a message"],
} as const;
const GIVEN = ["notes:certificate", "notes:password"];
const holding: Account = { ...ada, inputs: GIVEN };
const said = () => opened().textContent ?? "";
const saved = () =>
  [...opened().querySelectorAll("ul[aria-labelledby] > li")].map(
    ({ textContent }) => textContent
  );
const DELETE = "Delete Your certificate";
const QUESTION = /Delete \u201CYour certificate\u201D\?/u;

/** Presses Delete in the list, and waits until a click is no more the second one of that press. */
const asks = async (name: string) => {
  await pressIn(opened(), name);
  await vi.waitFor(() => {
    let landed = false;
    const lands = () => {
      landed = true;
    };
    opened().addEventListener("click", lands, { once: true });
    opened().click();
    assert.equal(landed, true);
  });
};

test("what is saved is listed with what it is for, each with a Delete of its own; nothing else is", async () => {
  const other = { ...password, label: "Never given", name: "other" };
  const { uses } = await kept({
    accounts: [
      {
        ...holding,
        inputs_asked: [{ doing: "add a user", input: "notes:other" }],
      },
    ],
    services: [mail([signing, password, other])],
  });
  await uses("ada@example.com at Notes");
  assert.deepEqual(saved(), [
    "Your certificateOnly for signed mail.Delete",
    "Its passwordDelete",
  ]);
  assert.ok(findButton(opened(), DELETE));
  assert.ok(findButton(opened(), "Delete Its password"));
  const list = opened().querySelector("ul[aria-labelledby]");
  assert.equal(
    document.querySelector(`[id="${list?.getAttribute("aria-labelledby")}"]`)
      ?.textContent,
    "Saved for this account"
  );
  assert.doesNotMatch(said(), /Never given|INPUT__|secret:\/\//u);
});

test("an account with nothing saved has no such list", async () => {
  const { uses } = await kept({ accounts: [ada], services: [mail()] });
  await uses("ada@example.com at Notes");
  assert.doesNotMatch(said(), /Saved for this account|Delete/u);
});

test("the question says what stops, and Cancel deletes nothing", async () => {
  const { deleted, uses } = await kept({
    accounts: [holding],
    services: [mail([signing, password])],
  });
  await uses("ada@example.com at Notes");
  await asks(DELETE);
  assert.match(said(), QUESTION);
  assert.match(said(), /ada@example\.com/u);
  assert.match(said(), /iii can't add a certificate or sign a message/u);
  assert.match(said(), /Only for signed mail\./u);
  assert.doesNotMatch(said(), /can't work without/u);
  assert.ok(
    opened().contains(document.activeElement),
    "the keyboard stays in the dialog"
  );
  await pressIn(opened(), "Cancel");
  assert.equal(saved().length, 2);
  assert.deepEqual(deleted(), []);
});

test("the question says so when the service can't work without it, or says nothing of its use", async () => {
  const { uses } = await kept({
    accounts: [holding],
    services: [mail([{ ...signing, needed: "always" }, password])],
  });
  await uses("ada@example.com at Notes");
  await asks(DELETE);
  assert.match(said(), /Notes can't work without this\./u);
  await pressIn(opened(), "Cancel");
  await asks("Delete Its password");
  assert.match(said(), /Whatever uses it in Notes stops working\./u);
});

test("yes deletes exactly that one, once, with the button off until connect answered", async () => {
  const answer = Promise.withResolvers<object>();
  const drawn = await kept({
    accounts: [holding],
    remove: async () => await answer.promise,
    services: [mail([signing, password])],
  });
  await drawn.uses("ada@example.com at Notes");
  await asks(DELETE);
  await pressIn(opened(), "Delete");
  assert.equal(buttonIn(opened(), "Delete").disabled, true);
  await pressIn(opened(), "Delete");
  drawn.lists.accounts = [{ ...ada, inputs: ["notes:password"] }];
  await act(async () => {
    answer.resolve({ account: "main", input: "certificate", service: "notes" });
    await vi.waitFor(() => {
      assert.deepEqual(saved(), ["Its passwordDelete"]);
    });
  });
  assert.deepEqual(drawn.deleted(), [
    { account: "main", input: "certificate", service: "notes" },
  ]);
  assert.match([...drawn.said.values()].join(" "), /Your certificate/u);
});

test("the second click of a double press on Delete does not agree to the question it opened", async () => {
  const { deleted, uses } = await kept({
    accounts: [holding],
    services: [mail([signing, password])],
  });
  await uses("ada@example.com at Notes");
  await pressIn(opened(), DELETE);
  // The question's own Delete can lie right under the pointer.
  await pressIn(opened(), "Delete");
  assert.match(said(), QUESTION);
  assert.deepEqual(deleted(), []);
});

for (const refused of [true, false]) {
  test(`the answer for one input ${refused ? "is not said of" : "does not close the question about"} another`, async () => {
    const answer = Promise.withResolvers<object>();
    const drawn = await kept({
      accounts: [holding],
      remove: async () => await answer.promise,
      services: [mail([signing, password])],
    });
    await drawn.uses("ada@example.com at Notes");
    await asks(DELETE);
    await pressIn(opened(), "Delete");
    // Connect's event takes it off the list before the call itself is answered.
    await drawn.gone([{ ...ada, inputs: ["notes:password"] }]);
    await vi.waitFor(() => {
      assert.deepEqual(saved(), ["Its passwordDelete"]);
    });
    await asks("Delete Its password");
    await act(async () => {
      if (refused) {
        answer.reject(new Error("raw store words"));
      } else {
        answer.resolve({});
      }
      await Promise.resolve();
    });
    // Once the first is over, the question about the second can be answered.
    await vi.waitFor(async () => {
      await act(async () => {
        await Promise.resolve();
      });
      assert.equal(buttonIn(opened(), "Delete").disabled, false);
    });
    assert.match(said(), /Delete \u201CIts password\u201D\?/u);
    assert.equal(opened().querySelectorAll('[role="alert"]').length, 0);
    assert.equal(drawn.deleted().length, 1);
  });
}

test("a refused delete says why in the page's words, and it stays listed", async () => {
  const { deleted, uses } = await kept({
    accounts: [holding],
    remove: () => {
      throw typedFailure("connect::inputs::remove", {
        _tag: "ServiceUnavailable",
        reason: "raw store words",
        said: { args: {}, id: "input-functions.store-silent" },
        service: "notes",
      });
    },
    services: [mail([signing, password])],
  });
  await uses("ada@example.com at Notes");
  await asks(DELETE);
  await pressIn(opened(), "Delete");
  await vi.waitFor(() => {
    assert.equal(
      opened().querySelector('[role="alert"]')?.textContent,
      "Something on this server didn't answer just now. Try again in a moment."
    );
  });
  assert.doesNotMatch(said(), /raw store words/u);
  assert.equal(buttonIn(opened(), "Delete").disabled, false);
  assert.equal(deleted().length, 1);
  await pressIn(opened(), "Cancel");
  assert.equal(saved().length, 2);
  // Asked about another, the dialog no longer says why the first one stayed.
  await asks("Delete Its password");
  assert.equal(opened().querySelectorAll('[role="alert"]').length, 0);
});

test("one deleted in another window goes from the list, and its question with it", async () => {
  const { deleted, gone, uses } = await kept({
    accounts: [holding],
    services: [mail([signing, password])],
  });
  await uses("ada@example.com at Notes");
  await asks(DELETE);
  await gone([{ ...ada, inputs: ["notes:password"] }]);
  await vi.waitFor(() => {
    assert.deepEqual(saved(), ["Its passwordDelete"]);
  });
  assert.doesNotMatch(said(), QUESTION);
  assert.deepEqual(deleted(), []);
});

/** One service of a sign-in several share, whose requests may carry the certificate. */
const office = (id: string, name: string): ServiceEntry => ({
  ...mail([signing]),
  accounts: ["main", "work"],
  id,
  name,
  suite: "office",
  suite_name: "Office",
});

test("of several services and accounts, only the one pressed is deleted, a service turned off included", async () => {
  const inputs = ["notes:certificate", "files:certificate"];
  const main: Account = {
    ...ada,
    inputs,
    service: "office",
    // Files is off, and what was given for it is still kept.
    services: ["notes"],
  };
  const work: Account = {
    ...main,
    account: "work",
    default: false,
    identity: { id: "u2", name: "bo@example.com" },
  };
  const { deleted, uses } = await kept({
    accounts: [main, work],
    services: [office("notes", "Notes"), office("files", "Files")],
  });
  await uses("bo@example.com at Office");
  assert.equal(saved().length, 2);
  await asks(`${DELETE} · Files`);
  assert.match(said(), /bo@example\.com/u);
  await pressIn(opened(), "Delete");
  assert.deepEqual(deleted(), [
    { account: "work", input: "certificate", service: "files" },
  ]);
});
