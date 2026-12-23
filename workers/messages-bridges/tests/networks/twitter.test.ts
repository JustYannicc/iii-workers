import assert from "node:assert/strict";
import { randomInt, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";

import { Effect, Layer, Predicate, Schema } from "effect";
import type { WideEvent } from "evlog";
import {
  call,
  defineFunction,
  eventText,
  implement,
  memoryState,
  serve,
  testLayer,
} from "iii-effect";
import { onTestFinished, test } from "vitest";

import { cancel, step } from "../../src/contracts.ts";
import { Machine } from "../../src/machine.ts";
import { networkOf } from "../../src/networks/index.ts";
import { accountOf, selfOf } from "../../src/portals.ts";
import { servicesOf } from "../../src/registration.ts";
import { settings } from "../../src/settings.ts";
import { cancelLive, stepLive } from "../../src/sign-in.ts";

const network = "twitter";
const account = "main";
const login = "12345";
const prefix = "fi.mau.twitter.login.";

const row = { account, service: "messages-bridges-twitter" };

test("X has its own row beside WhatsApp and signs in only in the browser", () => {
  const x = networkOf(network);
  assert.deepEqual(servicesOf([{ network: "whatsapp" }, { network }]), [
    { id: "messages-bridges-whatsapp", name: "WhatsApp" },
    { id: row.service, name: "X" },
  ]);
  assert.equal(x.browserSignIn?.site, row.service);
  assert.equal(x.flow(["password", "cookies"], { code: false }), "cookies");
  assert.equal(x.flow(["password"], { code: false }), undefined);
  assert.equal(x.flow(["cookies"], { code: true }), undefined);
  const linked = accountOf(network, {
    id: login,
    state: { state_event: "CONNECTED" },
  });
  assert.equal(linked.network, "X");
  assert.equal(linked.id, `${network}:${login}`);
  const self = selfOf("@owner:example.org", linked.id);
  assert.ok(self(`@twitter_${login}:example.org`));
  assert.ok(!self(`@twitter_${login}6:example.org`));
});

const resolve = defineFunction({
  description: "Resolve the test bridge reference.",
  id: "secrets::resolve",
  input: Schema.Struct({ ref: Schema.String }),
  output: Schema.Struct({ name: Schema.String, value: Schema.String }),
});

// A completed browser sign-in leaves this step at the bridge. No session
// data goes through the test worker, Connect or the form.
const passcode = (name: string) => ({
  login_id: "attempt",
  step_id: `${prefix}juicebox_pin`,
  type: "user_input",
  user_input: { fields: [{ id: "pin", name, type: "2fa_code" }] },
});
const complete = {
  login_id: "attempt",
  step_id: `${prefix}complete`,
  type: "complete",
  complete: { user_login_id: login },
};

const bridge = async (first = passcode("Passcode")) => {
  const secret = randomUUID();
  const pin = String(randomInt(0, 1000)).padStart(4, "0");
  const user = "@owner:example.org";
  const paths: string[] = [];
  const supplied: boolean[] = [];
  const routes = new Map<string, object>([
    ["/login/flows", { flows: [{ id: "cookies" }, { id: "password" }] }],
    ["/login/start/cookies", first],
    ["/login/cancel/attempt", {}],
    [`/login/step/attempt/${prefix}juicebox_pin/user_input`, complete],
  ]);
  // The bridge lists the login once the sign-in completed it, and none before.
  let completed = false;
  const whoami = () => ({
    logins: completed
      ? [{ id: login, name: "example", state: { state_event: "CONNECTED" } }]
      : [],
  });
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    const path = url.pathname.replace(/^\/_matrix\/provision\/v3/u, "");
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
    });
    request.on("end", () => {
      paths.push(path);
      if (path.startsWith("/login/step/")) {
        const body = Schema.decodeUnknownSync(
          Schema.fromJsonString(Schema.Record(Schema.String, Schema.String))
        )(Buffer.concat(chunks).toString());
        supplied.push(Object.keys(body).length === 1 && body.pin === pin);
      }
      const allowed =
        request.headers.authorization === `Bearer ${secret}` &&
        url.searchParams.get("user_id") === user;
      if (allowed && routes.get(path) === complete) {
        completed = true;
      }
      const answer = path === "/whoami" ? whoami() : routes.get(path);
      const reply = allowed ? answer : undefined;
      response.writeHead(reply === undefined ? 403 : 200, {
        "content-type": "application/json",
      });
      response.end(JSON.stringify(reply ?? {}));
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  onTestFinished(() => {
    server.closeAllConnections();
    server.close();
  });
  const address = server.address();
  assert.ok(Predicate.isNotNull(address) && !Predicate.isString(address));
  const url = `http://127.0.0.1:${address.port}`;
  const events: WideEvent[] = [];
  const state = memoryState();
  const worker = serve(
    stepLive,
    cancelLive,
    implement(resolve, () => Effect.succeed({ name: "BRIDGE", value: secret }))
  ).pipe(
    Layer.provide(
      Layer.succeed(Machine, {
        user,
        homeserver: url,
        token: "secret://MATRIX",
        bridges: [
          {
            network: "whatsapp",
            url: "http://127.0.0.1:1",
            secret: "secret://OTHER",
          },
          { network, url, secret: "secret://BRIDGE" },
        ],
      })
    ),
    Layer.provide(
      settings.of({
        events: false,
        foundSeconds: 1,
        healthMinutes: 5,
        logoutSeconds: 10,
        lookGapSeconds: 1,
        mostAttachmentMegabytes: 1,
        mostWaiting: 100,
        raiseAttempts: 3,
        raisesPerLook: 25,
        reportMinutes: 60,
        retrySeconds: 15,
        stepWaitSeconds: 1,
        ownSignInHours: 24,
        handOverHours: 24,
        sweepMinutes: 30,
        syncSeconds: 1,
      })
    ),
    Layer.provideMerge(
      testLayer({
        caller: { worker: "connect" },
        state,
        onEvent: (event) => {
          events.push(event);
        },
      })
    )
  );
  const advance = async (input: typeof step.input.Type) =>
    await Effect.runPromise(call(step, input).pipe(Effect.provide(worker)));
  const stop = async (sign_in_id: string) =>
    await Effect.runPromise(
      call(cancel, { ...row, sign_in_id }).pipe(Effect.provide(worker))
    );
  return { events, advance, stop, paths, secret, pin, supplied };
};

test("after browser sign-in only the masked X Chat PIN goes to the pending login, once", async () => {
  const { events, advance, paths, secret, pin, supplied } = await bridge();
  const first = await advance(row);
  assert.ok("ask" in first);
  assert.deepEqual(first.ask, [
    { kind: "password", label: "4-digit X Chat PIN", name: "pin" },
  ]);
  const sign = { ...row, sign_in_id: first.sign_in_id };
  assert.deepEqual(await advance(sign), first);
  const answer = { ...sign, input: { pin } };
  assert.ok(
    "refused" in
      (await advance({ ...answer, service: "messages-bridges-whatsapp" }))
  );
  assert.deepEqual(await advance(answer), {
    // The bridge names the login by its screen name; connect shows the person's own @handle.
    done: { id: login, name: "@example" },
  });
  assert.ok("refused" in (await advance(answer)));
  assert.deepEqual(supplied, [true]);
  assert.deepEqual(paths, [
    // Whether another login is at the bridge: none, so a second account's check goes no further.
    "/whoami",
    "/login/flows",
    "/login/start/cookies",
    `/login/step/attempt/${prefix}juicebox_pin/user_input`,
    // The same, asked again under the lock as the login is kept; then the login's name.
    "/whoami",
    "/whoami",
  ]);
  const logged = eventText(events);
  assert.ok(!logged.includes(secret));
  assert.ok(!logged.split(/[^a-zA-Z0-9]+/u).includes(pin));
});

test("creating a PIN requires X's own screen, and the bridge login is cancelled", async () => {
  const { advance, paths, supplied } = await bridge(
    passcode("Create your PIN code")
  );
  const result = await advance(row);
  assert.ok("refused" in result);
  assert.match(result.refused.why, /Set up your X Chat PIN in X/u);
  assert.equal(paths.at(-1), "/login/cancel/attempt");
  assert.deepEqual(supplied, []);
});

test("cancelling the PIN stops the sign-in and a stale answer cannot reopen it", async () => {
  const { advance, stop, paths } = await bridge();
  const first = await advance(row);
  assert.ok("ask" in first);
  assert.deepEqual(await stop(first.sign_in_id), { cancelled: true });
  const stale = await advance({
    ...row,
    sign_in_id: first.sign_in_id,
    input: { pin: String(randomInt(1000, 10_000)) },
  });
  assert.ok("refused" in stale);
  assert.deepEqual(paths, [
    "/whoami",
    "/login/flows",
    "/login/start/cookies",
    "/login/cancel/attempt",
  ]);
});

test("an unexpected prompt cannot turn into a credential form", () => {
  const x = networkOf(network);
  for (const field of [
    { id: "password", name: "Password", type: "password" },
    { id: "pin", name: "Passcode", type: "text" },
    { id: "pin", name: "New PIN", type: "2fa_code" },
  ]) {
    assert.notEqual(x.refuseField(field), undefined);
  }
});
