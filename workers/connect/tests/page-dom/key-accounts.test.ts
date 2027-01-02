// @vitest-environment happy-dom
// Keys on the whole Connections page: what the dialog asks for, whose key a new one replaces, and
// the state that comes from the lists the page reads again after it.
import assert from "node:assert/strict";

import { Schema } from "effect";
import { fakeConsole, typedFailure } from "iii-effect-ui/testing";
import { test, vi } from "vitest";

import { linkNewKey } from "../../src/contracts.ts";
import type { Account, ServiceEntry } from "../../ui/src/suites.ts";
import { answers, keyAccount, service } from "../service-answers.ts";
import { mountConnections, searchList } from "./connections-page.ts";
import {
  accountsIn,
  choose,
  dialog,
  dialogIsOpen,
  findButton,
  fix,
  lineOf,
  pressIn,
  send,
  type,
} from "./flow-dom.ts";
import { broadcast, heldNow } from "./named-world.ts";

/** A key's account its service named, or one the person did. */
const accountOf = (
  id: string,
  name: string,
  more: Partial<Account> = {}
): Account => {
  const {
    identity_unknown: _unknown,
    key_unchecked: _unchecked,
    ...row
  } = keyAccount(id, name);
  return {
    ...row,
    identity: { id: name, name },
    named: true,
    proof: "proved",
    ...more,
  };
};

const page = async (
  entry: ServiceEntry,
  accounts: Account[],
  after: (given: typeof linkNewKey.input.Type) => Account
) => {
  const reply = answers([]);
  const sent: (typeof linkNewKey.input.Type)[] = [];
  const client = fakeConsole((id, payload) => {
    switch (id) {
      case "connect::services::list": {
        return { services: [entry] };
      }
      case "connect::accounts::list": {
        return { accounts };
      }
      case "connect::mcp-accounts::list":
      case "connect::steps::list": {
        return { services: [] };
      }
      case linkNewKey.id: {
        const given = Schema.decodeUnknownSync(linkNewKey.input)(payload);
        sent.push(given);
        const linked = after(given);
        const at = accounts.findIndex(
          ({ account }) => account === linked.account
        );
        accounts.splice(at === -1 ? accounts.length : at, 1, linked);
        return linked;
      }
      default: {
        return reply(id, payload);
      }
    }
  });
  const drawn = await mountConnections(client);
  searchList(drawn.container).find(entry.name);
  return { ...drawn, sent };
};

/** Closes the dialog once the lists have the account. */
const done = async () => {
  await vi.waitFor(() => {
    assert.ok(findButton(dialog(), "Done"), dialog().textContent);
  });
  await pressIn(dialog(), "Done");
};

const fields = () => [...dialog().querySelectorAll("input")];

/** The two fields of a client's form, and no other. */
const clientFields = () => {
  const [user, secret, ...others] = fields();
  assert.ok(user && secret);
  assert.equal(others.length, 0);
  assert.deepEqual(
    [...dialog().querySelectorAll("label")].map(
      ({ textContent }) => textContent
    ),
    ["Client ID", "Client secret"]
  );
  assert.deepEqual([user.type, secret.type], ["text", "password"]);
  assert.deepEqual([user.value, secret.value], ["", ""]);
  return { secret, user };
};

test("where a check costs something, the dialog says so before a key is given, and nowhere else", async () => {
  const costs = "about a tenth of a US cent";
  for (const [entry, says] of [
    [{ ...service("fleet", "Fleet", "key"), check_costs: costs }, true],
    [service("search", "Search", "key"), false],
  ] as const) {
    // eslint-disable-next-line no-await-in-loop -- one page after the other
    const { press } = await page(entry, [], () => accountOf(entry.id, "ada"));
    // eslint-disable-next-line no-await-in-loop -- one page after the other
    await press(`Add account for ${entry.name}`);
    assert.equal(
      dialog().textContent.includes(
        `iii checks it with one request, which costs ${costs}.`
      ),
      says,
      entry.name
    );
    // eslint-disable-next-line no-await-in-loop -- one page after the other
    await pressIn(dialog(), "Cancel");
  }
});

test("a client's row asks for just its ID and secret, and takes a new secret alone", async () => {
  const first = crypto.randomUUID();
  const second = crypto.randomUUID();
  const { container, press, sent } = await page(
    {
      ...service("fleet", "Fleet", "key"),
      connecting: { key_from: { url: "https://fleet.example.com/clients" } },
      key_labels: { key: "Client secret", user: "Client ID" },
    },
    [],
    () => accountOf("fleet", "ada")
  );
  await press("Add account for Fleet");
  const added = clientFields();
  assert.equal(added.user.required, true);
  assert.equal(
    dialog().querySelector("a")?.href,
    "https://fleet.example.com/clients"
  );
  type(added.user, "  client-7  ");
  type(added.secret, first);
  await send("Connect");
  assert.deepEqual(sent, [{ key: first, service: "fleet", user: "client-7" }]);
  await done();
  assert.match(lineOf(container, "ada").textContent, /Connected/u);
  assert.ok(!document.body.innerHTML.includes(first));

  await choose(container, "ada", "Sign in again");
  const again = clientFields();
  assert.equal(again.user.required, false);
  assert.equal(again.user.placeholder, "Leave empty to keep it");
  type(again.secret, second);
  await send("Connect");
  assert.deepEqual(sent.slice(1), [
    { account: "ada", key: second, service: "fleet" },
  ]);
});

/** Gives a new key in the dialog, which names the account. */
const replaces = async (name: string) => {
  assert.ok(dialogIsOpen());
  assert.equal(dialog().querySelector("h2")?.textContent, name);
  const [key] = fields();
  assert.ok(key);
  type(key, `key-of-${name}`);
  await send("Connect");
  await done();
};

test("the dialog names the account whose key it changes, and the key goes to that one", async () => {
  const { container, sent } = await page(
    service("search", "Search", "key"),
    [
      accountOf("search", "home"),
      accountOf("search", "work", { default: false, status: "needs_sign_in" }),
    ],
    ({ account = "" }) =>
      accountOf("search", account, { default: account === "home" })
  );
  await choose(container, "home", "Sign in again");
  await replaces("home");
  await fix(container, "work", "Sign in again");
  await replaces("work");
  assert.deepEqual(sent, [
    { account: "home", key: "key-of-home", service: "search" },
    { account: "work", key: "key-of-work", service: "search" },
  ]);
  assert.deepEqual(accountsIn(container), ["home", "work"]);
  assert.match(lineOf(container, "work").textContent, /Connected/u);
});

test("an account nobody named is renamed from an empty field, with what it goes by as the hint", async () => {
  const { container } = await page(
    service("search", "Search", "key"),
    [accountOf("search", "ada@example.com", { account: "main", named: false })],
    () => accountOf("search", "ada@example.com")
  );
  await choose(container, "ada@example.com", "Rename");
  const [name] = fields();
  assert.deepEqual([name?.value, name?.placeholder], ["", "ada@example.com"]);
  assert.match(
    dialog().textContent,
    /keeps working, under its fixed name main\./u
  );
});

/** A forge each company runs at an address of its own, whose page for a new key is there too. */
const FORGE: ServiceEntry = {
  ...service("forge", "Forge", "key"),
  connecting: {
    key_from: { url: "https://{site}/-/access_tokens?name=iii&scopes=api" },
  },
  site: "Forge address",
};

const siteField = () => {
  const found = dialog().querySelector<HTMLInputElement>('input[name="site"]');
  assert.ok(found, dialog().textContent);
  return found;
};

test("the link to a key's page follows the address given, and the key goes to its host", async () => {
  const key = crypto.randomUUID();
  const { press, sent } = await page(FORGE, [], () =>
    accountOf("forge", "ada", { site: "code.example.com" })
  );
  await press("Add account for Forge");
  assert.equal(dialog().querySelector("a"), null);
  assert.match(dialog().textContent, /Give the address first/u);
  type(siteField(), "https://code.example.com/groups/tools");
  assert.equal(
    dialog().querySelector("a")?.href,
    "https://code.example.com/-/access_tokens?name=iii&scopes=api"
  );
  const secret = dialog().querySelector<HTMLInputElement>(
    'input[type="password"]'
  );
  assert.ok(secret);
  type(secret, key);
  await send("Connect");
  assert.deepEqual(sent, [{ key, service: "forge", site: "code.example.com" }]);
});

test("another key for an account starts from the address it has, which its row says", async () => {
  const { container } = await page(
    FORGE,
    [accountOf("forge", "ada", { site: "code.example.com" })],
    () => accountOf("forge", "ada")
  );
  assert.match(
    lineOf(container, "ada").textContent,
    /Forge address: code\.example\.com/u
  );
  await choose(container, "ada", "Sign in again");
  assert.equal(siteField().value, "code.example.com");
  assert.equal(dialog().querySelector("a")?.hostname, "code.example.com");
});

/** A service whose key goes with an email address, at an address of each company's own. */
const DESK: ServiceEntry = {
  ...service("desk", "Desk", "key"),
  key_user: "Email address",
  site: "Desk address",
  site_example: "your-company",
  site_kind: "label",
};

test("a key that goes with an email asks for it, and a slip beside the key leaves the key in its field", async () => {
  const key = crypto.randomUUID();
  const { container, press, sent } = await page(DESK, [], () =>
    accountOf("desk", "ada", { site: "acme" })
  );
  await press("Add account for Desk");
  assert.deepEqual(
    [...dialog().querySelectorAll("label")].map(
      ({ textContent }) => textContent
    ),
    ["Desk address", "Email address", "Key"]
  );
  const [site, user, secret, ...others] = fields();
  assert.ok(site && user && secret);
  assert.equal(others.length, 0);
  assert.deepEqual([user.required, secret.type], [true, "password"]);
  type(secret, key);
  type(user, "ada@example.com");
  type(site, "our company");
  await send("Connect");
  assert.match(dialog().textContent, /Paste the address as your browser/u);
  type(site, "https://acme.desk.example.com/boards");
  type(user, "   ");
  await send("Connect");
  assert.match(dialog().textContent, /Fill in Email address\./u);
  assert.equal(secret.value, key);
  assert.deepEqual(sent, []);
  type(user, "ada@example.com");
  await send("Connect");
  assert.deepEqual(sent, [
    {
      key,
      service: "desk",
      site: "https://acme.desk.example.com/boards",
      user: "ada@example.com",
    },
  ]);
  await done();
  await choose(container, "ada", "Sign in again");
  const again = dialog().querySelector<HTMLInputElement>('input[name="user"]');
  assert.deepEqual(
    [again?.required, again?.placeholder],
    [false, "Leave empty to keep it"]
  );
});

test("an email typed beside a key goes when the console goes on a stream; the key and the address stay", async () => {
  const { press } = await page(DESK, [], () =>
    accountOf("desk", "ada", { site: "acme" })
  );
  await press("Add account for Desk");
  const [site, user, secret] = fields();
  assert.ok(site && user && secret);
  type(secret, "typed-already");
  type(site, "acme");
  type(user, "ada@exam");
  await broadcast();
  assert.deepEqual(
    fields().map(({ value }) => value),
    ["acme", "", "typed-already"]
  );
  assert.equal(heldNow().includes("ada@exam"), false);
});

/** The text fields beside the key, by name. */
const beside = (name: string) => {
  const found = dialog().querySelector<HTMLInputElement>(
    `input[name="${name}"]`
  );
  assert.ok(found, name);
  return found;
};
const keyField = () => {
  const found = dialog().querySelector<HTMLInputElement>(
    'input[type="password"]'
  );
  assert.ok(found);
  return found;
};

/** The same, whose key also takes a vault, with one filled in. */
const VAULTED: ServiceEntry = {
  ...DESK,
  fields: [{ default: "iii secrets", label: "Vault", name: "vault" }],
};
const HERS = () => accountOf("desk", "ada", { site: "acme" });

test("signing in again never leaves out an email that went with the switch, nor sends a default for it", async () => {
  const { container, sent } = await page(VAULTED, [HERS()], HERS);
  await choose(container, "ada", "Sign in again");
  type(beside("user"), "ada.new@example.com");
  type(beside("vault"), "Ada's vault");
  type(keyField(), "new-key");
  await broadcast();
  assert.deepEqual(
    ["user", "vault"].map((name) => {
      const { placeholder, required, value } = beside(name);
      return [value, required, placeholder];
    }),
    [
      ["", true, "Type it again"],
      ["", true, "Type it again"],
    ]
  );
  await send("Connect");
  type(beside("vault"), "Work");
  await send("Connect");
  type(beside("user"), "   ");
  await send("Connect");
  assert.match(dialog().textContent, /Fill in Email address\./u);
  assert.deepEqual(sent, []);
  assert.equal(keyField().value, "new-key");
  type(beside("user"), "ada.new@example.com");
  await send("Connect");
  assert.deepEqual(
    sent.map(({ fields: given, user }) => [user, given]),
    [["ada.new@example.com", { vault: "Work" }]]
  );
});

test("what nobody typed stays at the switch: a default, and a field left empty to keep what it has", async () => {
  const { container, sent } = await page(VAULTED, [HERS()], HERS);
  await choose(container, "ada", "Sign in again");
  type(keyField(), "new-key");
  await broadcast();
  assert.equal(beside("vault").value, "iii secrets");
  assert.equal(beside("user").required, false);
  await send("Connect");
  assert.deepEqual(
    sent.map(({ fields: given, user }) => [user, given]),
    [[undefined, { vault: "iii secrets" }]]
  );
});

test("on a shared screen what was given in a refused try is not filled in again, and is asked for", async () => {
  const { container, sent } = await page(VAULTED, [HERS()], () => {
    throw typedFailure(linkNewKey.id, {
      _tag: "SignInFailed",
      kind: "service",
      reason: "planted-words",
      said: { args: { service: "Desk" }, id: "keys.not-found" },
    });
  });
  await broadcast();
  // Her login is covered there, and the only account needs no number.
  await choose(container, "Account", "Sign in again");
  type(beside("user"), "ada.new@example.com");
  type(beside("vault"), "Ada's vault");
  type(keyField(), "wrong-key");
  await send("Connect");
  await vi.waitFor(() => {
    assert.ok(dialog().querySelector('[role="alert"]'), dialog().textContent);
  });
  assert.equal(sent.length, 1);
  assert.doesNotMatch(heldNow(), /ada\.new|Ada's vault/u);
  assert.deepEqual([beside("user").value, beside("vault").value], ["", ""]);
  type(keyField(), "right-key");
  await send("Connect");
  assert.equal(sent.length, 1);
});
