// @vitest-environment happy-dom
// What an account goes by on a console of one's own: the name the person gave it, else its email,
// else who it is, else its service, and nothing is covered. The mode for a shared screen can be
// switched while anything is open. What that mode protects is in covered-accounts.test.ts.
import assert from "node:assert/strict";

import { act } from "react";
import { test, vi } from "vitest";

import type { Account } from "../../ui/src/suites.ts";
import { keyAccount, service } from "../service-answers.ts";
import { searchList } from "./connections-page.ts";
import {
  accountsIn,
  buttonIn,
  choose,
  dialog,
  dialogIsOpen,
  findButton,
  has,
  lineOf,
  menuOf,
  pressIn,
  type,
} from "./flow-dom.ts";
import {
  ADA,
  BO,
  MUSIC,
  OUT,
  WORK,
  broadcast,
  everything,
  heldNow,
  onStream,
  show,
  signedIn,
  title,
} from "./named-world.ts";

/** An email, a name connect made from one, a phone number. */
const DETAIL = /example[.-]com|\+41|79 000|79-000/u;
const STAND_IN = /\bAccount(?: \d+)?\b(?! in the app)/u;

/** What the page called its accounts, in the rows' order, each once. */
const named = (container: ParentNode) =>
  [...new Set(accountsIn(container))].toSorted((a = "", b = "") =>
    a.localeCompare(b)
  );

const search = (id: string, day: number, more: Partial<Account> = {}) => ({
  ...keyAccount("search", id),
  connected_at: `2026-05-0${day}T09:00:00Z`,
  default: day === 1,
  ...more,
});
const SEARCH = service("search", "Search", "key");
const deskAt = (site: string, day: number): Account => ({
  ...signedIn("desk", "ada@example.com", day),
  account: `desk-${day}`,
  site,
});

/** The field of the open Rename. */
const field = () =>
  dialog().querySelector<HTMLInputElement>('input[name="name"]');

test("every kind of account goes by its email, its phone number or its service, and none by Account", async () => {
  const { container } = await show({
    accounts: [ADA, BO, search("search", 1), search("search-2", 2)],
    services: [MUSIC, SEARCH],
  });
  assert.deepEqual(named(container), [
    "+41 79 000 00 01",
    "+41 79 000 00 02",
    // An installed app, whose worker knows of one account and not whose.
    "1Password",
    "ada@example.com",
    "bo@example.com",
    "dana@example.com",
    "Search",
    "Search 2",
  ]);
  assert.doesNotMatch(document.body.textContent, STAND_IN);
  assert.equal(has(document, "[data-private]"), false, "nothing is covered");
  for (const labelled of document.querySelectorAll("[aria-label]")) {
    assert.doesNotMatch(labelled.getAttribute("aria-label") ?? "", STAND_IN);
  }
});

test("with a name of the person's, the email stands readable beside it", async () => {
  const { container } = await show({ accounts: [ADA, WORK] });
  assert.match(lineOf(container, "Work").textContent, /bo@example\.com/u);
  await choose(container, "Work", "Limits");
  assert.match(dialog().textContent, /Work.*bo@example\.com/u);
});

test("a name made from the email never shows as the name", async () => {
  const { container } = await show({
    accounts: [
      { ...ADA, display_name: "ada-example-com", named: true },
      { ...BO, title: "bo-example-com" },
    ],
  });
  lineOf(container, "ada@example.com");
  lineOf(container, "bo@example.com");
});

test("who it is stands in where there is no email, and beside a name of the person's", async () => {
  const { container } = await show({
    accounts: [
      signedIn("music", "ada-dev", 1),
      { ...signedIn("music", "bo-dev", 2), title: "Work" },
    ],
  });
  lineOf(container, "ada-dev");
  assert.match(lineOf(container, "Work").textContent, /bo-dev/u);
});

test("two accounts with one email are told apart by their site, or by a number", async () => {
  const { container } = await show({
    accounts: [
      deskAt("one.example.org", 1),
      deskAt("two.example.org", 2),
      ADA,
      { ...BO, identity: { id: "u9", name: "ada@example.com" } },
    ],
    services: [
      MUSIC,
      { ...service("desk", "Desk", "sign_in"), site: "Desk address" },
    ],
  });
  lineOf(container, "ada@example.com at one.example.org");
  lineOf(container, "ada@example.com at two.example.org");
  lineOf(container, "ada@example.com");
  lineOf(container, "ada@example.com 2");
});

test("a question and what is said afterwards name the account by its email", async () => {
  const { container, removals, said } = await show();
  await choose(container, "bo@example.com", "Remove");
  assert.equal(title(), "Remove bo@example.com?");
  await pressIn(dialog(), "Remove");
  await vi.waitFor(async () => {
    await act(async () => {
      await Promise.resolve();
    });
    assert.equal(removals(), 1);
    assert.match([...said.values()].join(" "), /Music \(bo@example\.com\)/u);
  });
});

test("Needs you names the account by its email, and one with a name by both", async () => {
  const { container } = await show({
    accounts: [
      { ...ADA, ...OUT },
      { ...WORK, ...OUT },
    ],
  });
  buttonIn(container, "Music (ada@example.com)");
  const line = buttonIn(container, "Music (Work)").closest("li");
  assert.match(line?.textContent ?? "", /bo@example\.com/u);
});

test("a line for several accounts names them by their emails, on a shared screen by the stand-ins", async () => {
  const ends = {
    at: "2099-03-12T12:00:00.000Z",
    for_good: {
      at: "https://music.example.org/publish",
      because: "It ends",
      fix: "Publish the app",
    },
    latest: false,
    soon: true,
  };
  const { container } = await show({
    accounts: [
      { ...ADA, ends },
      { ...BO, ends },
      { ...signedIn("music", "cleo@example.com", 3), ends, title: "Work" },
    ],
  });
  const line = () =>
    [...container.querySelectorAll("li p")]
      .map(({ textContent }) => textContent)
      .find((text) => text.includes("The next ends"));
  assert.match(
    line() ?? "",
    /^Music \(ada@example\.com, bo@example\.com and Work\): The next ends on /u
  );
  assert.doesNotMatch(document.body.textContent, STAND_IN);
  await broadcast();
  assert.match(
    line() ?? "",
    /^Music \(Account 1, Account 2 and Work\): The next ends on /u
  );
  assert.doesNotMatch(everything(), DETAIL);
});

test("Rename starts empty until the person gave a name, with what the account goes by as the hint", async () => {
  const { container } = await show({ accounts: [ADA, WORK] });
  await choose(container, "ada@example.com", "Rename");
  assert.deepEqual(
    [field()?.value, field()?.placeholder],
    ["", "ada@example.com"]
  );
  await pressIn(dialog(), "Cancel");
  await choose(container, "Work", "Rename");
  assert.equal(field()?.value, "Work");
});

test("switching the mode changes the rows at once, both ways", async () => {
  await broadcast();
  const { container } = await show({ accounts: [ADA, WORK] });
  lineOf(container, "Account 1");
  assert.doesNotMatch(everything(), DETAIL);
  await onStream(false);
  lineOf(container, "ada@example.com");
  assert.match(lineOf(container, "Work").textContent, /bo@example\.com/u);
  assert.doesNotMatch(document.body.textContent, STAND_IN);
  await onStream(true);
  lineOf(container, "Account 1");
  assert.doesNotMatch(everything(), DETAIL);
});

test("switching the mode changes an open menu and what is under it", async () => {
  const { container } = await show({ accounts: [ADA, WORK] });
  await menuOf(container, "ada@example.com");
  assert.equal(has(document, '[role="menu"]'), true);
  await broadcast();
  assert.equal(has(document, '[role="menu"]'), true);
  assert.doesNotMatch(everything(), DETAIL);
  await onStream(false);
  assert.match(document.body.textContent, /ada@example\.com/u);
});

test("switching the mode changes an open question, both ways", async () => {
  const { container } = await show();
  await choose(container, "bo@example.com", "Remove");
  assert.equal(title(), "Remove bo@example.com?");
  await broadcast();
  assert.equal(title(), "Remove Account 2?");
  assert.doesNotMatch(everything(), DETAIL);
  await onStream(false);
  assert.equal(title(), "Remove bo@example.com?");
});

test.each(["bo@example.com", "ada-example-com", "ada@example", "studio"])(
  "whatever was typed in Rename goes with the switch, and why it can't be the name with it: %s",
  async (text) => {
    const { container } = await show();
    await choose(container, "ada@example.com", "Rename");
    const typedIn = field();
    assert.ok(typedIn);
    type(typedIn, text);
    if (text === "bo@example.com") {
      await pressIn(dialog(), "Save");
      assert.match(
        dialog().textContent,
        /Music has an account called bo@example\.com already\./u
      );
    }
    await broadcast();
    assert.equal(field()?.value, "");
    assert.doesNotMatch(dialog().textContent, /already/u);
    assert.doesNotMatch(heldNow(), DETAIL);
    assert.equal(heldNow().includes(text), false);
  }
);

test("on a shared screen a name another account has is refused by what stands on that one's row", async () => {
  await broadcast();
  const { container } = await show();
  await choose(container, "Account 1", "Rename");
  const typedIn = field();
  assert.ok(typedIn);
  type(typedIn, "bo@example.com");
  await pressIn(dialog(), "Save");
  assert.match(
    dialog().textContent,
    /Music has an account called Account 2 already\./u
  );
  assert.doesNotMatch(everything(), DETAIL);
});

test("what was typed in the search goes with the switch, and the whole list is there again", async () => {
  const { container } = await show();
  const { find, search: box } = searchList(container);
  find("ada@exam");
  assert.deepEqual(accountsIn(container), [
    "ada@example.com",
    "bo@example.com",
  ]);
  await broadcast();
  assert.equal(box.value, "");
  assert.equal(heldNow().includes("ada@exam"), false);
  lineOf(container, "Account 1");
  buttonIn(container, "Add account for Cloud");
});

test("the fixed name an approval may use is said only where it isn't made from the email", async () => {
  const { container } = await show({
    accounts: [ADA, { ...BO, account: "main-2" }],
  });
  assert.doesNotMatch(
    lineOf(container, "ada@example.com").textContent,
    /Approvals/u
  );
  assert.match(
    lineOf(container, "bo@example.com").textContent,
    /Approvals may call it main-2\./u
  );
  await choose(container, "ada@example.com", "Rename");
  assert.match(dialog().textContent, /under its fixed name ada-example-com\./u);
  await broadcast();
  assert.match(
    lineOf(container, "Account 1").textContent,
    /Approvals may call it/u
  );
});

test.each([
  ["one email", "ada@example.com", "ada@example.com 2"],
  ["one email, written another way", "Ada@Example.com", "Ada@Example.com"],
  ["two that make one name", "ada-bo@example.com", "ada-bo@example.com"],
])(
  "of two accounts with %s each says its fixed name, which nothing else on the page tells",
  async (what, second, called) => {
    const first =
      what === "two that make one name"
        ? "ada.bo@example.com"
        : "ada@example.com";
    const made = first.replaceAll(/[@.]/gu, "-");
    // The first was removed and connected again, so its number went to the one that stayed.
    const { container } = await show({
      accounts: [
        { ...signedIn("music", first, 1), account: `${made}-2` },
        { ...signedIn("music", second, 2), account: made },
        { ...signedIn("music", "cleo@example.com", 3) },
      ],
    });
    const says = (name: string) => lineOf(container, name).textContent;
    assert.ok(says(first).includes(`Approvals may call it ${made}-2.`));
    assert.ok(says(called).includes(`Approvals may call it ${made}.`));
    assert.doesNotMatch(says("cleo@example.com"), /Approvals/u);
  }
);

test("switching the mode leaves no email in the field of an open Rename", async () => {
  const { container } = await show({
    accounts: [ADA, { ...BO, title: "bo.work@example.com" }],
  });
  await choose(container, "bo.work@example.com", "Rename");
  assert.equal(field()?.value, "bo.work@example.com");
  await broadcast();
  assert.deepEqual([field()?.value, field()?.placeholder], ["", "Account 2"]);
  assert.doesNotMatch(everything(), DETAIL);
});

test("a sentence said before the mode was switched is gone with it, and never said a second time", async () => {
  const { container, region } = await show();
  await choose(container, "bo@example.com", "Remove");
  await pressIn(dialog(), "Remove");
  await vi.waitFor(async () => {
    await act(async () => {
      await Promise.resolve();
    });
    assert.match(region(), /bo@example\.com/u);
  });
  await broadcast();
  // Another wording in its place would be spoken again.
  assert.equal(region(), "");
  await onStream(false);
  assert.equal(region(), "");
  await choose(container, "ada@example.com", "Remove");
  await pressIn(dialog(), "Remove");
  await vi.waitFor(() => {
    assert.match(region(), /ada@example\.com/u);
  });
});

const RENAMES = "connect::accounts::rename";

test.each([
  ["Use the email again", ADA.identity, "goes by ada@example.com again"],
  [
    "Use the name from Music again",
    { id: "u1", name: "ada-dev" },
    "goes by ada-dev again",
  ],
])(
  "%s takes the person's name off, never by giving the account another",
  async (back, identity, says) => {
    const { calls, container, said } = await show({
      accounts: [{ ...ADA, identity, title: "studio" }, BO],
    });
    await choose(container, "bo@example.com", "Rename");
    assert.equal(findButton(dialog(), "Use the email again"), undefined);
    await pressIn(dialog(), "Cancel");
    await choose(container, "studio", "Rename");
    await pressIn(dialog(), back);
    assert.equal(dialogIsOpen(), false);
    await vi.waitFor(async () => {
      await act(async () => {
        await Promise.resolve();
      });
      assert.ok(
        [...said.values()].join(" ").includes(`The Music account ${says}.`),
        [...said.values()].join(" ")
      );
    });
    assert.deepEqual(
      calls.flatMap(({ functionId, payload }) =>
        functionId === RENAMES ? [payload] : []
      ),
      [{ account: ADA.account, service: "music" }]
    );
  }
);

test("on a shared screen the way back names no email, before or after the press", async () => {
  await broadcast();
  const { container, said } = await show({ accounts: [ADA, WORK] });
  await choose(container, "Work", "Rename");
  assert.doesNotMatch(everything(), DETAIL);
  await pressIn(dialog(), "Use the email again");
  await vi.waitFor(async () => {
    await act(async () => {
      await Promise.resolve();
    });
    assert.match(
      [...said.values()].join(" "),
      /The Music account goes by its email again\./u
    );
  });
  assert.doesNotMatch([...said.values()].join(" "), DETAIL);
  assert.doesNotMatch(everything(), DETAIL);
});

test("one with nothing else to go by goes back to its service's name, an MCP server's too", async () => {
  const { calls, container } = await show({
    accounts: [search("search", 1, { title: "studio" })],
    services: [SEARCH],
  });
  await choose(container, "studio", "Rename");
  buttonIn(dialog(), "Use the service's name again");
  await pressIn(dialog(), "Cancel");
  await choose(container, "dana@example.com", "Rename");
  await pressIn(dialog(), "Use the service's name again");
  await vi.waitFor(() => {
    assert.deepEqual(
      calls.flatMap(({ functionId, payload }) =>
        functionId === "connect::mcp-accounts::rename" ? [payload] : []
      ),
      [{ label: "main", service: "cloud" }]
    );
  });
});

test("an older list with the email only beside the key keeps it after Rename", async () => {
  const { container } = await show({
    accounts: [
      {
        ...ADA,
        account: "main",
        identity: { id: "u1", name: "desk-login" },
        user: "desk@example.com",
        title: "Office",
        named: true,
        display_name: "Office",
      },
    ],
  });
  assert.match(lineOf(container, "Office").textContent, /desk@example\.com/u);
  await choose(container, "Office", "Rename");
  buttonIn(dialog(), "Use the email again");
  await broadcast();
  assert.doesNotMatch(heldNow(), /desk@example\.com|desk-login/u);
});
