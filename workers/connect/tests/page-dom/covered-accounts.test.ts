// @vitest-environment happy-dom
// The whole Connections page on a stream or a shared screen, with emails and phone numbers on its
// accounts: none is in the document, whatever is pressed, each account has something readable to tell
// it by, and a question before something that can't be taken back names no detail. What the page shows
// everywhere else is in called-by-email.test.ts.
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";

import { act } from "react";
import { onTestFinished, test, vi } from "vitest";

import { linkNewKey, replaceConsent } from "../../src/contracts.ts";
import type { ServiceEntry } from "../../ui/src/suites.ts";
import { service } from "../service-answers.ts";
import { searchList } from "./connections-page.ts";
import {
  accountsIn,
  buttonIn,
  choose,
  dialog,
  dialogIsOpen,
  lineOf,
  menuOf,
  pressIn,
  rename,
  send,
  type,
} from "./flow-dom.ts";
import {
  ADA,
  appNamed,
  BO,
  CONSENT,
  MUSIC,
  OUT,
  WORK,
  broadcast,
  everything,
  heldNow,
  later,
  onStream,
  show,
  signedIn,
  title,
} from "./named-world.ts";

/** An email, a name connect made from one, a phone number. */
const DETAIL = /example[.-]com|\+41|79 000|79-000/u;

/** The page as somebody opens it who is on a stream already. */
const showLive: typeof show = async (world) => {
  await broadcast();
  return await show(world);
};

test("no email and no phone number is in the document, on any tab or among the OAuth apps", async () => {
  const { container, press } = await showLive({
    accounts: [{ ...ADA, ...OUT }, WORK],
  });
  assert.doesNotMatch(everything(), DETAIL);
  const tabs = [...container.querySelectorAll<HTMLElement>('[role="tab"]')];
  assert.equal(tabs.length, 4);
  const [, ...others] = tabs;
  const open = async ([tab, ...rest]: typeof tabs): Promise<void> => {
    if (tab === undefined) {
      return;
    }
    await act(async () => {
      tab.click();
      await Promise.resolve();
    });
    assert.doesNotMatch(everything(), DETAIL, tab.textContent);
    await open(rest);
  };
  await open(others);
  await press("OAuth apps");
  assert.match(container.textContent, /Account 1.*Work/u);
  assert.doesNotMatch(everything(), DETAIL);
});

const ENDS = { at: "2099-03-12T12:00:00.000Z", latest: false, soon: true };
const CURED = {
  ...ENDS,
  for_good: {
    at: "https://music.example.org/publish",
    because: "It ends",
    fix: "Publish the app",
  },
};
/** As connect says one whose service says a login and an email. */
const LOGIN = {
  ...ADA,
  display_name: "ada@example.com",
  identity: { email: "ada@example.com", id: "u1", name: "ada-dev" },
};
/** One whose email the person gave beside the key, which connect says in what it displays alone. */
const BESIDE_KEY = { ...LOGIN, identity: { id: "u1", name: "ada-dev" } };
/** The same with a name of the person's: its fixed name was made from the email. */
const NAMED_LOGIN = {
  ...WORK,
  display_name: "Work",
  identity: { email: "bo@example.com", id: "u2", name: "bo-dev" },
};

/** Those whose fixed name was made from the login. */
const FROM_LOGIN = { ...LOGIN, account: "ada-dev" };
const { title: _work, ...UNNAMED } = NAMED_LOGIN;
const BO_FROM_LOGIN = {
  ...UNNAMED,
  account: "bo-dev",
  display_name: "bo@example.com",
};
const STUDIO = { ...FROM_LOGIN, display_name: "Studio", title: "Studio" };

test.each([
  ["emails alone", [ADA, BO], "Account 2"],
  ["a name beside the email", [{ ...ADA, ...OUT }, WORK], "Work"],
  ["a login beside the email", [LOGIN, NAMED_LOGIN], "Account 1"],
  ["an email given beside a key", [BESIDE_KEY, NAMED_LOGIN], "Account 1"],
  ["a fixed name from the login", [FROM_LOGIN, BO_FROM_LOGIN], "Account 2"],
  ["the same beside a chosen name", [STUDIO, BO_FROM_LOGIN], "Studio"],
  [
    "an email as the name",
    [ADA, { ...BO, title: "bo.work@example.com" }],
    "Account 2",
  ],
  [
    "names made from emails",
    [
      { ...ADA, named: true },
      { ...BO, title: "bo-example-com" },
    ],
    "Account 2",
  ],
  [
    "ends of several",
    [
      { ...ADA, ends: CURED },
      { ...BO, ends: CURED },
      { ...signedIn("music", "cleo@example.com", 3), ends: ENDS },
    ],
    "Account 2",
  ],
])(
  "with %s nothing the page holds is a detail, in no label, title, option or field, whatever is open",
  async (_what, accounts, name) => {
    const { container, said } = await showLive({ accounts });
    const holdsNone = (where: string) => {
      const held = heldNow();
      const [found] = DETAIL.exec(held) ?? [];
      assert.equal(found, undefined, where);
      const [login] = /ada-dev|bo-dev/u.exec(held) ?? [];
      assert.equal(login, undefined, `${where}: the login`);
    };
    holdsNone("rows");
    await menuOf(container, name);
    holdsNone("menu");
    const open = async ([entry, ...rest]: readonly string[]): Promise<void> => {
      if (entry === undefined) {
        return;
      }
      await choose(container, name, entry);
      holdsNone(entry);
      await pressIn(dialog(), "Close");
      await open(rest);
    };
    await open(["Rename", "Limits", "What it may do", "Sign in again"]);
    await choose(container, name, "Remove");
    holdsNone("Remove");
    await pressIn(dialog(), "Remove");
    holdsNone("after Remove");
    assert.ok(said.size > 0);
    assert.doesNotMatch([...said.values()].join(" "), DETAIL);
  }
);

test("each account has a name to tell it by, and its cover shows nothing, pressed or pointed at", async () => {
  const { container } = await showLive({ accounts: [ADA, WORK] });
  assert.deepEqual(
    accountsIn(container).toSorted((a = "", b = "") => a.localeCompare(b)),
    ["Account", "Account", "Account 1", "Account 1", "Account 2", "Work"]
  );
  const work = lineOf(container, "Work");
  const cover = buttonIn(work, "email of Work hidden in broadcast mode");
  await pressIn(work, "email of Work hidden in broadcast mode");
  await act(async () => {
    cover.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
    await Promise.resolve();
  });
  assert.doesNotMatch(everything(), DETAIL);
});

test("the list at the top names an account by its tag, which leads to its row, with the cover beside it", async () => {
  const { container } = await showLive({ accounts: [{ ...ADA, ...OUT }, BO] });
  const line = [...container.querySelectorAll("li p")]
    .find((each) => each.textContent.includes("needs you to sign in again"))
    ?.closest("li");
  assert.ok(line);
  buttonIn(line, "Music (Account 1)");
  assert.equal(line.querySelector("button button"), null);
  buttonIn(line, "email of Account 1 hidden in broadcast mode");
  assert.match(line.textContent, /Music \(Account 1\) needs you/u);
  assert.doesNotMatch(everything(), DETAIL);
});

test("an account is found by its email all the same", async () => {
  const { container } = await showLive({ accounts: [ADA, WORK] });
  const { find } = searchList(container);
  find("bo@example.com");
  assert.deepEqual(accountsIn(container), ["Account 1", "Work"]);
  find("+41 79 000 00 02");
  assert.deepEqual(accountsIn(container), ["Account 1", "Account 2"]);
  find("nobody@example.com");
  assert.deepEqual(accountsIn(container), []);
});

test.each(["What it may do", "Limits", "Rename"])(
  "the dialog %s covers the email beside the tag",
  async (entry) => {
    const { container } = await showLive();
    await choose(container, "Account 2", entry);
    assert.doesNotMatch(everything(), DETAIL);
    buttonIn(dialog(), "email of Account 2 hidden in broadcast mode");
    const field =
      dialog().querySelector<HTMLInputElement>('input[name="name"]');
    assert.deepEqual(
      [field?.value, field?.placeholder],
      entry === "Rename" ? ["", "Account 2"] : [undefined, undefined]
    );
  }
);

test("a dialog opens with the focus off the cover, so that one more Enter shows nothing", async () => {
  const { container } = await showLive();
  await choose(container, "Account 2", "Limits");
  await vi.waitFor(() => {
    assert.equal(document.activeElement?.getAttribute("aria-label"), "Close");
  });
});

test("signing in again covers the email beside the tag", async () => {
  const { container } = await showLive();
  await choose(container, "Account 2", "Sign in again");
  assert.equal(title(), "Account 2");
  assert.doesNotMatch(everything(), DETAIL);
});

test("a removal is asked and said with the tag alone", async () => {
  const { container, removals, said } = await showLive();
  await choose(container, "Account 2", "Remove");
  assert.equal(title(), "Remove Account 2?");
  assert.doesNotMatch(everything(), DETAIL);
  await pressIn(dialog(), "Remove");
  await vi.waitFor(() => {
    assert.equal(removals(), 1);
  });
  await vi.waitFor(async () => {
    await act(async () => {
      await Promise.resolve();
    });
    assert.match([...said.values()].join(" "), /Music \(Account 2\)/u);
  });
  assert.doesNotMatch([...said.values()].join(" "), DETAIL);
});

test("removing a phone's account names no number", async () => {
  const { container } = await showLive();
  const phones = [...container.querySelectorAll("section")].find((each) =>
    each.textContent.startsWith("WhatsApp")
  );
  assert.ok(phones);
  await choose(phones, "Account 2", "Remove");
  assert.equal(title(), "Remove Account 2?");
  assert.match(dialog().textContent, /signs Account 2 out/u);
  assert.doesNotMatch(everything(), DETAIL);
});

test("neither a row nor a question shows a detail", async () => {
  const { container } = await showLive();
  await pressIn(
    lineOf(container, "Account 2"),
    "email of Account 2 hidden in broadcast mode"
  );
  await choose(container, "Account 2", "Remove");
  assert.equal(title(), "Remove Account 2?");
  assert.doesNotMatch(everything(), DETAIL);
});

test("a question that is open drops the email once the screen is shared, and takes no yes meant for the text before", async () => {
  vi.useFakeTimers({
    toFake: ["performance", "requestAnimationFrame", "cancelAnimationFrame"],
  });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const { container, removals } = await show();
  await choose(container, "bo@example.com", "Remove");
  await vi.waitFor(async () => {
    await act(async () => {
      await setImmediate();
    });
    assert.equal(buttonIn(dialog(), "Remove").disabled, false);
  });
  await broadcast();
  assert.equal(title(), "Remove Account 2?");
  assert.doesNotMatch(everything(), DETAIL);
  later(900);
  await pressIn(dialog(), "Remove");
  assert.equal(dialogIsOpen(), true);
  assert.equal(removals(), 0);
  later(1200);
  await pressIn(dialog(), "Remove");
  await vi.waitFor(() => {
    assert.equal(removals(), 1);
  });
});

test("an email given as a name is not said back, nor shown", async () => {
  const { container, said } = await showLive({
    accounts: [ADA, { ...BO, account: "main-2" }],
  });
  await rename(container, "Account 2", "Studio");
  await vi.waitFor(() => {
    assert.match([...said.values()].join(" "), /now called studio/iu);
  });
  await rename(container, "Account 2", "bo@example.com");
  await vi.waitFor(() => {
    assert.match([...said.values()].join(" "), /has its new name/u);
  });
  assert.doesNotMatch([...said.values()].join(" "), DETAIL);
});

const NEEDY = { name: "+41 79 000 00 03", status: "needs_sign_in" } as const;

test("the list at the top names a phone's account and an MCP server's by their stand-ins too", async () => {
  const { container } = await showLive({
    cloud: "sign_in_again",
    phones: [
      { account: "main", ...NEEDY },
      { account: "main-2", ...NEEDY, name: "+41 79 000 00 04", title: "Work" },
    ],
  });
  const named = [...container.querySelectorAll("li p button")].map(
    ({ textContent }) => textContent
  );
  assert.deepEqual(
    named.toSorted((a, b) => a.localeCompare(b)),
    ["Cloud", "WhatsApp (Account 1)", "WhatsApp (Work)"]
  );
  assert.doesNotMatch(heldNow(), DETAIL);
});

test.each(["Rename", "Limits", "What it may do", "Remove"])(
  "the dialog %s of an MCP server's account names no email, from the start and after a switch",
  async (entry) => {
    const { container } = await showLive();
    const cloud = [...container.querySelectorAll("section")].find((each) =>
      each.textContent.startsWith("Cloud")
    );
    assert.ok(cloud);
    await choose(cloud, "Account", entry);
    assert.doesNotMatch(heldNow(), DETAIL);
    await onStream(false);
    assert.match(heldNow(), /dana@example\.com/u);
    await onStream(true);
    assert.doesNotMatch(heldNow(), DETAIL);
  }
);

test("the page that allows an account opens by a press, since its address names it", async () => {
  const address = "https://engine.example.org/connect/deliver?service=music";
  const { container } = await showLive({
    accounts: [ADA],
    services: [
      {
        ...MUSIC,
        declared: {
          kind: "key",
          on_allow: true,
          owner: "running",
          readers: "owner",
          review_accounts: [
            { account: ADA.account, url: `${address}&account=${ADA.account}` },
          ],
        },
      },
    ],
  });
  // Another service has an account called the same.
  searchList(container).find("Music");
  const line = lineOf(container, "Account");
  assert.match(line.textContent, /until you allow it/u);
  buttonIn(line, "Allow: Account at Music");
  assert.doesNotMatch(everything(), DETAIL);
});

test("putting a key in the place of one kept here names the account by its tag, once the screen is shared", async () => {
  const declared: NonNullable<ServiceEntry["declared"]> = {
    kept_elsewhere: true,
    kind: "key",
    owner: "running",
    readers: "owner",
  };
  vi.useFakeTimers({
    toFake: ["performance", "requestAnimationFrame", "cancelAnimationFrame"],
  });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const { calls, container } = await show({
    accounts: [
      signedIn("search", "ada@example.com", 1),
      signedIn("search", "bo@example.com", 2),
    ],
    services: [{ ...service("search", "Search", "key"), declared }],
  });
  await choose(container, "ada@example.com", "Sign in again");
  assert.match(dialog().textContent, /This one takes its place/u);
  assert.equal(title(), "ada@example.com");
  await broadcast();
  assert.equal(title(), "Account 1");
  assert.doesNotMatch(everything(), DETAIL);
  const sent = () =>
    calls.flatMap(({ functionId, payload }) =>
      functionId === linkNewKey.id ? [payload] : []
    );
  const asked = () =>
    calls.filter(({ functionId }) => functionId === replaceConsent.id).length;
  const field = dialog().querySelector<HTMLInputElement>(
    "input[type=password]"
  );
  assert.ok(field);
  type(field, "new-key");
  // Meant for the text before.
  await pressIn(dialog(), "Replace it");
  later(900);
  await pressIn(dialog(), "Replace it");
  await act(async () => {
    await setImmediate();
  });
  assert.deepEqual([asked(), sent()], [0, []]);
  assert.equal(field.value, "new-key");
  later(1200);
  await pressIn(dialog(), "Replace it");
  await vi.waitFor(() => {
    assert.deepEqual(sent(), [
      {
        account: "ada-example-com",
        key: "new-key",
        replace: CONSENT,
        service: "search",
      },
    ]);
  });
  assert.equal(asked(), 1);
});

test("switching the mode covers a fixed name made from the login in the row and in an open Rename, and brings it back", async () => {
  const { container } = await show({ accounts: [STUDIO, BO_FROM_LOGIN] });
  const says = () => lineOf(container, "Studio").textContent;
  assert.match(says(), /Approvals may call it ada-dev\./u);
  await choose(container, "Studio", "Rename");
  assert.match(dialog().textContent, /still goes by its fixed name ada-dev\./u);
  await broadcast();
  assert.match(says(), /Approvals may call it/u);
  assert.match(dialog().textContent, /still goes by its fixed name/u);
  assert.doesNotMatch(heldNow(), /ada-dev|bo-dev/u);
  // Another account's name made from its login isn't said by a refusal either.
  const field = dialog().querySelector<HTMLInputElement>('input[name="name"]');
  assert.ok(field);
  type(field, "bo-dev");
  await send("Save");
  assert.match(
    dialog().textContent,
    /Music has an account called Account 1 already/u
  );
  await onStream(false);
  assert.match(says(), /Approvals may call it ada-dev\./u);
  assert.match(dialog().textContent, /still goes by its fixed name ada-dev\./u);
});

test("a login is covered beside an email the person gave as the name", async () => {
  const { container } = await showLive({
    accounts: [
      {
        ...FROM_LOGIN,
        display_name: "bo@example.com",
        identity: { id: "u1", name: "ada-dev" },
        title: "bo@example.com",
      },
      BO,
    ],
  });
  assert.doesNotMatch(heldNow(), /ada-dev|example[.-]com/u);
  await choose(container, "Account 1", "Rename");
  assert.doesNotMatch(heldNow(), /ada-dev|example[.-]com/u);
});

test("so it is at a phone's account, in Needs you, its dialogs and what is said", async () => {
  const { container, said } = await showLive({
    phones: [
      {
        account: "main",
        name: "ada-dev",
        status: "connected",
        title: "ada-dev@example.com",
      },
      {
        account: "main-2",
        ...NEEDY,
        name: "bo-dev",
        title: "bo-dev@example.com",
      },
    ],
  });
  const holdsNone = (where: string) => {
    const [found] =
      /ada-dev|bo-dev|example[.-]com/u.exec(
        `${heldNow()} ${[...said.values()].join(" ")}`
      ) ?? [];
    assert.equal(found, undefined, where);
  };
  holdsNone("rows and Needs you");
  const phones = [...container.querySelectorAll("section")].find((each) =>
    each.textContent.startsWith("WhatsApp")
  );
  assert.ok(phones);
  const open = async ([entry, ...rest]: readonly string[]): Promise<void> => {
    if (entry === undefined) {
      return;
    }
    await choose(phones, "Account 1", entry);
    holdsNone(entry);
    await pressIn(dialog(), "Close");
    await open(rest);
  };
  await open(["Rename", "Limits", "What it may do"]);
  await choose(phones, "Account 1", "Remove");
  holdsNone("Remove");
  await pressIn(dialog(), "Remove");
  holdsNone("after Remove");
});

test("an unrelated email typed in Rename stays covered after tidying and is never announced", async () => {
  const { calls, container, said } = await showLive({
    accounts: [{ ...ADA, account: "main" }, WORK],
  });
  await rename(container, "Account 1", "typed@example.com");
  await vi.waitFor(() => {
    assert.match([...said.values()].join(" "), /has its new name/u);
  });
  assert.deepEqual(
    calls.find(({ functionId }) => functionId === "connect::accounts::rename")
      ?.payload,
    {
      account: "main",
      service: "music",
      to: "typed-example-com",
      from_email: true,
    }
  );
  assert.doesNotMatch([...said.values()].join(" "), /typed/u);
});

test("only a name marked as an email is covered when both look like domains", async () => {
  const { container } = await showLive({
    accounts: [
      { ...ADA, account: "main", title: "typed-example-com", from_email: true },
      { ...BO, title: "work-example-com" },
    ],
  });
  lineOf(container, "work-example-com");
  await choose(container, "Account 1", "Rename");
  assert.doesNotMatch(heldNow(), /typed-example-com/u);
  buttonIn(dialog(), "name of Account 1 hidden in broadcast mode");
});

test("logins alone are covered on the rows, in Rename, in apps and when a title comes off", async () => {
  const { container, said, press } = await showLive({
    accounts: [
      signedIn("music", "ada-dev", 1),
      signedIn("music", "bo-dev", 2, { title: "Studio" }),
    ],
    clients: [
      appNamed("ada-dev app", { accounts_bound: ["ada-dev", "bo-dev"] }),
    ],
    phones: [
      { account: "main", name: "phone-login", status: "needs_sign_in" },
      { account: "main-2", name: "+41 79 000 00 04", status: "connected" },
    ],
  });
  const none = () => {
    assert.doesNotMatch(
      heldNow() + [...said.values()].join(" "),
      /ada-dev|bo-dev|phone-login|music@example/u
    );
  };
  none();
  await choose(container, "Studio", "Rename");
  none();
  await pressIn(dialog(), "Use the name from Music again");
  await vi.waitFor(() => {
    assert.match([...said.values()].join(" "), /goes by/u);
  });
  none();
  await press("OAuth apps");
  none();
  await onStream(false);
  assert.match(heldNow(), /ada-dev/u);
});

test("an MCP account named with a federated login is covered in its row and dialogs", async () => {
  const { container } = await showLive({ cloudTitle: "@music@example.com" });
  assert.doesNotMatch(heldNow(), /music@example/u);
  const cloud = [...container.querySelectorAll("section")].find((each) =>
    each.textContent.startsWith("Cloud")
  );
  assert.ok(cloud);
  await choose(cloud, "Account", "Rename");
  assert.doesNotMatch(heldNow(), /music@example/u);
});
