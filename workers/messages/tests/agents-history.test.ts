// Which networks agents may read while the message history is on: list, get and search answer from
// the store, which goes on keeping a closed network's messages, and what is left out is left out
// in the query. The rest of the switch is in agents.test.ts.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import * as c from "../src/contracts.ts";
import {
  AGENT,
  CLOSED,
  CONSOLE,
  opened,
  OUTSIDERS,
  pages,
  saysNothingClosed,
  twoNetworks,
} from "./support/two-networks.ts";
import type { Caller } from "./support/two-networks.ts";

const reads = ({ as }: ReturnType<typeof twoNetworks>, who: Caller) => ({
  get: (room: string) =>
    as(who, (sent) =>
      call(c.get, { chat: `mix:${room}-1`, message: `${room}-1-m1` }, sent)
    ),
  list: (room: string) =>
    as(who, (sent) => call(c.list, { chat: `mix:${room}-1` }, sent)),
  search: (input: typeof c.search.input.Type) =>
    as(who, (sent) => call(c.search, { query: "parcel", ...input }, sent)),
});

test("from the store, everyone an agent can come through is refused the closed chat and searches only the open ones; the console has both", async () => {
  const world = twoNetworks({ history: true });
  await world.run(
    Effect.gen(function* everyone() {
      for (const [name, who] of Object.entries(OUTSIDERS)) {
        world.events.length = 0;
        const { get, list, search } = reads(world, who);
        for (const refused of [
          yield* Effect.flip(get("closedroom")),
          yield* Effect.flip(list("closedroom")),
          yield* Effect.flip(search({ chat: "mix:closedroom-1" })),
          yield* Effect.flip(search({ account: "mix:tg" })),
        ]) {
          assert.ok(refused._tag === "Refused", name);
          assert.match(refused.reason, /not allowed to read telegram/u);
          saysNothingClosed(JSON.stringify(refused), world.events);
        }
        const answers = {
          get: yield* get("open"),
          list: yield* list("open"),
          search: yield* search({}),
        };
        assert.match(answers.get.message.text ?? "", /parcel open-1-m1/u);
        assert.equal(answers.list.messages.length, 2, name);
        assert.equal(answers.search.messages.length, 14, name);
        assert.deepEqual(answers.search.networks_left_out, ["telegram"]);
        assert.deepEqual(answers.search.unanswered, []);
        saysNothingClosed(JSON.stringify(answers), world.events);
      }
      // The store kept the closed network's messages all the same: nothing asks a backend here.
      world.asked.length = 0;
      const { get, search } = reads(world, CONSOLE);
      assert.match((yield* get("closedroom")).message.text ?? "", /okapi/u);
      const everything = yield* search({ limit: 100 });
      assert.equal(everything.messages.length, 26);
      assert.equal(everything.networks_left_out, undefined);
      assert.deepEqual(world.asked, []);
    })
  );
});

test("an open chat is told by the store, so it is read while its backend answers nothing", async () => {
  const world = twoNetworks({ history: true });
  await world.run(
    Effect.gen(function* away() {
      for (const operation of ["accounts::list", "chats::get", "get", "list"]) {
        world.now.failing.add(`messages-mix::${operation}`);
      }
      const { get, list, search } = reads(world, AGENT);
      assert.equal((yield* list("open")).messages.length, 2);
      assert.equal((yield* get("open")).message.id, "open-1-m1");
      assert.equal((yield* search({ account: "mix:wa" })).messages.length, 12);
      const refused = yield* Effect.flip(list("closedroom"));
      assert.ok(refused._tag === "Refused");
      saysNothingClosed(JSON.stringify(refused), world.events);
    })
  );
});

// One world after the other: a process declares a worker's settings once at a time.
const everyPage = async (closedChats: boolean) => {
  const world = twoNetworks({ closedChats, history: true });
  return await world.run(
    Effect.gen(function* paging() {
      const { list, search } = reads(world, AGENT);
      const listed = yield* list("open");
      const found = yield* Effect.forEach([1, 3, 14, 100], (limit) =>
        pages((cursor) => search({ ...cursor, limit }))
      );
      return { found, listed };
    })
  );
};

test("a search from the store pages as if the closed network had no chats: same pages, same cursors", async () => {
  const beside = await everyPage(true);
  const alone = await everyPage(false);
  assert.doesNotMatch(opened(JSON.stringify(beside)), CLOSED);
  // The one thing that may differ is what is said on purpose: the network left out.
  const said = JSON.stringify(beside).replaceAll(
    ',"networks_left_out":["telegram"]',
    ""
  );
  assert.equal(said, JSON.stringify(alone));
});

/** A cursor as if the hub had given it out at a message, at the time of an open one. */
const at = (chat: string, id: string) =>
  Buffer.from(
    JSON.stringify({
      history: { at: Date.UTC(2026, 11, 1, 10, 4), chat, id },
    })
  ).toString("base64url");

test("a cursor cannot be used to ask whether a closed message exists", async () => {
  const world = twoNetworks({ history: true });
  await world.run(
    Effect.gen(function* probing() {
      const { search } = reads(world, AGENT);
      const real = at("mix:closedroom-1", "closedroom-1-m0");
      const none = at("mix:closedroom-1", "closedroom-1-nothing");
      const answers = {
        none: yield* search({ cursor: none, limit: 3 }),
        real: yield* search({ cursor: real, limit: 3 }),
      };
      assert.deepEqual(answers.real, answers.none);
      // Nor by naming an account or a chat that is open.
      for (const open of [{ account: "mix:wa" }, { chat: "mix:open-1" }]) {
        assert.deepEqual(
          yield* search({ ...open, cursor: real, limit: 3 }),
          yield* search({ ...open, cursor: none, limit: 3 })
        );
      }
      saysNothingClosed(JSON.stringify(answers), world.events);
    })
  );
});

test("the switch holds from the next search on, in the middle of a page too", async () => {
  const everything = {
    otherNetworks: true,
    signal: true,
    telegram: true,
    whatsapp: true,
    x: true,
  };
  const world = twoNetworks({ history: true, mayRead: everything });
  await world.run(
    Effect.gen(function* switching() {
      const { get, search } = reads(world, AGENT);
      const before = yield* search({ limit: 5 });
      assert.match(opened(JSON.stringify(before)), /okapi/u);
      yield* get("closedroom");
      yield* world.store({ ...everything, telegram: false });
      world.events.length = 0;
      const rest = yield* pages((cursor) =>
        search({ cursor: before.older ?? "", limit: 5, ...cursor })
      );
      const refused = yield* Effect.flip(get("closedroom"));
      saysNothingClosed(JSON.stringify({ refused, rest }), world.events);
      // Every open message is on one side of the switch or the other, none twice.
      const ids = [before, ...rest]
        .flatMap(({ messages }) => messages.map(({ id }) => id))
        .filter((id) => !CLOSED.test(id));
      assert.equal(ids.length, 14);
      assert.equal(new Set(ids).size, 14);
      yield* world.store(everything);
      yield* get("closedroom");
    })
  );
});

test("an account whose network the store does not know: asked of its backend, and left out and said so while that cannot say", async () => {
  const world = twoNetworks({ history: true });
  await world.run(
    Effect.gen(function* unnamed() {
      yield* world.forgetNetworks;
      world.now.failing.add("messages-mix::accounts::list");
      const { search } = reads(world, AGENT);
      const found = yield* search({});
      assert.deepEqual(
        found.unanswered.map(({ backend }) => backend),
        ["mix"]
      );
      assert.match(found.unanswered[0]?.reason ?? "", /could not check/u);
      assert.ok(found.messages.every(({ account }) => account === "solo:sig"));
      saysNothingClosed(JSON.stringify(found), []);
      world.now.failing.clear();
      const after = yield* search({});
      assert.equal(after.messages.length, 14);
      assert.deepEqual(after.unanswered, []);
      assert.deepEqual(after.networks_left_out, ["telegram"]);
      saysNothingClosed(JSON.stringify(after), []);
    })
  );
});

test("an attachment read before a restart is told by the store", async () => {
  const world = twoNetworks({ history: true });
  await world.run(
    Effect.gen(function* fetching() {
      const fetch = (room: string) =>
        world.as(AGENT, (sent) =>
          call(c.attachmentsGet, { attachment: `mix:${room}-1/file` }, sent)
        );
      const photo = yield* fetch("open");
      assert.match(photo.file.key, /^attachments\/whatsapp\//u);
      const refused = yield* Effect.flip(fetch("closedroom"));
      assert.ok(refused._tag === "Refused");
      assert.match(refused.reason, /not allowed to read telegram/u);
      saysNothingClosed(JSON.stringify(refused), world.events);
    })
  );
});
