// What the person reads before a chat message, a clip or a bio goes out: the channel, the account
// and the text, which is cut with its length where the approval card has no room for all of it.
import assert from "node:assert/strict";

import { withConnect } from "connect/testing";
import { Layer } from "effect";
import { call, serve } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";
import { REFUSED } from "person-approval/line";
import { unshownFields } from "person-approval/testing";
import { test } from "vitest";

import { describeSetProfileLive } from "../src/account.ts";
import {
  createClip,
  describeCreateClip,
  describeSendChat,
  describeSetProfile,
  sendChat,
  setProfile,
} from "../src/contracts.ts";
import { service } from "../src/service.ts";
import { settings } from "../src/settings.ts";
import { socialLive } from "../src/social.ts";
import { ok, SETTINGS } from "./fixtures.ts";

const { run } = withConnect(
  serve(...socialLive, describeSetProfileLive).pipe(
    Layer.provide(settings.of(SETTINGS))
  ),
  ok({ data: [] }),
  { service: service.service }
);

const lineOf =
  <I, O extends { readonly summary: string }, E>(
    contract: FunctionSpec<{ readonly arguments: I }, O, E>
  ) =>
  async (input: I) => {
    const read = await run(call(contract, { arguments: input }));
    assert.ok(read._tag === "Success", JSON.stringify(read));
    return read.success.summary;
  };

const channel = { channel_id: "11", channel_login: "alpha" };
const LONG = "word ".repeat(51);
const held = {
  channel_id: "channel_login, which has to be that channel's",
};
const channels = [
  { account: "work" },
  { channel_id: "12", channel_login: "beta" },
  { channel_login: "beta" },
];

test("the channel and the account stand beside the longest message, which says its length", async () => {
  const line = await lineOf(describeSendChat)({
    ...channel,
    account: "work",
    message: LONG,
    reply_to: "885196de-cb67-427a-baa8-82f9b0fcd05f",
  });
  assert.ok(line.length <= 256, line);
  assert.match(
    line,
    /^Write "word .+…" \(255 characters\) in the chat of twitch\.tv\/alpha, as a reply to message "885196de-cb67-427a-baa8-82f9b0fcd05f", .+ writer\. As account "work"/u
  );
});

test("a reply to a message whose id has no room is refused", async () => {
  assert.equal(
    await lineOf(describeSendChat)({
      ...channel,
      message: "hi",
      reply_to: "a".repeat(250),
    }),
    `${REFUSED}leave out what makes it long, or let them do it on Twitch themselves`
  );
});

test("every field of a message, a clip and a bio is in its line, beside a long text too", async () => {
  assert.deepEqual(
    [
      ...(await unshownFields({
        contract: sendChat,
        crowd: { message: LONG },
        held,
        lineOf: lineOf(describeSendChat),
        plain: { ...channel, message: "hi" },
        samples: [
          ...channels,
          { message: "bye" },
          { reply_to: "885196de" },
          { reply_to: "985196de" },
        ],
      })),
      ...(await unshownFields({
        contract: createClip,
        crowd: { title: LONG },
        held,
        lineOf: lineOf(describeCreateClip),
        plain: { ...channel, title: "Wow" },
        samples: [
          ...channels,
          { duration_seconds: 60 },
          { title: undefined },
          { title: "Oh" },
        ],
      })),
      ...(await unshownFields({
        contract: setProfile,
        crowd: { description: LONG },
        held: {},
        lineOf: lineOf(describeSetProfile),
        plain: { description: "Speedruns, mostly." },
        samples: [
          { account: "work" },
          { description: "" },
          { description: "Chess." },
        ],
      })),
    ],
    []
  );
});
