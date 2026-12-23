// What connect makes of GitHub's answers for an account signed in to with gh: it asks GitHub who the
// token is (`GET /user`), which needs no scope. Such a token is not renewed, so a 401 ends it: it was
// revoked. A 403 may pass, and with none of its hourly calls left it says only that.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { FetchHttpClient } from "effect/http";
import { test } from "vitest";

import { accountsOf } from "../src/accounts.ts";
import { checkNow } from "../src/check.ts";
import { world } from "./github-sign-in-world.ts";
import { row } from "./proof-stage.ts";

const LATER = 6 * 60_000;

const OVER = ["needs_sign_in", undefined];
const PASSES = ["connected", "unreachable"];
const NONE_LEFT = { "x-ratelimit-remaining": "0" };
test.each([
  ["401", { status: 401 }, OVER, OVER],
  ["403", { status: 403 }, PASSES, ["connected", "refused"]],
  [
    "403 with no calls left",
    { headers: NONE_LEFT, status: 403 },
    PASSES,
    PASSES,
  ],
  ["429", { status: 429 }, PASSES, PASSES],
] as const)(
  "a check GitHub answers with %s: %j leaves the account %j, and the same again minutes later %j",
  async (_name, init, first, second) => {
    const { connect, github, made, run } = await world();
    await connect();
    const asked: string[] = [];
    const look = Effect.gen(function* looks() {
      const [record] = yield* accountsOf("github");
      assert.ok(record);
      yield* checkNow(record);
      const { proof, status } = yield* row;
      return [status, proof];
    });
    assert.deepEqual(await run(look), ["connected", "proved"]);
    const refused = look.pipe(
      Effect.provideService(FetchHttpClient.Fetch, async (input, sent) => {
        await Promise.resolve();
        const { url } = new Request(input, sent);
        asked.push(url);
        const answer = Response.json({}, init);
        Object.defineProperty(answer, "url", { value: url });
        return answer;
      })
    );
    assert.deepEqual(await run(refused), first);
    // Minutes later, by the record.
    const [stored] = await run(accountsOf("github"));
    assert.ok(stored);
    made.changeAccount("github", stored.account, (record) =>
      record.first_no === undefined
        ? record
        : {
            ...record,
            first_no: {
              ...record.first_no,
              at: new Date(
                Date.parse(record.first_no.at) - LATER
              ).toISOString(),
            },
          }
    );
    assert.deepEqual(await run(refused), second);
    assert.deepEqual(new Set(asked), new Set([`${github.url}/user`]));
  }
);
