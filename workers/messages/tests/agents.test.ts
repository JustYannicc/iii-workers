// Which networks agents may read: a network switched off gives an agent, and everyone an agent
// can come through, nothing of its chats, messages, people or files, whichever function is asked;
// the console still reads it, and an open network beside it is read as before. The hub is the one
// index.ts builds, with the message history off here (agents-history.test.ts has it on).
import assert from "node:assert/strict";

import { Effect, Schema } from "effect";
import { call } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { test } from "vitest";

import { switchOf } from "../src/agents.ts";
import * as c from "../src/contracts.ts";
import { settings } from "../src/settings.ts";
import {
  AGENT,
  CLOSED,
  CLOSED_WORDS,
  CONSOLE,
  opened,
  OUTSIDERS,
  pages,
  saysNothingClosed,
  twoNetworks,
} from "./support/two-networks.ts";
import type { Caller } from "./support/two-networks.ts";

const everyone = Object.entries(OUTSIDERS);
const EVERYTHING = {
  otherNetworks: true,
  signal: true,
  telegram: true,
  whatsapp: true,
  x: true,
};

type Failed = typeof c.Failure.Type;

/** Every read that names a chat, an account or a message, on the network of `room`. */
const namedReads = (
  { as }: Pick<ReturnType<typeof twoNetworks>, "as">,
  who: Caller,
  room: "closedroom" | "open"
) => {
  const account = room === "open" ? "mix:wa" : "mix:tg";
  const chat = `mix:${room}-1`;
  return {
    "chats::get": as(who, (sent) => call(c.chatsGet, { chat }, sent)),
    "chats::list of one account": as(who, (sent) =>
      call(c.chatsList, { account }, sent)
    ),
    get: as(who, (sent) =>
      call(c.get, { chat, message: `${room}-1-m1` }, sent)
    ),
    list: as(who, (sent) => call(c.list, { chat }, sent)),
    "people::search": as(who, (sent) =>
      call(c.peopleSearch, { account, query: "a" }, sent)
    ),
    "search of one account": as(who, (sent) =>
      call(c.search, { account, query: "parcel" }, sent)
    ),
    "search of one chat": as(who, (sent) =>
      call(c.search, { chat, query: "parcel" }, sent)
    ),
  } as const;
};

test.each(everyone)(
  "%s is refused every read that names a closed chat or account, in words that name the network and the setting",
  async (_who, who) => {
    const world = twoNetworks();
    await world.run(
      Effect.gen(function* refusing() {
        const reads: Readonly<
          Record<string, Effect.Effect<unknown, Failed, IIIWorker>>
        > = namedReads(world, who, "closedroom");
        for (const [name, read] of Object.entries(reads)) {
          const refused = yield* Effect.flip(read);
          assert.ok(refused._tag === "Refused", `${name}: ${refused._tag}`);
          assert.equal(refused.status, 403, name);
          assert.match(
            refused.message,
            /agents are not allowed to read telegram.*Messages settings \(agentsMayRead\)/u,
            name
          );
          saysNothingClosed(JSON.stringify(refused), world.events);
        }
      })
    );
    // None of its messages, people or lists was even asked for.
    const read = world.asked.filter(
      ({ id }) => !/::(?:accounts::list|chats::get)$/u.test(id)
    );
    assert.deepEqual(read, []);
  }
);

test.each(everyone)(
  "%s reads the open network beside it as before",
  async (_who, who) => {
    const world = twoNetworks();
    const everyNetwork = twoNetworks({ mayRead: EVERYTHING });
    const readAll = async (from: typeof world) =>
      await from.run(Effect.all(namedReads(from, who, "open")));
    const answers = await readAll(world);
    const { "search of one account": found, ...others } = answers;
    const { "search of one account": before, ...othersBefore } =
      await readAll(everyNetwork);
    // Exactly what it is given when no network is closed at all.
    assert.deepEqual(others, othersBefore);
    // The backend cut this page before it kept the account's messages. The hub now fills it, so
    // that a short page does not say how much was found on the closed account.
    assert.deepEqual(
      found.messages.slice(0, before.messages.length),
      before.messages
    );
    assert.equal(found.messages.length, 12);
    assert.match(opened(JSON.stringify(answers)), /parcel open-1-m1/u);
    saysNothingClosed(JSON.stringify(answers), world.events);
  }
);

test("a console page reads the closed network, and is told of nothing left out", async () => {
  const world = twoNetworks();
  await world.run(
    Effect.gen(function* reading() {
      const named = yield* Effect.all(namedReads(world, CONSOLE, "closedroom"));
      assert.match(named["chats::get"].chat.title, /Zebra club/u);
      assert.match(opened(JSON.stringify(named.list)), /okapi/u);
      assert.match(opened(JSON.stringify(named["people::search"])), /Quagga/u);
      const chats = yield* world.as(CONSOLE, (sent) =>
        call(c.chatsList, {}, sent)
      );
      assert.match(opened(JSON.stringify(chats)), /Zebra club/u);
      assert.equal(chats.networks_left_out, undefined);
      const found = yield* world.as(CONSOLE, (sent) =>
        call(c.search, { query: "parcel" }, sent)
      );
      assert.match(opened(JSON.stringify(found)), /okapi/u);
      assert.equal(found.networks_left_out, undefined);
      const own = yield* world.as(CONSOLE, (sent) =>
        call(c.chatsOwn, {}, sent)
      );
      assert.equal(own.chats.length, 2);
    })
  );
  // What it read is on no wide event either.
  saysNothingClosed("", world.events, CLOSED_WORDS);
});

test.each(everyone)(
  "%s gets every listing without the closed network, which is named as left out",
  async (_who, who) => {
    const world = twoNetworks();
    const answers = await world.run(
      Effect.all({
        candidates: world.as(who, (sent) =>
          call(c.chatsOwnCandidates, {}, sent)
        ),
        chats: world.as(who, (sent) => call(c.chatsList, {}, sent)),
        own: world.as(who, (sent) => call(c.chatsOwn, {}, sent)),
        search: world.as(who, (sent) =>
          call(c.search, { query: "parcel" }, sent)
        ),
      })
    );
    for (const [name, answer] of Object.entries(answers)) {
      assert.deepEqual(answer.networks_left_out, ["telegram"], name);
    }
    saysNothingClosed(JSON.stringify(answers), world.events);
    // The open ones are all there, those of the other backend too.
    assert.equal(answers.chats.chats.length, 7);
    assert.equal(answers.search.messages.length, 14);
    assert.deepEqual(
      answers.own.chats.map(({ chat }) => chat),
      ["mix:open-own"]
    );
    assert.deepEqual(
      answers.candidates.chats.map(({ chat }) => chat),
      ["mix:open-own"]
    );
  }
);

test.each([1, 2, 3, 25])(
  "paged %i at a time, listings and searches answer as if the closed network had no chats: same pages, same cursors, nothing repeated or lost",
  async (limit) => {
    const read = async (closedChats: boolean) => {
      const world = twoNetworks({ closedChats });
      return await world.run(
        Effect.all({
          chats: pages((cursor) =>
            world.as(AGENT, (sent) =>
              call(c.chatsList, { ...cursor, limit }, sent)
            )
          ),
          found: pages((cursor) =>
            world.as(AGENT, (sent) =>
              call(c.search, { ...cursor, limit, query: "parcel" }, sent)
            )
          ),
        })
      );
    };
    // One after the other: a process declares a worker's settings once at a time.
    const beside = await read(true);
    const alone = await read(false);
    assert.deepEqual(beside.chats, alone.chats);
    const ids = beside.chats.flatMap(({ chats }) => chats.map(({ id }) => id));
    assert.equal(ids.length, 7);
    assert.equal(new Set(ids).size, 7);
    const found = beside.found.flatMap(({ messages }) =>
      messages.map(({ id }) => id)
    );
    assert.equal(found.length, 14);
    assert.equal(new Set(found).size, 14);
    // A backend's search cuts its page before it keeps the account's: its own cursor counts what
    // it looked through, so only the messages and where pages end are the hub's to hold equal.
    assert.deepEqual(
      beside.found.map(({ messages }) => messages),
      alone.found.map(({ messages }) => messages)
    );
    assert.doesNotMatch(opened(JSON.stringify(beside)), CLOSED);
  }
);

test("the switch holds from the next call on, both ways, and a cursor over everything a backend has does not outlive it", async () => {
  const world = twoNetworks({ mayRead: EVERYTHING });
  const list = (input: typeof c.chatsList.input.Type) =>
    world.as(AGENT, (sent) => call(c.chatsList, input, sent));
  const read = world.as(AGENT, (sent) =>
    call(c.list, { chat: "mix:closedroom-1" }, sent)
  );
  await world.run(
    Effect.gen(function* switching() {
      const before = yield* list({ limit: 2 });
      assert.match(opened(JSON.stringify(before)), /Zebra/u);
      assert.equal(before.networks_left_out, undefined);
      yield* read;

      yield* world.store({ ...EVERYTHING, telegram: false });
      world.events.length = 0;
      const refused = yield* Effect.flip(read);
      assert.ok(refused._tag === "Refused");
      const stale = yield* Effect.flip(
        list({ cursor: before.older ?? "", limit: 2 })
      );
      assert.ok(stale._tag === "BadId");
      assert.match(stale.reason, /start again without it/u);
      const after = yield* list({ limit: 2 });
      assert.deepEqual(after.networks_left_out, ["telegram"]);
      saysNothingClosed(
        JSON.stringify({ after, refused, stale }),
        world.events
      );

      // A page begun while it was closed goes on once it is open: it pages the open account.
      yield* world.store(EVERYTHING);
      const next = yield* list({ cursor: after.older ?? "", limit: 2 });
      assert.ok(next.chats.every(({ network }) => network === "WhatsApp"));
      yield* read;

      yield* world.store({ ...EVERYTHING, whatsapp: false });
      const closed = yield* list({});
      assert.deepEqual(closed.networks_left_out, ["WhatsApp"]);
      assert.ok(closed.chats.every(({ network }) => network !== "WhatsApp"));
    })
  );
});

test("until the stored settings were read, agents may read no network: the defaults are no answer", async () => {
  const world = twoNetworks();
  world.now.stored = undefined;
  await world.run(
    Effect.gen(function* starting() {
      const read = (who: Caller) =>
        world.as(who, (sent) => call(c.list, { chat: "mix:open-1" }, sent));
      const refused = yield* Effect.flip(read(AGENT));
      assert.ok(refused._tag === "Refused");
      assert.match(refused.reason, /has not read its settings yet/u);
      const listed = yield* world.as(AGENT, (sent) =>
        call(c.chatsList, {}, sent)
      );
      assert.deepEqual(listed.chats, []);
      assert.deepEqual(listed.networks_left_out, [
        "Signal",
        "WhatsApp",
        "telegram",
      ]);
      assert.equal((yield* read(CONSOLE)).messages.length, 2);
      yield* world.store({ whatsapp: true });
      assert.equal((yield* read(AGENT)).messages.length, 2);
    })
  );
});

test("a network the hub cannot tell is closed, and it says that it could not check, never in the backend's words", async () => {
  const world = twoNetworks();
  await world.run(
    Effect.gen(function* failing() {
      world.now.failing.add("messages-mix::chats::get");
      for (const chat of ["mix:closedroom-1", "mix:open-1"]) {
        const refused = yield* Effect.flip(
          world.as(AGENT, (sent) => call(c.list, { chat }, sent))
        );
        assert.ok(refused._tag === "Refused");
        assert.match(refused.reason, /could not check which network/u);
        saysNothingClosed(JSON.stringify(refused), []);
      }
      world.now.failing.add("messages-mix::accounts::list");
      const { chats, found, people } = yield* Effect.all({
        chats: world.as(AGENT, (sent) => call(c.chatsList, {}, sent)),
        found: world.as(AGENT, (sent) =>
          call(c.search, { query: "parcel" }, sent)
        ),
        people: Effect.flip(
          world.as(AGENT, (sent) =>
            call(c.peopleSearch, { account: "mix:tg", query: "a" }, sent)
          )
        ),
      });
      for (const { unanswered } of [chats, found]) {
        assert.deepEqual(
          unanswered.map(({ backend }) => backend),
          ["mix"]
        );
        assert.match(unanswered[0]?.reason ?? "", /could not check/u);
      }
      assert.ok(chats.chats.every(({ network }) => network === "Signal"));
      saysNothingClosed(JSON.stringify({ chats, found, people }), []);
      // The hub's own events; the stand-in backend says its words on its own.
      saysNothingClosed(
        "",
        world.events.filter(
          ({ action }) => !String(action).startsWith("messages-")
        )
      );
    })
  );
});

test("an account its backend does not list just now, as when its bridge is down, stays what it was", async () => {
  const world = twoNetworks();
  const both = Effect.all({
    chats: world.as(AGENT, (sent) => call(c.chatsList, {}, sent)),
    found: world.as(AGENT, (sent) => call(c.search, { query: "parcel" }, sent)),
  });
  await world.run(
    Effect.gen(function* unlisted() {
      // Never listed since the hub started: what is left looks open, and its chats tell.
      world.now.unlisted.add("tg");
      const cold = yield* both;
      assert.equal(cold.chats.chats.length, 7);
      assert.deepEqual(cold.chats.networks_left_out, ["telegram"]);
      saysNothingClosed(JSON.stringify(cold), world.events);

      world.now.unlisted.clear();
      const listed = yield* both;
      for (const account of ["tg", "wa"]) {
        world.now.unlisted.clear();
        world.now.unlisted.add(account);
        // The closed one is still left out before anything is read, and the open one still read.
        assert.deepEqual(yield* both, listed, account);
      }
      assert.equal(listed.found.messages.length, 14);
    })
  );
});

test("a search that finds nothing open looks on past the closed matches, and does not say there is more", async () => {
  const world = twoNetworks();
  await world.run(
    Effect.gen(function* looking() {
      const found = yield* world.as(AGENT, (sent) =>
        call(c.search, { account: "mix:wa", query: "okapi" }, sent)
      );
      assert.deepEqual(found, {
        has_more: false,
        messages: [],
        unanswered: [],
      });
    })
  );
});

test("a file is told by the message it came in, and stays closed in storage", async () => {
  const world = twoNetworks();
  const fetch = (who: Caller, room: string) =>
    world.as(who, (sent) =>
      call(c.attachmentsGet, { attachment: `mix:${room}-1/file` }, sent)
    );
  const stored = (key: string, bucket = "messages") =>
    world.as(AGENT, (sent) => call(c.filesGet, { bucket, key }, sent));
  await world.run(
    Effect.gen(function* fetching() {
      // Never read since the hub started: nothing says which chat it is in.
      for (const room of ["closedroom", "open"]) {
        const refused = yield* Effect.flip(fetch(AGENT, room));
        assert.ok(refused._tag === "Refused");
        assert.match(refused.reason, /messages::get, then ask again/u);
      }
      yield* world.as(AGENT, (sent) =>
        call(c.list, { chat: "mix:open-1" }, sent)
      );
      const photo = yield* fetch(AGENT, "open");
      assert.match(photo.file.key, /^attachments\/whatsapp\/[0-9a-f]{64}$/u);
      assert.equal((yield* stored(photo.file.key)).mime_type, "image/png");

      // The console reads the closed message and puts its file into storage.
      yield* world.as(CONSOLE, (sent) =>
        call(c.chatsGet, { chat: "mix:closedroom-1" }, sent)
      );
      const secret = yield* fetch(CONSOLE, "closedroom");
      assert.match(secret.file.key, /^attachments\/telegram\//u);
      const refusals = [
        yield* Effect.flip(fetch(AGENT, "closedroom")),
        yield* Effect.flip(stored(secret.file.key)),
      ];
      for (const refused of refusals) {
        assert.ok(refused._tag === "Refused");
        assert.match(refused.reason, /not allowed to read telegram/iu);
      }
      saysNothingClosed(JSON.stringify(refusals), world.events);

      // A received file whose folder names no network, or a key written to hide it.
      const bare = secret.file.key.replace("telegram/", "");
      for (const key of [bare, `x/../${secret.file.key}`, `/${bare}`]) {
        world.objects.set(`messages/${key}`, "image/png");
        const refused = yield* Effect.flip(stored(key));
        assert.ok(refused._tag === "Refused", key);
        assert.match(refused.reason, /could not check/u);
      }
      // What another worker stored is no chat's.
      world.objects.set("messages/plan.pdf", "application/pdf");
      world.objects.set("photos/attachments/a", "image/png");
      yield* stored("plan.pdf");
      yield* stored("attachments/a", "photos");
    })
  );
});

test("a write that needs no approval does not say what a closed chat is called or who is in it", async () => {
  const world = twoNetworks();
  const arrange = (
    who: Caller,
    room: string,
    shown: { readonly recipients?: string; readonly to: string }
  ) =>
    world.as(who, (sent) =>
      call(
        c.chatsArrange,
        {
          archived: true,
          chat: `mix:${room}-1`,
          from: room === "open" ? "mix:wa" : "mix:tg",
          network: room === "open" ? "WhatsApp" : "telegram",
          ...shown,
        },
        sent
      )
    );
  await world.run(
    Effect.gen(function* guessing() {
      const title = yield* Effect.flip(
        arrange(AGENT, "closedroom", { to: "a guess" })
      );
      assert.ok(title._tag === "NotWhatWasShown");
      assert.equal(title.field, "to");
      assert.match(title.actual, /not allowed to read telegram/u);
      saysNothingClosed(JSON.stringify(title), world.events, CLOSED_WORDS);
      const people = yield* Effect.flip(
        arrange(OUTSIDERS["another worker"], "closedroom", {
          recipients: "a guess",
          to: "zebra club 1",
        })
      );
      assert.ok(people._tag === "NotWhatWasShown");
      assert.equal(people.field, "recipients");
      saysNothingClosed(JSON.stringify(people), world.events, CLOSED_WORDS);
      // An open chat still says what it is called, so the call can be put right.
      const open = yield* Effect.flip(
        arrange(AGENT, "open", { to: "a guess" })
      );
      assert.ok(open._tag === "NotWhatWasShown");
      assert.equal(open.actual, "Ada 1");
      // And the console is told for the closed one.
      const told = yield* Effect.flip(
        arrange(CONSOLE, "closedroom", { to: "a guess" })
      );
      assert.ok(told._tag === "NotWhatWasShown");
      assert.equal(told.actual, "Zebra club 1");
    })
  );
});

test("WhatsApp, X and Signal are open and everything else closed unless someone says otherwise", () => {
  const decode = Schema.decodeUnknownSync(settings.schema);
  const defaults = {
    otherNetworks: false,
    signal: true,
    telegram: false,
    whatsapp: true,
    x: true,
  };
  assert.deepEqual(decode({}).agentsMayRead, defaults);
  // One switch stored leaves the others at their defaults.
  assert.deepEqual(decode({ agentsMayRead: { signal: false } }).agentsMayRead, {
    ...defaults,
    signal: false,
  });
});

test.each([
  ["WhatsApp", "whatsapp"],
  ["telegram", "telegram"],
  [" Telegram ", "telegram"],
  ["X", "x"],
  ["twitter", "x"],
  ["Signal", "signal"],
  ["WhatsApp Business", "otherNetworks"],
  ["Instagram", "otherNetworks"],
  ["", "otherNetworks"],
] as const)("the network %j is decided by the switch %s", (network, which) => {
  assert.equal(switchOf(network), which);
});
