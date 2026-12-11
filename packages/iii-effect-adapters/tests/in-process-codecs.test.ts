/* oxlint-disable max-classes-per-file -- each function's typed failure is a class. */
// Effect's pure and local modules inside served handlers, on testLayer: a command line parsed from
// the input, a webhook HMAC over the raw request bytes, a JWT signed with a key named by a setting,
// Base64 and Hex, and a protobuf message crossing a call as base64.
import assert from "node:assert/strict";
import { test } from "node:test";

import { NodeCrypto } from "@effect/platform-node";
import { Effect, Layer, Redacted, Result, Schema } from "effect";
import { CliOutput, Command, Flag } from "effect/cli";
import { Mac, SecureRandom } from "effect/crypto";
import { Base64, Hex } from "effect/encoding";
import { Jwk, Jwt } from "effect/jose";
import { ProtobufMessage } from "effect/protobuf";
import type { WideEvent } from "evlog";
import {
  call,
  defineFunction,
  defineSettings,
  implement,
  SecretRef,
  serve,
} from "iii-effect";
import { InputStream } from "iii-sdk";

import { HttpRequest } from "../src/http-api.ts";
import { resolveSecret, SecretUnavailable } from "../src/secrets.ts";
import { cliEnvironment, Point } from "./support/in-process-codecs.ts";
import { testWorker } from "./support/test-worker.ts";

// --- effect/cli: argv from the input, output captured, nothing read from or written to the process.

const cli = defineFunction({
  description: "Runs a command line given as arguments.",
  id: "codecs::cli",
  input: Schema.Struct({ argv: Schema.Array(Schema.String) }),
  output: Schema.Struct({ lines: Schema.Array(Schema.String) }),
});

const cliLive = implement(cli, ({ argv }) =>
  Effect.gen(function* runCli() {
    const lines: string[] = [];
    const greet = Command.make(
      "greet",
      {
        count: Flag.Int("count").pipe(Flag.withDefault(1)),
        name: Flag.String("name"),
      },
      ({ count, name }) =>
        Effect.sync(() => {
          for (let index = 0; index < count; index += 1) {
            lines.push(`hello ${name}`);
          }
        })
    );
    // Help and parse errors go to the presenter, not to the console.
    const presenter = CliOutput.layerPresenter({
      present: (event) => Effect.sync(() => lines.push(`[${event._tag}]`)),
    });
    yield* Command.runWith(greet, { version: "1.0.0" })(argv).pipe(
      Effect.catch(() => Effect.sync(() => lines.push("[failed]"))),
      Effect.provide(Layer.merge(cliEnvironment, presenter))
    );
    return { lines };
  })
);

const runCli = async (argv: readonly string[]) =>
  await Effect.runPromise(
    call(cli, { argv }).pipe(
      Effect.provide(serve(cliLive).pipe(Layer.provideMerge(testWorker())))
    )
  );

await test("effect/cli: a command parses an argv from the input and runs in the handler", async () => {
  assert.deepEqual(await runCli(["--name", "Ada", "--count", "2"]), {
    lines: ["hello Ada", "hello Ada"],
  });
  assert.deepEqual(await runCli(["--help"]), { lines: ["[Help]"] });
  assert.deepEqual(await runCli(["--count", "x"]), {
    lines: ["[InvalidInvocation]", "[failed]"],
  });
});

// --- effect/crypto: a webhook's HMAC-SHA256 over the exact bytes of the request.

const WEBHOOK_KEY = new TextEncoder().encode(
  "webhook-signing-key-of-32-bytes!"
);

const webhook = defineFunction({
  description: "Checks a webhook's signature over the raw body.",
  id: "codecs::webhook",
  input: HttpRequest,
  output: Schema.Struct({
    overParsed: Schema.Boolean,
    overRaw: Schema.Boolean,
  }),
});

const webhookLive = implement(webhook, (request) =>
  Effect.gen(function* verifyWebhook() {
    const mac = yield* Mac.Mac;
    const key = yield* Effect.orDie(Mac.key(Mac.hmacSha256, WEBHOOK_KEY));
    const signature = request.headers["x-signature"];
    const tag = Hex.decode(typeof signature === "string" ? signature : "");
    if (Result.isFailure(tag) || request.request_body === undefined) {
      return { overParsed: false, overRaw: false };
    }
    const { request_body: body } = request;
    const raw = yield* Effect.promise(async () => await body.bytes());
    const parsed = new TextEncoder().encode(JSON.stringify(request.body));
    return {
      overParsed: yield* Effect.orDie(mac.verify(key, tag.success, parsed)),
      overRaw: yield* Effect.orDie(mac.verify(key, tag.success, raw)),
    };
  })
);

const macLayers = {
  "Mac.layerWebCrypto (effect alone)": Mac.layerWebCrypto.pipe(
    Layer.provide(SecureRandom.layerWebCrypto)
  ),
  "NodeCrypto.layerMac": NodeCrypto.layerMac,
} as const;

const macTest = async (label: keyof typeof macLayers) => {
  const macLayer = macLayers[label];
  await test(`effect/crypto: a webhook HMAC verifies over request_body's raw bytes, with ${label}`, async () => {
    // Whitespace the JSON parse drops, so the parsed body no longer matches what was signed.
    const raw = '{ "event": "paid",  "amount": 12 }';
    const signed = await Effect.runPromise(
      Effect.gen(function* signBody() {
        const key = yield* Mac.key(Mac.hmacSha256, WEBHOOK_KEY);
        const mac = yield* Mac.Mac;
        return Hex.encode(yield* mac.sign(key, new TextEncoder().encode(raw)));
      }).pipe(Effect.provide(macLayer))
    );
    const answer = await Effect.runPromise(
      call(webhook, {
        body: { amount: 12, event: "paid" },
        headers: { "x-signature": signed },
        method: "POST",
        path: "/hook",
        path_params: {},
        query_params: {},
        request_body: InputStream.from(raw),
      }).pipe(
        Effect.provide(
          serve(webhookLive).pipe(
            Layer.provide(macLayer),
            Layer.provideMerge(testWorker())
          )
        )
      )
    );
    assert.deepEqual(answer, { overParsed: false, overRaw: true });
  });
};

await macTest("Mac.layerWebCrypto (effect alone)");
await macTest("NodeCrypto.layerMac");

// --- effect/jose: a JWT signed with a key a setting names, verified by another function.

class BadToken extends Schema.TaggedError<BadToken>()("BadToken", {
  reason: Schema.String,
}) {}

const settings = defineSettings({
  description: "Where the token key is and who issues tokens.",
  schema: Schema.Struct({
    issuer: Schema.String.pipe(
      Schema.withDecodingDefaultKey(Effect.succeed("codecs"))
    ),
    signingKey: SecretRef.pipe(
      Schema.withDecodingDefaultKey(Effect.succeed("secret://JWT_KEY"))
    ),
  }),
});

const issue = defineFunction({
  description: "Signs a token for a subject.",
  error: SecretUnavailable,
  id: "codecs::issue",
  input: Schema.Struct({ sub: Schema.String }),
  output: Schema.Struct({ token: Schema.String }),
});

const check = defineFunction({
  description: "Verifies a token and says whose it is.",
  error: Schema.Union([BadToken, SecretUnavailable]),
  id: "codecs::check",
  input: Schema.Struct({ token: Schema.String }),
  output: Schema.Struct({ sub: Schema.String }),
});

// A base64url HS256 key of 32 bytes, as the secrets worker would hold it.
const KEY_TEXT = Base64.encodeUnpadded(new Uint8Array(32).fill(7))
  .replaceAll("+", "-")
  .replaceAll("/", "_");

const secretsStandIn = implement(
  defineFunction({
    description: "Stand-in for the secrets worker.",
    id: "secrets::resolve",
    input: Schema.Struct({ ref: Schema.String }),
    output: Schema.Struct({ name: Schema.String, value: Schema.String }),
  }),
  ({ ref }) => Effect.succeed({ name: ref.slice(9), value: KEY_TEXT })
);

const Claims = Schema.Struct({ iss: Schema.String, sub: Schema.String });

const signingKey = Effect.gen(function* signingKeyFromSettings() {
  const { signingKey: ref, issuer } = yield* settings.get;
  const value = yield* resolveSecret(ref);
  const key = yield* Effect.orDie(
    Jwk.importSecret(
      Redacted.make({ k: Redacted.value(value), kty: "oct" } as const),
      "HS256"
    )
  );
  return { issuer, key };
});

const issueLive = implement(issue, ({ sub }) =>
  Effect.gen(function* issueToken() {
    const { issuer, key } = yield* signingKey;
    const token = yield* Effect.orDie(
      Jwt.sign(Claims, { iss: issuer, sub }, key)
    );
    return { token: Redacted.value(token) };
  })
);

const checkLive = implement(check, ({ token }) =>
  Effect.gen(function* checkToken() {
    const { issuer, key } = yield* signingKey;
    const verified = yield* Jwt.verify(Claims, token, key, {
      issuer,
    }).pipe(
      Effect.mapError((error) => new BadToken({ reason: error.message }))
    );
    return { sub: verified.claims.sub };
  })
);

await test("effect/jose: a JWT signed with a key named by a setting verifies in another function", async () => {
  const events: WideEvent[] = [];
  const worker = serve(issueLive, checkLive, secretsStandIn).pipe(
    Layer.provide(NodeCrypto.layerMac),
    Layer.provide(
      settings.of({ issuer: "codecs", signingKey: "secret://JWT_KEY" })
    ),
    Layer.provideMerge(
      testWorker({
        onEvent: (event) => {
          events.push(event);
        },
      })
    )
  );
  const { sub, tampered } = await Effect.runPromise(
    Effect.gen(function* issueAndCheck() {
      const { token } = yield* call(issue, { sub: "user-1" });
      const checked = yield* call(check, { token });
      const forged = yield* Effect.flip(
        call(check, { token: `${token.slice(0, -2)}AA` })
      );
      return { sub: checked.sub, tampered: forged._tag };
    }).pipe(Effect.provide(worker))
  );
  assert.equal(sub, "user-1");
  assert.equal(tampered, "BadToken");
  assert.ok(
    !JSON.stringify(events).includes(KEY_TEXT),
    "the key is on no event"
  );
});

// --- effect/encoding: Base64 and Hex round trips.

const encodings = defineFunction({
  description: "Encodes text as Base64 and Hex and decodes both back.",
  id: "codecs::encodings",
  input: Schema.Struct({ text: Schema.String }),
  output: Schema.Struct({
    back: Schema.Array(Schema.String),
    base64: Schema.String,
    hex: Schema.String,
  }),
});

const encodingsLive = implement(encodings, ({ text }) =>
  Effect.sync(() => {
    const base64 = Base64.encode(text);
    const hex = Hex.encode(text);
    return {
      back: [base64, hex].map((encoded, index) =>
        Result.getOrThrow(
          index === 0 ? Base64.decodeString(encoded) : Hex.decodeString(encoded)
        )
      ),
      base64,
      hex,
    };
  })
);

await test("effect/encoding: Base64 and Hex round trip in a handler", async () => {
  const text = "grüße ✓";
  const answer = await Effect.runPromise(
    call(encodings, { text }).pipe(
      Effect.provide(
        serve(encodingsLive).pipe(Layer.provideMerge(testWorker()))
      )
    )
  );
  assert.equal(answer.base64, Buffer.from(text).toString("base64"));
  assert.equal(answer.hex, Buffer.from(text).toString("hex"));
  assert.deepEqual(answer.back, [text, text]);
});

// --- effect/protobuf: a message encoded in one function crosses a call as base64.

const PointFields = Schema.Struct({
  label: Schema.String,
  x: Schema.Int,
  y: Schema.Int,
});

const receive = defineFunction({
  description: "Decodes a Point sent as base64 protobuf.",
  id: "codecs::receive-point",
  input: Schema.Struct({ bytes: Schema.String }),
  output: PointFields,
});

const send = defineFunction({
  description: "Encodes a Point and sends it to receive-point.",
  id: "codecs::send-point",
  input: PointFields,
  output: Schema.Struct({ received: PointFields, sent: Schema.String }),
});

const receiveLive = implement(receive, ({ bytes }) =>
  Effect.sync(() =>
    Schema.decodeUnknownSync(PointFields)(
      Result.getOrThrow(
        ProtobufMessage.decode(Point)(Result.getOrThrow(Base64.decode(bytes)))
      )
    )
  )
);

const sendLive = implement(send, (point) =>
  Effect.gen(function* sendPoint() {
    const sent = Base64.encode(
      Result.getOrThrow(ProtobufMessage.encode(Point)(point))
    );
    const received = yield* Effect.orDie(call(receive, { bytes: sent }));
    return { received, sent };
  })
);

await test("effect/protobuf: a message crosses a call as a base64 string and decodes in the callee", async () => {
  const point = { label: "here", x: 3, y: -1 };
  const answer = await Effect.runPromise(
    call(send, point).pipe(
      Effect.provide(
        serve(sendLive, receiveLive).pipe(Layer.provideMerge(testWorker()))
      )
    )
  );
  assert.deepEqual(answer.received, point);
  // Field 1 (x) as a varint: tag 0x08 comes first.
  assert.equal(Buffer.from(answer.sent, "base64")[0], 0x08);
});
