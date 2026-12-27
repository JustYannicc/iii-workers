// Blocks, chat colour, emotes and the bio against a stand-in connect: what is sent, what comes back, and
// that a sign-in without the scope is never sent to Twitch.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { call, CallFailed } from "iii-effect";
import { test } from "vitest";

import {
  getChatColor,
  listBlocks,
  listEmotes,
  setBlocked,
  setChatColor,
  describeSetChatColor,
  describeSetProfile,
  NeedsPersonApproval,
  setProfile,
  SignInRequired,
} from "../src/contracts.ts";
import { fromSession, gate, ok, twitch, VIEWER } from "./fixtures.ts";

const noContent = { body: null, status: 204 };

test("the person's blocks are listed as their own, and blocking and unblocking go to Twitch", async () => {
  const { run, sent } = twitch((request) =>
    request.method === "GET"
      ? ok({
          data: [{ display_name: "Troll", user_id: "66", user_login: "troll" }],
          pagination: {},
        })
      : noContent
  );
  const listed = await run(call(listBlocks, {}));
  const blocked = await run(call(setBlocked, { blocked: true, user_id: "66" }));
  const unblocked = await run(
    call(setBlocked, { blocked: false, user_id: "66" })
  );
  assert.ok(
    listed._tag === "Success" &&
      blocked._tag === "Success" &&
      unblocked._tag === "Success"
  );
  assert.deepEqual(listed.success, {
    next_cursor: null,
    users: [{ id: "66", login: "troll", name: "Troll" }],
  });
  assert.deepEqual(
    sent.map(({ method, path, query }) => [method, path, query]),
    [
      ["GET", "/helix/users/blocks", { broadcaster_id: VIEWER, first: "20" }],
      ["PUT", "/helix/users/blocks", { target_user_id: "66" }],
      ["DELETE", "/helix/users/blocks", { target_user_id: "66" }],
    ]
  );
});

test("a change connect did not answer may have been made, and a read says nothing of one", async () => {
  const { run } = twitch(() => noContent, {
    intercept: ({ functionId }, proceed) =>
      functionId === "connect::request"
        ? Effect.fail(
            new CallFailed({ code: "TIMEOUT", functionId, message: "too late" })
          )
        : proceed,
  });
  const blocked = await run(call(setBlocked, { blocked: true, user_id: "66" }));
  const listed = await run(call(listBlocks, {}));
  assert.ok(blocked._tag === "Failure" && listed._tag === "Failure");
  assert.match(
    String(blocked.failure),
    /connect did not answer\. Nobody can tell whether the change was made/u
  );
  assert.doesNotMatch(String(listed.failure), /change/u);
});

/** What blocking somebody fails with when Twitch answers it so. */
const blockingFails = async (answer: Parameters<typeof twitch>[0]) => {
  const blocked = await twitch(answer).run(
    call(setBlocked, { blocked: true, user_id: "66" })
  );
  assert.ok(blocked._tag === "Failure");
  return String(blocked.failure);
};
test("a change Twitch had trouble with may have been made, unless it says when to come back", async () => {
  const UNSURE = /Nobody can tell whether the change was made/u;
  assert.match(
    await blockingFails(() => ({ body: null, status: 502 })),
    UNSURE
  );
  const later = { "retry-after": "30" };
  assert.doesNotMatch(
    await blockingFails(() => ({ body: null, headers: later, status: 503 })),
    UNSURE
  );
});

test("the chat colour is read for the person and set as a hex code; a colour that is neither Twitch's name nor a hex code is refused before it is sent", async () => {
  const { run, sent } = twitch((request) =>
    request.method === "GET"
      ? ok({ data: [{ color: "#9146FF", user_id: VIEWER }] })
      : noContent
  );
  gate.clear();
  const color = await run(call(getChatColor, {}));
  // Everyone in a chat the person writes in sees it: without their approval nothing is set.
  const unapproved = await run(
    call(setChatColor, { color: "#00FF7F" }, fromSession)
  );
  assert.ok(
    unapproved._tag === "Failure" &&
      unapproved.failure instanceof NeedsPersonApproval
  );
  gate.allow(setChatColor, { color: "#00FF7F" }, "s_1");
  const set = await run(call(setChatColor, { color: "#00FF7F" }, fromSession));
  const refused = await run(call(setChatColor, { color: "#zz" }, fromSession));
  assert.ok(color._tag === "Success" && set._tag === "Success");
  assert.deepEqual(color.success, { color: "#9146FF" });
  assert.deepEqual(sent[1]?.query, { color: "#00FF7F", user_id: VIEWER });
  assert.ok(refused._tag === "Failure");
  assert.equal(sent.length, 2);
});

test("the person's emotes come with what to type and a picture", async () => {
  const { run, sent } = twitch(() =>
    ok({
      data: [
        {
          emote_set_id: "1",
          emote_type: "subscriptions",
          format: ["static", "animated"],
          id: "e1",
          name: "alphaHype",
          owner_id: "11",
          scale: ["1.0"],
          theme_mode: ["dark"],
        },
      ],
      pagination: {},
      template:
        "https://static-cdn.jtvnw.net/emoticons/v2/{{id}}/{{format}}/{{theme_mode}}/{{scale}}",
    })
  );
  const result = await run(call(listEmotes, { channel_id: "11" }));
  assert.deepEqual(sent[0]?.query, { broadcaster_id: "11", user_id: VIEWER });
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.emotes, [
    {
      channel_id: "11",
      id: "e1",
      image: "https://static-cdn.jtvnw.net/emoticons/v2/e1/static/dark/1.0",
      name: "alphaHype",
      type: "subscriptions",
    },
  ]);
});

test("without their scopes, blocks and emotes ask for a new sign-in and send nothing", async () => {
  const { run, sent } = twitch(() => ok({ data: [] }), {
    scopes: ["user:read:follows"],
  });
  const results = await Promise.all([
    run(call(listBlocks, {})),
    run(call(setBlocked, { blocked: true, user_id: "66" })),
    run(call(listEmotes, {})),
  ]);
  for (const result of results) {
    assert.ok(
      result._tag === "Failure" && result.failure instanceof SignInRequired
    );
  }
  assert.equal(sent.length, 0);
});

test("the bio is set on the person's exact approval, once; an empty one clears it", async () => {
  gate.clear();
  const { run, sent } = twitch((request) =>
    ok({ data: [{ description: request.query?.description ?? "" }] })
  );
  const bio = { description: "Speedruns, mostly." };
  // Without the person's approval nothing is sent.
  const unapproved = await run(call(setProfile, bio, fromSession));
  assert.ok(
    unapproved._tag === "Failure" &&
      unapproved.failure instanceof NeedsPersonApproval
  );
  gate.allow(setProfile, bio, "s_1");
  gate.allow(setProfile, { description: "" }, "s_1");
  const set = await run(call(setProfile, bio, fromSession));
  // The allow is spent: the same call again sends nothing.
  const again = await run(call(setProfile, bio, fromSession));
  assert.ok(
    again._tag === "Failure" && again.failure instanceof NeedsPersonApproval
  );
  const cleared = await run(call(setProfile, { description: "" }, fromSession));
  assert.ok(set._tag === "Success" && cleared._tag === "Success");
  assert.equal(set.success.description, "Speedruns, mostly.");
  assert.equal(cleared.success.description, "");
  assert.deepEqual(
    sent.map(({ method, path, query }) => ({ method, path, query })),
    [
      {
        method: "PUT",
        path: "/helix/users",
        query: { description: "Speedruns, mostly." },
      },
      { method: "PUT", path: "/helix/users", query: { description: "" } },
    ]
  );
  const colour = await run(
    call(describeSetChatColor, { arguments: { color: "hot_pink" } })
  );
  assert.ok(colour._tag === "Success");
  assert.equal(
    colour.success.summary,
    "Show the name of the default account in Twitch chat in hot_pink, which everyone in a chat it writes in sees"
  );
  const shown = await run(call(describeSetProfile, { arguments: bio }));
  assert.ok(shown._tag === "Success");
  assert.equal(
    shown.success.summary,
    'Set the public bio on Twitch, which anyone can read, to "Speedruns, mostly.". As default account'
  );
});

test("without its scope, an approved bio asks for a new sign-in and sends nothing", async () => {
  gate.clear();
  const { run, sent } = twitch(() => ok({ data: [] }), {
    scopes: ["user:read:follows"],
  });
  gate.allow(setProfile, { description: "hi" }, "s_1");
  const result = await run(
    call(setProfile, { description: "hi" }, fromSession)
  );
  assert.ok(
    result._tag === "Failure" && result.failure instanceof SignInRequired
  );
  assert.equal(sent.length, 0);
});
