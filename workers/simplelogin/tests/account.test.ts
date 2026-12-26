// The account, mailboxes, domains, settings, notifications and the functions that refuse, on a
// test worker with connect standing in and a small SimpleLogin behind it.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import { call } from "iii-effect";
import { NeedsPersonApproval } from "person-approval/contract";
import { test } from "vitest";

import {
  changePassword,
  createDomain,
  createMailbox,
  domainTrash,
  deleteAccount,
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
} from "../src/contracts.ts";
import {
  approvedCall,
  fromSession,
  gate,
  standIn,
  success,
} from "./support.ts";

test("the account says who it is, its plan and limits, and its totals", async () => {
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

test("a mailbox is added and changed only on the person's approval of exactly that call", async () => {
  const { run, sent } = standIn();
  gate.clear();
  const unasked = await run(
    call(createMailbox, { email: "new@example.com" }, fromSession)
  );
  assert.ok(
    unasked._tag === "Failure" &&
      unasked.failure instanceof NeedsPersonApproval,
    "no approval, no mailbox"
  );
  gate.allow(createMailbox, { email: "new@example.com" }, "s_1");
  const other = await run(
    call(createMailbox, { email: "someone@example.org" }, fromSession)
  );
  assert.ok(
    other._tag === "Failure" && other.failure instanceof NeedsPersonApproval,
    "an approval is for its own arguments"
  );
  assert.deepEqual(sent, []);
});

test("a mailbox is added unverified, made the default, and the old default can then go", async () => {
  const { run, sent } = standIn();
  gate.clear();
  gate.allow(createMailbox, { email: "new@example.com" }, "s_1");
  const added = success(
    await run(call(createMailbox, { email: "new@example.com" }, fromSession))
  );
  assert.deepEqual(added, {
    default: false,
    email: "new@example.com",
    id: added.id,
    verified: false,
  });
  gate.allow(updateMailbox, { default: true, id: added.id }, "s_1");
  const made = success(
    await run(call(updateMailbox, { default: true, id: added.id }, fromSession))
  );
  assert.equal(made.default, true);
  assert.deepEqual(
    success(
      await run(
        approvedCall(deleteMailbox, {
          aliases_now: 0,
          email_now: "me@example.com",
          id: 1,
          transfer_aliases_to: { email_now: "new@example.com", id: added.id },
        })
      )
    ),
    { id: 1 }
  );
  assert.deepEqual(sent.at(-1)?.body, { transfer_aliases_to: added.id });

  const kept = await run(
    approvedCall(deleteMailbox, {
      aliases_now: 0,
      email_now: "new@example.com",
      id: added.id,
    })
  );
  assert.ok(
    kept._tag === "Failure" && kept.failure instanceof ServiceRefused,
    "the default mailbox stays"
  );
  assert.deepEqual(sent.at(-1)?.body, { transfer_aliases_to: -1 });
});

test("custom domains are read from SimpleLogin's wrapped answer", async () => {
  const { run } = standIn();
  const { domains } = success(await run(call(listDomains, {})));
  assert.deepEqual(
    domains.map((one) => one.domain_name),
    ["example.org"]
  );
});

test("settings come with the domains random aliases can use, and only given fields change", async () => {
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

test("notifications page by SimpleLogin's more", async () => {
  const { run } = standIn();
  const found = success(await run(call(listNotifications, {})));
  assert.equal(found.next_page, null);
  assert.equal(found.notifications[0]?.title, null);
});

test("what the API cannot do refuses with its route, and what only the person does refuses with why; neither sends", async () => {
  const { run, sent } = standIn();
  const domain = await run(call(createDomain, { domain: "example.net" }));
  assert.ok(domain._tag === "Failure" && domain.failure instanceof NotOffered);
  assert.match(domain.failure.message, /browser worker/u);
  const refusals = await Promise.all([
    run(call(changePassword, {})),
    run(call(upgradePlan, {})),
    run(call(deleteAccount, {})),
  ]);
  for (const result of refusals) {
    assert.ok(
      result._tag === "Failure" && result.failure instanceof NotPossible
    );
  }
  assert.deepEqual(sent, []);
});

test("exactly the functions that change nothing are read-only and open to agents, every event's poll is denied, and an event can be observed", async () => {
  const exported: readonly unknown[] = Object.values(
    await import("../src/contracts.ts")
  );
  const all = exported
    .filter(
      (
        value
      ): value is {
        id: string;
        internal?: boolean;
        private?: boolean;
        readOnly?: boolean;
      } =>
        typeof value === "object" &&
        value !== null &&
        "id" in value &&
        typeof value.id === "string"
    )
    .filter(({ internal }) => internal !== true);
  const permissions = await readFile(
    new URL("../iii-permissions.yaml", import.meta.url),
    "utf-8"
  );
  const open = permissions
    .split("\n")
    .flatMap(
      (line) => /^ {2}- (?<id>simplelogin::\S+)$/u.exec(line)?.groups?.id ?? []
    );
  const denied = new Set(
    permissions
      .split("\n")
      .flatMap(
        (line) =>
          /^ {2}- "!(?<id>simplelogin::\S+)"$/u.exec(line)?.groups?.id ?? []
      )
  );
  const events = all.flatMap((fn) => (fn.private === true ? [fn.id] : []));
  assert.equal(all.length - events.length, 35);
  assert.equal(events.length, 4);
  for (const event of events) {
    // A deny on the event itself would keep a chat from observing it; being private guards it.
    assert.ok(!denied.has(event) && denied.has(`${event}::poll`), event);
  }
  assert.deepEqual(
    open.toSorted(),
    all.flatMap((fn) => (fn.readOnly === true ? [fn.id] : [])).toSorted()
  );
});

test("a domain is changed in place, an empty change only reads it, and its trash lists deleted aliases", async () => {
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

test("a notification is marked read under SimpleLogin's /read path", async () => {
  const { run, sent } = standIn();
  assert.deepEqual(success(await run(call(readNotification, { id: 1 }))), {
    id: 1,
  });
  assert.equal(sent.at(-1)?.path, "/api/notifications/1/read");
});
