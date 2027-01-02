// Which networks agents may read: a network switched off gives an agent, and everyone an agent
// can come through, nothing of its chats, messages, people or files, whichever function is asked;
// the console still reads it, and an open network beside it is read as before. The hub is the one
// index.ts builds, with the message history off here (agents-history.test.ts has it on).
import assert from "node:assert/strict";

import { Effect, Schema } from "effect";
import { call } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { onTestFinished, test, vi } from "vitest";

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
  PICTURE,
  saysNothingClosed,
  SENT_AT,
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

test("a network that did not answer its backend is named, and one closed to the caller only as left out", async () => {
  const world = twoNetworks();
  const listings = (who: Caller) =>
    Effect.all({
      accounts: world.as(who, (sent) => call(c.accountsList, {}, sent)),
      chats: world.as(who, (sent) => call(c.chatsList, {}, sent)),
    });
  await world.run(
    Effect.gen(function* silent() {
      world.now.silent.add("wa");
      for (const who of [AGENT, CONSOLE]) {
        const { accounts, chats } = yield* listings(who);
        for (const { unanswered } of [accounts, chats]) {
          assert.deepEqual(
            unanswered.map(({ backend, network }) => [backend, network]),
            [["mix", "WhatsApp"]]
          );
          assert.match(
            unanswered[0]?.reason ?? "",
            /^WhatsApp did not answer just now/u
          );
        }
        // What the others have stands.
        assert.ok(chats.chats.some(({ network }) => network === "Signal"));
        assert.ok(chats.chats.every(({ network }) => network !== "WhatsApp"));
      }
      world.now.silent.clear();
      world.now.silent.add("tg");
      const closed = yield* world.as(AGENT, (sent) =>
        call(c.chatsList, {}, sent)
      );
      assert.deepEqual(closed.unanswered, []);
      assert.deepEqual(closed.networks_left_out, ["telegram"]);
      saysNothingClosed(JSON.stringify(closed), []);
    })
  );
});

test("an account that is not connected is named beside its old chats, and a closed one only as left out", async () => {
  const world = twoNetworks();
  await world.run(
    Effect.gen(function* signedOut() {
      world.now.unconnected.add("wa");
      for (const who of [AGENT, CONSOLE]) {
        for (const input of [{}, { account: "mix:wa" }]) {
          const chats = yield* world.as(who, (sent) =>
            call(c.chatsList, input, sent)
          );
          assert.ok(chats.chats.some(({ network }) => network === "WhatsApp"));
          assert.deepEqual(
            chats.unanswered.map(({ backend, network }) => [backend, network]),
            [["mix", "WhatsApp"]]
          );
          assert.match(
            chats.unanswered[0]?.reason ?? "",
            /^an account on WhatsApp is not connected just now/u
          );
        }
        for (const named of [{}, { account: "mix:wa" }]) {
          const found = yield* world.as(who, (sent) =>
            call(c.search, { ...named, query: "parcel" }, sent)
          );
          assert.deepEqual(
            found.unanswered.map(({ network }) => network),
            ["WhatsApp"]
          );
        }
      }
      world.now.unconnected.clear();
      world.now.unconnected.add("tg");
      const closed = yield* world.as(AGENT, (sent) =>
        call(c.chatsList, {}, sent)
      );
      assert.deepEqual(closed.unanswered, []);
      assert.deepEqual(closed.networks_left_out, ["telegram"]);
    })
  );
});

test("a search that names an open chat and an account on a closed network is refused, and asks nobody", async () => {
  const world = twoNetworks();
  await world.run(
    Effect.gen(function* both() {
      yield* world.as(CONSOLE, (sent) => call(c.accountsList, {}, sent));
      yield* world.as(CONSOLE, (sent) => call(c.chatsList, {}, sent));
      world.asked.length = 0;
      const refused = yield* Effect.flip(
        world.as(AGENT, (sent) =>
          call(
            c.search,
            { account: "mix:tg", chat: "mix:open-1", query: "parcel" },
            sent
          )
        )
      );
      const alone = yield* Effect.flip(
        world.as(AGENT, (sent) =>
          call(c.search, { account: "mix:tg", query: "parcel" }, sent)
        )
      );
      assert.equal(refused._tag, "Refused");
      assert.equal(refused.message, alone.message);
      assert.deepEqual(world.asked, []);
    })
  );
});

test("a closed network that does not answer, never listed since the hub started, is not read past either", async () => {
  const world = twoNetworks();
  await world.run(
    Effect.gen(function* cold() {
      world.now.silent.add("tg");
      const chats = yield* world.as(AGENT, (sent) =>
        call(c.chatsList, { limit: 6 }, sent)
      );
      const found = yield* world.as(AGENT, (sent) =>
        call(c.search, { limit: 20, query: "parcel" }, sent)
      );
      assert.equal(found.has_more, false);
      for (const { networks_left_out } of [chats, found]) {
        assert.deepEqual(networks_left_out, ["telegram"]);
      }
      // Its backend is asked for the open account alone, never for everything it has.
      const reads = world.asked.filter(({ id }) =>
        ["messages-mix::chats::list", "messages-mix::search"].includes(id)
      );
      assert.ok(reads.length >= 2);
      for (const { input } of reads) {
        assert.match(JSON.stringify(input), /"account":"wa"/u);
      }
      saysNothingClosed(JSON.stringify({ chats, found }), []);
    })
  );
});

test("a search that names one account or chat fails when its backend cannot answer, and one that names none says so", async () => {
  const world = twoNetworks();
  await world.run(
    Effect.gen(function* failing() {
      world.now.failing.add("messages-mix::search");
      for (const named of [{ account: "mix:wa" }, { chat: "mix:open-1" }]) {
        const failed = yield* Effect.flip(
          world.as(CONSOLE, (sent) =>
            call(c.search, { ...named, query: "parcel" }, sent)
          )
        );
        assert.equal(failed._tag, "Refused");
      }
      const every = yield* world.as(CONSOLE, (sent) =>
        call(c.search, { query: "parcel" }, sent)
      );
      assert.deepEqual(
        every.unanswered.map(({ backend }) => backend),
        ["mix"]
      );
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

test.each([12, 20])(
  "a search of %d that finds a message by its edit and again by its own words gives it once, as edited",
  async (limit) => {
    const world = twoNetworks();
    world.now.edited = "open-0-m0";
    await world.run(
      Effect.gen(function* finding() {
        const { has_more, messages } = yield* world.as(AGENT, (sent) =>
          call(c.search, { account: "mix:wa", limit, query: "parcel" }, sent)
        );
        const ids = messages.map(({ id }) => id);
        assert.equal(new Set(ids).size, 12);
        assert.equal(ids.length, 12);
        assert.equal(
          messages.find(({ id }) => id === "open-0-m0")?.text,
          "parcel, as edited"
        );
        assert.equal(has_more, false);
      })
    );
  }
);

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

/** What a write to the first chat of `room` shows the person. */
const shownIn = (room: "closedroom" | "open") =>
  room === "open"
    ? {
        chat: "mix:open-1",
        from: "mix:wa",
        network: "WhatsApp",
        recipients: "Ada (+15550100)",
        to: "Ada 1",
      }
    : {
        chat: "mix:closedroom-1",
        from: "mix:tg",
        network: "telegram",
        recipients: "Quagga (+15550177)",
        to: "Zebra club 1",
      };

test.each(everyone)(
  "%s cannot arrange a closed chat or mark it unread, right about it or not, so nothing can be guessed",
  async (_who, who) => {
    const world = twoNetworks();
    await world.run(
      Effect.gen(function* guessing() {
        const right = shownIn("closedroom");
        const reasons = new Set<string>();
        for (const shown of [
          right,
          { ...right, to: "a guess" },
          { ...right, recipients: "a guess" },
        ]) {
          for (const write of [
            world.as(who, (sent) =>
              call(c.chatsArrange, { ...shown, archived: true }, sent)
            ),
            world.as(who, (sent) => call(c.markUnread, shown, sent)),
          ]) {
            const refused = yield* Effect.flip(write);
            assert.ok(refused._tag === "Refused", refused._tag);
            assert.equal(refused.status, 403);
            reasons.add(refused.reason);
            saysNothingClosed(JSON.stringify(refused), world.events);
          }
        }
        assert.equal(reasons.size, 1);
        // The open one beside it goes on, and still says what it is called.
        yield* world.as(who, (sent) =>
          call(c.chatsArrange, { ...shownIn("open"), archived: true }, sent)
        );
        const open = yield* Effect.flip(
          world.as(who, (sent) =>
            call(c.markUnread, { ...shownIn("open"), to: "a guess" }, sent)
          )
        );
        assert.ok(open._tag === "NotWhatWasShown");
        assert.equal(open.actual, "Ada 1");
        // And the console arranges the closed one, and is told what it is called.
        yield* world.as(CONSOLE, (sent) => call(c.markUnread, right, sent));
        const told = yield* Effect.flip(
          world.as(CONSOLE, (sent) =>
            call(c.markUnread, { ...right, to: "a guess" }, sent)
          )
        );
        assert.ok(told._tag === "NotWhatWasShown");
        assert.equal(told.actual, "Zebra club 1");
      })
    );
  }
);

test("a write the person approved does not say what a closed chat is called", async () => {
  const world = twoNetworks();
  const wrong = { ...shownIn("closedroom"), text: "hi", to: "a guess" };
  world.gate.allow(c.send, wrong, "s_1");
  await world.run(
    Effect.gen(function* sending() {
      const failed = yield* Effect.flip(
        world.as(AGENT, (sent) => call(c.send, wrong, sent))
      );
      assert.ok(failed._tag === "NotWhatWasShown", failed._tag);
      assert.equal(failed.field, "to");
      assert.match(failed.actual, /not allowed to read telegram/u);
      saysNothingClosed(JSON.stringify(failed), world.events, CLOSED_WORDS);
    })
  );
});

test("an edit the person approved does not say why a message of a closed chat is not edited", async () => {
  onTestFinished(() => {
    vi.useRealTimers();
  });
  vi.setSystemTime(Date.parse(SENT_AT) + 60_000);
  const world = twoNetworks();
  const editing = (room: "closedroom" | "open") => {
    const input = {
      ...shownIn(room),
      message: PICTURE,
      sent_at: SENT_AT,
      text: "hi",
    };
    world.gate.allow(c.edit, input, "s_1");
    return Effect.flip(world.as(AGENT, (sent) => call(c.edit, input, sent)));
  };
  await world.run(
    Effect.gen(function* refusing() {
      const closed = yield* editing("closedroom");
      assert.ok(closed._tag === "NotSupported", closed._tag);
      assert.match(closed.reason, /not allowed to read telegram/u);
      assert.doesNotMatch(
        JSON.stringify([closed, world.events]),
        /plain text/u
      );
      // On a network agents may read, the reason is what the backend says.
      const open = yield* editing("open");
      assert.match(open.message, /only plain text is edited here/u);
    })
  );
});

/** Forwards a message of the first chat of `from` into the open one. */
const forwarding = (from: "closedroom" | "open") => ({
  ...shownIn("open"),
  from_chat: `mix:${from}-1`,
  message: `${from}-1-m1`,
});

test("no write carries a file or a message out of a closed chat, though the person approved it", async () => {
  const world = twoNetworks();
  const reached = (suffix: string) =>
    world.asked.filter(({ id }) => id.endsWith(suffix)).length;
  await world.run(
    Effect.gen(function* carrying() {
      // Read in the console, a closed chat's photo lies in the bucket writes send from.
      yield* world.as(CONSOLE, (sent) =>
        call(c.chatsGet, { chat: "mix:closedroom-1" }, sent)
      );
      const secret = yield* world.as(CONSOLE, (sent) =>
        call(c.attachmentsGet, { attachment: "mix:closedroom-1/file" }, sent)
      );
      const attach = (etag: string, key = secret.file.key) => ({
        ...shownIn("open"),
        attachment: {
          file: { bucket: "messages", etag, key },
          file_name: "holiday.png",
          mime_type: "image/png",
          size_bytes: 4,
        },
      });
      // Neither with the file as it is, nor with a guess that would be put right.
      for (const input of [attach("e1"), attach("a guess")]) {
        world.gate.allow(c.send, input, "s_1");
        const refused = yield* Effect.flip(
          world.as(AGENT, (sent) => call(c.send, input, sent))
        );
        assert.ok(refused._tag === "Refused", refused._tag);
        assert.match(refused.reason, /not allowed to read telegram/iu);
        saysNothingClosed(JSON.stringify(refused), world.events);
      }
      assert.equal(reached("::send"), 0);
      // A file nobody received in a chat is sent as before.
      world.objects.set("messages/plan.png", "image/png");
      const plan = attach("e1", "plan.png");
      world.gate.allow(c.send, plan, "s_1");
      yield* world.as(AGENT, (sent) => call(c.send, plan, sent));
      assert.equal(reached("::send"), 1);

      const out = forwarding("closedroom");
      world.gate.allow(c.forward, out, "s_1");
      const kept = yield* Effect.flip(
        world.as(AGENT, (sent) => call(c.forward, out, sent))
      );
      assert.ok(kept._tag === "Refused", kept._tag);
      assert.equal(reached("::forward"), 0);
      const within = forwarding("open");
      world.gate.allow(c.forward, within, "s_1");
      yield* world.as(AGENT, (sent) => call(c.forward, within, sent));
      assert.equal(reached("::forward"), 1);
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
