// @vitest-environment happy-dom
// What a worker asked the person for before a request needs it, over the whole Connections page: a
// line under an account that works, the dialog that takes it for the one person it names, and what
// was given so. The email of whom it is for is drawn covered, and is in nothing that is said aloud.
import assert from "node:assert/strict";

import { fakeConsole, typedFailure } from "iii-effect-ui/testing";
import { act } from "react";
import { onTestFinished, test, vi } from "vitest";

import type { Account, ServiceEntry } from "../../ui/src/suites.ts";
import { keyAccount, service } from "../service-answers.ts";
import { mountConnections } from "./connections-page.ts";
import {
  choose,
  dialog,
  dialogIsOpen,
  findButton,
  has,
  lineOf,
  pressIn,
  send,
} from "./flow-dom.ts";

const PASSWORD = "admin:next-password";
const UNTIL = "2026-12-26T14:40:00.000Z";
const BO = { id: "1002", name: "Bo Lee (bo@example.com)" };
const ADA = { id: "1001", name: "Ada Lovelace (ada@example.com)" };
const EMAIL = /@|example\.com/u;

const INPUTS: NonNullable<ServiceEntry["inputs"]> = [
  {
    called: { last: "password", needed: "a new password" },
    does: ["give a user a new password"],
    for_whom: true,
    kind: "text",
    label: "New password",
    name: "next-password",
    once: true,
    purpose: "Only for a user who can't sign in.",
  },
];
const ADMIN: ServiceEntry = {
  ...service("admin", "Admin", "key"),
  accounts: ["main"],
  inputs: INPUTS,
};
const { key_unchecked: _unchecked, ...WORKS } = keyAccount("admin", "main");
const MAIN: Account = {
  ...WORKS,
  named: true,
  proof: "proved",
  proved_at: "2026-12-26T13:00:00Z",
};
type Ahead = NonNullable<Account["inputs_ahead"]>[number];
const asking = (more: Partial<Ahead> = {}): Account => ({
  ...MAIN,
  inputs_ahead: [{ for: BO, input: PASSWORD, until: UNTIL, ...more }],
});

/** A website of the service's, whose accounts are signed in for those of its app. */
const SITE: ServiceEntry = {
  ...service("admin-site", "Admin website", "web"),
  accounts: ["main"],
  connecting: { adds: "reports", part_of: "admin" },
  inputs: INPUTS,
};
const { key_unchecked: _unproved, ...SIGNED_IN } = keyAccount(
  "admin-site",
  "main"
);
/** The website signed in for the account that is asked for something: both are one entry. */
const WEBSITE: Account = {
  ...SIGNED_IN,
  app_account: "main",
  named: true,
  proof: "proved",
};

/** What connect answers with, which a test changes, and what holds its answer back. */
interface Lists {
  account: Account;
  held?: Promise<undefined>;
  /** It is for somebody else by the time connect is asked to delete it, or to stop asking. */
  passedOn?: true;
}

const show = async (first: Account, website?: Account) => {
  const lists: Lists = { account: first };
  const client = fakeConsole(async (id) => {
    switch (id) {
      case "connect::services::list": {
        return { services: website === undefined ? [ADMIN] : [ADMIN, SITE] };
      }
      case "connect::accounts::list": {
        await lists.held;
        return {
          accounts:
            website === undefined ? [lists.account] : [lists.account, website],
        };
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
      case "connect::accounts::web-can-sign-in": {
        return { apps: [{ account: "main", website: "main" }], ready: true };
      }
      case "connect::inputs::set":
      case "connect::inputs::remove": {
        if (lists.passedOn === true) {
          throw typedFailure(id, {
            _tag: "InputRefused",
            reason: "raw words",
            said: { args: {}, id: "input-functions.for-whom-changed" },
          });
        }
        return { account: "main", input: "next-password", service: "admin" };
      }
      default: {
        return {};
      }
    }
  });
  const drawn = await mountConnections(client);
  const line = () => lineOf(drawn.container, "main");
  /** connect's own word that something of it changed. */
  const change = async (account: Account, shows: () => void) => {
    lists.account = account;
    await act(async () => {
      await client.fire("connect::inputs::on-changed", {
        account: "main",
        input: "next-password",
        service: "admin",
        status: "asked",
      });
    });
    // The page reads again at most once a second.
    await vi.waitFor(shows, { timeout: 5000 });
  };
  const sentTo = (id: string) =>
    client.calls
      .filter(({ functionId }) => functionId === id)
      .map(({ payload }) => payload);
  const aloud = () => [...drawn.said.values()].join(" ");
  return { ...drawn, aloud, change, line, lists, sentTo };
};

const GIVE = "Give a new password for Bo Lee (bo@example.com): main";
/** What Bo goes by where nothing is covered, and on a stream or a shared screen. */
const MODES = [
  ["on a console of one's own", false, "Bo Lee (bo@example.com)"],
  ["on a shared screen", true, "Bo Lee"],
] as const;
const field = () => {
  const found = dialog().querySelector<HTMLInputElement>(
    "input[type=password]"
  );
  assert.ok(found, "the dialog has the field");
  return found;
};
const titleOf = () => dialog().querySelector("h2")?.textContent;
/** Every name a button or a cover goes by, on the page and in the dialog. */
const labels = () =>
  [...document.querySelectorAll("[aria-label]")]
    .map((each) => each.getAttribute("aria-label"))
    .join("\n");
const broadcast = async () => {
  onTestFinished(() => {
    delete document.documentElement.dataset.broadcast;
  });
  await act(async () => {
    document.documentElement.dataset.broadcast = "";
    await Promise.resolve();
  });
};

const inMode = async (live: boolean) => {
  if (live) {
    await broadcast();
  }
};
/** Live nothing of the page holds the email, what it said out loud included. */
const holdsNone = (live: boolean, aloud = "") => {
  if (live) {
    assert.doesNotMatch(document.documentElement.outerHTML, /bo@example/u);
    assert.doesNotMatch(labels(), EMAIL);
    assert.doesNotMatch(aloud, EMAIL);
  }
};

test("an account that works says for whom something is asked, with their email", async () => {
  const { container, line } = await show(asking());
  assert.match(line().textContent, /Connected/u);
  assert.match(
    line().textContent,
    /iii needs a new password for Bo Lee \(bo@example\.com\)\./u
  );
  assert.ok(findButton(line(), GIVE));
  assert.equal(has(container, "form"), false);
});

test("on a shared screen the line has their email covered", async () => {
  await broadcast();
  const { container, line } = await show(asking());
  assert.match(line().textContent, /Connected/u);
  assert.match(line().textContent, /iii needs a new password for Bo Lee /u);
  assert.doesNotMatch(document.body.textContent, EMAIL);
  assert.doesNotMatch(document.body.innerHTML, /bo@example/u);
  assert.doesNotMatch(labels(), EMAIL);
  assert.ok(findButton(line(), "Give a new password for Bo Lee: main"));
  await pressIn(line(), "email of Bo Lee hidden in broadcast mode");
  assert.doesNotMatch(document.body.innerHTML, /bo@example/u);
  assert.equal(has(container, "form"), false);
});

/** How many services the page counts under Needs attention. */
const waitingIn = (container: ParentNode) =>
  Number(
    [...container.querySelectorAll('[role="tab"]')]
      .find((each) => each.textContent.startsWith("Needs attention"))
      ?.textContent.replace("Needs attention", "")
  );

test("it counts under Needs attention, and only while it is asked for", async () => {
  const { change, container, line } = await show(asking());
  const waiting = () => waitingIn(container);
  const before = waiting();
  assert.ok(before > 0);
  await change(asking({ given: true }), () => {
    assert.equal(waiting(), before - 1);
  });
  // As a yes or no: a failed comparison of an element prints the whole page.
  assert.ok(findButton(line(), GIVE) === undefined, "nothing is asked for");
});

test.each(MODES)(
  "the dialog names whom the password is for, and sends it for that very person, %s",
  async (_where, live, bo) => {
    await inMode(live);
    const { aloud, line, sentTo } = await show(asking());
    await pressIn(line(), `Give a new password for ${bo}: main`);
    assert.equal(titleOf(), `Give a new password for ${bo}`);
    assert.match(
      dialog().textContent,
      /It's used once, then forgotten\. If nothing uses it within an hour, it's forgotten too\./u
    );
    holdsNone(live);
    field().value = "the-password-for-bo";
    await send("Save New password");
    assert.deepEqual(sentTo("connect::inputs::set"), [
      {
        account: "main",
        for_id: BO.id,
        input: "next-password",
        service: "admin",
        text: "the-password-for-bo",
      },
    ]);
    await vi.waitFor(() => {
      assert.ok(aloud().includes(`New password for ${bo} is kept`), aloud());
    });
    holdsNone(live, aloud());
  }
);

test("once it is given the dialog closes, and does not open by itself when it is asked for again", async () => {
  const { change, line } = await show(asking());
  await pressIn(line(), GIVE);
  await change(asking({ given: true }), () => {
    assert.equal(dialogIsOpen(), false);
  });
  await change(asking({ refused: true }), () => {
    assert.match(
      line().textContent,
      /Admin refused the last password\. iii needs another for Bo Lee /u
    );
  });
  assert.equal(dialogIsOpen(), false);
  await pressIn(line(), GIVE);
  assert.match(
    dialog().textContent,
    /Admin refused the last password\. iii needs another\./u
  );
});

test("asked for somebody else meanwhile, what was typed goes to nobody", async () => {
  const { change, line, sentTo } = await show(asking());
  await pressIn(line(), GIVE);
  const typed = field();
  typed.value = "the-password-for-bo";
  await change(asking({ for: ADA }), () => {
    assert.match(line().textContent, /for Ada Lovelace/u);
  });
  assert.equal(dialogIsOpen(), false);
  assert.equal(typed.value, "");
  await pressIn(
    line(),
    "Give a new password for Ada Lovelace (ada@example.com): main"
  );
  assert.equal(field().value, "");
  assert.deepEqual(sentTo("connect::inputs::set"), []);
});

test.each(MODES)(
  "Stop asking puts only the asking away; closing the dialog changes nothing, %s",
  async (_where, live, bo) => {
    await inMode(live);
    const { aloud, line, sentTo } = await show(asking());
    const give = `Give a new password for ${bo}: main`;
    await pressIn(line(), give);
    await act(async () => {
      document.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, key: "Escape" })
      );
      await Promise.resolve();
    });
    await vi.waitFor(() => {
      assert.equal(dialogIsOpen(), false);
    });
    assert.deepEqual(sentTo("connect::inputs::remove"), []);
    await pressIn(line(), give);
    await pressIn(dialog(), `Stop asking for a new password for ${bo}`);
    assert.equal(dialogIsOpen(), false);
    assert.deepEqual(sentTo("connect::inputs::remove"), [
      {
        account: "main",
        asked_only: true,
        for_id: BO.id,
        input: "next-password",
        service: "admin",
      },
    ]);
    holdsNone(live, aloud());
  }
);

test("an account with its website on its line is asked there, for the app's account, and counts once", async () => {
  const { change, container, line, sentTo } = await show(asking(), WEBSITE);
  const websites = line().querySelector("ul");
  assert.match(websites?.textContent ?? "", /^Admin websiteConnected/u);
  assert.match(line().textContent, /iii needs a new password for Bo Lee /u);
  // It stands above the website, which nothing is asked for.
  assert.doesNotMatch(websites?.textContent ?? "", /iii needs/u);
  const before = waitingIn(container);
  assert.ok(before > 0);

  const give = `${GIVE} at Admin`;
  await pressIn(line(), give);
  assert.equal(titleOf(), "Give a new password for Bo Lee (bo@example.com)");
  field().value = "the-password-for-bo";
  await send("Save New password");
  const about = {
    account: "main",
    for_id: BO.id,
    input: "next-password",
    service: "admin",
  };
  assert.deepEqual(sentTo("connect::inputs::set"), [
    { ...about, text: "the-password-for-bo" },
  ]);
  await change(asking({ refused: true }), () => {
    assert.match(line().textContent, /iii needs another for Bo Lee /u);
  });
  await pressIn(line(), give);
  await pressIn(
    dialog(),
    "Stop asking for a new password for Bo Lee (bo@example.com)"
  );
  assert.deepEqual(sentTo("connect::inputs::remove"), [
    { ...about, asked_only: true },
  ]);
  await change(asking({ given: true }), () => {
    assert.equal(waitingIn(container), before - 1);
  });
  assert.ok(findButton(line(), give) === undefined, "nothing is asked for");
});

test("what is asked for the website's own account stands with the website, and is given there", async () => {
  const { line, sentTo } = await show(MAIN, {
    ...WEBSITE,
    inputs_ahead: [
      { for: BO, input: "admin-site:next-password", until: UNTIL },
    ],
  });
  const websites = line().querySelector("ul");
  assert.match(websites?.textContent ?? "", /iii needs a new password for Bo/u);
  await pressIn(line(), `${GIVE} at Admin website`);
  field().value = "the-password-for-bo";
  await send("Save New password");
  assert.partialDeepStrictEqual(sentTo("connect::inputs::set"), [
    { account: "main", for_id: BO.id, service: "admin-site" },
  ]);
});

test("what is given for the app's account is under What it may do of that account, not of its website", async () => {
  const { change, container, sentTo } = await show(
    asking({ given: true }),
    WEBSITE
  );
  await choose(container, "main", "What it may do");
  assert.match(dialog().textContent, /New password for Bo Lee .*Saved until/u);
  await pressIn(dialog(), "Replace New password for Bo Lee (bo@example.com)");
  field().value = "another-for-bo";
  await send("Replace New password");
  assert.partialDeepStrictEqual(sentTo("connect::inputs::set"), [
    { account: "main", for_id: BO.id, service: "admin" },
  ]);
  await change(
    asking({ given: true, until: "2026-12-26T14:55:00.000Z" }),
    () => {
      assert.match(dialog().textContent, /Saved until \d\d:55/u);
    }
  );
  await pressIn(dialog(), "Delete New password for Bo Lee (bo@example.com)");
  await vi.waitFor(async () => {
    await pressIn(dialog(), "Delete");
    assert.partialDeepStrictEqual(sentTo("connect::inputs::remove"), [
      { account: "main", for_id: BO.id, service: "admin" },
    ]);
  });
});

test("on a shared screen neither the line nor the dialog shows the email", async () => {
  const { line } = await show(asking());
  await pressIn(line(), GIVE);
  await broadcast();
  assert.equal(titleOf(), "Give a new password for Bo Lee");
  assert.doesNotMatch(document.body.innerHTML, /bo@example/u);
  assert.ok(findButton(line(), "email of Bo Lee hidden in broadcast mode"));
});

test("whoever has no name but an email goes by it, and on a shared screen is told of without it", async () => {
  const only = { id: "bo@example.com", name: "bo@example.com" };
  const { line } = await show(asking({ for: only }));
  await pressIn(line(), "Give a new password for bo@example.com: main");
  assert.equal(titleOf(), "Give a new password for bo@example.com");
  await broadcast();
  assert.doesNotMatch(document.body.innerHTML, /bo@example/u);
  assert.ok(
    findButton(line(), "email of whoever it is for hidden in broadcast mode")
  );
  assert.ok(findButton(line(), "Give a new password: main"));
  assert.equal(
    titleOf(),
    "Give a new password for somebody whose email is hidden"
  );
});

test.each(MODES)(
  "what is given is listed with whom it is for, to replace or to delete, %s",
  async (_where, live, bo) => {
    await inMode(live);
    const { aloud, change, container, sentTo } = await show(
      asking({ given: true })
    );
    await choose(container, "main", "What it may do");
    assert.match(
      dialog().textContent,
      /New password for Bo Lee .*Saved until \d\d:40\. Only for a user/u
    );
    holdsNone(live);

    await pressIn(dialog(), `Replace New password for ${bo}`);
    assert.equal(titleOf(), `Replace “New password” for ${bo}`);
    field().value = "another-for-bo";
    await send("Replace New password");
    assert.partialDeepStrictEqual(sentTo("connect::inputs::set"), [
      { for_id: BO.id, text: "another-for-bo" },
    ]);
    await change(
      asking({ given: true, until: "2026-12-26T14:55:00.000Z" }),
      () => {
        assert.match(dialog().textContent, /Saved until \d\d:55/u);
      }
    );

    await pressIn(dialog(), `Delete New password for ${bo}`);
    assert.equal(titleOf(), `Delete “New password” for ${bo}?`);
    // The second click of the press that opened it is taken for no yes.
    await vi.waitFor(async () => {
      await pressIn(dialog(), "Delete");
      assert.deepEqual(sentTo("connect::inputs::remove"), [
        {
          account: "main",
          for_id: BO.id,
          input: "next-password",
          service: "admin",
        },
      ]);
    });
    await vi.waitFor(() => {
      assert.ok(aloud().includes(`New password for ${bo} is deleted`), aloud());
    });
    holdsNone(live, aloud());
  }
);

test("a question about one person's password is not answered for another's", async () => {
  const { change, container, sentTo } = await show(asking({ given: true }));
  await choose(container, "main", "What it may do");
  await pressIn(dialog(), "Delete New password for Bo Lee (bo@example.com)");
  await change(asking({ for: ADA, given: true }), () => {
    assert.match(dialog().textContent, /New password for Ada Lovelace/u);
  });
  assert.equal(titleOf(), "What it may do");
  assert.deepEqual(sentTo("connect::inputs::remove"), []);
});

const says = () => dialog().querySelector('[role="alert"]')?.textContent;
const CHANGED =
  "iii doesn't need this any more, or needs it for somebody else now. Look at the account again.";

test("a Delete that came too late says so, also once the list shows whose it is now", async () => {
  const { change, container, lists, sentTo } = await show(
    asking({ given: true })
  );
  await choose(container, "main", "What it may do");
  await pressIn(dialog(), "Delete New password for Bo Lee (bo@example.com)");
  lists.passedOn = true;
  await vi.waitFor(async () => {
    await pressIn(dialog(), "Delete");
    assert.equal(sentTo("connect::inputs::remove").length, 1);
  });
  await vi.waitFor(() => {
    assert.equal(says(), CHANGED);
  });
  await change(asking({ for: ADA, given: true }), () => {
    assert.match(dialog().textContent, /New password for Ada Lovelace/u);
  });
  assert.equal(titleOf(), "What it may do");
  assert.equal(says(), CHANGED);
});

test("a Stop asking that came too late says so on the account's row", async () => {
  const { container, line, lists } = await show(asking());
  await pressIn(line(), GIVE);
  lists.passedOn = true;
  await pressIn(
    dialog(),
    "Stop asking for a new password for Bo Lee (bo@example.com)"
  );
  await vi.waitFor(() => {
    assert.ok(container.textContent.includes(CHANGED), "the row says why");
  });
});

test("nothing of it comes back with the next visit before connect has answered", async () => {
  const { container, line, lists, reload } = await show(asking());
  assert.match(line().textContent, /Bo Lee/u);
  const answer = Promise.withResolvers<undefined>();
  lists.held = answer.promise;
  await reload();
  // The account itself is there at once, from the visit before.
  assert.match(line().textContent, /main/u);
  assert.doesNotMatch(container.innerHTML, /Bo Lee|bo@example/u);
  await act(async () => {
    answer.resolve(undefined);
    await answer.promise;
  });
  await vi.waitFor(() => {
    assert.match(line().textContent, /Bo Lee/u);
  });
});
