// A write the homeserver took, whose answer does not say so: it broke down, its answer was lost, or
// came in a shape this version does not know. Said as refused or unavailable, the message would be
// sent again, so it is `OutcomeUnknown`. A write that surely did nothing keeps its own failure.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import * as c from "../src/contracts.ts";
import { LOGIN, PHONE } from "./bridge.ts";
import { OWN_GHOST, ROOM } from "./homeserver.ts";
import type { OddAnswer } from "./homeserver.ts";
import { world } from "./world.ts";
import type { World } from "./world.ts";

const inRoom = { account: `whatsapp:${LOGIN}`, chat: ROOM };

const signedIn = async () => {
  const w = await world();
  w.wa.logins.push({
    id: LOGIN,
    name: PHONE,
    state: { state_event: "CONNECTED" },
  });
  await w.keep("personal");
  // The account's own, which it can edit and delete.
  const { event_id: message } = w.hs.arrive(ROOM, OWN_GHOST, {
    body: "a private word",
    msgtype: "m.text",
  });
  return { message, w };
};

/** How many requests that change something the homeserver got. */
const writes = (w: World) =>
  w.hs.recorded.filter((each) => each.method !== "GET").length;

const WRITES = [
  {
    ask: (message: string) =>
      call(c.send, { ...inRoom, reply_to: message, text: "hi" }).pipe(
        Effect.as({ done: true as const })
      ),
    name: "a message",
    path: /\/send\/m\.room\.message\//u,
  },
  {
    ask: (message: string) => call(c.edit, { ...inRoom, message, text: "hi" }),
    name: "an edit",
    path: /\/send\/m\.room\.message\//u,
  },
  {
    ask: (message: string) =>
      call(c.react, { ...inRoom, message, reaction: "❤️" }),
    name: "a reaction",
    path: /\/send\/m\.reaction\//u,
  },
  {
    ask: (message: string) => call(c.remove, { ...inRoom, message }),
    name: "an unsent message",
    path: /\/redact\//u,
  },
  {
    ask: (message: string) => call(c.markRead, { ...inRoom, message }),
    name: "a read receipt",
    path: /\/read_markers$/u,
  },
] as const;

const ANSWERS: readonly {
  readonly answer: OddAnswer;
  readonly how: string;
  readonly reason: RegExp;
}[] = [
  {
    answer: { status: 200, text: "<html>done</html>" },
    how: "is not JSON",
    reason: /not JSON$/u,
  },
  {
    answer: { status: 200, text: '["done"]' },
    how: "has another shape",
    reason: /in a shape this version does not know$/u,
  },
  {
    answer: { status: 200, text: "" },
    how: "is empty",
    reason: /in a shape this version does not know$/u,
  },
  {
    answer: { status: 500, text: '{"errcode":"M_UNKNOWN","error":"to Alice"}' },
    how: "says it broke down",
    reason: /it answered 500 \(M_UNKNOWN\)$/u,
  },
  { answer: "lost", how: "is lost", reason: /\(TypeError\)$/u },
];

for (const { ask, name, path } of WRITES) {
  for (const { answer, how, reason } of ANSWERS) {
    test(`${name} the homeserver took, whose answer ${how}, is not said to have failed`, async () => {
      const { message, w } = await signedIn();
      w.hs.odd.with = { answer, path };
      const result = await w.run(ask(message));
      // Asked once: a second try would be a second message.
      assert.equal(writes(w), 1);
      // Marking read has nothing in its answer to read, so any JSON, or none, says it is done.
      if (name === "a read receipt" && /shape/u.test(reason.source)) {
        assert.equal(result._tag, "Success");
        return;
      }
      assert.ok(
        result._tag === "Failure" && result.failure._tag === "OutcomeUnknown",
        JSON.stringify(result)
      );
      assert.match(result.failure.reason, reason);
      // The server's own words stay out of the failure.
      assert.ok(!JSON.stringify(result.failure).includes("Alice"));
    });
  }
}

test("a write that surely did nothing keeps its failure: refused, held off, or never asked", async () => {
  const { w } = await signedIn();
  const sending = call(c.send, { ...inRoom, text: "hi" });
  const path = /\/send\//u;
  w.hs.odd.with = {
    answer: { status: 403, text: '{"errcode":"M_FORBIDDEN"}' },
    path,
  };
  const refused = await w.run(sending);
  assert.ok(
    refused._tag === "Failure" && refused.failure._tag === "Refused",
    JSON.stringify(refused)
  );
  w.hs.odd.with = {
    answer: { status: 429, text: '{"errcode":"M_LIMIT_EXCEEDED"}' },
    path,
  };
  const heldOff = await w.run(sending);
  assert.ok(
    heldOff._tag === "Failure" && heldOff.failure._tag === "BackendUnavailable",
    JSON.stringify(heldOff)
  );
});

test("a file whose upload answers oddly was not sent: no message left, so it is not said to have", async () => {
  const { w } = await signedIn();
  w.hs.odd.with = {
    answer: { status: 200, text: "{}" },
    path: /\/media\/v3\/upload$/u,
  };
  const result = await w.run(
    call(c.send, {
      ...inRoom,
      attachment: {
        base64: Buffer.from("pdf!").toString("base64"),
        file_name: "plan.pdf",
        mime_type: "application/pdf",
      },
    })
  );
  assert.ok(
    result._tag === "Failure" && result.failure._tag === "Refused",
    JSON.stringify(result)
  );
  assert.ok(!w.hs.recorded.some((each) => each.path.includes("/send/")));
});
