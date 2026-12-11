// The account, mailboxes, domains, settings, notifications and the functions that refuse, on a
// test worker with connect standing in and a small SimpleLogin behind it.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

import { call } from "iii-effect";

import {
  changePassword,
  createDomain,
  createMailbox,
  domainTrash,
  deleteMailbox,
  getAccount,
  getSettings,
  listDomains,
  listNotifications,
  readNotification,
  updateDomain,
  NotOffered,
  NotPossible,
  ServiceRefused,
  updateMailbox,
  updateSettings,
  upgradePlan,
  watchAccount,
} from "../src/contracts.ts";
import { standIn, success } from "./support.ts";

await test("the account says who it is, its plan and limits, and its totals", async () => {
  const { run } = standIn();
  assert.deepEqual(success(await run(call(getAccount, {}))), {
    can_create_alias: true,
    can_create_reverse_alias: true,
    email: "me@example.com",
    in_trial: false,
    is_premium: true,
    max_alias_free_plan: 10,
    name: "",
    stats: { nb_alias: 0, nb_block: 0, nb_forward: 3, nb_reply: 1 },
    trial_end_timestamp: null,
  });
});

await test("a mailbox is added unverified, made the default, and the old default can then go", async () => {
  const { run, sent } = standIn();
  const added = success(
    await run(call(createMailbox, { email: "new@example.com" }))
  );
  assert.deepEqual(added, {
    default: false,
    email: "new@example.com",
    id: added.id,
    verified: false,
  });
  const made = success(
    await run(call(updateMailbox, { default: true, id: added.id }))
  );
  assert.equal(made.default, true);
  assert.deepEqual(
    success(
      await run(call(deleteMailbox, { id: 1, transfer_aliases_to: added.id }))
    ),
    { id: 1 }
  );
  assert.deepEqual(sent.at(-1)?.body, { transfer_aliases_to: added.id });

  const kept = await run(call(deleteMailbox, { id: added.id }));
  assert.ok(
    kept._tag === "Failure" && kept.failure instanceof ServiceRefused,
    "the default mailbox stays"
  );
  assert.deepEqual(sent.at(-1)?.body, { transfer_aliases_to: -1 });
});

await test("custom domains are read from SimpleLogin's wrapped answer", async () => {
  const { run } = standIn();
  const { domains } = success(await run(call(listDomains, {})));
  assert.deepEqual(
    domains.map((one) => one.domain_name),
    ["example.org"]
  );
});

await test("settings come with the domains random aliases can use, and only given fields change", async () => {
  const { run, sent } = standIn();
  const before = success(await run(call(getSettings, {})));
  assert.deepEqual(
    before.random_alias_domains.map((one) => one.domain),
    ["example.net", "example.org"]
  );
  const after = success(
    await run(call(updateSettings, { alias_generator: "uuid" }))
  );
  assert.equal(after.alias_generator, "uuid");
  assert.equal(after.sender_format, before.settings.sender_format);
  assert.deepEqual(sent.at(-1)?.body, { alias_generator: "uuid" });
});

await test("notifications page by SimpleLogin's more", async () => {
  const { run } = standIn();
  const found = success(await run(call(listNotifications, {})));
  assert.equal(found.next_page, null);
  assert.equal(found.notifications[0]?.title, null);
});

await test("what the API cannot do refuses with its route, and what only the person does refuses with why; neither sends", async () => {
  const { run, sent } = standIn();
  const watch = await run(call(watchAccount, {}));
  assert.ok(watch._tag === "Failure" && watch.failure instanceof NotOffered);
  assert.match(watch.failure.message, /polling/u);
  const domain = await run(call(createDomain, { domain: "example.net" }));
  assert.ok(domain._tag === "Failure" && domain.failure instanceof NotOffered);
  assert.match(domain.failure.message, /browser worker/u);
  const refusals = await Promise.all([
    run(call(changePassword, {})),
    run(call(upgradePlan, {})),
  ]);
  for (const result of refusals) {
    assert.ok(
      result._tag === "Failure" && result.failure instanceof NotPossible
    );
  }
  assert.deepEqual(sent, []);
});

await test("exactly the functions that change nothing are read-only, and only those are open to agents", async () => {
  const exported: readonly unknown[] = Object.values(
    await import("../src/contracts.ts")
  );
  const all = exported.filter(
    (value): value is { id: string; readOnly?: boolean } =>
      typeof value === "object" &&
      value !== null &&
      "id" in value &&
      typeof value.id === "string"
  );
  const permissions = await readFile(
    new URL("../iii-permissions.yaml", import.meta.url),
    "utf-8"
  );
  const open = permissions
    .split("\n")
    .flatMap(
      (line) => /^ {2}- (?<id>simplelogin::\S+)$/u.exec(line)?.groups?.id ?? []
    );
  assert.equal(all.length, 36);
  assert.deepEqual(
    open.toSorted(),
    all
      .filter((one) => one.readOnly === true)
      .map((one) => one.id)
      .toSorted()
  );
});

await test("a domain is changed in place, an empty change only reads it, and its trash lists deleted aliases", async () => {
  const { run, sent } = standIn();
  const changed = success(
    await run(call(updateDomain, { catch_all: true, id: 7 }))
  );
  assert.equal(changed.catch_all, true);
  assert.deepEqual(sent.at(-1)?.body, { catch_all: true });
  sent.length = 0;
  success(await run(call(updateDomain, { id: 7 })));
  assert.deepEqual(
    sent.map((one) => one.method),
    ["GET"]
  );
  const missing = await run(call(updateDomain, { id: 8 }));
  assert.ok(
    missing._tag === "Failure" && missing.failure instanceof ServiceRefused
  );
  const trash = success(await run(call(domainTrash, { id: 7 })));
  assert.deepEqual(
    trash.aliases.map((one) => one.alias),
    ["old@example.org"]
  );
});

await test("a notification is marked read under SimpleLogin's /read path", async () => {
  const { run, sent } = standIn();
  assert.deepEqual(success(await run(call(readNotification, { id: 1 }))), {
    id: 1,
  });
  assert.equal(sent.at(-1)?.path, "/api/notifications/1/read");
});
