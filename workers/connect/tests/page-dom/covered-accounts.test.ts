// @vitest-environment happy-dom
// The whole Connections page with emails and phone numbers on its accounts: none is in the document
// until somebody asks for it, each account has something readable to tell it by, and a question
// before something that can't be taken back names it, but not on a shared screen.
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";

import { fakeConsole } from "iii-effect-ui/testing";
import { act } from "react";
import { onTestFinished, test, vi } from "vitest";

import { linkNewKey, replaceConsent } from "../../src/contracts.ts";
import type { StepRow } from "../../ui/src/steps.ts";
import type {
  Account,
  ClientEntry,
  ServiceEntry,
} from "../../ui/src/suites.ts";
import {
  answers,
  chat,
  keyAccount,
  service,
  withReadiness,
} from "../service-answers.ts";
import { mountConnections, searchList } from "./connections-page.ts";
import {
  accountsIn,
  buttonIn,
  choose,
  dialog,
  dialogIsOpen,
  lineOf,
  pressIn,
  rename,
  type,
} from "./flow-dom.ts";

/** An email, a name connect made from one, a phone number. */
const DETAIL = /example[.-]com|\+41|79 000|79-000/u;

const signedIn = (
  id: string,
  email: string,
  day: number,
  more: Partial<Account> = {}
): Account => {
  const {
    identity_unknown: _unknown,
    key_unchecked: _unchecked,
    ...account
  } = keyAccount(id, email.replaceAll(/[@.]/gu, "-"));
  return {
    ...account,
    connected_at: `2026-03-0${day}T09:00:00Z`,
    default: day === 1,
    identity: { id: `u${day}`, name: email },
    proof: "proved",
    proved_at: "2026-12-14T09:00:00Z",
    ...more,
  };
};

const MUSIC: ServiceEntry = {
  ...service("music", "Music", "sign_in"),
  accounts: ["ada-example-com", "bo-example-com", "cleo"],
};
const ADA = signedIn("music", "ada@example.com", 1);
const BO = signedIn("music", "bo@example.com", 2);
const WORK = { ...BO, title: "Work" };
const OUT = {
  reason: "Music signed ada@example.com out.",
  status: "needs_sign_in",
} as const;

const PHONES: StepRow = {
  ...chat,
  accounts: ["01", "02"].map((last, index) => ({
    account: index === 0 ? "main" : "main-2",
    name: `+41 79 000 00 ${last}`,
    status: "connected",
  })),
  accounts_kept: "several",
};

const APP: ClientEntry = {
  accounts_bound: ["ada-example-com", "bo-example-com"],
  client_id: "music-app",
  client_ref: "legacy",
  default: true,
  name: "Music app",
  redirect_uri: "https://engine.example.org/connect/callback",
  secret_set: true,
  services: ["music"],
  state: "set",
  suite: "music",
};

const REMOVE = "connect::accounts::remove";
const CONSENT = "00000000-0000-4000-8000-000000000001";

const show = async ({
  accounts = [ADA, BO],
  services = [MUSIC],
}: {
  readonly accounts?: readonly Account[];
  readonly services?: readonly ServiceEntry[];
} = {}) => {
  const reply = answers([]);
  const client = fakeConsole(
    withReadiness((id, payload) => {
      switch (id) {
        case "connect::services::list": {
          return {
            services: [...services, service("cloud", "Cloud", "mcp_client")],
          };
        }
        case "connect::accounts::list": {
          return { accounts };
        }
        case "connect::clients::list": {
          return { clients: [APP] };
        }
        case "connect::steps::list": {
          return { services: [PHONES] };
        }
        case "connect::mcp-accounts::list": {
          return {
            services: [
              {
                accounts: [
                  {
                    by: "connect",
                    label: "main",
                    server: "cloud-main",
                    state: "connected",
                    title: "dana@example.com",
                  },
                ],
                guard: "ready",
                guard_glob: "mcp::cloud-*::*",
                mcp_client: "ready",
                service: "cloud",
              },
            ],
          };
        }
        case "connect::accounts::rename": {
          return { account: BO.account, service: "music" };
        }
        case replaceConsent.id: {
          return { consent: CONSENT };
        }
        case linkNewKey.id: {
          return accounts[0];
        }
        case REMOVE: {
          return { removed: true };
        }
        default: {
          return reply(id, payload);
        }
      }
    })
  );
  const page = await mountConnections(client);
  await vi.waitFor(async () => {
    await act(async () => {
      await Promise.resolve();
    });
    assert.match(page.container.textContent, /WhatsApp[^]*Account 2/u);
  });
  return {
    ...page,
    removals: () =>
      client.calls.filter(({ functionId }) => functionId === REMOVE).length,
  };
};

/** The document whole: what is drawn in a dialog or a menu is outside the page's own element. */
const everything = () => document.documentElement.outerHTML;

const onStream = async (live: boolean) => {
  await act(async () => {
    document.documentElement.toggleAttribute("data-broadcast", live);
    await setImmediate();
  });
};
const broadcast = async () => {
  onTestFinished(async () => {
    await onStream(false);
  });
  await onStream(true);
};

const later = (milliseconds: number) => {
  act(() => {
    vi.advanceTimersByTime(milliseconds);
  });
};

const title = () => dialog().querySelector("h2")?.textContent;

test("no email and no phone number is in the document, on any tab or among the OAuth apps", async () => {
  const { container, press } = await show({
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

test("each account has a name to tell it by, and its cover shows the email", async () => {
  const { container } = await show({ accounts: [ADA, WORK] });
  assert.deepEqual(
    accountsIn(container).toSorted((a = "", b = "") => a.localeCompare(b)),
    ["Account", "Account", "Account 1", "Account 1", "Account 2", "Work"]
  );
  const work = lineOf(container, "Work");
  await pressIn(work, "Show email of Work");
  assert.match(work.textContent, /bo@example\.com/u);
  await pressIn(work, "bo@example.com (email of Work)");
  assert.doesNotMatch(everything(), DETAIL);
});

test("the list at the top names an account by its tag, which leads to its row, with the cover beside it", async () => {
  const { container } = await show({ accounts: [{ ...ADA, ...OUT }, BO] });
  const line = [...container.querySelectorAll("li p")]
    .find((each) => each.textContent.includes("needs you to sign in again"))
    ?.closest("li");
  assert.ok(line);
  buttonIn(line, "Music (Account 1)");
  assert.equal(line.querySelector("button button"), null);
  await pressIn(line, "Show email of Account 1");
  assert.match(
    line.textContent,
    /Music \(Account 1\) needs you.*ada@example\.com/u
  );
});

test("an account is found by its email", async () => {
  const { container } = await show({ accounts: [ADA, WORK] });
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
    const { container } = await show();
    await choose(container, "Account 2", entry);
    assert.doesNotMatch(everything(), DETAIL);
    buttonIn(dialog(), "Show email of Account 2");
    const field =
      dialog().querySelector<HTMLInputElement>('input[name="name"]');
    assert.deepEqual(
      [field?.value, field?.placeholder],
      entry === "Rename" ? ["", "Account 2"] : [undefined, undefined]
    );
  }
);

test("a dialog opens with the focus off the cover, so that one more Enter shows nothing", async () => {
  const { container } = await show();
  await choose(container, "Account 2", "Limits");
  await vi.waitFor(() => {
    assert.equal(document.activeElement?.getAttribute("aria-label"), "Close");
  });
});

test("signing in again covers the email beside the tag", async () => {
  const { container } = await show();
  await choose(container, "Account 2", "Sign in again");
  assert.equal(title(), "Account 2");
  assert.doesNotMatch(everything(), DETAIL);
});

test("a removal is asked with the email and the tag, and said with the tag", async () => {
  const { container, removals, said } = await show();
  await choose(container, "Account 2", "Remove");
  assert.equal(title(), "Remove Account 2 (bo@example.com)?");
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

test("removing a phone's account names its number in the question alone", async () => {
  const { container } = await show();
  const phones = [...container.querySelectorAll("section")].find((each) =>
    each.textContent.startsWith("WhatsApp")
  );
  assert.ok(phones);
  await choose(phones, "Account 2", "Remove");
  assert.equal(title(), "Remove Account 2 (+41 79 000 00 02)?");
  assert.match(
    dialog().textContent,
    /signs Account 2 \(\+41 79 000 00 02\) out/u
  );
});

test("on a shared screen neither a row nor a question shows a detail", async () => {
  await broadcast();
  const { container } = await show();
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
  await choose(container, "Account 2", "Remove");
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
  const { container, said } = await show({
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

test("the page that allows an account opens by a press, since its address names it", async () => {
  const address = "https://engine.example.org/connect/deliver?service=music";
  const { container } = await show({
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

test("putting a key in the place of one kept here names the account openly", async () => {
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
  await choose(container, "Account 1", "Sign in again");
  assert.match(dialog().textContent, /This one takes its place/u);
  assert.equal(title(), "Account 1 (ada@example.com)");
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
