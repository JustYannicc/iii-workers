// What connect makes of GitLab's answers for an account: it asks the account's own GitLab who the
// token is (`GET /api/v4/user`), which every token with the api scope may read. A 401 says the token
// is over (revoked, or past its last day), so the person pastes another. A 403 may pass, a rate limit
// does, and GitLab answers a blocked person with one: only a second in a row makes it an error.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { FetchHttpClient } from "effect/http";
import { TestClock } from "effect/testing";
import { test } from "vitest";

import { accountsOf, services } from "../../connect/src/accounts.ts";
import { checkNow } from "../../connect/src/check.ts";
import { linkNewKeyLive } from "../../connect/src/keys.ts";
import { makeWorld } from "../../connect/tests/harness.ts";
import { row } from "../../connect/tests/proof-stage.ts";
import { service } from "../src/service.ts";

const PERSON = { id: 7, username: "ada" };

/** How the account stands after GitLab answered its check so, twice, five minutes apart. */
const afterTwo = async (status: number) => {
  const world = makeWorld();
  const asked: string[] = [];
  const answers = { status: 200 };
  const stands = row.pipe(
    Effect.map(({ proof, status: is, trouble }) => [is, proof, trouble])
  );
  return await Effect.runPromise(
    Effect.gen(function* checks() {
      const { service: gitlab } = service;
      yield* services.set(gitlab.id, gitlab);
      yield* linkNewKeyLive.handler({
        key: "made-up-token",
        service: gitlab.id,
        site: "gitlab.com",
      });
      assert.deepEqual(yield* stands, ["connected", "proved", undefined]);
      asked.length = 0;
      answers.status = status;
      const seen = [];
      for (const _look of [1, 2]) {
        yield* TestClock.adjust("5 minutes");
        const [record] = yield* accountsOf(gitlab.id);
        assert.ok(record);
        yield* checkNow(record);
        seen.push(yield* stands);
      }
      assert.deepEqual(
        new Set(asked),
        new Set(["GET https://gitlab.com/api/v4/user"])
      );
      return seen;
    }).pipe(
      Effect.provide(world.layer),
      Effect.provideService(FetchHttpClient.Fetch, async (input, init) => {
        await Promise.resolve();
        const request = new Request(input, init);
        asked.push(`${request.method} ${request.url}`);
        const answer = Response.json(answers.status === 200 ? PERSON : {}, {
          status: answers.status,
        });
        Object.defineProperty(answer, "url", { value: request.url });
        return answer;
      }),
      Effect.provide(TestClock.layer())
    )
  );
};

const OVER = ["needs_sign_in", undefined, "key_refused"];
const PASSES = ["connected", "unreachable", undefined];
test.each([
  [401, OVER, OVER],
  [403, PASSES, ["connected", "refused", "access_missing"]],
  [429, PASSES, PASSES],
  [503, PASSES, PASSES],
])(
  "a check GitLab answers with %s leaves the account %j, and the same again %j",
  async (status, first, second) => {
    assert.deepEqual(await afterTwo(status), [first, second]);
  }
);

test("connect is told how a token is renewed, and that only the one made with our link is", () => {
  const { auth, connecting } = service.service;
  assert.ok(auth.type === "api_key");
  assert.deepEqual(auth.renews, {
    began: "created_at",
    ends: "expires_at",
    name: "iii",
    path: "/api/v4/personal_access_tokens/self/rotate",
    says: "/api/v4/personal_access_tokens/self",
  });
  assert.match(connecting?.key_from?.url ?? "", /[?&]name=iii(?:&|$)/u);
});
