import assert from "node:assert/strict";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

import { Schema } from "effect";
import { onTestFinished, test } from "vitest";

import type { HeldCall } from "../src/decide/gate.ts";
import { heldId } from "../src/decide/place.ts";
import { decideWorld, fromPhone, held, link, tokenOf } from "./decide-world.ts";

const MINUTE = 60_000;
const session = `out_${"0a".repeat(16)}`;
const callId = `outc_${"1b".repeat(16)}`;
const outsideLink = `/decide/${heldId(session, callId)}`;
const { asked_by: _title, ...call } = held;
const outside = (more: Partial<HeldCall> = {}): HeldCall => ({
  ...call,
  asked_by: "Example agent",
  asked_by_id: "example-7f3a",
  expires_at: Date.now() + 24 * 60 * MINUTE,
  function_call_id: callId,
  held_by: "mcp-server",
  last_heard_at: Date.now(),
  outside_chat: true,
  pending_at: Date.now() - 3 * MINUTE,
  session_id: session,
  ...more,
});

const world = async (first?: HeldCall) => {
  const made = await decideWorld(first);
  onTestFinished(made.close);
  return {
    ...made,
    /** What a page says, by its address. */
    read: async (to?: string) => {
      const { html } = await made.open(to);
      return html;
    },
  };
};
const Kept = Schema.fromJsonString(
  Schema.Record(
    Schema.String,
    Schema.Struct({
      function_call_id: Schema.String,
      seen: Schema.Int,
      session_id: Schema.String,
    })
  )
);

test("a call from outside names what the engine knows apart from what the caller only says, before any button", async () => {
  const { gate, open } = await world(outside());
  // Even where the gate would offer it.
  gate.mayAlways = true;
  const { html, status } = await open(outsideLink);
  assert.equal(status, 200);
  for (const text of [
    "Another program asks with a key, not iii&#39;s own agent",
    "<dt>Came in through</dt><dd>mcp-server</dd>",
    "<dt>Name it gave, not checked</dt><dd>“Example agent”</dd>",
    "<dt>Key it named, not checked</dt><dd>“example-7f3a”</dd>",
    "<dt>Asked</dt><dd>3 minutes ago</dd>",
    "<dt>Function</dt><dd>chat::send</dd>",
    "<dt>Account</dt><dd>Work</dd>",
    "<dt>to</dt><dd>#team</dd>",
  ]) {
    const at = html.indexOf(text);
    assert.ok(at > 0 && at < html.indexOf("<form"), text);
  }
  assert.match(html, /value="allow"/u);
  assert.ok(!html.includes('value="always"'));
  assert.ok(!html.includes("<dt>Asked by</dt>"));
  assert.ok(!html.includes("hasn&#39;t asked about it"));
  assert.ok(!html.includes(session));
});

test("an answer that would cover later calls is refused for one from outside", async () => {
  const { answer, gate, open } = await world(outside());
  gate.mayAlways = true;
  const { html } = await open(outsideLink);
  const refused = await answer(tokenOf(html), "always");
  assert.equal(refused.status, 403);
  assert.deepEqual(gate.told, []);
});

test("no name a caller chooses passes for a chat, for iii or for more of the page", async () => {
  const name = `iii\n</dd><button name="decision" value="allow">\u202E${"x".repeat(500)}`;
  const { gate, open } = await world(outside({ asked_by: name }));
  const { html } = await open(outsideLink);
  assert.ok(html.includes("“iii &lt;/dd&gt;&lt;button"));
  assert.ok(html.includes("[U+202E]"));
  assert.ok(html.includes("[cut: too long to show]”"));
  assert.equal(html.match(/<button/gu)?.length, 2);
  // Its id alone is enough, should the gate's mark be missing.
  const { outside_chat: _mark, ...unmarked } = outside();
  gate.calls = [unmarked];
  const shown = await open(outsideLink);
  assert.match(shown.html, /Name it gave, not checked/u);
  const list = await open("/decide");
  assert.match(
    list.html,
    /Send a message to #team \(asked with a key, not by iii&#39;s own agent\)/u
  );
});

test("what the gate does not state is said as not stated", async () => {
  const {
    asked_by: _name,
    asked_by_id: _key,
    held_by: _through,
    ...bare
  } = outside();
  const { open } = await world(bare);
  const { html } = await open(outsideLink);
  assert.match(html, /Came in through<\/dt><dd>Not stated/u);
  assert.match(html, /Name it gave, not checked<\/dt><dd>None/u);
});

test("the page says when whoever asked has gone quiet, and still takes an answer", async () => {
  const { open } = await world(
    outside({ last_heard_at: Date.now() - 12 * MINUTE })
  );
  const { html } = await open(outsideLink);
  assert.match(
    html,
    /The agent hasn&#39;t asked about it for 12 minutes\. The call would still run\./u
  );
  assert.match(html, /value="allow"/u);
});

test("an Allow of a call from outside says that it runs, and a Deny that it will not", async () => {
  const { answer, gate, read } = await world(outside());
  const allowed = await answer(tokenOf(await read(outsideLink)), "allow");
  assert.match(allowed.html, /This one call is running now/u);
  assert.ok(!allowed.html.includes("conversation"));
  assert.deepEqual(gate.released, [callId]);
  gate.calls = [outside()];
  const denied = await answer(tokenOf(await read(outsideLink)), "deny");
  assert.match(denied.html, /It will not run/u);
});

test("while it runs it takes no answer and is listed as running", async () => {
  const { open, read } = await world(outside({ approved: true }));
  const { html } = await open(outsideLink);
  assert.match(html, /allowed and is running/u);
  assert.ok(!html.includes("<button"));
  assert.match(await read("/decide"), /Allowed, running now/u);
});

test("a question this page does not know can only be denied", async () => {
  const { open } = await world(outside({ about: "question" }));
  const { html } = await open(outsideLink);
  assert.ok(!html.includes('value="allow"'));
  assert.match(html, /value="deny"/u);
});

test("a link to a call that is gone says what became of it", async () => {
  const { gate, open } = await world(outside());
  await open(outsideLink);
  gate.calls = [];
  const cases = [
    ["done", /It was allowed, and it ran/u],
    ["refused", /It was not allowed.*Nothing ran/su],
    ["expired", /Nobody answered in time.*Nothing ran/su],
    ["withdrawn", /It was taken back.*Nothing ran/su],
    ["lost", /A restart ended it.*Nothing ran.*has to ask again/su],
    ["may_have_run", /Not known whether it ran/u],
    ["running", /allowed and is running/u],
    ["waiting", /It is waiting/u],
    ["something_new", /Not known what became of it/u],
    ["constructor", /Not known what became of it/u],
  ] as const;
  for (const [state, says] of cases) {
    gate.outcomes = {
      [callId]: { ended_at: Date.now() - 2 * MINUTE, held_at: 0, state },
    };
    // oxlint-disable-next-line no-await-in-loop -- one gate, in one state after the other.
    const { html } = await open(outsideLink);
    assert.match(html, says, state);
    assert.ok(!html.includes('name="decision"'), state);
    assert.ok(!html.includes("Example") && !html.includes("chat::send"), state);
  }
  gate.outcomes = {};
  const forgotten = await open(outsideLink);
  assert.equal(forgotten.status, 404);
  assert.match(forgotten.html, /If it was allowed, it may have run/u);
  gate.down = true;
  const silent = await open(outsideLink);
  assert.equal(silent.status, 503);
});

test("a call from a chat that is gone is explained too, without claiming that nothing ran", async () => {
  const { gate, open, read } = await world();
  // Its link was made by the list, and never opened while it waited.
  await open("/decide");
  gate.calls = [];
  for (const [state, says] of [
    ["released", /It was allowed.*in the agent&#39;s conversation/su],
    ["refused", /part of it may already have run/u],
    ["ended", /It ended before anyone decided/u],
  ] as const) {
    gate.outcomes = { c_1: { held_at: 0, state } };
    // oxlint-disable-next-line no-await-in-loop -- one gate, in one state after the other.
    assert.match(await read(), says, state);
  }
});

test("a gate that can't say what became of a call leaves the page as it was", async () => {
  const { gate, open } = await world();
  await open();
  gate.calls = [];
  const { html, status } = await open();
  assert.equal(status, 404);
  assert.match(html, /This is no longer waiting/u);
});

test("without a session a link says the same whether its call waits, is gone or never was", async () => {
  const { gate, open, send } = await world(outside());
  await open(outsideLink);
  const asStranger = async (to: string) => {
    const { html, status } = await send("GET", to, {
      ...fromPhone,
      cookie: "",
    });
    // What differs each time by itself: the token, the challenge and the link that was asked for.
    return `${status} ${html.replaceAll(/value="[^"]*"|data-passkey="[^"]*"/gu, "")}`;
  };
  const waiting = await asStranger(outsideLink);
  gate.calls = [];
  gate.outcomes = { [callId]: { held_at: 0, state: "done" } };
  assert.equal(await asStranger(outsideLink), waiting);
  assert.equal(await asStranger(`/decide/${"0".repeat(32)}`), waiting);
  assert.match(waiting, /^401 /u);
});

test("what is kept for links holds two ids and a time, for this user alone, and a damaged file stops nothing", async () => {
  const { folder, gate, open, read } = await world();
  await open();
  const file = path.join(folder, "links.json");
  const [[id, kept] = ["", undefined], ...more] = Object.entries(
    Schema.decodeUnknownSync(Kept, { onExcessProperty: "error" })(
      readFileSync(file, "utf-8")
    )
  );
  assert.equal(`/decide/${id}`, link);
  assert.deepEqual([kept?.session_id, kept?.function_call_id], ["s_1", "c_1"]);
  assert.deepEqual(more, []);
  assert.equal(statSync(file).mode % 0o1000, 0o600);
  writeFileSync(file, "{");
  const shown = await open();
  assert.equal(shown.status, 200);
  gate.calls = [];
  gate.outcomes = { c_1: { held_at: 0, state: "released" } };
  assert.match(await read(), /It was allowed/u);
});
