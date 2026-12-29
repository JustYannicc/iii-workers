// Many Google identities under one Google app: the Google suite as `suites.google` describes it,
// with its endpoints moved to this machine. A stand-in for Google's token and userinfo endpoints
// keeps the client each token request came with and answers who signed in as `sub`, then hands the
// request to the stand-in service, so every account is read back from the provider's side.
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import type { IncomingMessage } from "node:http";

import { Effect, Exit, Schema } from "effect";
import { onTestFinished, test } from "vitest";

import { services } from "../src/accounts.ts";
import { isServiceAccount } from "../src/contracts.ts";
import type { OAuthService } from "../src/contracts.ts";
import {
  getAccountLive,
  listAccountsLive,
  requestLive,
  signInLive,
} from "../src/functions.ts";
import { suites } from "../src/kit.ts";
import { keepClientSecretLive } from "../src/oauth-client-functions.ts";
import { callbackPageLive, startPageLive } from "../src/routes.ts";
import { landed } from "./attempt-checks.ts";
import { makeWorld, open, POSTED } from "./harness.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();
const providerOrigin = provider.service.api.base_url;

const read = async (request: IncomingMessage): Promise<string> => {
  let text = "";
  for await (const chunk of request) {
    text += String(chunk);
  }
  return text;
};

/** The client a token request names: in its form, or as the user of its Basic authorization. */
const clientOf = (request: IncomingMessage, form: URLSearchParams) => {
  const named = form.get("client_id");
  if (named !== null) {
    return named;
  }
  const basic = /^Basic (?<proof>.+)$/u.exec(
    request.headers.authorization ?? ""
  )?.groups?.proof;
  if (basic === undefined) {
    return "";
  }
  const [user = ""] = Buffer.from(basic, "base64").toString().split(":");
  return decodeURIComponent(user);
};

const Person = Schema.Struct({ email: Schema.String, id: Schema.String });

/** Google's token and userinfo endpoints, in front of the stand-in service. */
const startGoogle = async () => {
  const tokenRequests: { client: string; grant: string }[] = [];
  const server = createServer((request, response) => {
    const respond = async () => {
      const url = new URL(request.url ?? "/", providerOrigin);
      if (url.pathname === "/token") {
        const body = await read(request);
        const form = new URLSearchParams(body);
        tokenRequests.push({
          client: clientOf(request, form),
          grant: form.get("grant_type") ?? "",
        });
        const headers = new Headers({
          "content-type": "application/x-www-form-urlencoded",
        });
        if (request.headers.authorization !== undefined) {
          headers.set("authorization", request.headers.authorization);
        }
        const answer = await fetch(`${providerOrigin}/token`, {
          body,
          headers,
          method: "POST",
        });
        response.writeHead(answer.status, {
          "content-type":
            answer.headers.get("content-type") ?? "application/json",
        });
        response.end(await answer.text());
        return;
      }
      if (url.pathname === "/v1/userinfo") {
        const answer = await fetch(`${providerOrigin}/api/me`, {
          headers: { authorization: request.headers.authorization ?? "" },
        });
        if (answer.status !== 200) {
          response.writeHead(answer.status).end(await answer.text());
          return;
        }
        const person = Schema.decodeUnknownSync(Person)(await answer.json());
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ email: person.email, sub: person.id }));
        return;
      }
      response.writeHead(404).end();
    };
    // A request the stand-in cannot pass on fails at once, with why, not at the time limit.
    const handle = async () => {
      try {
        await respond();
      } catch (error) {
        if (!response.headersSent) {
          response.writeHead(500, { "content-type": "text/plain" });
        }
        response.end(String(error));
      }
    };
    void handle();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  server.unref();
  const { port } = Schema.decodeUnknownSync(
    Schema.Struct({ port: Schema.Int })
  )(server.address());
  return { origin: `http://127.0.0.1:${port}`, tokenRequests };
};

const google = await startGoogle();

const CLIENT = "google-web-client";
const SECRET = "synthetic-google-value";

/** A Google service as its worker describes it, at this machine's endpoints. */
const member = (id: string, name: string, scope: string): OAuthService => {
  const described = suites.google({
    base_url: providerOrigin,
    id,
    name,
    scopes: [`https://www.googleapis.com/auth/${scope}`],
  });
  assert.equal(described.auth.type, "oauth2");
  if (described.auth.type !== "oauth2") {
    throw new Error("a Google service signs in with OAuth");
  }
  return {
    ...described,
    auth: {
      ...described.auth,
      authorization_endpoint: `${google.origin}/o/oauth2/v2/auth`,
      issuer: google.origin,
      token_endpoint: `${google.origin}/token`,
    },
    identity: { id: "sub", name: "email", url: `${google.origin}/v1/userinfo` },
  };
};

const mail = member("gmail", "Gmail", "gmail.readonly");
const drive = member("google-drive", "Google Drive", "drive.readonly");

const person = (index: number) => ({
  email: `viewer-${index}@example.com`,
  id: `subject-${index}`,
});

const session = () => {
  const { run, close } = open(makeWorld());
  onTestFinished(close);
  return run;
};

/** What reached Google's consent page: the client and the prompt it was sent with. */
interface Authorized {
  readonly client: string | null;
  readonly prompt: string | null;
  readonly access: string | null;
}

const authorized: Authorized[] = [];

/** One sign-in through the start and callback routes, consented by person `consenting`. */
const attempt = (
  account: string,
  service: string,
  consenting: number,
  again = false
) =>
  Effect.gen(function* consent() {
    provider.person = person(consenting);
    const { url } = yield* signInLive.handler({ account, again, service });
    const started = yield* startPageLive.handler({
      ...POSTED,
      query_params: Object.fromEntries(new URL(url).searchParams),
    });
    assert.equal(started.status_code, 302, account);
    const { location } = started.headers;
    assert.ok(location !== undefined);
    const asked = new URL(location);
    assert.equal(asked.origin, google.origin);
    authorized.push({
      access: asked.searchParams.get("access_type"),
      client: asked.searchParams.get("client_id"),
      prompt: asked.searchParams.get("prompt"),
    });
    return yield* callbackPageLive
      .handler({
        headers: {},
        query_params: provider.consent(location),
      })
      .pipe(Effect.flatMap(landed));
  });

const signIn = (
  account: string,
  index: number,
  service: string,
  again = false
) =>
  Effect.gen(function* signedIn() {
    const back = yield* attempt(account, service, index, again);
    assert.equal(back.status_code, 200, account);
    const token = provider.accessToken;
    assert.ok(token !== undefined);
    return token;
  });

/** Reads who the account is through one of its services, from the provider's side. */
const readAs = (index: number, account: string, service: string) =>
  Effect.gen(function* readIdentity() {
    const reply = yield* requestLive.handler({
      account,
      method: "GET",
      path: "/api/me",
      service,
    });
    assert.equal(reply.status, 200, `${account} through ${service}`);
    assert.deepEqual(reply.body, person(index));
  });

/** The token an account's request went out with, read from the provider's side. */
const tokenOf = (index: number, account: string, service: string) =>
  Effect.gen(function* sentWith() {
    yield* readAs(index, account, service);
    return provider.headers.at(-1)?.authorization;
  });

const checkAll = (expected: ReadonlyMap<string, number>) =>
  Effect.gen(function* everyAccount() {
    // A suite's accounts are the suite's: one per person, with both services' scopes.
    const listed = yield* listAccountsLive.handler({ service: "google" });
    assert.equal(listed.accounts.length, expected.size);
    for (const entry of listed.accounts) {
      const index = expected.get(entry.account);
      assert.ok(index !== undefined, entry.account);
      assert.deepEqual(entry.identity, {
        email: person(index).email,
        id: person(index).id,
        name: person(index).email,
      });
      assert.equal(entry.status, "connected", entry.account);
      for (const scope of [...mail.auth.scopes, ...drive.auth.scopes]) {
        assert.ok(entry.scopes.includes(scope), `${entry.account}: ${scope}`);
      }
    }
    for (const [account, index] of expected) {
      yield* readAs(index, account, mail.id);
      yield* readAs(index, account, drive.id);
    }
  });

test("a hundred Google identities share one Google app, each its own account, and reconnecting one leaves the others linked", async () => {
  authorized.length = 0;
  const tokensBefore = google.tokenRequests.length;
  const run = session();
  const exit = await run(
    Effect.gen(function* identities() {
      yield* services.set(mail.id, mail);
      yield* services.set(drive.id, drive);
      yield* keepClientSecretLive.handler({
        client_id: CLIENT,
        secret: SECRET,
        service: mail.id,
      });
      const expected = new Map<string, number>();
      const tokens = new Set<string>();
      for (let index = 1; index <= 100; index += 1) {
        const account = `person-${index}`;
        tokens.add(yield* signIn(account, index, mail.id));
        // Turning Drive on for an account its suite already has.
        tokens.add(yield* signIn(account, index, drive.id));
        expected.set(account, index);
      }
      assert.equal(tokens.size, 200, "every sign-in its own token");
      yield* checkAll(expected);

      const chosen = { account: "person-37", service: mail.id };
      const before = yield* getAccountLive.handler(chosen);
      const renewed = yield* signIn("person-37", 37, mail.id, true);
      const after = yield* getAccountLive.handler(chosen);
      assert.equal(after.account_id, before.account_id, "the same account");
      yield* readAs(37, "person-37", drive.id);
      assert.equal(
        provider.headers.at(-1)?.authorization,
        `Bearer ${renewed}`,
        "both of its services renewed with the new sign-in"
      );

      // A renewal for one account goes as the same app and touches no other.
      provider.expireAccessToken();
      yield* readAs(37, "person-37", mail.id);
      yield* checkAll(expected);

      // A round number in the fixture is not a maximum.
      yield* signIn("person-101", 101, mail.id);
      yield* signIn("person-101", 101, drive.id);
      expected.set("person-101", 101);
      yield* checkAll(expected);

      // Picking another Google account when reconnecting is refused, and nobody's sign-in moves.
      const held37 = yield* tokenOf(37, "person-37", mail.id);
      const held38 = yield* tokenOf(38, "person-38", mail.id);
      const wrong = yield* attempt("person-37", mail.id, 38, true);
      assert.equal(wrong.status_code, 400);
      assert.match(
        wrong.body,
        /signed in to another account of Google than this one/u
      );
      assert.equal(yield* tokenOf(37, "person-37", mail.id), held37);
      assert.equal(yield* tokenOf(37, "person-37", drive.id), held37);
      assert.equal(yield* tokenOf(38, "person-38", mail.id), held38);

      // The same Google account under a second name is refused: one account per person.
      const twice = yield* attempt("person-12-again", mail.id, 12);
      assert.equal(twice.status_code, 400);
      assert.match(twice.body, /already connected under another name/u);
      yield* readAs(12, "person-12", mail.id);
      yield* readAs(12, "person-12", drive.id);
      const listed = yield* listAccountsLive.handler({ service: "google" });
      assert.equal(listed.accounts.length, expected.size);
      assert.ok(listed.accounts.every(isServiceAccount));
      assert.equal(
        new Set(listed.accounts.map((entry) => entry.identity.id)).size,
        listed.accounts.length,
        "no identity twice"
      );
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));

  assert.equal(authorized.length, 205);
  for (const each of authorized) {
    assert.deepEqual(each, {
      access: "offline",
      client: CLIENT,
      prompt: "select_account consent",
    });
  }
  const tokenRequests = google.tokenRequests.slice(tokensBefore);
  assert.deepEqual(
    [...new Set(tokenRequests.map((each) => each.client))],
    [CLIENT],
    "every code exchange and renewal as the one app"
  );
  assert.equal(
    tokenRequests.filter((each) => each.grant === "authorization_code").length,
    205
  );
  assert.ok(
    tokenRequests.some((each) => each.grant === "refresh_token"),
    "a renewal reached Google"
  );
});
