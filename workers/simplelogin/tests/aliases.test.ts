// Aliases and contacts on a test worker, with connect standing in and a small SimpleLogin behind
// it: what the functions ask for, and what they make of the answers. No engine, no SimpleLogin.
import assert from "node:assert/strict";
import { test } from "node:test";

import { withConnect } from "connect/testing";
import type { Sent } from "connect/testing";
import { call } from "iii-effect";

import {
  aliasActivity,
  aliasForSite,
  aliasOptions,
  createContact,
  createCustomAlias,
  getAlias,
  listAliases,
  ServiceRefused,
  UnexpectedAnswer,
  setAliasEnabled,
  setContactBlocked,
  updateAlias,
} from "../src/contracts.ts";
import { functions } from "../src/functions.ts";
import { service } from "../src/service.ts";
import { fakeSimpleLogin } from "./fake.ts";
import { standIn, success } from "./support.ts";

await test("an alias for a site is made once, remembered by host name, and handed back after that", async () => {
  const { fake, run, sent } = standIn();
  const first = success(
    await run(
      call(aliasForSite, {
        account: "personal",
        note: "Signed up",
        site: "https://www.shop.example.com/signup?ref=1",
      })
    )
  );
  assert.equal(first.created, true);
  assert.equal(first.alias.note, "Signed up");
  assert.deepEqual(
    sent.map(({ method, path, query }) => ({ method, path, query })),
    [
      {
        method: "GET",
        path: "/api/v5/alias/options",
        query: { hostname: "www.shop.example.com" },
      },
      {
        method: "POST",
        path: "/api/alias/random/new",
        query: { hostname: "www.shop.example.com" },
      },
    ]
  );
  assert.equal(sent[0]?.account, "personal");

  sent.length = 0;
  const again = success(
    await run(
      call(aliasForSite, { account: "personal", site: "www.shop.example.com" })
    )
  );
  assert.deepEqual(again, { alias: first.alias, created: false });
  assert.ok(
    sent.every((one) => one.path !== "/api/alias/random/new"),
    "nothing new is made"
  );
  assert.equal(fake.aliases.length, 1);

  const other = success(
    await run(call(aliasForSite, { site: "news.example.org" }))
  );
  assert.equal(other.created, true);
  assert.notEqual(other.alias.id, first.alias.id);
});

await test("a site that is not an address or host name is refused before anything is sent", async () => {
  const { run, sent } = standIn();
  const result = await run(call(aliasForSite, { site: "not a site" }));
  assert.equal(result._tag, "Failure");
  assert.deepEqual(sent, []);
});

await test("a custom alias is made with the suffix's signature from alias options, to the default mailbox", async () => {
  const { run, sent } = standIn();
  const made = success(
    await run(
      call(createCustomAlias, {
        name: "Shop",
        prefix: "shop",
        suffix: ".cat@example.net",
      })
    )
  );
  assert.equal(made.email, "shop.cat@example.net");
  assert.deepEqual(made.mailboxes, [{ email: "me@example.com", id: 1 }]);
  const create = sent.find((one) => one.path === "/api/v3/alias/custom/new");
  assert.deepEqual(create?.body, {
    alias_prefix: "shop",
    mailbox_ids: [1],
    name: "Shop",
    signed_suffix: ".cat@example.net.SIG1",
  });
  const options = success(await run(call(aliasOptions, {})));
  assert.ok(
    options.suffixes.every((one) => !("signed_suffix" in one)),
    "signatures stay inside the worker"
  );
});

await test("a suffix the account does not have is refused without naming the account's domains, and nothing is made", async () => {
  const { fake, run } = standIn();
  const result = await run(
    call(createCustomAlias, { prefix: "shop", suffix: "@example.com" })
  );
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceRefused
  );
  assert.match(result.failure.message, /simplelogin::aliases::options/u);
  assert.doesNotMatch(result.failure.message, /example\.(?:net|org)/u);
  assert.equal(fake.aliases.length, 0);
});

await test("aliases are searched through the body, filtered by kind, and paged by 20", async () => {
  const { run, sent } = standIn();
  success(
    await run(
      call(aliasForSite, { note: "the shop", site: "shop.example.com" })
    )
  );
  const found = success(
    await run(call(listAliases, { only: "enabled", query: "shop" }))
  );
  assert.equal(found.aliases.length, 1);
  assert.equal(found.next_page, null);
  assert.deepEqual(sent.at(-1), {
    body: { query: "shop" },
    method: "POST",
    path: "/api/v2/aliases",
    query: { enabled: "true", page_id: "0" },
    service: "simplelogin",
  });
  success(await run(call(listAliases, { page: 2 })));
  assert.deepEqual(sent.at(-1), {
    method: "GET",
    path: "/api/v2/aliases",
    query: { page_id: "2" },
    service: "simplelogin",
  });
});

await test("an alias is updated, then read back; turning it off twice flips it once", async () => {
  const { run, sent } = standIn();
  const { alias } = success(
    await run(call(aliasForSite, { site: "shop.example.com" }))
  );
  const changed = success(
    await run(
      call(updateAlias, {
        id: alias.id,
        mailbox_ids: [1, 2],
        note: null,
        pinned: true,
      })
    )
  );
  assert.equal(changed.pinned, true);
  assert.deepEqual(
    changed.mailboxes.map((one) => one.id),
    [1, 2]
  );

  sent.length = 0;
  assert.deepEqual(
    success(await run(call(setAliasEnabled, { enabled: false, id: alias.id }))),
    { enabled: false, id: alias.id }
  );
  assert.deepEqual(
    success(await run(call(setAliasEnabled, { enabled: false, id: alias.id }))),
    { enabled: false, id: alias.id }
  );
  assert.equal(sent.filter((one) => one.path.endsWith("/toggle")).length, 1);
  assert.equal(
    success(await run(call(getAlias, { id: alias.id }))).enabled,
    false
  );
});

await test("a contact gives the reverse alias to write from the alias; blocking is said, not flipped", async () => {
  const { run } = standIn();
  const { alias } = success(
    await run(call(aliasForSite, { site: "shop.example.com" }))
  );
  const added = success(
    await run(
      call(createContact, {
        alias_id: alias.id,
        contact: "Shop <help@example.com>",
      })
    )
  );
  assert.equal(added.existed, false);
  assert.match(added.contact.reverse_alias_address, /^ra\+\d+@example\.net$/u);
  const again = success(
    await run(
      call(createContact, {
        alias_id: alias.id,
        contact: "Shop <help@example.com>",
      })
    )
  );
  assert.deepEqual(again, { contact: added.contact, existed: true });

  const { id } = added.contact;
  assert.deepEqual(
    success(await run(call(setContactBlocked, { blocked: true, id }))),
    { blocked: true, id }
  );
  assert.deepEqual(
    success(await run(call(setContactBlocked, { blocked: true, id }))),
    { blocked: true, id }
  );
  assert.deepEqual(
    success(await run(call(setContactBlocked, { blocked: false, id }))),
    { blocked: false, id }
  );
});

await test("an alias SimpleLogin does not know reaches the caller as a refusal with its reason", async () => {
  const { run } = standIn();
  const result = await run(call(getAlias, { id: 9999 }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceRefused
  );
  assert.equal(
    result.failure.message,
    "SimpleLogin answered HTTP 403: Forbidden"
  );
});

await test("a sign-up address with another address in its query is the site of the page itself", async () => {
  const { run, sent } = standIn();
  const { alias } = success(
    await run(
      call(aliasForSite, {
        site: "shop.example.com/signup?next=https://shop.example.com/home",
      })
    )
  );
  assert.equal(sent[0]?.query?.hostname, "shop.example.com");
  const again = success(
    await run(call(aliasForSite, { site: "https://shop.example.com" }))
  );
  assert.deepEqual(again, { alias, created: false });
});

await test("an alias SimpleLogin suggests but cannot find, handed back by random/new, is not called new", async () => {
  const fake = fakeSimpleLogin();
  // An alias due to be deleted: suggested for the site, left out of searches, and given back
  // again by random/new when the account names one-click aliases after the site.
  const doomed = {
    ...fake.serialize(fake.make("shop.cat@example.net", {}, [1], undefined)),
  };
  fake.aliases.length = 0;
  const { run } = withConnect(
    functions,
    (request: Sent) => {
      if (request.path === "/api/v5/alias/options") {
        return {
          body: {
            can_create: true,
            prefix_suggestion: "shop",
            recommendation: {
              alias: doomed.email,
              hostname: "shop.example.com",
            },
            suffixes: [],
          },
          status: 200,
        };
      }
      if (request.path === "/api/alias/random/new") {
        return { body: doomed, status: 201 };
      }
      return fake.answer(request);
    },
    { service: service.service }
  );
  const result = success(
    await run(call(aliasForSite, { site: "shop.example.com" }))
  );
  assert.equal(result.created, false);
  assert.equal(result.alias.email, doomed.email);
});

await test("an update with nothing to change reads the alias and sends no change", async () => {
  const { run, sent } = standIn();
  const { alias } = success(
    await run(call(aliasForSite, { site: "shop.example.com" }))
  );
  sent.length = 0;
  assert.deepEqual(
    success(await run(call(updateAlias, { id: alias.id }))),
    alias
  );
  assert.deepEqual(
    sent.map((one) => one.method),
    ["GET"]
  );
});

await test("a contact flipped the wrong way and not flipped back fails saying it may have changed", async () => {
  let flips = 0;
  const { run } = withConnect(
    functions,
    () => {
      flips += 1;
      return flips === 1
        ? { body: { block_forward: false }, status: 200 }
        : { body: { error: "Rate limit exceeded" }, status: 429 };
    },
    { service: service.service }
  );
  const result = await run(call(setContactBlocked, { blocked: true, id: 5 }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof UnexpectedAnswer
  );
  assert.match(result.failure.message, /may have taken effect/u);
});

await test("an alias's activity is paged with SimpleLogin's page_id", async () => {
  const { run, sent } = standIn();
  const { alias } = success(
    await run(call(aliasForSite, { site: "shop.example.com" }))
  );
  const found = success(
    await run(call(aliasActivity, { id: alias.id, page: 1 }))
  );
  assert.deepEqual(sent.at(-1)?.query, { page_id: "1" });
  assert.equal(found.activities[0]?.action, "forward");
  assert.equal(found.next_page, null);
});

await test("SimpleLogin's refusals reach the caller, and the wide event, without the addresses in them", async () => {
  const events: unknown[] = [];
  const { run } = standIn({
    onEvent: (event) => {
      events.push(event);
    },
  });
  const input = { prefix: "shop", suffix: ".cat@example.net" };
  success(await run(call(createCustomAlias, input)));
  const again = await run(call(createCustomAlias, input));
  assert.ok(
    again._tag === "Failure" && again.failure instanceof ServiceRefused
  );
  assert.equal(
    again.failure.message,
    "SimpleLogin answered HTTP 409: alias <address> already exists"
  );
  const refusal = JSON.stringify(events.at(-1));
  assert.match(refusal, /alias <address> already exists/u);
  assert.doesNotMatch(refusal, /shop\.cat@example\.net/u);
});

await test("a malformed address SimpleLogin echoes back in its refusal is taken out too", async () => {
  const { run } = standIn();
  const { alias } = success(
    await run(call(aliasForSite, { site: "shop.example.com" }))
  );
  const result = await run(
    call(createContact, { alias_id: alias.id, contact: "jane.doe@example" })
  );
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceRefused
  );
  assert.equal(
    result.failure.message,
    "SimpleLogin answered HTTP 400: <address> is not a valid email address"
  );
});
