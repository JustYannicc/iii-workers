// The person who approves where sign-ins go judges by the address alone, so a new one is given, and
// read, just as a browser writes it out.
import assert from "node:assert/strict";

import { Schema } from "effect";
import { test } from "vitest";

import { isWrittenOut, WRITTEN_OUT } from "../src/addresses.ts";
import {
  createOAuthClient,
  describeUpdateOAuthClient,
  updateOAuthClient,
} from "../src/contracts.ts";
import { allowed, linesOf } from "./gate.ts";
import { ok } from "./harness.ts";

/** An address whose host has a Cyrillic letter for its first one, and how a browser writes it. */
const OTHER_LETTERS = "https://\u0430pp.example.com/back";
const AS_A_BROWSER_HAS_IT = "https://xn--pp-6kc.example.com/back";
const OLD = "https://old.example.com/back";
const client = { id: 9, name_now: "Support" };

test("a new address is one somebody can judge by reading it", () => {
  // What stands first is a user name, and no host.
  const named = new URL("https://else.example.com/back");
  named.username = "app.example.com";
  for (const address of [
    "https://app.example.com",
    "https://app.example.com/back?to=%D0%B0",
    AS_A_BROWSER_HAS_IT,
    "http://localhost:3000/back",
    "http://127.0.0.1/back",
  ]) {
    assert.ok(isWrittenOut(address), address);
  }
  for (const address of [
    OTHER_LETTERS,
    "https://app.example.com/b\u0430ck",
    "https://app.example.com/ba\u2028ck",
    named.href,
    String.raw`https://app.example.com\@else.example.com/back`,
    "http://app.example.com/back",
    "http://localhost.example.com/back",
    "data:text/html,back",
    "app://back",
    "app.example.com/back",
    "",
  ]) {
    assert.ok(!isWrittenOut(address), address);
  }
});

test("a client is given no address with other letters, and the person is told why", async () => {
  const input = {
    ...client,
    redirect_uris: [OTHER_LETTERS],
    redirect_uris_now: [OLD],
  };
  assert.ok(!Schema.is(updateOAuthClient.input)(input));
  assert.deepEqual(await linesOf(describeUpdateOAuthClient, [input]), [
    `This will be refused: ${WRITTEN_OUT}`,
  ]);
  const made = { identifier: "a", name: "A", store_as: "A_SECRET" };
  const isMade = Schema.is(createOAuthClient.input);
  assert.ok(isMade({ ...made, redirect_uris: [AS_A_BROWSER_HAS_IT] }));
  assert.ok(!isMade({ ...made, redirect_uris: [OTHER_LETTERS] }));
});

test("the person reads an address's host in its xn-- form, one the client has too", async () => {
  const [added = "", gone = ""] = await linesOf(describeUpdateOAuthClient, [
    {
      ...client,
      redirect_uris: [AS_A_BROWSER_HAS_IT],
      redirect_uris_now: [OLD],
    },
    {
      ...client,
      redirect_uris: [OLD],
      redirect_uris_now: [OLD, OTHER_LETTERS],
    },
  ]);
  assert.ok(added.includes(`send sign-ins to "${AS_A_BROWSER_HAS_IT}"`), added);
  assert.ok(gone.includes(`NO LONGER to "${AS_A_BROWSER_HAS_IT}"`), gone);
});

test("an address the client has already stays, however it is written", async () => {
  const now = [OTHER_LETTERS, "http://intranet.example.com/back"];
  const { changes, failure } = await allowed(
    updateOAuthClient,
    { ...client, redirect_uris: [...now, OLD], redirect_uris_now: now },
    () =>
      ok({
        client: {
          id: 9,
          identifier: "agents",
          name: "Support",
          redirect_uri: now,
        },
      })
  );
  assert.equal(failure, undefined);
  assert.deepEqual(changes[0]?.body, {
    client: { name: "Support", redirect_uri: [...now, OLD] },
  });
});
