// An edit or a deletion changes the message the person was shown, and only one they sent: the hub
// reads it after the approval and holds its sender, its time and how its text begins to the call.
import assert from "node:assert/strict";

import { Effect, Result } from "effect";
import { call, CallFailed } from "iii-effect";
import { afterAll, beforeEach, test, vi } from "vitest";

import * as c from "../src/contracts.ts";
import {
  AGENT,
  CAPTIONED,
  CLOSED_WORDS,
  CONSOLE,
  DELETED,
  MINE,
  PICTURE,
  saysNothingClosed,
  SENT_AT,
  textOfMine,
  twoNetworks,
} from "./support/two-networks.ts";
import type { Caller } from "./support/two-networks.ts";

const OPEN = {
  chat: "mix:open-1",
  from: "mix:wa",
  message: MINE,
  message_text: textOfMine("wa"),
  network: "WhatsApp",
  recipients: "Ada (+15550100)",
  sent_at: SENT_AT,
  to: "Ada 1",
};
const { message_text: _text, ...unsaid } = OPEN;
const CLOSED_CHAT = {
  ...unsaid,
  chat: "mix:closedroom-1",
  from: "mix:tg",
  network: "telegram",
  recipients: "Quagga (+15550177)",
  to: "Zebra club 1",
};

// A minute after the message was sent, when the network still takes both.
beforeEach(() => {
  vi.setSystemTime(Date.parse(SENT_AT) + 60_000);
});
afterAll(() => {
  vi.useRealTimers();
});

type Shown = typeof c.remove.input.Type;

/** An edit and a deletion of what `shown` says, both approved, and what reached the backend. */
const changing = async (shown: Shown, who: Caller = AGENT) => {
  const world = twoNetworks();
  const { events, gate } = world;
  const edited = { ...shown, text: "at nine" };
  gate.allow(c.edit, edited, "s_1");
  gate.allow(c.remove, shown, "s_1");
  const answers = await world.run(
    Effect.all([
      Effect.result(world.as(who, (sent) => call(c.edit, edited, sent))),
      Effect.result(world.as(who, (sent) => call(c.remove, shown, sent))),
    ])
  );
  const written = world.asked.filter(({ id }) =>
    /::(?:edit|delete)$/u.test(id)
  );
  return { answers, events, written };
};

/** That neither was done, since the call shows another `field` than the message has: what it has. */
const refusedFor = async (shown: Shown, field: string) => {
  const { answers, events, written } = await changing(shown);
  assert.deepEqual(written, []);
  const [edit, removal] = answers.map((answer) => {
    assert.ok(Result.isFailure(answer), JSON.stringify(answer));
    assert.ok(
      answer.failure instanceof c.NotWhatWasShown,
      JSON.stringify(answer.failure)
    );
    assert.equal(answer.failure.field, field);
    return answer.failure;
  });
  assert.ok(edit !== undefined && removal !== undefined);
  assert.equal(edit.actual, removal.actual);
  return { actual: edit.actual, events, failures: [edit, removal] };
};

test("the person's own message is changed when the call shows it, and the backend gets only what it takes", async () => {
  for (const message_text of [
    OPEN.message_text,
    // The thirtieth is a blank, which counts.
    OPEN.message_text.slice(0, 30),
    ` ${OPEN.message_text}\n`,
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one hub at a time.
    const { answers, written } = await changing({ ...OPEN, message_text });
    assert.ok(answers.every(Result.isSuccess), JSON.stringify(answers));
    const sent = { account: "wa", chat: "open-1", message: MINE };
    assert.deepEqual(
      written.map(({ input }) => input),
      [{ ...sent, text: "at nine" }, sent]
    );
  }
});

test("a message somebody else sent is neither edited nor deleted, though the person said yes", async () => {
  vi.setSystemTime("2026-12-01T10:05:00.000Z");
  const { actual } = await refusedFor(
    {
      ...OPEN,
      message: "open-1-m0",
      message_text: "parcel open-1-m0",
      sent_at: "2026-12-01T10:04:00.000Z",
    },
    "message"
  );
  assert.equal(actual, "not the person's own, as far as the network says");
});

test("a change that comes too late spends no approval, though the person said yes in time", async () => {
  const world = twoNetworks();
  const { gate } = world;
  const input = { ...OPEN, text: "at nine" };
  gate.allow(c.edit, input, "s_1");
  vi.setSystemTime(Date.parse(SENT_AT) + 16 * 60_000);
  const failed = await world.run(
    Effect.flip(world.as(AGENT, (sent) => call(c.edit, input, sent)))
  );
  assert.ok(failed instanceof CallFailed, JSON.stringify(failed));
  assert.equal(failed.code, "invalid_input");
  assert.match(
    failed.message,
    /WhatsApp changes a message only within 15 min/u
  );
  assert.equal(gate.size, 1);
  assert.deepEqual(gate.asked, []);
  assert.deepEqual(world.asked, []);
});

test("a deleted message is not changed again", async () => {
  const { actual } = await refusedFor(
    { ...unsaid, message: DELETED },
    "message"
  );
  assert.equal(actual, "a deleted one");
});

test("a time or a text the message does not have is refused, and what it has is said", async () => {
  const time = await refusedFor(
    { ...OPEN, sent_at: "2026-12-01T10:50:01.000Z" },
    "sent_at"
  );
  assert.equal(time.actual, SENT_AT);
  for (const shown of [
    { ...OPEN, message_text: "parcel is lost" },
    // Too little to tell it by.
    { ...OPEN, message_text: "parcel" },
    { ...OPEN, message_text: "" },
    // An agent may read this network, so the person is told what the message says.
    unsaid,
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one hub at a time.
    const { actual } = await refusedFor(shown, "message_text");
    assert.ok(actual.length >= 30 && OPEN.message_text.startsWith(actual));
  }
});

test("a message without text is shown as one", async () => {
  for (const shown of [
    { ...unsaid, message: PICTURE },
    { ...unsaid, message: PICTURE, message_text: "" },
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one hub at a time.
    const { answers, written } = await changing(shown);
    // The backend edits plain text only; the deletion goes through.
    assert.deepEqual(
      answers.map(({ _tag }) => _tag),
      ["Failure", "Success"]
    );
    assert.equal(written.length, 2);
  }
  await refusedFor(
    { ...unsaid, message: PICTURE, message_text: "a picture" },
    "message_text"
  );
});

/** A deletion of what `shown` says, approved: how it ended, and whether the backend was asked. */
const deleting = async (shown: Shown) => {
  const { answers, events, written } = await changing(shown);
  const [, removed] = answers;
  return {
    events,
    failure: Result.isFailure(removed) ? removed.failure : undefined,
    reached: written.some(({ id }) => id.endsWith("::delete")),
  };
};

test("a deletion that does not say what goes with the message is refused, and told what does", async () => {
  const captioned = {
    ...OPEN,
    message: CAPTIONED,
    message_kind: "image",
  } as const;
  const { message_kind: _kind, ...silent } = captioned;
  const { message_text: _caption, ...bare } = silent;
  const whole = await deleting(captioned);
  const words = await deleting({ ...OPEN, message_kind: "text" });
  assert.deepEqual([whole.reached, words.reached], [true, true]);
  for (const [shown, field, actual] of [
    [silent, "message_kind", "image"],
    [{ ...captioned, message_kind: "file" }, "message_kind", "image"],
    // An agent may read this network, so the person is told both.
    [bare, "message_text", undefined],
    // Text alone.
    [{ ...OPEN, message_kind: "image" }, "message_kind", "text"],
    [{ ...captioned, message_kind: "text" }, "message_kind", "image"],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one hub at a time.
    const { failure, reached } = await deleting(shown);
    assert.ok(failure instanceof c.NotWhatWasShown, JSON.stringify(failure));
    assert.equal(failure.field, field);
    assert.equal(failure.actual, actual ?? failure.actual);
    assert.equal(reached, false);
  }
});

test("on a closed network a call that gives the text or the kind is refused alike, right or wrong, and the message is not read", async () => {
  const captioned = { ...CLOSED_CHAT, message: CAPTIONED };
  const silent = await deleting(captioned);
  assert.equal(silent.reached, true);
  const told: string[] = [];
  for (const shown of [
    { message_text: textOfMine("tg") },
    { message_text: "a guess" },
    { message_kind: "image" },
    { message_kind: "voice" },
    { message_kind: "image", message_text: textOfMine("tg") },
  ] as const) {
    const { as, asked, events, gate, run } = twoNetworks();
    const input = { ...captioned, ...shown };
    gate.allow(c.remove, input, "s_1");
    // oxlint-disable-next-line no-await-in-loop -- one hub at a time.
    const failure = await run(
      Effect.flip(as(AGENT, (sent) => call(c.remove, input, sent)))
    );
    told.push(JSON.stringify(failure));
    // The chat was looked up, never the message, and nothing was done.
    assert.deepEqual(
      asked.map(({ id }) => id),
      ["messages-mix::chats::get"]
    );
    saysNothingClosed(JSON.stringify(failure), events, CLOSED_WORDS);
  }
  const [first = ""] = told;
  assert.match(first, /"Refused".*leave out message_text and message_kind/u);
  assert.deepEqual([...new Set(told)], [first]);
  // An edit is told the same.
  const { answers, written } = await changing({
    ...captioned,
    message_text: textOfMine("tg"),
  });
  assert.deepEqual(written, []);
  for (const answer of answers) {
    assert.ok(Result.isFailure(answer));
    assert.equal(JSON.stringify(answer.failure), first);
  }
});

test("on a network closed to agents the text may go unsaid, and a wrong word is not corrected", async () => {
  const { answers, events } = await changing(CLOSED_CHAT);
  assert.ok(answers.every(Result.isSuccess), JSON.stringify(answers));
  saysNothingClosed(JSON.stringify(answers), events, CLOSED_WORDS);
  for (const [field, shown] of [
    ["sent_at", { ...CLOSED_CHAT, sent_at: "2026-12-01T10:50:01.000Z" }],
    ["message", { ...CLOSED_CHAT, message: "closedroom-1-m0" }],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one hub at a time.
    const wrong = await refusedFor(shown, field);
    assert.match(wrong.actual, /^not said: .*not allowed to read telegram/u);
    saysNothingClosed(
      JSON.stringify(wrong.failures),
      wrong.events,
      CLOSED_WORDS
    );
  }
});

test("until the settings are read a right call is asked for again, not to leave out what the person reads", async () => {
  const world = twoNetworks();
  world.now.stored = undefined;
  world.gate.allow(c.remove, OPEN, "s_1");
  const failed = await world.run(
    Effect.flip(world.as(AGENT, (sent) => call(c.remove, OPEN, sent)))
  );
  assert.match(JSON.stringify(failed), /make the same call again in a moment/u);
  assert.doesNotMatch(JSON.stringify(failed), /leave out/u);
});

/** What a caller of the closed chat is told of a message, but for the id they gave. */
const answered = async (message: string) => {
  const { failures } = await refusedFor({ ...CLOSED_CHAT, message }, "message");
  return JSON.stringify(failures).replaceAll(message, "");
};

test("on a closed network a deleted message and somebody else's get the same answer", async () => {
  assert.equal(await answered(DELETED), await answered("closedroom-1-m0"));
});

test("blanks in front of a word or two are no start of a message", async () => {
  const { actual } = await refusedFor(
    { ...OPEN, message_text: `${" ".repeat(140)}parcel is` },
    "message_text"
  );
  assert.ok(OPEN.message_text.startsWith(actual));
});

test("a console page, which can read every network, has to say the text", async () => {
  const { answers, written } = await changing(CLOSED_CHAT, CONSOLE);
  assert.ok(answers.every(Result.isFailure));
  assert.deepEqual(written, []);
});

/** A reaction to a message and a read mark up to it, both approved, and what reached the backend. */
const answering = async (
  shown: typeof c.markRead.input.Type & { readonly message: string }
) => {
  const world = twoNetworks();
  const { asked, events, gate } = world;
  const reaction = { ...shown, reaction: "👍" };
  gate.allow(c.react, reaction, "s_1");
  gate.allow(c.markRead, shown, "s_1");
  const answers = await world.run(
    Effect.all([
      Effect.result(world.as(AGENT, (sent) => call(c.react, reaction, sent))),
      Effect.result(world.as(AGENT, (sent) => call(c.markRead, shown, sent))),
    ])
  );
  const reached = (what: RegExp) =>
    asked.filter(({ id }) => what.test(id)).map(({ input }) => input);
  return {
    answers,
    events,
    read: reached(/::get$/u).length - reached(/::chats::get$/u).length,
    written: reached(/::(?:react|mark-read)$/u),
  };
};
const { sent_at: _sent, ...NAMED } = OPEN;

test("a reaction and a read mark are made when the message, whoever sent it, reads as the call shows it", async () => {
  const theirs = {
    ...NAMED,
    message: "open-1-m0",
    message_text: "parcel open-1-m0",
  };
  for (const shown of [
    NAMED,
    { ...NAMED, message_text: NAMED.message_text.slice(0, 30) },
    theirs,
    { ...NAMED, message: PICTURE, message_text: "" },
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one hub at a time.
    const { answers, written } = await answering(shown);
    assert.ok(answers.every(Result.isSuccess), JSON.stringify(answers));
    const sent = { account: "wa", chat: "open-1", message: shown.message };
    // The backend gets only what it takes.
    assert.deepEqual(written, [{ ...sent, reaction: "👍" }, sent]);
  }
});

test("a reaction or a read mark on a message that reads otherwise is refused, and what it says is told", async () => {
  for (const message_text of ["parcel is lost", "parcel", ""]) {
    // oxlint-disable-next-line no-await-in-loop -- one hub at a time.
    const { answers, written } = await answering({ ...NAMED, message_text });
    assert.deepEqual(written, []);
    for (const answer of answers) {
      assert.ok(Result.isFailure(answer), JSON.stringify(answer));
      assert.ok(
        answer.failure instanceof c.NotWhatWasShown,
        JSON.stringify(answer.failure)
      );
      assert.equal(answer.failure.field, "message_text");
      assert.ok(OPEN.message_text.startsWith(answer.failure.actual));
    }
  }
});

test("a deleted message is not one without text", async () => {
  const { answers, written } = await answering({
    ...NAMED,
    message: DELETED,
    message_text: "",
  });
  assert.deepEqual(written, []);
  for (const answer of answers) {
    assert.ok(Result.isFailure(answer), JSON.stringify(answer));
    assert.ok(
      answer.failure instanceof c.NotWhatWasShown,
      JSON.stringify(answer.failure)
    );
    assert.deepEqual(
      [answer.failure.field, answer.failure.actual],
      ["message", "a deleted one"]
    );
  }
});

test("a reaction or a read mark may leave the text unsaid, and then no message is read", async () => {
  const { message_text: _said, ...silent } = NAMED;
  const { answers, read, written } = await answering(silent);
  assert.ok(answers.every(Result.isSuccess), JSON.stringify(answers));
  assert.deepEqual([read, written.length], [0, 2]);
});

test("on a closed network a reaction or a read mark that gives the text is refused alike, right or wrong, and the message is not read", async () => {
  const { sent_at: _at, ...closed } = CLOSED_CHAT;
  const told: string[] = [];
  for (const message_text of [textOfMine("tg"), "a guess"]) {
    // oxlint-disable-next-line no-await-in-loop -- one hub at a time.
    const { answers, events, read, written } = await answering({
      ...closed,
      message_text,
    });
    assert.deepEqual([read, written], [0, []]);
    assert.ok(answers.every(Result.isFailure), JSON.stringify(answers));
    told.push(...answers.map((each) => JSON.stringify(each)));
    saysNothingClosed(JSON.stringify(answers), events, CLOSED_WORDS);
  }
  const [first = ""] = told;
  assert.match(first, /"Refused".*leave out message_text: /u);
  assert.deepEqual([...new Set(told)], [first]);
  const { answers } = await answering(closed);
  assert.ok(answers.every(Result.isSuccess), JSON.stringify(answers));
});
