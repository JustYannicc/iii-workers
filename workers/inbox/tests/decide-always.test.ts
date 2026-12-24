import assert from "node:assert/strict";
import path from "node:path";

import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { onTestFinished, test } from "vitest";

import { endOld, endOldForever } from "../src/decide/always-end.ts";
import { ago, endOf } from "../src/decide/always-page.ts";
import { ALWAYS_MS } from "../src/decide/always.ts";
import type { HeldCall } from "../src/decide/gate.ts";
import { decisionListener } from "../src/decide/listener.ts";
import { challengeOf } from "../src/decide/passkey-check.ts";
import {
  decideWorld,
  fromPage,
  fromPhone,
  held,
  tokenOf,
} from "./decide-world.ts";

const world = async (first?: HeldCall) => {
  const made = await decideWorld(first);
  onTestFinished(made.close);
  made.gate.mayAlways = true;
  return made;
};
const ALWAYS = 'value="always"';
const idsOf = (html: string) =>
  [...html.matchAll(/name="always" value="(?<id>[\da-f]{32})"/gu)].map(
    ({ groups }) => groups?.id ?? ""
  );
const granted = {
  function_id: "chat::send",
  granted_at: 1000,
  session_id: "s_1",
};

test("one answer allows the call and the function's later ones in its chat, and says before what that covers", async () => {
  const { answer, gate, open } = await world();
  const shown = await open();
  const said = shown.html.indexOf(
    "every later call of chat::send in this chat then runs without asking"
  );
  assert.ok(said > 0 && said < shown.html.indexOf(ALWAYS));
  assert.match(shown.html, /sends, buys or deletes something/u);
  assert.match(shown.html, /This lasts 12 hours at most, and less when you/u);
  const done = await answer(tokenOf(shown.html), "always");
  assert.match(done.html, /This one call was released/u);
  assert.match(done.html, /Later calls of this function in this chat run/u);
  assert.deepEqual(gate.released, ["c_1"]);
  assert.equal(gate.always.length, 1);
});

test("Allow once never asks for more, and an older page's wider answer reaches nothing new", async () => {
  const { answer, gate, open } = await world();
  const once = await open();
  const older = await open();
  await answer(tokenOf(once.html), "allow");
  assert.deepEqual(gate.always, []);
  gate.calls = [{ ...held, pending_at: 2000 }];
  const late = await answer(tokenOf(older.html), "always");
  assert.match(late.html, /that answer decided nothing/u);
  assert.deepEqual(gate.told, ["allow"]);
  assert.deepEqual(gate.always, []);
});

test("the wider answer is offered only where the gate takes it and all of the call is shown", async () => {
  const plain = await world();
  plain.gate.mayAlways = false;
  const hidden = await world({
    ...held,
    arguments: { note: "password: hunter2hunter2" },
  });
  await Promise.all(
    [plain, hidden].map(async ({ answer, gate, open }) => {
      const shown = await open();
      assert.ok(!shown.html.includes(ALWAYS));
      const forced = await answer(tokenOf(shown.html), "always");
      assert.equal(forced.status, 403);
      assert.deepEqual(gate.told, []);
    })
  );
});

test("when the wider answer did not take, the page does not say that it did", async () => {
  for (const [ends, says, words] of [
    ["lost", undefined, /isn(?:'|&#39;)t known either/u],
    ["refused", undefined, /ran nothing/u],
    [undefined, "settled", /Later calls of this function still ask/u],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- each case has a listener of its own.
    const { answer, gate, open } = await world();
    if (ends !== undefined) {
      gate.ends = ends;
    }
    if (says !== undefined) {
      gate.says = says;
    }
    // oxlint-disable-next-line no-await-in-loop -- as above.
    const shown = await open();
    // oxlint-disable-next-line no-await-in-loop -- as above.
    const told = await answer(tokenOf(shown.html), "always");
    assert.match(told.html, words);
    assert.ok(!told.html.includes("in this chat run without asking"));
  }
});

test("the list names chat, function and how long ago, and Take back ends exactly that one", async () => {
  const { gate, open, takeBack } = await world();
  const other = {
    ...granted,
    granted_at: Date.now(),
    namespace: "laptop",
    session_id: "s_2",
  };
  gate.calls = [];
  gate.always = [granted, other];
  const listed = await open("/decide");
  for (const text of [
    "Nothing is waiting",
    "Runs without asking",
    "chat::send",
    "Plan &lt;the&gt; week",
    "days ago",
    "Has no name",
    "just now",
    "<dt>Runs in</dt><dd>laptop</dd>",
    "the approval gate restarts",
  ]) {
    assert.ok(listed.html.includes(text), text);
  }
  assert.ok(!listed.html.includes("s_1"));
  const [first = "", second = ""] = idsOf(listed.html);
  assert.notEqual(first, second);
  const ended = await takeBack(first);
  assert.match(ended.html, /asks you again/u);
  assert.deepEqual(gate.always, [other]);
  // A second tap changes nothing and says so.
  const again = await takeBack(first);
  assert.match(again.html, /over already/u);
  assert.deepEqual(gate.always, [other]);
  await takeBack(second);
  const none = await open("/decide");
  assert.ok(!none.html.includes("Runs without asking"));
});

test("while the function has a second approval in that chat, taking one back does not say that it asks again", async () => {
  const { gate, open, takeBack } = await world();
  const second = { ...granted, granted_at: 2000, namespace: "default" };
  gate.always = [granted, second];
  const listed = await open("/decide");
  const [first = "", other = ""] = idsOf(listed.html);
  const one = await takeBack(first);
  assert.match(one.html, /still run without asking/u);
  assert.ok(!one.html.includes("asks you again"));
  const over = await takeBack(first);
  assert.ok(!over.html.includes("asks you again"));
  const both = await takeBack(other);
  assert.match(both.html, /asks you again/u);
  assert.deepEqual(gate.always, []);
});

test("a chat's title stands on a line of its own and is cut", async () => {
  const { gate, open } = await world();
  gate.always = [granted];
  gate.title = `Budget · allowed 3 days ago · runs in laptop ${"x".repeat(500)}`;
  const { html } = await open("/decide");
  assert.match(
    html,
    /<dt>Chat<\/dt><dd>Budget · allowed 3 days ago · runs in laptop x{70,80}…<\/dd>/u
  );
});

test("a Deny says that it ends no approval for the chat", async () => {
  const { answer, open } = await world();
  const shown = await open();
  const denied = await answer(tokenOf(shown.html), "deny");
  assert.match(denied.html, /for this call alone/u);
});

test("only this page's own button takes an approval back", async () => {
  const { gate, open, send, takeBack } = await world();
  gate.always = [granted];
  const listed = await open("/decide");
  const [id = ""] = idsOf(listed.html);
  const elsewhere = await takeBack(id, {
    ...fromPhone,
    ...fromPage,
    origin: "https://page.example.org",
  });
  assert.equal(elsewhere.status, 403);
  const stranger = await takeBack(id, fromPage);
  assert.equal(stranger.status, 403);
  const unnamed = await takeBack("");
  assert.equal(unnamed.status, 403);
  const read = await send("GET", "/decide/always", fromPhone);
  assert.equal(read.status, 404);
  assert.deepEqual(gate.always, [granted]);
});

test("what can't be read or ended is said, and what waits is still there", async () => {
  const { gate, open, takeBack } = await world();
  gate.always = [granted];
  const listed = await open("/decide");
  const [id = ""] = idsOf(listed.html);
  gate.silent.add("session::get");
  const unnamed = await open("/decide");
  assert.ok(unnamed.html.includes("Has no name"));
  gate.silent.add("approval::revoke-approve-always");
  const kept = await takeBack(id);
  assert.match(kept.html, /may still run without asking/u);
  gate.silent.add("approval::list-pending");
  const onlyAlways = await open("/decide");
  assert.equal(onlyAlways.status, 503);
  assert.equal(idsOf(onlyAlways.html).length, 1);
  gate.silent.delete("approval::list-pending");
  gate.silent.add("approval::list-approve-always");
  const unknown = await takeBack(id);
  assert.match(unknown.html, /may still run without asking/u);
  const unread = await open("/decide");
  assert.equal(unread.status, 200);
  assert.ok(unread.html.includes("Send a message to #team"));
  assert.match(unread.html, /Can(?:'|&#39;)t be read right now/u);
});

test("how long ago is told in its largest whole unit", () => {
  const minute = 60_000;
  for (const [passed, words] of [
    [-5, "just now"],
    [minute - 1, "just now"],
    [minute, "1 minute ago"],
    [59 * minute, "59 minutes ago"],
    [60 * minute, "1 hour ago"],
    [47 * 60 * minute, "1 day ago"],
    [48 * 60 * minute, "2 days ago"],
  ] as const) {
    assert.equal(ago(0, passed), words);
  }
});

test("for clicks in the browser the wider answer says what it covers", async () => {
  const { gate, open } = await world();
  gate.mayAlways = true;
  const other = await open();
  assert.ok(!other.html.includes("payment pages too"));
  gate.calls = [{ ...held, function_id: "browser::act" }];
  const click = await open();
  assert.match(
    click.html,
    /every click and key press on every website, payment pages too\. .*value="always"/u
  );
});

test("an approval for the rest of a chat ends by itself after twelve hours, and no other does", async () => {
  const { gate, open, runInside } = await world();
  const now = Date.now();
  const old = { ...granted, granted_at: now - ALWAYS_MS };
  const young = {
    ...granted,
    granted_at: now - ALWAYS_MS + 60_000,
    session_id: "s_2",
  };
  const elsewhere = { ...old, namespace: "other" };
  gate.always = [old, young, elsewhere];
  await runInside(endOld);
  assert.deepEqual(gate.always, [young]);
  // A gate that does not answer keeps it, and the next look ends it.
  gate.always = [old, young];
  gate.silent.add("approval::revoke-approve-always");
  await runInside(endOld);
  assert.deepEqual(gate.always, [old, young]);
  gate.silent.clear();
  await runInside(endOld);
  assert.deepEqual(gate.always, [young]);
  // One the gate refuses to end does not keep the next.
  gate.always = [{ ...old, session_id: "s_stuck" }, old, young];
  gate.stuck = "s_stuck";
  await runInside(endOld);
  assert.deepEqual(
    gate.always.map((each) => each.session_id),
    ["s_stuck", "s_2"]
  );
  gate.always = [young];
  const listed = await open("/decide");
  assert.ok(
    listed.html.includes(
      `<dt>Ends</dt><dd><time datetime="${new Date(young.granted_at + ALWAYS_MS).toISOString()}">`
    )
  );
});

test("the page says until when, before and after the wider answer", async () => {
  const { answer, open } = await world();
  const shown = await open();
  assert.match(shown.html, /This lasts 12 hours at most/u);
  const done = await answer(tokenOf(shown.html), "always");
  assert.match(
    done.html,
    /This ends <time datetime="[^"]+">in 12 hours<\/time>, or before/u
  );
  assert.match(endOf(0, ALWAYS_MS - 1), />in a moment</u);
  assert.match(endOf(0, ALWAYS_MS - 3 * 60_000), />in 3 minutes</u);
});

test("the worker ends old approvals from its start and then every minute, whoever opens the page", async () => {
  const { gate, place, runInside } = await world();
  const old = { ...granted, granted_at: Date.now() - ALWAYS_MS };
  gate.always = [old];
  const ended = Promise.withResolvers<undefined>();
  gate.onTakenBack = () => {
    ended.resolve(undefined);
  };
  const other = path.join(place.folder, "own", "page.sock");
  await runInside(() =>
    Effect.scoped(
      decisionListener({ ...place, socket: other }).pipe(
        Effect.andThen(
          Effect.promise(async () => {
            await ended.promise;
          })
        )
      )
    )
  );
  assert.deepEqual(gate.always, []);
  await runInside((key) =>
    Effect.gen(function* story() {
      gate.always = [{ ...old, granted_at: -ALWAYS_MS }];
      yield* Effect.forkScoped(endOldForever(key));
      yield* TestClock.adjust("1 second");
      assert.deepEqual(gate.always, []);
      gate.always = [{ ...old, granted_at: -ALWAYS_MS }];
      yield* TestClock.adjust("58 seconds");
      assert.equal(gate.always.length, 1);
      yield* TestClock.adjust("2 seconds");
      assert.deepEqual(gate.always, []);
    }).pipe(Effect.scoped, Effect.provide(TestClock.layer()))
  );
});

test("a wider answer the page never offered is refused, whatever was signed", async () => {
  const { answer, challengeFor, device, gate, open } = await world();
  gate.mayAlways = false;
  const shown = await open();
  const token = tokenOf(shown.html);
  assert.ok(!shown.html.includes(ALWAYS));
  assert.equal(challengeFor(token, "always"), "");
  // The very signature it would need, worked out by somebody who knows how it is made.
  const proof = device.sign(challengeOf(token, held, "always"));
  const seen = await answer(token, "always", undefined, proof);
  assert.equal(seen.status, 403);
  const hidden = { ...held, arguments: { note: "password: hunter2hunter2" } };
  gate.calls = [hidden];
  const cut = await open();
  const forced = await answer(
    tokenOf(cut.html),
    "allow",
    undefined,
    device.sign(challengeOf(tokenOf(cut.html), hidden, "allow"))
  );
  assert.equal(forced.status, 403);
  assert.deepEqual(gate.told, []);
});
