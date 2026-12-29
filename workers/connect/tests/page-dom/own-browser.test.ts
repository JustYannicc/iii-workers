// @vitest-environment happy-dom
// "Use the sign-in from your own browser" as a person uses it: from an open sign-in to the question
// whose account it is. Only their yes connects, everything else ends it, and no cookie is drawn.
import assert from "node:assert/strict";

import * as Schema from "effect/Schema";
import { fakeConsole, typedFailure } from "iii-effect-ui/testing";
import { act } from "react";
import { test, vi } from "vitest";

import { ownSignInFn, webSignInFn } from "../../src/contracts.ts";
import type { ServiceEntry } from "../../ui/src/suites.ts";
import {
  answers,
  keyAccount,
  service,
  withReadiness,
} from "../service-answers.ts";
import { mountConnections } from "./connections-page.ts";
import {
  accountsIn,
  buttonIn,
  choose,
  click,
  dialog,
  dialogIsOpen,
  findButton,
  fix,
  pressIn,
  send,
} from "./flow-dom.ts";
import { broadcast, heldNow, onStream } from "./named-world.ts";

const START = "connect::accounts::web-sign-in";
const TRY = "connect::accounts::own-sign-in";
const YES = "connect::accounts::own-sign-in-yes";
const NO = "connect::accounts::own-sign-in-no";
const REMOVE = "connect::accounts::remove";
const END = "connect::accounts::web-cancel";
const OFFER = "Use the Shop website sign-in from your own browser";
/** Made up, and searched for in everything the page draws. */
const VALUE = "marked-session-value";
const COPIED = `curl 'https://www.example.com/' -b 'sid=${VALUE}; theme=dark'`;

const SITE: ServiceEntry = service("shop", "Shop website", "web");

type Answer = typeof ownSignInFn.output.Type;
const ASKS: Answer = {
  account: "personal",
  before: "other",
  expires_at: "2026-01-01T00:10:00.000Z",
  name: "Ada",
  outcome: "ask",
  sign_in: "try-1",
};

interface World {
  readonly answersYes?: boolean;
  /** One account is there already: connected, unless it needs a sign-in. */
  readonly connected?: boolean;
  readonly homes?: readonly string[];
  /** The hosts it takes cookies for; none where it takes no such sign-in. */
  readonly hosts?: readonly string[];
  /** The one request that holds the sign-in, where a page's own does not. */
  readonly line?: { readonly host: string; readonly name: string };
  readonly needsSignIn?: boolean;
  /** Whether a sign-in opens its tab. */
  readonly starts?: boolean;
}

const show = async (
  tried: () => Answer | Promise<Answer>,
  {
    answersYes = true,
    connected = false,
    homes = [],
    hosts = ["www.example.com"],
    line,
    needsSignIn = false,
    starts = true,
  }: World = {}
) => {
  const {
    identity_unknown: _unknown,
    key_unchecked: _unchecked,
    ...known
  } = keyAccount("shop", "first");
  const works = {
    ...known,
    default: true,
    identity: { id: "shop:first", name: "first" },
    named: true,
    proof: "proved" as const,
  };
  const first = needsSignIn
    ? { ...works, status: "needs_sign_in" as const }
    : works;
  const reply = answers([]);
  const client = fakeConsole(
    withReadiness(async (id, payload) => {
      switch (id) {
        case "connect::services::list": {
          return {
            services: [{ ...SITE, accounts: connected ? ["first"] : [] }],
          };
        }
        case "connect::accounts::list": {
          return { accounts: connected ? [first] : [] };
        }
        case "connect::accounts::web-can-sign-in": {
          const ready =
            homes.length === 0 ? { ready: true } : { homes, ready: true };
          if (hosts.length === 0) {
            return ready;
          }
          return line === undefined
            ? { ...ready, own_hosts: hosts }
            : { ...ready, own_hosts: hosts, own_line: line };
        }
        case REMOVE: {
          throw new Error("no answer");
        }
        case START: {
          if (!starts) {
            throw typedFailure(START, {
              _tag: "SignInFailed",
              kind: "service",
              reason: "planted-words",
              said: { args: {}, id: "web-sign-in.no-tab" },
            });
          }
          const { account = "personal" } = Schema.decodeUnknownSync(
            webSignInFn.input
          )(payload);
          return {
            account,
            attempt: "attempt-1",
            sign_in: "open-1",
            state: "signing_in",
            tab: "tab-1",
          };
        }
        case TRY: {
          return await tried();
        }
        case YES: {
          if (!answersYes) {
            throw new Error("no answer");
          }
          return { connected: true };
        }
        case NO: {
          return { dropped: true };
        }
        case END: {
          return { cancelled: true };
        }
        default: {
          return reply(id, payload);
        }
      }
    })
  );
  const page = await mountConnections(client, { panels: true });
  await vi.waitFor(async () => {
    await act(async () => {
      await Promise.resolve();
    });
    page.button("Add account for Shop website");
    // The accounts come in a read of their own.
    const listed = accountsIn(page.container);
    assert.ok(!connected || listed.includes("first"), JSON.stringify(listed));
  });
  return { client, container: page.container };
};

/** The page with a new account's sign-in open in its tab. */
const opened = async (...given: Parameters<typeof show>) => {
  const page = await show(...given);
  await pressIn(page.container, "Add account for Shop website");
  await vi.waitFor(() => {
    buttonIn(page.container, "Cancel the Shop website sign-in");
  });
  return page;
};

const inputsTo = (
  { calls }: Awaited<ReturnType<typeof show>>["client"],
  id: string
) =>
  calls.flatMap(({ functionId, payload }) =>
    functionId === id ? [payload] : []
  );

const paste = async (text: string) => {
  const field = dialog().querySelector<HTMLInputElement>(
    "input[type=password]"
  );
  assert.ok(field, "the dialog has a field to paste in");
  await act(async () => {
    field.value = text;
    field.dispatchEvent(new Event("input", { bubbles: true }));
    await Promise.resolve();
  });
};

/** Picks one of a choice's options in the dialog. */
const pick = async (label: string, option: string) => {
  const trigger = dialog().querySelector<HTMLElement>(
    `[role="combobox"][aria-label="${label}"]`
  );
  assert.ok(trigger, label);
  await click(trigger);
  const found = [
    ...document.querySelectorAll<HTMLElement>('[role="option"]'),
  ].find(({ textContent }) => textContent.startsWith(option));
  assert.ok(found, option);
  await click(found);
};

const says = async (words: string) => {
  await vi.waitFor(() => {
    assert.ok(document.body.textContent.includes(words), words);
  });
};

const handOver = async (container: ParentNode) => {
  await pressIn(container, OFFER);
  await paste(COPIED);
  assert.ok(dialog().textContent.includes("2 cookies for Shop website."));
  await send("Use this sign-in");
};

test("a sign-in is handed over once, and connected only by the person's yes", async () => {
  const { client, container } = await opened(() => ASKS);
  await handOver(container);
  await says("Is that you?");
  await says("This is another account than before.");
  assert.deepEqual(inputsTo(client, YES), []);
  assert.ok(!document.documentElement.outerHTML.includes(VALUE));
  assert.deepEqual(
    inputsTo(client, TRY).map((input) => JSON.stringify(input).match(/sid/gu)),
    [["sid"]],
    "sent once"
  );
  await pressIn(dialog(), "Yes, that's my account");
  await says("Connected");
  assert.ok(dialog().textContent.includes("Your Shop website account"));
  assert.deepEqual(inputsTo(client, YES), [
    { account: "personal", service: "shop", sign_in: "try-1" },
  ]);
});

test("a yes nobody answered is not said to have connected nothing", async () => {
  const { container } = await opened(() => ASKS, { answersYes: false });
  await handOver(container);
  await says("Is that you?");
  await pressIn(dialog(), "Yes, that's my account");
  await says("iii couldn't find out whether it's connected.");
  assert.equal(dialog().textContent.includes("Nothing was connected"), false);
});

test("a second account is handed over under its own name, never the first one's", async () => {
  const { client, container } = await opened(() => ASKS, { connected: true });
  await handOver(container);
  await says("Is that you?");
  const [asked] = inputsTo(client, TRY).map((input) =>
    Schema.decodeUnknownSync(ownSignInFn.input)(input)
  );
  const [started] = inputsTo(client, START).map((input) =>
    Schema.decodeUnknownSync(webSignInFn.input)(input)
  );
  assert.ok(started?.account !== undefined);
  assert.notEqual(started.account, "first");
  assert.equal(asked?.account, started.account);
});

for (const [what, leave] of [
  ["No", "No"],
  ["Cancel", "Cancel"],
] as const) {
  test(`${what} to whose account it is ends that sign-in and connects nothing`, async () => {
    const { client, container } = await opened(() => ASKS);
    await handOver(container);
    await says("Is that you?");
    await pressIn(dialog(), leave);
    await vi.waitFor(() => {
      assert.deepEqual(inputsTo(client, NO).at(-1), {
        account: "personal",
        service: "shop",
        sign_in: "try-1",
      });
    });
    assert.deepEqual(inputsTo(client, YES), []);
    assert.deepEqual(inputsTo(client, END), [], "the open one goes on");
    assert.equal(dialogIsOpen(), leave === "No", "a no can try another one");
  });
}

test("one that is answered after the dialog was closed is ended like a no", async () => {
  const answer = Promise.withResolvers<Answer>();
  const { client, container } = await opened(async () => await answer.promise);
  await handOver(container);
  await says("Asking Shop website");
  await pressIn(dialog(), "Cancel");
  await act(async () => {
    answer.resolve(ASKS);
    await answer.promise;
  });
  await vi.waitFor(() => {
    assert.deepEqual(inputsTo(client, NO).at(-1), {
      account: "personal",
      service: "shop",
      sign_in: "try-1",
    });
  });
  assert.equal(dialogIsOpen(), false);
});

test("what another site's command holds never leaves the page", async () => {
  const { client, container } = await opened(() => ASKS);
  await pressIn(container, OFFER);
  await paste(`curl 'https://www.example.org/' -b 'sid=${VALUE}'`);
  await says("That's from another site. Take it from www.example.com.");
  await send("Use this sign-in");
  await says("That's from another site.");
  assert.deepEqual(inputsTo(client, TRY), []);
});

test("a chosen file with nothing of the site says so, also when it is sent at once", async () => {
  const { client, container } = await opened(() => ASKS);
  await pressIn(container, OFFER);
  const input = dialog().querySelector<HTMLInputElement>("input[type=file]");
  assert.ok(input, "the dialog takes a file");
  const line = ["www.example.org", "FALSE", "/", "TRUE", "0", "sid", VALUE];
  const file = new File([line.join("\t")], "cookies.txt");
  Object.defineProperty(input, "files", { value: [file] });
  // Nothing was read of it before: its answer can come before the press is drawn.
  await send("Use this sign-in");
  await says("There's no sign-in of Shop website in that.");
  assert.deepEqual(inputsTo(client, TRY), []);
});

test("a site whose sign-in is spread over several addresses says that a cookie file holds them all", async () => {
  const { container } = await opened(() => ASKS, {
    hosts: ["www.example.com", "login.example.com"],
  });
  await pressIn(container, OFFER);
  await says("(www.example.com, login.example.com)");
  await says("what you paste holds one of them");
});

test("a site whose sign-in is at a request of its own names that line, not the first", async () => {
  const { container } = await opened(() => ASKS, {
    hosts: ["www.example.com", "login.example.com"],
    line: { host: "login.example.com", name: "access-token" },
  });
  await pressIn(container, OFFER);
  await says(
    "Type access-token into the filter and right-click the line that starts with it (login.example.com), choose Copy"
  );
  assert.equal(document.body.textContent.includes("the first line"), false);
});

test("a site at one address says nothing of others", async () => {
  const { container } = await opened(() => ASKS);
  await pressIn(container, OFFER);
  await says("Choose Network there");
  await says("Right-click the first line, choose Copy");
  assert.equal(document.body.textContent.includes("several addresses"), false);
});

test("a site that takes none offers none", async () => {
  const { container } = await opened(() => ASKS, { hosts: [] });
  await says("I'm signed in");
  assert.equal(container.textContent.includes("your own browser"), false);
});

const AFTER_FAILURE = "Use the sign-in from your own browser";
const triedWith = ({ client }: Awaited<ReturnType<typeof show>>) =>
  inputsTo(client, TRY).map((input) => {
    const { account, origin } = Schema.decodeUnknownSync(ownSignInFn.input)(
      input
    );
    return { account, origin };
  });

test("a removal that failed offers no other sign-in", async () => {
  const { container } = await show(() => ASKS, { connected: true });
  await choose(container, "first", "Remove");
  await pressIn(dialog(), "Remove");
  await vi.waitFor(() => {
    assert.ok(container.querySelector('[role="alert"]'), "it says why");
  });
  assert.equal(findButton(container, AFTER_FAILURE), undefined);
  assert.equal(findButton(container, `${AFTER_FAILURE}: first`), undefined);
});

test("after a failed Sign in again it is brought to that same account", async () => {
  const page = await show(() => ASKS, {
    connected: true,
    needsSignIn: true,
    starts: false,
  });
  await fix(page.container, "first", "Sign in again");
  await vi.waitFor(() => {
    assert.ok(
      page.container.textContent.includes("did not open a sign-in for you")
    );
  });
  await pressIn(page.container, `${AFTER_FAILURE}: first`);
  await paste(COPIED);
  await send("Use this sign-in");
  await says("Is that you?");
  assert.deepEqual(triedWith(page), [{ account: "first", origin: undefined }]);
});

test("the address picked for the sign-in is the one the brought one is tried at", async () => {
  const [first, second] = [
    "https://www.example.com",
    "https://www.example.org",
  ];
  const page = await show(() => ASKS, {
    homes: [first, second],
    starts: false,
  });
  await pressIn(page.container, "Add account for Shop website");
  await pick("Website", second);
  await send("Sign in");
  await vi.waitFor(() => {
    assert.ok(findButton(page.container, AFTER_FAILURE));
  });
  await pressIn(page.container, AFTER_FAILURE);
  await paste(COPIED);
  await send("Use this sign-in");
  await says("Is that you?");
  assert.deepEqual(
    triedWith(page).map(({ origin }) => origin),
    [second]
  );
});

test("whose account it is stands readable, and on a shared screen under a cover, switched while it is asked", async () => {
  const { container } = await opened(() => ({
    ...ASKS,
    name: "ada@example.com",
  }));
  await handOver(container);
  await says("this is the account of ada@example.com");
  await broadcast();
  await says("Is that you?");
  assert.doesNotMatch(heldNow(), /ada@|example-com/u);
  buttonIn(dialog(), "name hidden in broadcast mode");
  await pressIn(dialog(), "name hidden in broadcast mode");
  assert.doesNotMatch(heldNow(), /ada@/u);
  await onStream(false);
  await says("this is the account of ada@example.com");
});
