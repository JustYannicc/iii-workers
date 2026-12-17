// The proxy holds the envelope key. OAuth records cross iii sealed, and the
// gateway never creates a secret or changes the operator's consumer grants.
import { timingSafeEqual } from "node:crypto";
import { chmodSync } from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage, Server } from "node:http";
import pathsNode from "node:path";

import { Effect, Redacted, Schedule, Schema } from "effect";
import { call, defineFunction } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { resolveSecret } from "iii-effect-adapters/secrets";
import { payloadsOffTraces } from "iii-effect/private";

const replace = defineFunction({
  description: "Replace an existing vault record only if it still matches.",
  id: "secrets::compare-and-set",
  input: Schema.Struct({
    expected: Schema.String,
    name: Schema.String,
    value: Schema.String,
  }),
  output: Schema.Struct({ swapped: Schema.Boolean }),
});

interface Options {
  readonly accounts: readonly string[];
  readonly serviceAccounts?: readonly string[];
  readonly inactiveAccounts?: readonly string[];
  readonly matchesSlots?: (signal: AbortSignal) => Promise<boolean>;
  readonly key: string;
  readonly socket: string;
  readonly check: Effect.Effect<void, unknown>;
}

const isEnvelope = (text: string) =>
  text.length >= 40 && text.length <= 65_536 && /^[A-Za-z0-9_-]+$/u.test(text);
class VaultRefused extends Schema.TaggedError<VaultRefused>()(
  "VaultRefused",
  {}
) {}
// Do not attach the parse failure. Its message can contain the input.
const denied = () => new VaultRefused();
const input = Schema.Struct({
  account: Schema.String,
  expected: Schema.String,
  value: Schema.String,
});

const parse = async (req: IncomingMessage, token: Buffer) => {
  const actual = Buffer.from(req.headers.authorization ?? "");
  if (
    req.method !== "POST" ||
    req.url !== "/vault" ||
    actual.length !== token.length ||
    !timingSafeEqual(actual, token)
  ) {
    throw denied();
  }
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of req) {
    if (!Buffer.isBuffer(chunk)) {
      throw denied();
    }
    length += chunk.length;
    if (length > 132_000) {
      throw denied();
    }
    chunks.push(chunk);
  }
  const body: unknown = JSON.parse(Buffer.concat(chunks).toString("utf-8"));
  if (!Schema.is(input)(body)) {
    throw denied();
  }
  return body;
};
const respond = (options: Options, token: Buffer, request: IncomingMessage) =>
  Effect.gen(function* handleVaultRequest() {
    const { account, expected, value } = yield* Effect.tryPromise({
      try: async () => await parse(request, token),
      catch: denied,
    });
    if (!options.accounts.includes(account)) {
      return yield* Effect.fail(denied());
    }
    const name = `pool.${account}`;
    yield* options.check;
    if (
      options.inactiveAccounts?.includes(account) === true &&
      (value !== "" || expected !== "")
    ) {
      return yield* Effect.fail(denied());
    }
    if (value === "key" && expected === "") {
      // Only the preconfigured service slot can resolve its separate grant.
      // Neither a request nor an admin can supply a reference.
      if (
        options.serviceAccounts?.includes(account) !== true ||
        !payloadsOffTraces()
      ) {
        return yield* Effect.fail(denied());
      }
      const service = yield* resolveSecret(`secret://pool-key.${account}`);
      yield* options.check;
      return Redacted.value(service);
    }
    if (value === "" && expected === "") {
      const secret = Redacted.value(yield* resolveSecret(`secret://${name}`));
      if (secret !== "empty" && !isEnvelope(secret)) {
        return yield* Effect.fail(denied());
      }
      yield* options.check;
      return secret;
    }
    if (!isEnvelope(value) || !(expected === "empty" || isEnvelope(expected))) {
      return yield* Effect.fail(denied());
    }
    const { swapped } = yield* call(replace, { expected, name, value });
    if (!swapped) {
      return yield* Effect.fail(denied());
    }
    yield* options.check;
    return "swapped";
  });

// Retiring a service slot invalidates only its encrypted activation, never
// the granted key. Verify the inventory before touching any record. A lost
// reply is recoverable by checking for the literal empty marker at restart.
const retire = (options: Options) =>
  Effect.gen(function* retireSlots() {
    const inactive = options.inactiveAccounts ?? [];
    if (inactive.length === 0) {
      return;
    }
    const matches = options.matchesSlots;
    if (
      matches === undefined ||
      new Set(inactive).size !== inactive.length ||
      inactive.some(
        (account) =>
          !options.accounts.includes(account) ||
          options.serviceAccounts?.includes(account) === true
      )
    ) {
      return yield* Effect.fail(denied());
    }
    const verified = yield* Effect.tryPromise({ try: matches, catch: denied });
    if (!verified) {
      return yield* Effect.fail(denied());
    }
    const records: { expected: string; name: string }[] = [];
    for (const account of inactive) {
      yield* options.check;
      const name = `pool.${account}`;
      const secret = yield* resolveSecret(`secret://${name}`).pipe(
        Effect.retry({ times: 3, schedule: Schedule.spaced("250 millis") })
      );
      const expected = Redacted.value(secret);
      if (expected !== "empty" && !isEnvelope(expected)) {
        return yield* Effect.fail(denied());
      }
      records.push({ expected, name });
    }
    for (const { name, expected } of records) {
      if (expected !== "empty") {
        yield* options.check;
        const { swapped } = yield* call(replace, {
          name,
          expected,
          value: "empty",
        });
        if (!swapped) {
          return yield* Effect.fail(denied());
        }
        yield* options.check;
      }
    }
  });

export const serveVault = (options: Options) =>
  Effect.gen(function* openVault() {
    if (
      !pathsNode.isAbsolute(options.socket) ||
      !/^[a-f0-9]{64}$/u.test(options.key) ||
      options.accounts.length === 0 ||
      options.accounts.some(
        (account) => !/^[a-z][a-z0-9-]{0,47}$/u.test(account)
      )
    ) {
      return yield* Effect.fail(denied());
    }
    yield* retire(options);
    const token = Buffer.from(`Bearer ${options.key}`);
    const run = Effect.runForkWith(yield* Effect.context<IIIWorker>());
    yield* Effect.acquireRelease(
      Effect.callback<Server, VaultRefused>((resume) => {
        const server = createServer(
          { requestTimeout: 15_000, headersTimeout: 5000 },
          (req, res) => {
            res.setHeader("Cache-Control", "no-store");
            run(
              respond(options, token, req).pipe(
                Effect.matchCause({
                  onFailure: () => {
                    res.writeHead(403);
                    res.end();
                  },
                  onSuccess: (answer) => {
                    res.end(answer);
                  },
                })
              )
            );
          }
        );
        server.once("error", () => {
          resume(Effect.fail(denied()));
        });
        server.listen(options.socket, () => {
          try {
            chmodSync(options.socket, 0o600);
            resume(Effect.succeed(server));
          } catch {
            server.close();
            resume(Effect.fail(denied()));
          }
        });
      }),
      (server) =>
        Effect.callback<undefined>((resume) => {
          server.close(() => {
            resume(Effect.undefined);
          });
          server.closeAllConnections();
        })
    );
  });
