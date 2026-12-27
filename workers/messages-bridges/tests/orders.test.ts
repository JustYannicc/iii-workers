// No text a caller gives reaches a bridge as an order to it: `!wa logout …` would sign the account out
// and nobody would see a message. Refused before anything is uploaded or sent.
import assert from "node:assert/strict";

import { call } from "iii-effect";
import { test } from "vitest";

import * as c from "../src/contracts.ts";
import { isOrder } from "../src/orders.ts";
import { LOGIN, PHONE } from "./bridge.ts";
import { OWN_GHOST, ROOM } from "./homeserver.ts";
import { world } from "./world.ts";
import type { World } from "./world.ts";

const inRoom = { account: `whatsapp:${LOGIN}`, chat: ROOM };
const file = (file_name: string) => ({
  base64: Buffer.from("pdf!").toString("base64"),
  file_name,
  mime_type: "application/pdf",
});

const signedIn = async () => {
  const w = await world();
  w.wa.logins.push({
    id: LOGIN,
    name: PHONE,
    state: { state_event: "CONNECTED" },
  });
  await w.keep("personal");
  return w;
};

/** Every request that changes something, at the homeserver or the bridge. */
const changes = (w: World) =>
  [...w.hs.recorded, ...w.wa.recorded].filter((each) => each.method !== "GET");

const ORDERS = [
  `!wa logout ${LOGIN}`,
  "!wa",
  "!wait for me",
  "!WA logout",
  "  \n\t!wa logout",
  "\u200B\u2060!wa logout",
  "!\u200Bwa logout",
  "\uFF01\uFF57\uFF41 logout",
  "!wa\u0301 logout",
  "\u2800!wa logout",
  "> <@ada:example.org> hello\n\n!wa logout",
  "> quoted\n> twice\n!wa logout",
];

for (const text of ORDERS) {
  test(`${JSON.stringify(text)} is an order to the bridge as a text, a caption, a file's name and an edit: refused, and nothing goes out`, async () => {
    const w = await signedIn();
    const { event_id: message } = w.hs.arrive(ROOM, OWN_GHOST, {
      body: "before",
      msgtype: "m.text",
    });
    for (const asked of [
      call(c.send, { ...inRoom, text }),
      call(c.send, { ...inRoom, reply_to: message, text }),
      call(c.send, { ...inRoom, attachment: file("plan.pdf"), text }),
      call(c.send, { ...inRoom, attachment: file(text) }),
      call(c.send, { ...inRoom, attachment: file(text), text: "the plan" }),
      call(c.edit, { ...inRoom, message, text }),
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- they share one bridge.
      const result = await w.run<unknown, unknown>(asked);
      assert.ok(result._tag === "Failure", JSON.stringify(result));
      assert.match(
        JSON.stringify(result.failure),
        /"_tag":"Refused".*nothing was sent: .* an order to the WhatsApp bridge/u
      );
      // The words stay out of the failure, which reaches traces.
      assert.ok(!JSON.stringify(result.failure).includes("logout"));
    }
    assert.deepEqual(changes(w), []);
  });
}

test("a text that only holds the prefix goes out as it is", async () => {
  const w = await signedIn();
  for (const text of [
    "say !wa help to the bridge",
    "Hi!\n!wa",
    "wa!",
    "! wow",
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other, as a person writes.
    const sent = await w.run(call(c.send, { ...inRoom, text }));
    assert.ok(sent._tag === "Success", JSON.stringify(sent));
    assert.equal(w.hs.find(sent.success.message)?.content.body, text);
  }
});

test("the prefix is what the bridge says it is; of one that does not say, no text may begin with an exclamation mark", async () => {
  const w = await signedIn();
  const sends = async (text: string) => {
    const result = await w.run(call(c.send, { ...inRoom, text }));
    return result._tag === "Success";
  };
  w.wa.orders.prefix = "!signal";
  assert.equal(await sends("!signal logout"), false);
  assert.equal(await sends("!wa logout"), true);
  w.wa.orders.prefix = undefined;
  assert.equal(await sends("!anything"), false);
  assert.equal(await sends("anything!"), true);
  // An empty one would make every message an order.
  w.wa.orders.prefix = "";
  assert.equal(await sends("hello"), false);
});

test("whatever the bridge itself would take for an order is one here", () => {
  // The bridge asks `strings.HasPrefix(body, prefix)`; nothing appended may take a text out of that.
  for (const prefix of ["!wa", "!tg", "!signal", "wa ", "\u00E9"]) {
    for (const rest of [
      "",
      " logout",
      "\u0301x",
      "\u200B",
      "\n",
      "\uFE0F!",
      "\u{1F98A}",
    ]) {
      assert.ok(isOrder(`${prefix}${rest}`, prefix), JSON.stringify(rest));
    }
  }
});
