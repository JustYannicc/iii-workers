// The events' polls against a stand-in for connect and a SimpleLogin that changes between polls:
// what each reports, and when. The loop around them is changes()'s own, tested in
// iii-effect-adapters.
import assert from "node:assert/strict";

import { withConnect } from "connect/testing";
import type { Answer, Sent } from "connect/testing";
import { Layer, Schema } from "effect";
import { call, defineFunction, implement, serve } from "iii-effect";
import { PollFailed } from "iii-effect-adapters/changes";
import { Owner } from "iii-effect-adapters/owner";
import { test } from "vitest";

import {
  pollAliasActivity,
  pollAliasCreated,
  pollContactCreated,
  pollNotifications,
} from "../src/events.ts";
import { service } from "../src/service.ts";
import { settings } from "../src/settings.ts";
import { success } from "./support.ts";

const POLLS = {
  activity: pollAliasActivity,
  alias: pollAliasCreated,
  contact: pollContactCreated,
  notification: pollNotifications,
};

// One poll as one invocation, the way an event's poll function runs it.
const pollOnce = defineFunction({
  description: "Test: one poll of one of simplelogin's events.",
  error: PollFailed,
  id: "simplelogin::test-poll",
  input: Schema.Struct({
    cursor: Schema.optionalKey(Schema.String),
    which: Schema.Literals(["activity", "alias", "contact", "notification"]),
  }),
  output: Schema.Struct({
    changes: Schema.Array(Schema.Record(Schema.String, Schema.Unknown)),
    cursor: Schema.String,
    owner: Schema.optional(Owner),
    restarted: Schema.optionalKey(Schema.String),
  }),
});

interface Mail {
  readonly action: string;
  readonly ts: number;
}
interface FakeAlias {
  readonly id: number;
  readonly created: number;
  readonly pinned?: boolean;
  readonly mail: Mail[];
  readonly contacts: { readonly id: number; readonly created: number }[];
}

const T = 1_765_400_000;

// SimpleLogin's pages hold 20.
const page = <A>(items: readonly A[], index: number) =>
  items.slice(index * 20, index * 20 + 20);

/** An alias's newest mail: the last of the latest second. */
const latest = (alias: FakeAlias) => {
  let newest: Mail | undefined;
  for (const mail of alias.mail) {
    if (newest === undefined || mail.ts >= newest.ts) {
      newest = mail;
    }
  }
  return newest;
};

// A SimpleLogin to change between polls, answering in its own orders.
const world = () => {
  const aliases: FakeAlias[] = [];
  const notifications: { id: number; read: boolean }[] = [];
  const recency = (alias: FakeAlias) =>
    Math.max(alias.created, latest(alias)?.ts ?? 0);
  const aliasOf = (sent: Sent) =>
    aliases.find(({ id }) => sent.path.startsWith(`/api/aliases/${id}/`));
  let refuse = false;

  const answer = (sent: Sent): Answer => {
    if (refuse) {
      return { body: { error: "slow down" }, status: 429 };
    }
    const index = Number(sent.query?.page_id ?? sent.query?.page ?? 0);
    if (sent.path === "/api/v2/aliases") {
      const ordered = aliases.toSorted(
        (a, b) =>
          Number(b.pinned === true) - Number(a.pinned === true) ||
          recency(b) - recency(a)
      );
      return {
        body: {
          aliases: page(ordered, index).map((alias) => {
            const mail = latest(alias);
            return {
              creation_timestamp: alias.created,
              disable_pgp: false,
              email: `a${alias.id}@example.net`,
              enabled: true,
              id: alias.id,
              latest_activity:
                mail === undefined
                  ? null
                  : {
                      action: mail.action,
                      contact: {
                        email: "jane@example.com",
                        name: null,
                        reverse_alias: "ra@example.net",
                      },
                      timestamp: mail.ts,
                    },
              mailboxes: [{ email: "me@example.com", id: 1 }],
              name: null,
              nb_block: 0,
              nb_forward: 0,
              nb_reply: 0,
              note: null,
              pinned: alias.pinned === true,
              support_pgp: false,
            };
          }),
        },
        status: 200,
      };
    }
    const alias = aliasOf(sent);
    if (alias !== undefined && sent.path.endsWith("/activities")) {
      // Newest first, as SimpleLogin's email log ids run.
      const ordered = alias.mail.toReversed();
      return {
        body: {
          activities: page(ordered, index).map(({ action, ts }) => ({
            action,
            from: "jane@example.com",
            reverse_alias: "ra@example.net",
            reverse_alias_address: "ra@example.net",
            timestamp: ts,
            to: `a${alias.id}@example.net`,
          })),
        },
        status: 200,
      };
    }
    if (alias !== undefined && sent.path.endsWith("/contacts")) {
      const ordered = alias.contacts.toSorted((a, b) => b.id - a.id);
      return {
        body: {
          contacts: page(ordered, index).map(({ created, id }) => ({
            block_forward: false,
            contact: "jane@example.com",
            creation_timestamp: created,
            id,
            last_email_sent_timestamp: null,
            reverse_alias: "ra@example.net",
            reverse_alias_address: "ra@example.net",
          })),
        },
        status: 200,
      };
    }
    if (sent.path === "/api/notifications") {
      const ordered = notifications.toSorted(
        (a, b) => Number(a.read) - Number(b.read) || b.id - a.id
      );
      return {
        body: {
          more: ordered.length > (index + 1) * 20,
          notifications: page(ordered, index).map(({ id, read }) => ({
            created_at: "2 minutes ago",
            id,
            message: "Your alias a1@example.net was disabled",
            read,
            title: null,
          })),
        },
        status: 200,
      };
    }
    return { body: { error: `not in the test: ${sent.path}` }, status: 404 };
  };
  return {
    aliases,
    answer,
    notifications,
    refuse: (on: boolean) => {
      refuse = on;
    },
  };
};

const standIn = (eventsAccount = "") => {
  const sl = world();
  const events: unknown[] = [];
  const { run, sent } = withConnect(
    serve(
      implement(pollOnce, ({ cursor, which }) => POLLS[which](cursor))
    ).pipe(
      Layer.provide(
        settings.of({
          due_limit: 1000,
          event_attempts: 5,
          events_account: eventsAccount,
          poll_seconds: 60,
        })
      )
    ),
    sl.answer,
    {
      onEvent: (event) => {
        events.push(event);
      },
      service: service.service,
    }
  );
  // Polls as changes() does: the cursor each poll answers is the next one's.
  const poller = (which: keyof typeof POLLS) => {
    let cursor: string | undefined;
    return async () => {
      const result = success(
        await run(
          call(pollOnce, cursor === undefined ? { which } : { cursor, which })
        )
      );
      ({ cursor } = result);
      // Whose the cursor is, so it goes when the person removes that account.
      assert.equal(result.owner?.account, eventsAccount || "work");
      return result.changes;
    };
  };
  return { events, poller, run, sent, sl };
};

test("mail at an alias is reported once, oldest first, from the poll after the first", async () => {
  const { poller, sl } = standIn();
  sl.aliases.push({
    contacts: [],
    created: T,
    id: 1,
    mail: [{ action: "forward", ts: T + 10 }],
  });
  const poll = poller("activity");
  assert.deepEqual(await poll(), [], "the first poll only marks where now is");
  sl.aliases[0]?.mail.push(
    { action: "forward", ts: T + 20 },
    { action: "reply", ts: T + 21 },
    { action: "not-a-kind", ts: T + 22 }
  );
  assert.deepEqual(await poll(), [
    {
      account: "work",
      alias_id: 1,
      at: new Date((T + 20) * 1000).toISOString(),
      event_id: `work/1/${T + 20}/forward/0`,
      kind: "forwarded",
    },
    {
      account: "work",
      alias_id: 1,
      at: new Date((T + 21) * 1000).toISOString(),
      event_id: `work/1/${T + 21}/reply/0`,
      kind: "replied",
    },
  ]);
  assert.deepEqual(await poll(), [], "nothing new, nothing reported");
});

test("mail in the same second as the last poll's newest is still reported, once", async () => {
  const { poller, sl } = standIn();
  sl.aliases.push({ contacts: [], created: T, id: 1, mail: [] });
  const poll = poller("activity");
  await poll();
  sl.aliases[0]?.mail.push({ action: "forward", ts: T + 5 });
  const first = await poll();
  assert.equal(first.length, 1);
  sl.aliases[0]?.mail.push({ action: "forward", ts: T + 5 });
  const again = await poll();
  assert.deepEqual(
    again.map(({ event_id }) => event_id),
    [`work/1/${T + 5}/forward/1`]
  );
  assert.deepEqual(await poll(), []);
});

test("a pinned alias with old mail at the top of the list does not stop the poll reading on", async () => {
  const { poller, sl } = standIn();
  sl.aliases.push({
    contacts: [],
    created: T - 100,
    id: 99,
    mail: [],
    pinned: true,
  });
  for (let id = 1; id <= 25; id += 1) {
    sl.aliases.push({ contacts: [], created: T, id, mail: [] });
  }
  const poll = poller("activity");
  await poll();
  for (const alias of sl.aliases.filter(({ pinned }) => pinned !== true)) {
    alias.mail.push({ action: "block", ts: T + alias.id });
  }
  const found = await poll();
  assert.equal(found.length, 25, "past the first page of 20");
  assert.ok(found.every(({ kind }) => kind === "blocked"));
});

test("an alias made is reported once, whoever made it", async () => {
  const { poller, sl } = standIn();
  sl.aliases.push({ contacts: [], created: T, id: 1, mail: [] });
  const poll = poller("alias");
  await poll();
  sl.aliases.push({ contacts: [], created: T + 30, id: 2, mail: [] });
  assert.deepEqual(await poll(), [
    {
      account: "work",
      alias_id: 2,
      at: new Date((T + 30) * 1000).toISOString(),
      event_id: "work/alias/2",
    },
  ]);
  assert.deepEqual(await poll(), []);
});

test("someone new writing to an alias is reported as its new contact", async () => {
  const { poller, sl } = standIn();
  sl.aliases.push({
    contacts: [{ created: T, id: 5 }],
    created: T,
    id: 1,
    mail: [{ action: "forward", ts: T }],
  });
  const poll = poller("contact");
  await poll();
  sl.aliases[0]?.contacts.push({ created: T + 40, id: 6 });
  sl.aliases[0]?.mail.push({ action: "forward", ts: T + 40 });
  assert.deepEqual(await poll(), [
    {
      account: "work",
      alias_id: 1,
      at: new Date((T + 40) * 1000).toISOString(),
      contact_id: 6,
      event_id: "work/contact/6",
    },
  ]);
  assert.deepEqual(await poll(), []);
});

test("a notification is reported by its id, never its words", async () => {
  const { events, poller, sl } = standIn();
  sl.notifications.push({ id: 3, read: true });
  const poll = poller("notification");
  await poll();
  sl.notifications.push({ id: 4, read: false });
  assert.deepEqual(await poll(), [
    { account: "work", event_id: "work/notification/4", notification_id: 4 },
  ]);
  assert.deepEqual(await poll(), []);
  assert.doesNotMatch(JSON.stringify(events), /@example\.|was disabled/u);
});

test("a poll's wide events carry counts, never an address", async () => {
  const { events, poller, sl } = standIn();
  sl.aliases.push({ contacts: [], created: T, id: 1, mail: [] });
  const poll = poller("activity");
  await poll();
  sl.aliases[0]?.mail.push({ action: "forward", ts: T + 1 });
  await poll();
  assert.ok(events.length >= 2);
  assert.doesNotMatch(JSON.stringify(events), /@example\./u);
  assert.match(JSON.stringify(events.at(-1)), /"emitted":1/u);
});

test("another account in the settings starts again from now, and says so", async () => {
  const first = standIn();
  first.sl.aliases.push({ contacts: [], created: T, id: 1, mail: [] });
  const { cursor } = success(
    await first.run(call(pollOnce, { which: "alias" }))
  );
  const other = standIn("personal");
  other.sl.aliases.push({ contacts: [], created: T + 50, id: 2, mail: [] });
  const result = success(
    await other.run(call(pollOnce, { cursor, which: "alias" }))
  );
  assert.deepEqual(result.changes, []);
  assert.equal(result.restarted, "account_changed");
  assert.match(result.cursor, /"account":"personal"/u);
});

test("a cursor this version cannot read starts again from now, and says so; a first look says nothing", async () => {
  const { run, sl } = standIn();
  sl.aliases.push({ contacts: [], created: T, id: 1, mail: [] });
  const first = success(await run(call(pollOnce, { which: "alias" })));
  assert.equal(first.restarted, undefined);
  const result = success(
    await run(call(pollOnce, { cursor: "not a cursor", which: "alias" }))
  );
  assert.deepEqual(result.changes, []);
  assert.equal(result.restarted, "token_dropped");
});

test("a refusal fails the poll, so the loop backs off, and the next poll still finds what changed", async () => {
  const { poller, run, sl } = standIn();
  const poll = poller("notification");
  await poll();
  sl.notifications.push({ id: 7, read: false });
  sl.refuse(true);
  const refusal = await run(call(pollOnce, { which: "notification" }));
  assert.ok(refusal._tag === "Failure");
  assert.equal(refusal.failure._tag, "PollFailed");
  sl.refuse(false);
  const found = await poll();
  assert.deepEqual(
    found.map(({ notification_id }) => notification_id),
    [7]
  );
});

test("a notification read before the poll, behind 20 older unread, is still reported", async () => {
  const { poller, sl } = standIn();
  for (let id = 1; id <= 25; id += 1) {
    sl.notifications.push({ id, read: false });
  }
  sl.notifications.push({ id: 26, read: true });
  const poll = poller("notification");
  await poll();
  sl.notifications.push({ id: 30, read: true });
  const found = await poll();
  assert.deepEqual(
    found.map(({ notification_id }) => notification_id),
    [30]
  );
});

test("two copies sharing a cursor, the later write the older, lose nothing and repeat a change only with its event_id", async () => {
  const { run, sl } = standIn();
  sl.aliases.push({ contacts: [], created: T, id: 1, mail: [] });
  const poll = async (which: "activity" | "notification", cursor: string) =>
    success(await run(call(pollOnce, { cursor, which })));
  const twoCopies = async (which: "activity" | "notification") => {
    const start = success(await run(call(pollOnce, { which }))).cursor;
    const add = (ts: number) =>
      which === "activity"
        ? sl.aliases[0]?.mail.push({ action: "forward", ts })
        : sl.notifications.push({
            id: sl.notifications.length + 100,
            read: false,
          });
    // Copy A polls first; copy B, from the same cursor, sees more, and two in one second.
    add(T + 60);
    const a = await poll(which, start);
    add(T + 61);
    add(T + 61);
    const b = await poll(which, start);
    // A's older cursor lands last in state: the next poll starts from it.
    const after = await poll(which, a.cursor);
    const sent = [...a.changes, ...b.changes, ...after.changes].map(
      ({ event_id }) => String(event_id)
    );
    assert.deepEqual(
      new Set(sent),
      new Set(b.changes.map(({ event_id }) => String(event_id))),
      `${which}: every change B saw, under the same ids, and nothing else`
    );
    assert.equal(new Set(sent).size, 3, `${which}: three changes, none lost`);
    const { owner: _, ...last } = await poll(which, b.cursor);
    assert.deepEqual(last, {
      changes: [],
      cursor: b.cursor,
    });
  };
  await twoCopies("activity");
  await twoCopies("notification");
});
