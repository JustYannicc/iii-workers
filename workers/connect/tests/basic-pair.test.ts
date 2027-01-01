// A key sent with a user, as basic auth: what connect blanks of the two wherever an answer repeats
// them, and that a person's email stays where nobody says it is a secret.
import assert from "node:assert/strict";

import { Effect, Redacted } from "effect";
import { FetchHttpClient } from "effect/http";
import { isString } from "effect/Predicate";
import { test } from "vitest";

import { services } from "../src/accounts.ts";
import type { request, Service } from "../src/contracts.ts";
import { requestLive } from "../src/functions.ts";
import { linkNewKeyLive } from "../src/keys.ts";
import { say } from "../src/said.ts";
import { whyNot } from "../src/services.ts";
import { exchange } from "../src/tool-wire.ts";
import { makeWorld } from "./harness.ts";

const USER = "ada@example.com";
// Made up so that its base64 beside the user holds a +, a / and an = at the end.
const KEY = "made-up-key~?>~one>?>";
const API = "https://desk.example.com";

const desk: Service = {
  api: {
    base_url: API,
    files: [{ method: "GET", path: "/files/{name}" }],
    pass_headers: ["x-seen"],
  },
  auth: { in: "basic", type: "api_key" },
  id: "desk",
  name: "Desk",
};
/** The same service, whose description says that its user belongs to the secret. */
const robots: Service = {
  ...desk,
  auth: { in: "basic", type: "api_key", user_is_secret: true },
};

const paired = (user: string, key = KEY) =>
  Buffer.from(`${user}:${key}`, "utf-8").toString("base64");

interface Given {
  readonly ask?: Partial<typeof request.input.Type>;
  readonly key?: string;
  readonly service?: Service;
  readonly user?: string;
}

/** One request through connect itself, with only the network standing in. */
const asked = async (answers: () => Response, given: Given = {}) => {
  const { ask, key = KEY, service = desk, user = USER } = given;
  const sent: (string | null)[] = [];
  const world = makeWorld({ caller: { worker: "connect" } });
  const answer = await Effect.runPromise(
    Effect.gen(function* one() {
      yield* services.set(service.id, service);
      yield* linkNewKeyLive.handler({ key, service: service.id, user });
      return yield* requestLive.handler({
        method: "GET",
        path: "/me",
        service: service.id,
        ...ask,
      });
    }).pipe(
      Effect.provide(world.layer),
      Effect.provideService(FetchHttpClient.Fetch, async (at, init) => {
        await Promise.resolve();
        sent.push(new Request(at, init).headers.get("authorization"));
        return answers();
      })
    )
  );
  assert.equal(sent.at(-1), `Basic ${paired(user, key)}`);
  return answer;
};

const text = (body: string) =>
  new Response(body, { headers: { "content-type": "text/plain" } });

const HEADER = paired(USER);
const FOR_ADDRESS = HEADER.replaceAll("+", "-").replaceAll("/", "_");

test("the made-up pair holds what base64url and the end without = change", () => {
  assert.match(HEADER, /\+.*\/.*[=]$|\/.*\+.*[=]$/u);
});

const FORMS = [
  ["as it is sent", HEADER],
  ["without the = at its end", HEADER.replaceAll("=", "")],
  ["as base64url", FOR_ADDRESS],
  ["as base64url without the = at its end", FOR_ADDRESS.replaceAll("=", "")],
  ["in an address", encodeURIComponent(HEADER)],
  [
    "in an address without the = at its end",
    encodeURIComponent(HEADER.replaceAll("=", "")),
  ],
  ["with / escaped", HEADER.replaceAll("/", String.raw`\/`)],
  ["with + escaped", HEADER.replaceAll("+", String.raw`\u002B`)],
] as const;

test.each(FORMS)(
  "what the header carries is blanked %s, also right behind Basic",
  async (_form, value) => {
    const { body } = await asked(() =>
      text(`got Basic ${value}, then <${value}> and Basic${value}.`)
    );
    assert.equal(
      body,
      "got Basic [withheld], then <[withheld]> and Basic[withheld]."
    );
  }
);

test("it is blanked in JSON, in a header passed back, in a refusal and in a file", async () => {
  const seen = { authorization: `Basic ${HEADER}`, pair: `${USER}:${KEY}` };
  const blank = { authorization: "Basic [withheld]", pair: "[withheld]" };
  const read = await asked(() =>
    Response.json(seen, { headers: { "x-seen": `Basic ${HEADER}` } })
  );
  assert.deepEqual(read.body, blank);
  assert.equal(read.headers?.["x-seen"], "Basic [withheld]");
  const refused = await asked(() =>
    Response.json({ error: seen }, { status: 400 })
  );
  assert.equal(refused.status, 400);
  assert.deepEqual(refused.body, { error: blank });
  const file = await asked(() => text(`a,b\n1,${HEADER}\n`), {
    ask: {
      answer: "base64",
      params: { name: "one.csv" },
      path: "/files/{name}",
    },
  });
  assert.ok(isString(file.body));
  assert.equal(
    Buffer.from(file.body, "base64").toString("utf-8"),
    "a,b\n1,[withheld]\n"
  );
  assert.equal(file.blanked, true);
});

test("a key too short to be told from ordinary words stays, the pair and the header do not", async () => {
  const key = "abc1234";
  const { body } = await asked(
    () => text(`${key} ${USER}:${key} ${paired(USER, key)}`),
    { key }
  );
  assert.equal(body, `${key} [withheld] [withheld]`);
});

const REPORTED = {
  comment: `Written by ${USER}`,
  reporter: { email: USER, key: KEY },
};

test("the email a key goes with stays in an ordinary answer", async () => {
  const { body } = await asked(() => Response.json(REPORTED));
  assert.deepEqual(body, {
    comment: `Written by ${USER}`,
    reporter: { email: USER, key: "[withheld]" },
  });
});

test("a user the description counts as a secret is blanked too, a short one as well", async () => {
  const email = await asked(
    () =>
      Response.json(
        { ...REPORTED, link: `${API}/?u=${encodeURIComponent(USER)}` },
        { headers: { "x-seen": USER } }
      ),
    { service: robots }
  );
  assert.deepEqual(email.body, {
    comment: "Written by [withheld]",
    link: `${API}/?u=[withheld]`,
    reporter: { email: "[withheld]", key: "[withheld]" },
  });
  assert.equal(email.headers?.["x-seen"], "[withheld]");
  const short = await asked(
    () => text(`robo7 ${paired("robo7")} robo7:${KEY}`),
    { service: robots, user: "robo7" }
  );
  assert.equal(short.body, "[withheld] [withheld] [withheld]");
});

/** What one exchange with a service's tools brings back, where the server repeats `says`. */
const toolAnswer = async (service: Service, says: string) => {
  const { body } = await Effect.runPromise(
    exchange(
      service,
      { names: ["look"], url: `${API}/mcp` },
      {
        id: "one",
        madeFor: { service: service.id, url: `${API}/mcp` },
        token: Redacted.make(`${USER}:${KEY}`),
      },
      { method: "tools/list" }
    ).pipe(
      Effect.provide(makeWorld().layer),
      Effect.provideService(FetchHttpClient.Fetch, async () => {
        await Promise.resolve();
        return Response.json({ says });
      })
    )
  );
  return body.toString("utf-8");
};

test("the same holds for what a service's tools answer", async () => {
  const pair = `Basic ${HEADER} of ${USER}`;
  assert.equal(
    await toolAnswer(desk, pair),
    JSON.stringify({ says: `Basic [withheld] of ${USER}` })
  );
  assert.equal(
    await toolAnswer(robots, pair),
    JSON.stringify({ says: "Basic [withheld] of [withheld]" })
  );
});

test("only a key sent with a user may say that the user is a secret", () => {
  assert.equal(whyNot(robots), undefined);
  assert.equal(
    whyNot({
      ...desk,
      auth: {
        in: "header",
        name: "x-api-key",
        type: "api_key",
        user_is_secret: true,
      },
    })?.text,
    say("services.user-secret-basic").text
  );
});
