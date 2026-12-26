// How one of a site's lists is read on: what a quiet look costs, an absence, versions of the same
// moment, ones that show late, changes during the reading, and cursors Confluence refuses.
import assert from "node:assert/strict";

import { wentTo } from "connect/testing";
import type { Sent } from "connect/testing";
import { Effect, Schema } from "effect";
import { call, eventText } from "iii-effect";
import { onTestFinished, test } from "vitest";

import type { Place } from "../src/changed-content.ts";
import { PageChanged } from "../src/contracts.ts";
import { pageEvents } from "../src/events.ts";
import { eventsWorld, placeOf } from "./events-world.ts";
import type { WorldOptions } from "./events-world.ts";
import type { FakeContent, FakeList } from "./fake-content.ts";

const world = (options?: WorldOptions) => {
  const made = eventsWorld(options);
  onTestFinished(made.dispose);
  return made;
};
const eventIn = Schema.decodeUnknownSync(PageChanged);
const idsOf = (events: readonly unknown[]) =>
  events.map((event) => eventIn(event).page_id);
const isoOf = (ms: number) => new Date(ms).toISOString();
const MINUTE = 60;
const HOUR = 3600;
const LIST = "GET /ex/confluence/cloud-1/wiki/api/v2/pages";
const FEW = `${LIST}?limit=10&sort=-modified-date`;
const WHOLE = `${LIST}?limit=50&sort=-modified-date`;
const isList = ({ path }: Sent) => placeOf(path).rest === "/pages";
const addMany = (pages: FakeList, many: number) =>
  Array.from({ length: many }, () => pages.add().id);
/** A few of the ids the others do not hold, one for one. */
const notIn = (others: readonly string[], ids: readonly string[]) => {
  const left = [...others];
  return ids
    .filter((id) => {
      const at = left.indexOf(id);
      if (at !== -1) {
        left.splice(at, 1);
      }
      return at === -1;
    })
    .slice(0, 5);
};
/** Each of the expected was told, once, and nothing else. */
const onceEach = (events: readonly unknown[], expected: readonly string[]) => {
  const told = idsOf(events);
  assert.deepEqual(
    { missing: notIn(told, expected), more: notIn(expected, told) },
    { missing: [], more: [] }
  );
};

test("a quiet look asks for ten, a busy one for a page, and only once while it stays busy", async () => {
  const { add, clock, look, sent, take } = world();
  const { pages } = add("work").first;
  addMany(pages, 30);
  clock.later(HOUR);
  await look();
  const asked = () => sent.splice(0).filter(isList).map(wentTo);
  assert.deepEqual(asked(), [FEW]);
  clock.later(MINUTE);
  const some = addMany(pages, 6);
  await look();
  assert.deepEqual(asked(), [FEW]);
  clock.later(MINUTE);
  const more = addMany(pages, 6);
  await look();
  assert.deepEqual(asked(), [FEW, WHOLE]);
  // The last five minutes are read again, and hold twelve.
  clock.later(MINUTE);
  await look();
  assert.deepEqual(asked(), [WHOLE]);
  clock.later(HOUR);
  await look();
  await look();
  assert.deepEqual(asked(), [WHOLE, FEW]);
  onceEach(take(), [...some, ...more]);
});

test("after an absence every page is told once, though some change while it is read", async () => {
  const { add, clock, look, take } = world();
  const { pages } = add("work").first;
  const old = pages.add();
  clock.later(HOUR);
  await look();
  const made: FakeContent[] = [];
  for (let at = 0; at < 220; at += 1) {
    clock.later(MINUTE);
    made.push(pages.add());
  }
  // The oldest are changed while the newest are read: they go to the top, past the reading.
  const again = made.slice(0, 4);
  for (const one of again) {
    // oxlint-disable-next-line no-await-in-loop -- each look goes on from the one before.
    const { more } = await look();
    assert.equal(more, true);
    clock.later(1);
    pages.edit(one);
  }
  // Five pages of fifty: the reading ends, whatever is changed meanwhile.
  const last = await look();
  assert.equal(last.more, false);
  pages.edit(old);
  clock.later(MINUTE);
  await look();
  await look();
  // Each once: what changed meanwhile was no longer at its old place.
  onceEach(
    take(),
    [...made, old].map(({ id }) => id)
  );
});

test("versions of the same moment, more than a page, are each told once", async () => {
  const { add, clock, look, lookOn, take } = world();
  const { pages } = add("work").first;
  await look();
  clock.later(MINUTE);
  const made = addMany(pages, 130);
  await lookOn();
  await lookOn();
  onceEach(take(), made);
});

test("a version that shows minutes late is told, and nothing beside it twice", async () => {
  const { add, clock, look, take } = world();
  const { pages } = add("work").first;
  await look();
  clock.later(MINUTE);
  const late = pages.add({ status: "draft" });
  clock.later(1);
  const shown = addMany(pages, 2);
  await look();
  clock.later(4 * MINUTE);
  await look();
  late.status = "current";
  await look();
  await look();
  onceEach(take(), [late.id, ...shown]);
});

test("some listed out of their place hide nothing", async () => {
  const { add, clock, look, take } = world();
  const { pages } = add("work").first;
  const old = clock.iso();
  clock.later(HOUR);
  await look();
  clock.later(MINUTE);
  const fresh = addMany(pages, 9);
  // Listed as if changed just now, though their versions are old.
  for (const id of ["1", "2"]) {
    pages.add({
      odd: { createdAt: old, id, version: { createdAt: old, number: 3 } },
      version: { at: clock.time() - 1, by: "bob", number: 3 },
    });
  }
  clock.later(-1);
  fresh.push(...addMany(pages, 3));
  clock.later(1);
  await look();
  onceEach(take(), fresh);
});

test("a top that shows nothing readable is asked for once a look, and what is below it told later", async () => {
  const { add, clock, look, sent, take } = world();
  const { pages } = add("work").first;
  await look();
  clock.later(MINUTE);
  const below = addMany(pages, 1);
  clock.later(1);
  for (let at = 0; at < 100; at += 1) {
    pages.add({ odd: { id: "nothing" } });
  }
  sent.splice(0);
  for (let at = 0; at < 3; at += 1) {
    // oxlint-disable-next-line no-await-in-loop -- each look goes on from the one before.
    const { more } = await look();
    assert.equal(more, false);
    clock.later(MINUTE);
  }
  // The few, then a page.
  assert.deepEqual(
    sent.filter(isList).map(wentTo),
    [1, 2, 3].flatMap(() => [FEW, WHOLE])
  );
  assert.deepEqual(take(), []);
  const fresh = addMany(pages, 4);
  let last = await look();
  while (last.more) {
    // oxlint-disable-next-line no-await-in-loop -- each look goes on from the one before.
    last = await look();
  }
  onceEach(take(), [...below, ...fresh]);
});

test("a rest that shows nothing readable is given up after a while, and said", async () => {
  const { add, clock, look, sent, take } = world();
  const { pages } = add("work").first;
  await look();
  clock.later(MINUTE);
  for (let at = 0; at < 700; at += 1) {
    pages.add({ odd: { id: "nothing" } });
  }
  clock.later(1);
  const fresh = addMany(pages, 4);
  sent.splice(0);
  let last = await look();
  while (last.more) {
    // oxlint-disable-next-line no-await-in-loop -- each look goes on from the one before.
    last = await look();
  }
  assert.deepEqual(last.looks?.[0]?.said, ["rest_given_up"]);
  // The few and a page of the top, then ten more.
  assert.equal(sent.filter(isList).length, 12);
  onceEach(take(), fresh);
});

/** A world whose two clocks, Confluence's and this machine's, go on together. */
const ticking = (options: WorldOptions = {}) => {
  let ahead = 0;
  const made = world({ ahead: () => ahead, ...options });
  // The spans the wide events name as given up: `<site>/<from>..<to>`.
  const takeGiven = () =>
    [
      ...eventText(made.logged.splice(0)).matchAll(
        /"(?<span>[^"/]+\/[^"/]+Z\.\.[^"/]+Z)"/gu
      ),
    ].map(({ groups }) => groups?.span ?? "");
  return {
    ...made,
    takeGiven,
    go: (seconds: number) => {
      ahead += seconds * 1000;
      made.clock.later(seconds);
    },
    /** The looks of one tick: one, and those that follow at once. */
    tick: async () => {
      ahead += 61_000;
      made.clock.later(61);
      const said: string[] = [];
      const unreadable: string[] = [];
      for (let looks = 1; looks < 100; looks += 1) {
        // oxlint-disable-next-line no-await-in-loop -- each look goes on from the one before.
        const { looks: each, more } = await made.look();
        said.push(...(each?.[0]?.said ?? []));
        unreadable.push(...takeGiven());
        if (!more) {
          return { looks, said, unreadable };
        }
      }
      throw new Error("the looks of a tick never came to an end");
    },
  };
};
type Ticking = ReturnType<typeof ticking>;
/** Pages published a minute after another. */
const overTime = ({ go }: Ticking, pages: FakeList, many: number) =>
  Array.from({ length: many }, () => {
    go(MINUTE);
    return pages.add();
  });
/** Confluence as it answers, but for a cursor, which is answered so while `refuses` holds. */
const refusing = (refuses: () => boolean, status = 400): WorldOptions => ({
  instead: ({ query }) =>
    query?.cursor !== undefined && refuses()
      ? { body: null, status }
      : undefined,
});

for (const [name, status] of [
  ["is refused", 400],
  ["always fails", 500],
  ["is not there", 404],
  ["may not be read", 403],
] as const) {
  test(`a rest that ${name} holds up nothing newer, and is told once it can be read`, async () => {
    let failing = false;
    const made = ticking(refusing(() => failing, status));
    const { pages } = made.add("work").first;
    await made.look();
    const absent = overTime(made, pages, 130);
    await made.look();
    failing = true;
    const all = absent.map(({ id }) => id);
    onceEach(made.take(), all.slice(-50));
    // The first time the rest is only asked for again: once is no reason to leave it.
    const fresh = addMany(pages, 2);
    await made.tick();
    onceEach(made.take(), []);
    for (let ticks = 0; ticks < 4; ticks += 1) {
      fresh.push(...addMany(pages, 2));
      made.sent.splice(0);
      // oxlint-disable-next-line no-await-in-loop -- one tick after another.
      await made.tick();
      onceEach(made.take(), fresh.splice(0));
      // The rest once or, looked for from the top, twice, and the top.
      assert.ok(made.sent.filter(isList).length <= 4);
    }
    failing = false;
    await made.tick();
    onceEach(made.take(), all.slice(0, 80));
    await made.tick();
    onceEach(made.take(), []);
  });

  test(`a rest that ${name} for good is given up, and said`, async () => {
    let failing = false;
    const made = ticking(refusing(() => failing, status));
    const { pages } = made.add("work").first;
    await made.look();
    overTime(made, pages, 130);
    await made.look();
    made.take();
    failing = true;
    let ticks = 0;
    let given = false;
    const fresh: string[] = [];
    while (!given && ticks < 80) {
      ticks += 1;
      if (ticks % 5 === 0) {
        fresh.push(...addMany(pages, 1));
      }
      // oxlint-disable-next-line no-await-in-loop -- one tick after another.
      const { said } = await made.tick();
      given = said.includes("rest_given_up");
    }
    assert.ok(given);
    // An hour of failures at a try a minute, or six refused cursors.
    assert.ok(status === 400 ? ticks === 6 : ticks === 60);
    // Then it is a quiet list again.
    failing = false;
    made.go(HOUR);
    await made.tick();
    onceEach(made.take(), fresh);
    made.sent.splice(0);
    await made.tick();
    assert.deepEqual(made.sent.filter(isList).map(wentTo), [FEW]);
  });
}

test("a top that shows nothing readable leaves the rest there is to be read on", async () => {
  // The rest keeps its cursor while that only fails.
  let isFailing = true;
  const made = ticking(refusing(() => isFailing, 500));
  const { add, take, takeGiven, tick } = made;
  const { pages } = add("work").first;
  await tick();
  const absent = overTime(made, pages, 120);
  await tick();
  await tick();
  // More than a look takes of the top while there is a rest.
  for (let at = 0; at < 260; at += 1) {
    pages.add({ odd: { id: "nothing" } });
  }
  await tick();
  isFailing = false;
  await tick();
  await tick();
  onceEach(
    take(),
    absent.map(({ id }) => id)
  );
  assert.deepEqual(takeGiven(), []);
});

test("the times of what is given up are in the look's words", async () => {
  let failing = false;
  const made = ticking(refusing(() => failing));
  const { pages } = made.add("work").first;
  await made.look();
  const absent = overTime(made, pages, 60);
  await made.look();
  failing = true;
  const given: string[] = [];
  for (let ticks = 0; ticks < 8; ticks += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one tick after another.
    const { unreadable } = await made.tick();
    given.push(...unreadable);
  }
  const last = absent.at(12);
  assert.ok(last !== undefined);
  assert.equal(given.length, 1);
  assert.match(given.join(""), /^cloud-1\//u);
  assert.ok(given.join("").endsWith(`..${isoOf(last.version.at)}`));
});

for (const [where, many] of [
  ["the top", 30],
  ["the rest", 90],
] as const) {
  test(`a change of ${where} that never goes out is tried five times, and no other goes out twice`, async () => {
    let bad = "none";
    const made = ticking({
      raiseFails: (id) => (id.includes(`/${bad}/`) ? "TIMEOUT" : undefined),
    });
    const { pages } = made.add("work").first;
    await made.look();
    const absent = overTime(made, pages, many).map(({ id }) => id);
    bad = absent[10] ?? "";
    const gone: string[] = [];
    for (let ticks = 0; ticks < 20; ticks += 1) {
      // Others are published meanwhile, which move those that wait down the list.
      absent.push(pages.add().id);
      // oxlint-disable-next-line no-await-in-loop -- one tick after another.
      const { looks, more } = await made.poll();
      gone.push(...(looks?.[0]?.gave_up ?? []));
      made.go(more ? 1 : MINUTE);
    }
    for (let ticks = 0; ticks < 5; ticks += 1) {
      // oxlint-disable-next-line no-await-in-loop -- as above.
      await made.tick();
    }
    assert.equal(made.tried.filter((id) => id.includes(`/${bad}/`)).length, 5);
    assert.equal(gone.length, 1);
    onceEach(
      made.take(),
      absent.filter((id) => id !== bad)
    );
  });
}

test("one answer dated an hour ahead loses nothing, nor does a first look at versions dated ahead", async () => {
  let ahead = false;
  const made: Ticking = ticking({
    instead: ({ path, query }) => {
      if (!ahead || placeOf(path).rest !== "/pages") {
        return;
      }
      const answer = list().answer(query);
      return {
        ...answer,
        headers: {
          date: new Date(made.clock.time() + HOUR * 1000).toUTCString(),
        },
      };
    },
  });
  const { pages } = made.add("work").first;
  const list = () => pages;
  addMany(pages, 12);
  made.go(HOUR);
  // The first look, and one after it.
  const told: string[] = [];
  for (const _ of ["first", "ordinary"]) {
    ahead = true;
    // oxlint-disable-next-line no-await-in-loop -- one look after another.
    await made.tick();
    ahead = false;
    made.go(MINUTE);
    told.push(...addMany(pages, 2));
    // oxlint-disable-next-line no-await-in-loop -- as above.
    await made.tick();
  }
  onceEach(made.take(), told);

  const other = ticking();
  const { pages: dated } = other.add("work").first;
  addMany(dated, 5);
  other.go(HOUR);
  // As many as the first look shows.
  for (let at = 0; at < 10; at += 1) {
    const one = dated.add();
    one.version.at += 30 * 24 * HOUR * 1000;
  }
  await other.look();
  other.go(MINUTE);
  const fresh = addMany(dated, 2);
  await other.tick();
  onceEach(other.take(), fresh);
});

test("a burst before a quiet night is not read again all night", async () => {
  const made = ticking();
  const { pages } = made.add("work").first;
  await made.look();
  addMany(pages, 120);
  await made.tick();
  made.go(HOUR);
  await made.tick();
  made.sent.splice(0);
  await made.tick();
  assert.deepEqual(made.sent.filter(isList).map(wentTo), [FEW]);
});

test("what changes between the answers of a slow reading is told once", async () => {
  const made = ticking();
  const { pages } = made.add("work").first;
  const old = pages.add();
  made.go(HOUR);
  await made.look();
  const absent = overTime(made, pages, 220);
  const events: unknown[] = [];
  const edited: FakeContent[] = [old, ...absent.slice(0, 2)];
  for (const one of edited) {
    // More than what is read again between one answer and the next.
    made.go(400);
    pages.edit(one);
    made.go(1);
    // oxlint-disable-next-line no-await-in-loop -- one look after another.
    await made.look();
    // oxlint-disable-next-line no-await-in-loop -- as above.
    await made.look();
    events.push(...made.take());
  }
  await made.tick();
  await made.tick();
  events.push(...made.take());
  onceEach(
    events,
    [old, ...absent].map(({ id }) => id)
  );
  const kinds = new Map(
    events
      .map((event) => eventIn(event))
      .map(({ kind, page_id }) => [page_id, kind])
  );
  // Changed while the absence was read: that they were published in it is not known by then.
  assert.deepEqual(
    [...kinds]
      .flatMap(([id, kind]) => (kind === "created" ? [] : [id]))
      .toSorted(),
    edited.map(({ id }) => id)
  );
});

test("a rest looked for from the top tells nothing twice, whatever was told between", async () => {
  let refused = false;
  const made = ticking(refusing(() => refused));
  const { pages } = made.add("work").first;
  await made.look();
  // Some of the same moment, across the end of an answer.
  const absent = overTime(made, pages, 60);
  made.go(MINUTE);
  for (let at = 0; at < 20; at += 1) {
    absent.push(pages.add());
  }
  absent.push(...overTime(made, pages, 40));
  await made.look();
  refused = true;
  const told = absent.at(-3);
  assert.ok(told !== undefined);
  await made.tick();
  // More than an answer holds, so a second rest above the first.
  pages.edit(told);
  const more = [told.id, ...addMany(pages, 70)];
  await made.tick();
  refused = false;
  await made.tick();
  await made.tick();
  const events = made.take();
  onceEach(events, [...absent.map(({ id }) => id), ...more]);
  // Its second event does not say again that it was published.
  assert.deepEqual(
    events
      .map((event) => eventIn(event))
      .filter(({ page_id }) => page_id === told.id)
      .map(({ kind }) => kind),
    ["created", "changed"]
  );
});

test("what a rest ends at, told already, is not told again nor published twice", async () => {
  let refused = false;
  const made = ticking(refusing(() => refused));
  const { pages } = made.add("work").first;
  await made.look();
  const absent = overTime(made, pages, 170);
  await made.look();
  // The oldest told so far, which the rest begins with.
  const edge = absent.at(-50);
  assert.ok(edge !== undefined);
  pages.edit(edge);
  await made.tick();
  // That rest is read to its end. Another is begun, and refused half-way.
  absent.push(...overTime(made, pages, 170));
  await made.look();
  await made.look();
  refused = true;
  await made.tick();
  refused = false;
  await made.tick();
  const events = made.take();
  onceEach(events, [edge.id, ...absent.map(({ id }) => id)]);
  assert.deepEqual(
    events
      .map((event) => eventIn(event))
      .filter(({ page_id }) => page_id === edge.id)
      .map(({ kind }) => kind),
    ["created", "changed"]
  );
});

test("a site that takes no cursor keeps little, tells what it can and says what it cannot", async () => {
  // A pace the top alone holds, and one it does not.
  for (const [pace, least] of [
    [60, 10 * 60 - 60],
    [200, 10 * 90],
  ] as const) {
    const made = ticking(refusing(() => true));
    const { pages } = made.add("work").first;
    // oxlint-disable-next-line no-await-in-loop -- one world after another.
    await made.look();
    const sizes: number[] = [];
    const given: string[] = [];
    let timesSaid = 0;
    for (let ticks = 0; ticks < 10; ticks += 1) {
      addMany(pages, pace);
      // oxlint-disable-next-line no-await-in-loop -- one tick after another.
      const { looks, said, unreadable } = await made.tick();
      assert.ok(looks <= 4);
      given.push(...unreadable);
      timesSaid += said.filter((code) => code === "rest_given_up").length;
      sizes.push(JSON.stringify(made.cursorOf()).length);
    }
    const told = idsOf(made.take());
    assert.equal(new Set(told).size, told.length);
    assert.ok(told.length >= least);
    assert.ok(given.length > 0);
    assert.equal(timesSaid, given.length);
    assert.ok(Math.max(...sizes) < 60_000);
  }
});

test("a long absence is read to its end though a cursor is refused now and then", async () => {
  let asked = 0;
  const made = ticking(
    refusing(() => {
      asked += 1;
      return asked % 12 === 0;
    })
  );
  const { pages } = made.add("work").first;
  await made.look();
  const absent = overTime(made, pages, 1500);
  for (let ticks = 0; ticks < 12; ticks += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one tick after another.
    await made.tick();
  }
  assert.ok(asked >= 24);
  onceEach(
    made.take(),
    absent.map(({ id }) => id)
  );
});

test("what the top showed while the rest could not be read is not told again by it", async () => {
  let failing = false;
  const made = ticking(refusing(() => failing, 500));
  const { pages } = made.add("work").first;
  await made.look();
  const absent = overTime(made, pages, 40).map(({ id }) => id);
  // More than an answer holds, all of it so new that the top is read down to there again.
  absent.push(...addMany(pages, 80));
  failing = true;
  for (let ticks = 0; ticks < 10; ticks += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one tick after another.
    await made.tick();
  }
  failing = false;
  await made.tick();
  await made.tick();
  onceEach(made.take(), absent);
});

test("a cursor that alone fails is given up for another, not the rest with it", async () => {
  let failing = "";
  const made = ticking({
    instead: ({ query }) => {
      const cursor = query?.cursor ?? "";
      if (cursor === "") {
        return;
      }
      failing = failing === "" ? cursor : failing;
      return cursor === failing ? { body: null, status: 500 } : undefined;
    },
  });
  const { pages } = made.add("work").first;
  await made.look();
  const absent = overTime(made, pages, 130).map(({ id }) => id);
  for (let ticks = 0; ticks < 25; ticks += 1) {
    absent.push(...addMany(pages, 1));
    // oxlint-disable-next-line no-await-in-loop -- one tick after another.
    await made.tick();
  }
  onceEach(made.take(), absent);
});

test("a cursor that leads to itself is not followed for ever", async () => {
  let looping = false;
  const made = ticking({
    instead: ({ query }) =>
      looping && query?.cursor !== undefined
        ? {
            body: {
              _links: { next: `/wiki/api/v2/pages?cursor=${query.cursor}` },
              results: [],
            },
            headers: { date: "Sun, 20 Dec 2026 12:00:00 GMT" },
            status: 200,
          }
        : undefined,
  });
  const { pages } = made.add("work").first;
  await made.look();
  overTime(made, pages, 60);
  await made.look();
  looping = true;
  const { said } = await made.tick();
  assert.deepEqual(said, ["rest_failed"]);
  looping = false;
  await made.tick();
  assert.equal(new Set(idsOf(made.take())).size, 60);
});

test("a first look on a busy site starts where its answer ends", async () => {
  const { add, clock, look, take } = world();
  const { pages } = add("work").first;
  for (let at = 0; at < 30; at += 1) {
    clock.later(1);
    pages.add();
  }
  await look();
  const fresh = pages.add();
  await look();
  await look();
  onceEach(take(), [fresh.id]);
});

test("an answer that does not say when it was given fails the look, and loses nothing", async () => {
  let silent = false;
  const made = world({
    ahead: () => 86_400_000,
    instead: ({ path }) =>
      silent && placeOf(path).rest === "/pages"
        ? { body: { results: [] }, status: 200 }
        : undefined,
  });
  const { pages } = made.add("work").first;
  await made.look();
  silent = true;
  made.clock.later(MINUTE);
  const one = pages.add();
  const failure = await made.run(Effect.flip(call(pageEvents.spec, {})));
  assert.ok(failure._tag === "PollFailed");
  assert.match(failure.reason, /UnexpectedAnswer/u);
  silent = false;
  made.clock.later(HOUR);
  await made.look();
  onceEach(made.take(), [one.id]);
});

test("a version dated in the future is told, and hides none that comes after it", async () => {
  const made = ticking();
  const { pages } = made.add("work").first;
  await made.look();
  const page = pages.add();
  page.version.at += 30 * 24 * HOUR * 1000;
  await made.tick();
  await made.tick();
  onceEach(made.take(), [page.id]);
  pages.edit(page);
  await made.tick();
  await made.tick();
  onceEach(made.take(), [page.id]);
});

test("a version of a copy that is behind is not told after the newer one", async () => {
  const made = ticking();
  const { pages } = made.add("work").first;
  await made.look();
  const page = pages.add();
  const before = page.version;
  made.go(1);
  pages.edit(page);
  await made.tick();
  page.version = before;
  await made.tick();
  onceEach(made.take(), [page.id]);
});

/** Numbers that look like chance and are the same in every run. */
const chance = (seed: number) => {
  let last = seed;
  return () => {
    last = (last * 1_664_525 + 1_013_904_223) % 4_294_967_296;
    return last / 4_294_967_296;
  };
};

interface Watched {
  readonly pages: FakeList;
  readonly site: string;
}
/**
 * What always holds between two looks (changed-content.ts): each newest version was found or named as
 * given up, or lies where a later look will read it. `found` and `given` go on from look to look.
 */
const holdsUp = (
  made: Ticking,
  lists: readonly Watched[],
  known: { readonly found: Set<string>; readonly given: Set<string> },
  start: number
) => {
  const cursor = made.cursorOf();
  assert.ok(cursor !== undefined);
  for (const id of [
    ...made.tried,
    ...cursor.found.map((one) => `work/${one.site}/${one.id}/${one.at}`),
  ]) {
    known.found.add(id);
  }
  for (const { pages, site } of lists) {
    const place: Place | undefined = cursor.sites[site]?.place;
    assert.ok(place !== undefined);
    const { since } = place;
    const rest: Place["rest"] = place.rest;
    assert.ok(rest === undefined || rest.from <= rest.to);
    for (const { id, version } of pages.all) {
      const at = isoOf(version.at);
      const isFound = known.found.has(`work/${site}/${id}/${at}`);
      const isGiven = [...known.given].some((span) => {
        const [where, times = ""] = span.split("/");
        const [from = "", to = ""] = times.split("..");
        return where === site && at >= from && at <= to;
      });
      const isAhead =
        rest !== undefined &&
        at >= rest.from &&
        at <= rest.to &&
        rest.told[id] !== at;
      if (version.at > start && at < since) {
        assert.ok(
          isFound || isGiven || isAhead,
          `${site}/${id} of ${at} was lost`
        );
        assert.ok(!isFound || !isAhead, `${site}/${id} of ${at} comes twice`);
      }
      if (version.at > start && at >= since) {
        assert.equal(place.seen[id] === at, isFound, `${site}/${id} of ${at}`);
      }
    }
  }
};

for (const seed of [3, 11, 17, 29]) {
  test(`whatever fails and however much changes, each is told once or named (${seed})`, async () => {
    const draw = chance(seed);
    let trouble = false;
    const made = ticking({
      instead: ({ path, query }) => {
        if (!trouble || placeOf(path).rest !== "/pages") {
          return;
        }
        const drawn = draw();
        // One seed's cursors hardly ever work.
        const bad = seed === 29 ? 0.9 : 0.3;
        if (query?.cursor !== undefined && drawn < bad) {
          return { body: null, status: drawn < bad / 4 ? 400 : 500 };
        }
        if (drawn > 0.97) {
          return { body: null, headers: { "retry-after": "90" }, status: 429 };
        }
        return drawn > 0.92 ? { body: null, status: 500 } : undefined;
      },
      raiseFails: () => {
        const drawn = trouble ? draw() : 1;
        if (drawn < 0.02) {
          return "FORBIDDEN";
        }
        return drawn < 0.05 ? "TIMEOUT" : undefined;
      },
    });
    const { sites } = made.add("work", "ada", ["cloud-1", "cloud-2"]);
    const lists = [...sites].map(([site, { pages }]) => ({ pages, site }));
    for (const { pages } of lists) {
      addMany(pages, 30);
    }
    made.go(2 * HOUR);
    await made.look();
    const start = made.clock.time();
    made.go(1);
    trouble = true;
    const known = { found: new Set<string>(), given: new Set<string>() };
    const lookAtOnce = async () => {
      const answer = await made.run(Effect.result(call(pageEvents.spec, {})));
      for (const span of made.takeGiven()) {
        known.given.add(span);
      }
      holdsUp(made, lists, known, start);
      return answer._tag === "Success" && answer.success.more;
    };
    for (let step = 0; step < 60; step += 1) {
      const many = draw() < 0.1 ? 150 : Math.floor(draw() * 12);
      for (let at = 0; at < many; at += 1) {
        made.go(draw() < 0.03 ? 400 : 0.5);
        const { pages } = lists[Math.floor(draw() * lists.length)] ?? {};
        const one = pages?.all[Math.floor(draw() * pages.all.length)];
        if (one === undefined || draw() < 0.5) {
          pages?.add();
        } else {
          pages?.edit(one);
        }
      }
      // oxlint-disable-next-line no-await-in-loop -- one step after another.
      made.go((await lookAtOnce()) ? 1 : 61);
    }
    trouble = false;
    for (let looks = 0; looks < 60; looks += 1) {
      // oxlint-disable-next-line no-await-in-loop -- as above.
      made.go((await lookAtOnce()) ? 1 : 61);
    }
    // Everything found went out, once, but for those tried as often as is allowed.
    const told = made.take().map((event) => eventIn(event).event_id);
    assert.equal(new Set(told).size, told.length);
    const tries = new Map<string, number>();
    for (const id of made.tried) {
      tries.set(id, (tries.get(id) ?? 0) + 1);
    }
    const wentOut = new Set(told);
    assert.deepEqual(
      [...known.found].filter(
        (id) => !wentOut.has(id) && (tries.get(id) ?? 0) < 5
      ),
      []
    );
    assert.deepEqual(made.cursorOf()?.found, []);
  });
}
