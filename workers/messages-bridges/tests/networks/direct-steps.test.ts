import assert from "node:assert/strict";

import { call } from "iii-effect";
import { test } from "vitest";

import { plain } from "../../../connect/src/steps-words.ts";
import { step } from "../../src/contracts.ts";
import { keptAccounts } from "../../src/sign-in-state.ts";
import { world } from "../world.ts";
import { enterCookies, PIN, row, SECRET, USER, xBrowser } from "./x-browser.ts";

const checkWords = (words: string, name: "WhatsApp" | "X") => {
  assert.ok(
    plain(words, {
      id: name === "X" ? row.service : "messages-bridges-whatsapp",
      kept: "on_machine",
      name,
      worker: "messages-bridges",
    })
  );
  assert.doesNotMatch(words, /\b\d{3,}\b|[A-Z]+[._][A-Z]+|web-sessions/iu);
};

// mautrix-whatsapp v0.2611.0 pkg/connector/login.go:72-86,223-233 and errors.go:140-155.
for (const [status, errcode, advice] of [
  [403, "M_FORBIDDEN", /WhatsApp refused.*pair/iu],
  [400, "FI.MAU.WHATSAPP.RATE_LIMITED", /wait/iu],
  [400, "M_LIMIT_EXCEEDED", /wait/iu],
  [400, "FI.MAU.WHATSAPP.PHONE_NUMBER_TOO_SHORT", /too short/iu],
  [400, "FI.MAU.WHATSAPP.PHONE_NUMBER_NOT_INTERNATIONAL", /country code/iu],
] as const) {
  test(`WhatsApp pairing gives specific advice for ${errcode}`, async () => {
    const w = await world();
    w.wa.pairingFailure.current = { status, body: { errcode, error: "" } };
    const account = { account: "main", service: "messages-bridges-whatsapp" };
    const asked = await w.run(
      call(step, { ...account, input: { use: "code" } }),
      "connect"
    );
    assert.ok(asked._tag === "Success" && "ask" in asked.success);
    const result = await w.run(
      call(step, {
        ...account,
        sign_in_id: asked.success.sign_in_id,
        input: { "phone-number": "stand-in" },
      }),
      "connect"
    );
    assert.ok(result._tag === "Success" && "refused" in result.success);
    const { why } = result.success.refused;
    checkWords(why, "WhatsApp");
    assert.match(why, advice);
    assert.doesNotMatch(why, /not set up|start again/iu);
  });
}

for (const [what, pinComplete] of [
  ["missing", {}],
  ["empty", { complete: { user_login_id: "" } }],
  ["whitespace", { complete: { user_login_id: "  " } }],
] as const) {
  test(`${what} login id is refused before writing an account or claim`, async () => {
    const { advance, web, tryStep, run, stateCalls } = await xBrowser({
      pinComplete,
    });
    const opened = await advance(row);
    assert.ok("browser" in opened);
    const sign = { ...row, sign_in_id: opened.sign_in_id };
    await web.submit();
    await advance(sign);
    const before = stateCalls.length;
    const result = await tryStep({ ...sign, input: { pin: PIN } });
    assert.ok(
      !stateCalls
        .slice(before)
        .some(
          ({ id }) => id === "state::compare-and-set" || id === "state::set"
        )
    );
    assert.deepEqual(await run(keptAccounts), []);
    assert.ok(result._tag === "Success" && "refused" in result.value);
    checkWords(result.value.refused.why, "X");
  });
}

// mautrix-twitter v0.2609.0 pkg/connector/login.go:643-652,919-938.
for (const [what, retryInstructions, label] of [
  [
    "one guess",
    "Invalid passcode. You have 1 guess remaining.",
    "Incorrect X Chat PIN. You have 1 guess left.",
  ],
  ["unknown count", "Invalid passcode.", "Incorrect X Chat PIN. Try again."],
  [
    "untrusted text",
    "Invalid passcode. You have 2 guesses remaining. M_FORBIDDEN worker",
    "4-digit X Chat PIN",
  ],
] as const) {
  test(`the masked X Chat prompt handles ${what}`, async () => {
    const { advance, web } = await xBrowser({
      wrongPins: 1,
      retryInstructions,
    });
    const opened = await advance(row);
    assert.ok("browser" in opened);
    const sign = { ...row, sign_in_id: opened.sign_in_id };
    await web.submit();
    await advance(sign);
    const again = await advance({ ...sign, input: { pin: PIN } });
    assert.ok("ask" in again);
    checkWords(label, "X");
    assert.deepEqual(again.ask, [{ kind: "password", label, name: "pin" }]);
  });
}

// mautrix-go v0.31.0 provisioninglogin.go:156-160,552-560. A completed process cannot replay.
test("the stand-in deletes the completed process before a transaction read", async () => {
  const { advance, bridgeUrl, web } = await xBrowser({
    afterCookies: "complete",
  });
  const opened = await advance(row);
  assert.ok("browser" in opened);
  await web.submit();
  const target = new URL(
    `/_matrix/provision/v3/login/step/attempt/${enterCookies.step_id}/cookies`,
    bridgeUrl
  );
  target.search = new URLSearchParams({
    txn_id: enterCookies.txn_id,
    user_id: USER,
  }).toString();
  const response = await fetch(target, {
    body: "{}",
    headers: { authorization: `Bearer ${SECRET}` },
    method: "POST",
  });
  await response.body?.cancel();
  assert.equal(response.status, 404);
});
