// A key sent as basic auth, at an address of each account's own, as an Atlassian API token is: the
// page is told to ask for the user, the address may be given as a browser shows it, and a refusal
// says what of the three was wrong.
import assert from "node:assert/strict";
import { createServer } from "node:http";

import { Effect, Exit, Schema } from "effect";
import { CurrentInvocation } from "iii-effect";
import { afterAll, onTestFinished, test } from "vitest";

import { SignInFailed } from "../src/contracts.ts";
import type { linkNewKey, Service } from "../src/contracts.ts";
import { linkNewKeyLive } from "../src/keys.ts";
import { listServicesLive, registerServiceLive } from "../src/services.ts";
import { siteOf } from "../src/sites.ts";
import { wordsFor } from "../ui/src/failure-words.ts";
import { asAccount, makeWorld, open } from "./harness.ts";

const USER = "ada@example.com";
const KEY = "key-that-works";

/** What the service answers: `acme` is a site, `closed` is one that bars keys, and no other is there. */
const statusFor = (site: string | undefined, isRight: boolean): number => {
  if (site !== "acme" && site !== "closed") {
    return 404;
  }
  if (!isRight) {
    return 401;
  }
  return site === "closed" ? 403 : 200;
};

const server = createServer((request, response) => {
  const [, site] = (request.url ?? "/").split("/");
  const given = Buffer.from(
    request.headers.authorization?.replace(/^Basic /u, "") ?? "",
    "base64"
  ).toString("utf-8");
  const status = statusFor(site, given === `${USER}:${KEY}`);
  response
    .writeHead(status, { "content-type": "application/json" })
    .end(JSON.stringify(status === 200 ? { id: "u-1", name: "Ada" } : {}));
});
const listening = Promise.withResolvers<undefined>();
server.listen(0, "127.0.0.1", () => {
  listening.resolve(undefined);
});
await listening.promise;
afterAll(() => {
  server.close();
});
const { port } = Schema.decodeUnknownSync(Schema.Struct({ port: Schema.Int }))(
  server.address()
);

const at = `http://127.0.0.1:${port}/{site}`;
const desk: Service = {
  api: { base_url: at },
  auth: { in: "basic", type: "api_key" },
  connecting: { key_from: { url: "https://desk.example.com/keys" } },
  id: "desk",
  identity: { id: "id", name: "name", url: `${at}/me` },
  name: "Desk",
  site: { example: "your-company", kind: "label", name: "Desk address" },
};

const asDesk = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.provideService(effect, CurrentInvocation, {
    caller: { function: undefined, invocation: undefined, worker: "desk" },
    functionId: "connect::services::register",
    invocationId: "test",
    recognised: Effect.succeed("recognised" as const),
    within: undefined,
  });

type Given = Omit<typeof linkNewKey.input.Type, "service">;

const linked = async (given: Given) => {
  const { close, run } = open(makeWorld());
  onTestFinished(close);
  const exit = await run(
    Effect.gen(function* oneKey() {
      yield* registerServiceLive.handler(desk).pipe(asDesk);
      const { services } = yield* listServicesLive.handler({});
      const account = yield* linkNewKeyLive
        .handler({ ...given, service: desk.id })
        .pipe(Effect.flatMap(asAccount), Effect.result);
      return { account, listed: services.find(({ id }) => id === desk.id) };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  return exit.value;
};

/** Why it was refused: the phrase's id, and the sentence the Connections page makes of it. */
const refusal = async (given: Given) => {
  const { account } = await linked(given);
  assert.ok(account._tag === "Failure");
  const { failure } = account;
  assert.ok(failure instanceof SignInFailed, String(failure));
  assert.doesNotMatch(failure.reason, /key-that|ada@|acme/u);
  return [failure.said?.id, wordsFor(failure, "Desk")] as const;
};

test("the page is told what the user is called, and the key connects with it", async () => {
  const { account, listed } = await linked({
    key: KEY,
    site: "acme",
    user: USER,
  });
  assert.equal(listed?.key_user, "Email address");
  assert.ok(account._tag === "Success", JSON.stringify(account));
  assert.equal(account.success.identity.name, "Ada");
  assert.equal(account.success.site, "acme");
});

test("a refusal says what was wrong: the user or the key, the company's rule, or the address", async () => {
  const [wrongKey, wrongUser, barred, nowhere] = await Promise.all([
    refusal({ key: "another", site: "acme", user: USER }),
    refusal({ key: KEY, site: "acme", user: "grace@example.com" }),
    refusal({ key: KEY, site: "closed", user: USER }),
    refusal({ key: KEY, site: "nobody", user: USER }),
  ]);
  assert.deepEqual(wrongKey, wrongUser);
  assert.equal(wrongKey[0], "keys.refused-with-user");
  assert.match(wrongKey[1], /refused the email address or the key/u);
  assert.equal(barred[0], "keys.user-not-let-in");
  assert.match(barred[1], /may not allow keys/u);
  assert.equal(nowhere[0], "keys.nothing-at-site");
  assert.match(nowhere[1], /no Desk at that address/u);
});

const hosted: Service = {
  ...desk,
  api: { base_url: "https://{site}.desk.example.com" },
  identity: { id: "id", name: "name", path: "/me" },
};

/** The site connect keeps for an address, or the id of why it takes none from it. */
const siteFrom = async (given: string) =>
  await Effect.runPromise(
    siteOf(hosted, "main", undefined, given).pipe(
      Effect.match({
        onFailure: ({ said }) => said?.id,
        onSuccess: (site) => site,
      })
    )
  );

test.each([
  "acme",
  " ACME ",
  "acme.desk.example.com",
  "https://acme.desk.example.com",
  "https://acme.desk.example.com/",
  "https://Acme.desk.example.com/boards/7?view=all#top",
])("the address is taken as given: %s", async (given) => {
  assert.equal(await siteFrom(given), "acme");
});

test.each([
  "https://acme.example.com",
  "https://acme.desk.example.com.example.org",
  "https://desk.example.com",
  "https://a.acme.desk.example.com",
  "acme company",
])(
  "an address that isn't the service's is not cut to fit: %s",
  async (given) => {
    assert.equal(await siteFrom(given), "sites.not-a-site");
  }
);
