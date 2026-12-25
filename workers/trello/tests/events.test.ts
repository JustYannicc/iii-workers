// What happens to cards, from Trello's boards to the event: where a first look starts, what each
// kind is and carries, how boards are read on, and what is left out. The loop around it is
// changes()'s own, tested there.
import assert from "node:assert/strict";

import { wentTo } from "connect/testing";
import { Effect, Schema } from "effect";
import { call } from "iii-effect";
import { onTestFinished, test } from "vitest";

import { onAccountRemoved } from "../src/contracts.ts";
import type { CardChanged } from "../src/contracts.ts";
import { cardEvents } from "../src/events.ts";
import { eventsWorld, slotOf } from "./events-world.ts";
import type { WorldOptions } from "./events-world.ts";
import { ADA, BOB, newId, WORDS } from "./fake-boards.ts";
import type { FakeAction, FakeBoard } from "./fake-boards.ts";

const MINUTE = 60;
const HOUR = 3600;
const BOARDS = "/1/members/me/boards";

const world = (options?: WorldOptions) => {
  const made = eventsWorld(options);
  onTestFinished(made.dispose);
  return made;
};
const kindsOf = (events: readonly CardChanged[]) =>
  events.map(({ kind }) => kind);
const cardsOf = (events: readonly CardChanged[]) =>
  events.map(({ card_id }) => card_id);
const isActionsOf = ({ id }: FakeBoard, path: string) =>
  path === `/1/boards/${id}/actions`;
/** That each action was told, and once. */
const toldOnce = (
  events: readonly CardChanged[],
  actions: readonly FakeAction[]
) => {
  const ids = events.map(({ event_id }) => event_id.split("/").at(-1) ?? "");
  assert.deepEqual(ids.toSorted(), actions.map(({ id }) => id).toSorted());
};
const many = (count: number, act: () => FakeAction) =>
  Array.from({ length: count }, act);

const ofWork = ({ key }: { readonly key: string }) => key === "work";

/** A second in which somebody works on each: 60, 120, 170 and 220 actions in five minutes. */
const workOn = (
  clock: { readonly later: (seconds: number) => void },
  boards: readonly FakeBoard[]
) => {
  const paces = [60, 120, 170, 220];
  let second = 0;
  return () => {
    clock.later(1);
    second += 1;
    for (const [index, board] of boards.entries()) {
      const each = Math.floor((5 * MINUTE) / (paces[index] ?? MINUTE));
      if (second % each === 0) {
        board.act("createCard", newId());
      }
    }
  };
};

const recordsOf = (account: string) => [
  slotOf(account).key,
  slotOf(`${account}#due`).key,
];

test("the first look starts from now, then each thing done to a card is one event", async () => {
  const { add, clock, look, take } = world();
  const { first: board } = add("work");
  const card = newId();
  const list = newId();
  const next = newId();
  clock.later(MINUTE);
  board.act("createCard", card);
  clock.later(MINUTE);
  const started = await look();
  assert.equal(started.emitted, 0);
  await look();
  assert.deepEqual(take(), []);

  clock.later(MINUTE);
  const made = newId();
  const created = board.act("createCard", made, {
    by: ADA,
    list: { id: list },
  });
  await look();
  assert.deepEqual(take(), [
    {
      account: "work",
      at: clock.iso(),
      board_id: board.id,
      by_account: true,
      card_id: made,
      event_id: `work/${made}/${created.id}`,
      kind: "created",
      list_id: list,
    },
  ]);

  clock.later(MINUTE);
  const moved = board.act("updateCard", card, {
    listAfter: { id: next },
    listBefore: { id: list },
    old: { idList: list, pos: 1 },
  });
  const comment = board.act("commentCard", card, { list: { id: next } });
  await look();
  // Nothing happened: nothing again, though the last minutes are read again.
  await look();
  const shared = {
    account: "work",
    at: clock.iso(),
    board_id: board.id,
    by_account: false,
    card_id: card,
    list_id: next,
  };
  assert.deepEqual(
    take().toSorted((a, b) => (a.kind < b.kind ? -1 : 1)),
    [
      {
        ...shared,
        comment_id: comment.id,
        event_id: `work/${card}/${comment.id}`,
        kind: "commented",
      },
      {
        ...shared,
        event_id: `work/${card}/${moved.id}`,
        from_list_id: list,
        kind: "moved",
      },
    ]
  );
});

test("every kind is told by what Trello says was done", async () => {
  const { add, clock, look, take } = world();
  const { first: board } = add("work");
  await look();
  const did: readonly (readonly [
    type: string,
    old: Schema.JsonObject | undefined,
    kind: CardChanged["kind"] | undefined,
  ])[] = [
    ["createCard", undefined, "created"],
    ["copyCard", undefined, "created"],
    ["emailCard", undefined, "created"],
    ["convertToCardFromCheckItem", undefined, "created"],
    ["updateCard", { idList: newId() }, "moved"],
    ["moveCardToBoard", undefined, "moved"],
    ["moveCardFromBoard", undefined, "left"],
    ["updateCard", { closed: false }, "archived"],
    ["updateCard", { closed: true }, "restored"],
    ["updateCard", { dueComplete: false }, "done"],
    ["updateCard", { dueComplete: true }, "changed"],
    ["updateCard", { name: WORDS }, "changed"],
    ["updateCard", { due: null, pos: 3 }, "changed"],
    ["updateCard", undefined, "changed"],
    ["updateCard", {}, "changed"],
    // Only dragged up or down its list.
    ["updateCard", { pos: 3 }, undefined],
    ["addMemberToCard", undefined, "changed"],
    ["removeMemberFromCard", undefined, "changed"],
    ["addChecklistToCard", undefined, "changed"],
    ["removeChecklistFromCard", undefined, "changed"],
    ["updateCheckItemStateOnCard", undefined, "changed"],
    ["addAttachmentToCard", undefined, "changed"],
    ["deleteAttachmentFromCard", undefined, "changed"],
    // Of the board, not of a card.
    ["updateList", undefined, undefined],
    ["deleteCard", undefined, "deleted"],
  ];
  for (const [type, old] of did) {
    clock.later(1);
    board.act(type, newId(), old === undefined ? {} : { old });
  }
  await look();
  assert.deepEqual(
    kindsOf(take()),
    did.flatMap(({ 2: kind }) => (kind === undefined ? [] : [kind]))
  );
});

test("a card taken to another of the person's boards has left one and moved to the other", async () => {
  const { add, clock, look, take } = world();
  const { boards } = add("work", ADA, 2);
  const [from, to] = boards;
  assert.ok(from !== undefined && to !== undefined);
  await look();
  clock.later(MINUTE);
  const card = newId();
  from.act("moveCardFromBoard", card, { by: ADA });
  to.act("moveCardToBoard", card, { by: ADA });
  await look();
  assert.deepEqual(
    take()
      .map(({ board_id, card_id, kind }) => ({ board_id, card_id, kind }))
      .toSorted((a, b) => (a.kind < b.kind ? -1 : 1)),
    [
      { board_id: from.id, card_id: card, kind: "left" },
      { board_id: to.id, card_id: card, kind: "moved" },
    ]
  );
});

test("a look asks for the boards, those that changed, and one quiet one in turn", async () => {
  const { add, clock, look, sent } = world();
  const { boards, first: busy } = add("work", ADA, 5);
  assert.equal(boards.length, 5);
  clock.later(HOUR);
  await look();
  // The start: only when Trello answers, which is where every board is read from.
  assert.deepEqual(sent.splice(0).map(wentTo), [
    `GET ${BOARDS}?fields=dateLastActivity&filter=open`,
  ]);
  const quiet: string[] = [];
  for (let looks = 0; looks < 4; looks += 1) {
    clock.later(10 * MINUTE);
    busy.act("createCard", newId());
    // oxlint-disable-next-line no-await-in-loop -- one look after another.
    await look();
    const paths = sent.splice(0).map(({ path }) => path);
    assert.equal(paths.length, 3);
    assert.equal(paths.filter((path) => isActionsOf(busy, path)).length, 1);
    quiet.push(
      ...paths.filter((path) => path !== BOARDS && !isActionsOf(busy, path))
    );
  }
  assert.equal(new Set(quiet).size, 4);

  clock.later(HOUR);
  await look();
  const [, actions] = sent.splice(0).map(wentTo);
  assert.match(
    actions ?? "",
    /^GET \/1\/boards\/[0-9a-f]{24}\/actions\?fields=data%2Cdate%2CidMemberCreator%2Ctype&filter=[A-Za-z%2]+&limit=50&member=false&memberCreator=false&since=2026-12-20T\d\d%3A\d\d%3A\d\dZ$/u
  );
});

test("a board that does not say it was active is read when its turn comes", async () => {
  const { add, clock, look, take } = world();
  const { boards } = add("work", ADA, 3);
  await look();
  boards[0]?.still(null);
  boards[1]?.still("2020-01-01T00:00:00.000Z");
  clock.later(MINUTE);
  const done = boards.map((board) => board.act("createCard", newId()));
  for (let looks = 0; looks < 3; looks += 1) {
    clock.later(MINUTE);
    // oxlint-disable-next-line no-await-in-loop -- one look after another.
    await look();
  }
  toldOnce(take(), done);
});

test("an action Trello shows only later is told then, and once", async () => {
  const { add, clock, look, take } = world();
  const { first: board } = add("work");
  await look();
  clock.later(HOUR);
  const late = board.act("commentCard", newId(), { hidden: true });
  clock.later(1);
  const seen = board.act("createCard", newId());
  await look();
  toldOnce(take(), [seen]);
  clock.later(3 * MINUTE);
  late.hidden = false;
  await look();
  toldOnce(take(), [late]);
  clock.later(MINUTE);
  await look();
  assert.deepEqual(take(), []);
});

test("after an absence a busy board is read to its end while things go on, and another gets its turn", async () => {
  const { add, clock, look, lookOn, take } = world();
  const { boards } = add("work", ADA, 2);
  const [busy, other] = boards;
  assert.ok(busy !== undefined && other !== undefined);
  await look();
  const done = many(430, () => {
    clock.later(20);
    return busy.act("createCard", newId());
  });
  clock.later(20);
  done.push(other.act("createCard", newId()));
  const first = await look();
  assert.equal(first.more, true);
  const early = take();
  assert.ok(cardsOf(early).length >= 50);
  const looks = await lookOn(() => {
    clock.later(2);
    done.push(busy.act("commentCard", newId()));
    clock.later(2);
    done.push(other.act("commentCard", newId()));
  });
  assert.ok(looks < 15, `${looks} looks`);
  await look();
  toldOnce([...early, ...take()], done);
});

test("what is done while a board is read back is told without waiting for the next check", async () => {
  const { add, clock, look, lookOn, take } = world();
  const { first: board } = add("work");
  await look();
  const done = many(70, () => {
    clock.later(1);
    return board.act("createCard", newId());
  });
  const { more } = await look();
  assert.equal(more, true);
  clock.later(1);
  done.push(board.act("deleteCard", newId()));
  await lookOn();
  toldOnce(take(), done);
});

test("more in one second than a page holds is read whole", async () => {
  const { add, clock, lookOn, look, take } = world();
  const { first: board } = add("work");
  await look();
  clock.later(MINUTE);
  const before = many(30, () => board.act("createCard", newId()));
  clock.later(5);
  // A whole list archived at once.
  const at = many(260, () =>
    board.act("updateCard", newId(), { old: { closed: false } })
  );
  clock.later(5);
  const after = many(30, () => board.act("createCard", newId()));
  await lookOn();
  toldOnce(take(), [...before, ...at, ...after]);
});

test("more in one second than Trello gives is said, and the rest is still read", async () => {
  const { add, clock, kept, look, take } = world();
  const { first: board } = add("work");
  await look();
  clock.later(MINUTE);
  const before = many(3, () => board.act("createCard", newId()));
  clock.later(5);
  many(1010, () =>
    board.act("updateCard", newId(), { old: { closed: false } })
  );
  const said = new Set<string>();
  let more = true;
  for (let looks = 0; more && looks < 40; looks += 1) {
    // oxlint-disable-next-line no-await-in-loop -- each look goes on from the one before.
    const answer = await look();
    ({ more } = answer);
    for (const code of answer.looks?.[0]?.said ?? []) {
      said.add(code);
    }
  }
  assert.equal(more, false);
  assert.ok(said.has("crowded_second"));
  const told = take();
  assert.equal(told.length, 1003);
  toldOnce(
    told.filter(({ kind }) => kind === "created"),
    before
  );
  assert.ok(!kept("work").includes(WORDS));
});

test("boards with much to tell are read over several looks, each thing told once", async () => {
  const { add, clock, look, lookOn, take } = world();
  const { boards } = add("work", ADA, 6);
  await look();
  clock.later(MINUTE);
  const done = boards.flatMap((board) =>
    many(40, () => board.act("createCard", newId()))
  );
  const { looks, more } = await look();
  assert.equal(more, true);
  assert.deepEqual(looks?.[0]?.said, ["boards_left"]);
  await lookOn();
  toldOnce(take(), done);
});

test("a board that fails holds up no other, and loses nothing", async () => {
  let down = "";
  const { add, clock, kept, look, take } = world({
    instead: ({ path }) =>
      down !== "" && path.includes(down)
        ? { body: { message: WORDS }, status: 500 }
        : undefined,
  });
  const { boards, first } = add("work", ADA, 3);
  await look();
  down = first.id;
  clock.later(MINUTE);
  const done = boards.map((board) => board.act("createCard", newId()));
  const { looks, more } = await look();
  assert.deepEqual(looks?.[0]?.said, ["board_failed"]);
  assert.equal(more, false);
  toldOnce(take(), done.slice(1));
  down = "";
  clock.later(HOUR);
  await look();
  toldOnce(take(), done.slice(0, 1));
  assert.ok(!kept("work").includes(WORDS));
});

test("a board that fails while it has more to read is not asked without end", async () => {
  let down = false;
  const { add, clock, look, lookOn, take } = world({
    instead: ({ path }) =>
      down && path !== BOARDS ? { body: null, status: 503 } : undefined,
  });
  const { first: board } = add("work");
  await look();
  const done = many(120, () => {
    clock.later(MINUTE);
    return board.act("createCard", newId());
  });
  const started = await look();
  assert.equal(started.more, true);
  down = true;
  const failed = await look();
  assert.equal(failed.more, false);
  down = false;
  await lookOn();
  toldOnce(take(), done);
});

test("boards that never answer keep no other from its turn", async () => {
  let ahead = 0;
  const hanging = new Set<string>();
  const { add, clock, look, take } = world({
    ahead: () => ahead,
    instead: ({ path }) => {
      if (![...hanging].some((id) => path.includes(id))) {
        return;
      }
      ahead += 30_000;
      return { body: null, status: 504 };
    },
  });
  const { boards } = add("work", ADA, 3);
  await look();
  const [one, two, three] = boards;
  assert.ok(one !== undefined && two !== undefined && three !== undefined);
  hanging.add(one.id).add(two.id);
  clock.later(MINUTE);
  one.act("createCard", newId());
  two.act("createCard", newId());
  const made = three.act("createCard", newId());
  const { looks } = await look();
  assert.deepEqual(looks?.[0]?.said, ["board_failed", "boards_left"]);
  await look();
  toldOnce(take(), [made]);
});

test("an odd action or board is said and passed over, and an odd field costs only itself", async () => {
  let odd: "actions" | "boards" | undefined;
  const card = newId();
  const action = newId();
  const { add, clock, look, take } = world({
    instead: ({ path }) => {
      if (odd === "boards" && path === BOARDS) {
        return { body: [{ id: WORDS }, "nothing"], status: 200 };
      }
      return odd === "actions" && path !== BOARDS
        ? {
            body: [
              {
                data: { card: { id: 7 } },
                date: "2026-12-20T10:02:00Z",
                id: action,
                type: "createCard",
              },
              { data: {}, date: "soon", id: WORDS, type: "createCard" },
              // From before what was asked for.
              {
                data: { card: { id: card } },
                date: "2026-12-20T09:00:00Z",
                id: newId(),
                type: "createCard",
              },
              "nothing",
              {
                data: {
                  card: { id: card, idList: 3 },
                  list: WORDS,
                  old: WORDS,
                },
                date: "2026-12-20T12:01:00.123+02:00",
                id: action,
                idMemberCreator: null,
                type: "updateCard",
              },
            ],
            status: 200,
          }
        : undefined;
    },
  });
  const { first: board } = add("work");
  await look();
  clock.later(MINUTE);
  odd = "actions";
  const { looks } = await look();
  assert.deepEqual(looks?.[0]?.codes, ["unreadable"]);
  assert.deepEqual(take(), [
    {
      account: "work",
      at: "2026-12-20T10:01:00.123Z",
      board_id: board.id,
      card_id: card,
      event_id: `work/${card}/${action}`,
      kind: "changed",
    },
  ]);
  odd = "boards";
  const listed = await look();
  assert.deepEqual(listed.looks?.[0]?.codes, ["unreadable"]);
});

test("a full page with no time in it leaves the board where it stands", async () => {
  let odd = false;
  const { add, clock, look, take } = world({
    instead: ({ path }) =>
      odd && path !== BOARDS
        ? { body: Array.from({ length: 50 }, () => ({})), status: 200 }
        : undefined,
  });
  const { first: board } = add("work");
  await look();
  clock.later(MINUTE);
  const made = board.act("createCard", newId());
  odd = true;
  const { looks, more } = await look();
  assert.deepEqual(looks?.[0]?.said, ["board_failed"]);
  assert.equal(more, false);
  odd = false;
  clock.later(HOUR);
  await look();
  toldOnce(take(), [made]);
});

test("Trello's limit fails the look with the wait it asked for, and holds one account alone", async () => {
  let limited = false;
  const { add, clock, look, run, take } = world({
    instead: ({ account, path }) =>
      limited && account === "work" && path === BOARDS
        ? { body: null, headers: { "retry-after": "120" }, status: 429 }
        : undefined,
  });
  const { first: work } = add("work");
  await look();
  limited = true;
  const failure = await run(Effect.flip(call(cardEvents.spec, {})));
  assert.ok(failure._tag === "PollFailed");
  assert.equal(failure.retry_after_ms, 120_000);

  const { first: home } = add("home", BOB);
  await look();
  clock.later(MINUTE);
  const waits = work.act("createCard", newId());
  const goes = home.act("createCard", newId());
  const { looks } = await look();
  assert.ok(looks?.find(({ key }) => key === "work")?.failed !== undefined);
  toldOnce(take(), [goes]);
  limited = false;
  await look();
  toldOnce(take(), [waits]);
});

test("the limit in the middle of a look keeps what was read, and nothing is asked before its wait is over", async () => {
  let left = Number.POSITIVE_INFINITY;
  let ahead = 0;
  const { add, clock, look, sent, take } = world({
    ahead: () => ahead,
    instead: ({ account, path }) => {
      if (path === BOARDS || account !== "work") {
        return;
      }
      left -= 1;
      return left < 0
        ? { body: null, headers: { "retry-after": "600" }, status: 429 }
        : undefined;
    },
  });
  const { boards } = add("work", ADA, 4);
  const { first: home } = add("home", BOB);
  await look();
  clock.later(MINUTE);
  const done = boards.map((board) => board.act("createCard", newId()));
  left = 2;
  sent.splice(0);
  const { looks, more } = await look();
  assert.deepEqual(looks?.find(ofWork)?.said, ["limit_reached"]);
  assert.equal(more, false);
  const asked = () =>
    sent.splice(0).filter(({ account }) => account === "work").length;
  // The list, two boards, and the one refused: nothing is asked after a refusal.
  assert.equal(asked(), 4);
  assert.equal(take().length, 2);

  // Another account with much to read has everybody looked at a second later.
  left = Number.POSITIVE_INFINITY;
  const theirs = home.act("createCard", newId());
  ahead = 599_000;
  const waiting = await look();
  assert.deepEqual(waiting.looks?.find(ofWork)?.said, ["still_waiting"]);
  assert.equal(asked(), 0);
  toldOnce(take(), [theirs]);
  ahead = 601_000;
  await look();
  toldOnce(take(), done.slice(2));
});

test("when no board answers, the wait Trello asked for is kept", async () => {
  let ahead = 0;
  let down = true;
  const { add, clock, look, sent, take } = world({
    ahead: () => ahead,
    instead: ({ path }) =>
      down && path !== BOARDS
        ? { body: null, headers: { "retry-after": "300" }, status: 503 }
        : undefined,
  });
  const { boards } = add("work", ADA, 2);
  await look();
  clock.later(MINUTE);
  const done = boards.map((board) => board.act("createCard", newId()));
  await look();
  down = false;
  sent.splice(0);
  ahead = 299_000;
  await look();
  assert.equal(sent.length, 0);
  ahead = 301_000;
  await look();
  toldOnce(take(), done);
});

test("a board with much to read takes a list and a page a look, and no quiet board's turn", async () => {
  const { add, clock, lookOn, look, sent, take } = world();
  const { first: busy } = add("work", ADA, 5);
  await look();
  clock.later(HOUR);
  // Each board had its first turn.
  await look();
  const done = many(120, () => {
    clock.later(1);
    return busy.act("createCard", newId());
  });
  for (const check of ["the first", "the one after"]) {
    sent.splice(0);
    // oxlint-disable-next-line no-await-in-loop -- one check after the other.
    await lookOn();
    assert.equal(sent.length, 13, check);
  }
  toldOnce(take(), done);
});

test("boards somebody works on all the time are read once a round, and a quiet one has its turn", async () => {
  const { add, clock, look, lookOn, take } = world();
  const { boards } = add("work", ADA, 6);
  const [quiet, , ...busy] = boards;
  assert.ok(quiet !== undefined);
  quiet.still(null);
  await look();
  const work = workOn(clock, busy);
  for (let passed = 0; passed < 10 * MINUTE; passed += 1) {
    work();
  }
  await lookOn(work);
  const told = quiet.act("createCard", newId());
  for (const _ of boards) {
    for (let passed = 0; passed < MINUTE; passed += 1) {
      work();
    }
    // oxlint-disable-next-line no-await-in-loop -- one check after another.
    assert.ok((await lookOn(work)) <= 20);
  }
  assert.ok(take().some(({ event_id }) => event_id.endsWith(told.id)));
});

test("a wait Trello does not name is a minute, and none holds the account for longer than an hour", async () => {
  let ahead = 0;
  let left = Number.POSITIVE_INFINITY;
  let retryAfter = "";
  const { add, clock, look, sent } = world({
    ahead: () => ahead,
    instead: ({ path }) => {
      left -= path === BOARDS ? 0 : 1;
      return left < 0
        ? {
            body: null,
            headers: retryAfter === "" ? {} : { "retry-after": retryAfter },
            status: 429,
          }
        : undefined;
    },
  });
  const { boards } = add("work", ADA, 2);
  /** Whether Trello is asked anything so many milliseconds after it refused the second board. */
  const isAskedAfter = async (ms: number) => {
    clock.later(HOUR);
    for (const board of boards) {
      board.act("createCard", newId());
    }
    left = 1;
    const { looks } = await look();
    assert.deepEqual(looks?.[0]?.said, ["limit_reached"]);
    left = Number.POSITIVE_INFINITY;
    sent.splice(0);
    ahead += ms;
    await look();
    const isAsked = sent.length > 0;
    ahead += 2 * HOUR * 1000;
    await look();
    return isAsked;
  };
  await look();
  assert.equal(await isAskedAfter(59_000), false);
  assert.equal(await isAskedAfter(61_000), true);
  retryAfter = "999999999";
  assert.equal(await isAskedAfter((HOUR - 1) * 1000), false);
  assert.equal(await isAskedAfter((HOUR + 1) * 1000), true);
  // The clock is set back: what is left of the wait makes no sense any more.
  assert.equal(await isAskedAfter(-30 * 24 * HOUR * 1000), true);
});

test("one board that fails while another's reading goes on holds nobody, and is asked once a round", async () => {
  let down = false;
  let ahead = 0;
  const { add, clock, look, lookOn, sent, take } = world({
    ahead: () => ahead,
    instead: ({ path }) =>
      down && isActionsOf(first, path)
        ? { body: null, headers: { "retry-after": "3600" }, status: 503 }
        : undefined,
  });
  const { boards, first } = add("work", ADA, 3);
  const [, second, third] = boards;
  assert.ok(second !== undefined && third !== undefined);
  await look();
  clock.later(HOUR);
  many(120, () => first.act("createCard", newId()));
  const started = await look();
  assert.equal(started.more, true);
  take();
  // The only one still being read: no other answers in this round.
  down = true;
  ahead += 1000;
  await look();
  ahead += MINUTE * 1000;
  clock.later(MINUTE);
  const other = second.act("createCard", newId());
  await look();
  toldOnce(take(), [other]);

  // Another with much to read makes a round of it: the one that fails has one turn in it.
  many(120, () => third.act("createCard", newId()));
  ahead += MINUTE * 1000;
  sent.splice(0);
  await lookOn();
  assert.equal(sent.filter(({ path }) => isActionsOf(first, path)).length, 1);
});

test("a round from before the clock was set back does not go on without end", async () => {
  let ahead = 0;
  const { add, clock, look, lookOn } = world({ ahead: () => ahead });
  const { boards } = add("work", ADA, 4);
  await look();
  const work = workOn(clock, boards);
  for (let passed = 0; passed < 10 * MINUTE; passed += 1) {
    work();
  }
  const started = await look();
  assert.equal(started.more, true);
  ahead = -30 * 24 * HOUR * 1000;
  assert.ok((await lookOn(work)) <= 40);
});

test("the wait one board's failure names does not hold the others", async () => {
  const { add, clock, look, sent } = world({
    instead: ({ path }) =>
      isActionsOf(first, path)
        ? { body: null, headers: { "retry-after": "600" }, status: 503 }
        : undefined,
  });
  const { first } = add("work", ADA, 2);
  await look();
  clock.later(MINUTE);
  await look();
  sent.splice(0);
  await look();
  assert.ok(sent.length > 0);
});

test("a board that fails while it has more to read keeps no quiet board from its turn", async () => {
  let down = false;
  const { add, clock, look, take } = world({
    instead: ({ path }) =>
      down && isActionsOf(busy, path) ? { body: null, status: 500 } : undefined,
  });
  const { boards, first: busy } = add("work", ADA, 3);
  await look();
  clock.later(HOUR);
  many(120, () => busy.act("createCard", newId()));
  const started = await look();
  assert.equal(started.more, true);
  down = true;
  take();
  const quiet = boards.slice(1).map((board) => {
    board.still(null);
    return board.act("createCard", newId());
  });
  for (const _ of [...quiet, "one more"]) {
    clock.later(MINUTE);
    // oxlint-disable-next-line no-await-in-loop -- one look after another.
    await look();
  }
  toldOnce(take(), quiet);
});

test("a second with more than a page is asked for alone", async () => {
  const { add, clock, lookOn, look, sent, take } = world();
  const { first: board } = add("work");
  await look();
  clock.later(HOUR);
  const early = board.act("createCard", newId());
  clock.later(HOUR);
  const at = clock.iso().replace(/\.\d+Z$/u, "Z");
  const done = many(60, () => board.act("createCard", newId()));
  await lookOn();
  toldOnce(take(), [early, ...done]);
  const crowded = sent.filter(({ query }) => query?.limit === "1000");
  assert.ok(crowded.length > 0);
  assert.ok(crowded.every(({ query }) => query?.since === at));
});

test("a board brought back within a day of going is read on, however long ago its turn was", async () => {
  let ahead = 0;
  const { add, clock, look, lookOn, take } = world({ ahead: () => ahead });
  const { boards, first } = add("work", ADA, 2);
  await look();
  await look();
  await look();
  first.still(null);
  const DAY = 86_400_000;
  // Nothing observed for two days; then something is done and the board archived at once.
  ahead = 2 * DAY;
  clock.later(48 * HOUR);
  const last = first.act("createCard", newId());
  // Longer than what every look reads again.
  clock.later(10 * MINUTE);
  boards.splice(boards.indexOf(first), 1);
  await look();
  ahead += DAY / 24;
  clock.later(HOUR);
  boards.push(first);
  await lookOn();
  await lookOn();
  toldOnce(take(), [last]);
  // Gone for longer, it is read from the last look on.
  const lost = first.act("createCard", newId());
  boards.splice(boards.indexOf(first), 1);
  await look();
  ahead += DAY + 1000;
  clock.later(25 * HOUR);
  await look();
  boards.push(first);
  await lookOn();
  await lookOn();
  assert.ok(!take().some(({ event_id }) => event_id.endsWith(lost.id)));
});

test("a board that is new to the account is read from the last look, one that comes back from where it stood", async () => {
  const { add, clock, look, take } = world();
  const { boards } = add("work", ADA, 2);
  await look();
  clock.later(HOUR);
  await look();
  await look();
  const [gone] = boards.splice(0, 1);
  assert.ok(gone !== undefined);
  clock.later(1);
  const last = gone.act("updateCard", newId(), { old: { closed: false } });
  const other = add("other", BOB).first;
  other.act("createCard", newId());
  clock.later(HOUR);
  await look();
  clock.later(HOUR);
  const fresh = other.act("createCard", newId());
  boards.push(gone, other);
  await look();
  toldOnce(
    take().filter(({ account }) => account === "work"),
    [last, fresh]
  );
});

test("only the accounts the settings name are looked at", async () => {
  const { add, look, sent } = world({ eventAccounts: ["home"] });
  add("work");
  add("home", BOB);
  await look();
  assert.deepEqual([...new Set(sent.map(({ account }) => account))], ["home"]);
});

test("an account name that means another person starts from now", async () => {
  const { add, clock, connected, look, take } = world();
  const { first: board } = add("work");
  await look();
  clock.later(MINUTE);
  board.act("createCard", newId());
  connected.change("work", { identity: { id: BOB, name: "bob" } });
  const { looks } = await look();
  assert.equal(looks?.[0]?.restarted, "account_changed");
  assert.deepEqual(take(), []);
});

test("a cursor that cannot be read starts from now, and says so", async () => {
  const { add, clock, look, state, take } = world();
  const { first: board } = add("work");
  await look();
  const slot = slotOf("work");
  const kept = Schema.decodeUnknownSync(
    Schema.Record(Schema.String, Schema.Json)
  )(state("state::get", slot)?.value);
  state("state::set", { ...slot, value: { ...kept, cursor: "nonsense" } });
  clock.later(MINUTE);
  board.act("createCard", newId());
  const { looks } = await look();
  assert.equal(looks?.[0]?.restarted, "token_dropped");
  assert.deepEqual(take(), []);
});

test("no name, text or short link is in an event, a log line or what is kept", async () => {
  const { add, clock, kept, look, raised } = world();
  const { first: board } = add("work");
  await look();
  clock.later(MINUTE);
  board.act("commentCard", newId(), { list: { id: newId(), name: WORDS } });
  board.act("updateCard", newId(), { old: { desc: WORDS, name: WORDS } });
  board.act("deleteCard", newId());
  await look();
  assert.equal(raised.length, 3);
  const written = `${JSON.stringify(raised)}${kept("work")}`;
  assert.ok(written.includes("seen"));
  assert.ok(!written.includes(WORDS));
  assert.ok(!written.includes("wOrDs123"));
});

test("what is kept of an account goes when the person removes it, another account's stays", async () => {
  const { add, connected, look, run, state } = world();
  add("work");
  add("home", BOB);
  await look();
  // Whose they are is said by every look, not by the first alone.
  await look();
  const Listed = Schema.Struct({ keys: Schema.Array(Schema.String) });
  const keys = () =>
    Schema.decodeUnknownSync(Listed)(
      state("state::list_keys", { scope: "changes" })?.value
    ).keys.toSorted();
  assert.deepEqual(keys(), [...recordsOf("home"), ...recordsOf("work")]);
  connected.remove("work");
  await run(
    call(onAccountRemoved, {
      input: { account: "work", service: "trello", status: "removed" },
    })
  );
  assert.deepEqual(keys(), recordsOf("home"));
});
