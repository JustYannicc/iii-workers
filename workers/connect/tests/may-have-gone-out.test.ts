// A call of connect that fails as a call says nothing of what became of the request: connect can have
// sent it before it went away or the time ran out. A change says so, whichever way it is sent; a read
// says that connect did not answer, and nothing more.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { createLogger } from "evlog";
import { CallFailed, EvlogLogger, testLayer } from "iii-effect";
import { onTestFinished, test } from "vitest";

import { request, requestExact, requestSecret } from "../src/contracts.ts";
import type { Service } from "../src/contracts.ts";
import {
  defineService,
  ServiceUnavailable,
  wasNotAsked,
  wasNotSent,
} from "../src/kit.ts";
import { UNSURE } from "./redirecting.ts";

const books: Service = {
  api: { base_url: "https://api.example.com", secret_answers: ["/licence"] },
  auth: { in: "header", name: "x-key", type: "api_key" },
  id: "books",
  name: "Books",
};
const kit = defineService(books);
const held = () => ({ path: "/there" });
const change = { method: "POST", path: "/items" } as const;

/** Key material is asked for only where traces keep no payload. */
const payloadsOff = () => {
  const { env } = process;
  const before = env.III_DISABLE_TRACE_PAYLOADS;
  env.III_DISABLE_TRACE_PAYLOADS = "1";
  onTestFinished(() => {
    if (before === undefined) {
      delete env.III_DISABLE_TRACE_PAYLOADS;
    } else {
      env.III_DISABLE_TRACE_PAYLOADS = before;
    }
  });
};

/** One request through the kit, whichever way it goes. */
type Ways = ReturnType<
  typeof kit.download | typeof kit.send | typeof kit.sendGiven
>;
type Asked = Effect.Effect<unknown, Effect.Error<Ways>, Effect.Services<Ways>>;
/** What the engine says of a failed call, which nobody is told. */
const ENGINE_SAID = "the engine's own words";
/** What the kit says when each call of connect fails with this code, and what it called for it. */
const saysTo = async (code: string, asked: Asked, origin?: string) => {
  const called: string[] = [];
  const failure = await Effect.runPromise(
    Effect.flip(asked).pipe(
      Effect.provideService(EvlogLogger, createLogger()),
      Effect.provide(
        testLayer({
          intercept: ({ functionId }) => {
            called.push(functionId);
            const fields = { code, functionId, message: ENGINE_SAID };
            return Effect.fail(
              new CallFailed(
                origin === undefined ? fields : { ...fields, origin }
              )
            );
          },
        })
      )
    )
  );
  assert.ok(failure instanceof ServiceUnavailable, String(failure));
  assert.equal(failure.service, "books");
  assert.doesNotMatch(JSON.stringify(failure), new RegExp(ENGINE_SAID, "u"));
  return { called, failure, reason: failure.reason };
};

const CHANGES = [
  ...(["DELETE", "PATCH", "POST", "PUT"] as const).map((method) => ({
    asked: kit.send({ method, path: "/items/1" }),
    by: request.id,
  })),
  { asked: kit.sendWithHeaders(change), by: request.id },
  { asked: kit.sendGiven(change), by: request.id },
  { asked: kit.sendHeld(change, held), by: request.id },
  { asked: kit.sendHeldWithHeaders(change, held), by: request.id },
  // A change whose answer holds key material goes by connect's other door.
  { asked: kit.send({ ...change, path: "/licence" }), by: requestSecret.id },
];
const get = { method: "GET", path: "/items" } as const;
const account = {
  account_id: "0b0f3f0e-0000-4000-8000-000000000001",
  follow_redirects: false,
  host: "api.example.com",
} as const;
const READS = [
  { asked: kit.send(get), by: request.id },
  { asked: kit.sendWithHeaders(get), by: request.id },
  { asked: kit.sendHeld(get, held), by: request.id },
  { asked: kit.sendHeldWithHeaders(get, held), by: request.id },
  { asked: kit.download(get), by: request.id },
  { asked: kit.send({ ...get, path: "/licence" }), by: requestSecret.id },
  { asked: kit.send({ ...get, account }), by: requestExact.id },
  // A search sent as a POST.
  { asked: kit.send({ ...change, reads: true }), by: request.id },
];
/** What leaves open whether connect sent it, and what proves that connect never ran the call. */
const OPEN = ["TIMEOUT", "invocation_failed", "interrupted", "invalid_output"];
const REFUSED = ["FORBIDDEN", "caller_unanswered", "function_not_found"];
const UNFIT = "invalid_input";
const SILENT = "connect did not answer";
const NOT_FIT = "the request is not one connect takes, so nothing was sent";
const NOT_ASKED =
  "connect could not take the request, so nothing was sent; try again";

/** Each of these with each of the codes: what was said, by which door, and how often it was called. */
const eachOf = async (
  rows: readonly {
    readonly asked: Parameters<typeof saysTo>[1];
    readonly by: string;
  }[],
  codes: readonly string[]
) =>
  await Promise.all(
    rows.flatMap(({ asked, by }) =>
      codes.map(async (code) => ({
        ...(await saysTo(code, asked)),
        by,
        code,
      }))
    )
  );

test("a change connect did not answer may have been made, whichever way it was sent, and is sent once", async () => {
  payloadsOff();
  for (const { by, called, code, reason } of await eachOf(CHANGES, OPEN)) {
    assert.match(reason, /^connect did not answer\. /u, code);
    assert.match(reason, UNSURE, code);
    assert.match(reason, /look before sending it again\.$/u, code);
    assert.deepEqual(called, [by], code);
  }
});

test("one whose answer connect could not write was sent, and may have been made", async () => {
  payloadsOff();
  for (const { by, called, reason } of await eachOf(CHANGES, [
    "answer_unwritten",
  ])) {
    assert.match(reason, /^connect sent this and got an answer/u);
    assert.match(reason, UNSURE);
    assert.deepEqual(called, [by]);
  }
});

test("one connect never ran was not sent, and says so, unless what did not fit was a call further in", async () => {
  payloadsOff();
  for (const { code, reason } of await eachOf(CHANGES, [...REFUSED, UNFIT])) {
    assert.equal(reason, code === UNFIT ? NOT_FIT : NOT_ASKED, code);
  }
  const further = await saysTo("invalid_input", kit.send(change), "state::get");
  assert.match(further.reason, UNSURE);
});

test("what a worker may go by agrees with the words: a change was not sent, or may have been made, never both", async () => {
  payloadsOff();
  const codes = [...OPEN, ...REFUSED, UNFIT, "answer_unwritten"];
  for (const { code, failure } of await eachOf(CHANGES, codes)) {
    assert.equal(
      /nothing was sent/u.test(failure.message),
      wasNotSent(failure)
    );
    assert.equal(UNSURE.test(failure.message), !wasNotSent(failure), code);
    // Only one connect never took is worth making again as it is.
    assert.equal(wasNotAsked(failure), REFUSED.includes(code), code);
  }
});

test("one that does not fit connect's contract is not even sent, and says so", async () => {
  const { called, reason } = await saysTo(
    "TIMEOUT",
    kit.send({ ...change, account: "" })
  );
  assert.deepEqual(called, []);
  assert.equal(reason, NOT_FIT);
});

test("a read says only that connect did not answer, or did not take it", async () => {
  payloadsOff();
  const codes = [...OPEN, ...REFUSED, UNFIT, "answer_unwritten"];
  for (const { by, called, code, reason } of await eachOf(READS, codes)) {
    const unfit = code === UNFIT ? NOT_FIT : SILENT;
    assert.equal(reason, REFUSED.includes(code) ? NOT_ASKED : unfit, code);
    assert.deepEqual(called, [by], code);
  }
});
