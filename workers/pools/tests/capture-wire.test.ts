import assert from "node:assert/strict";

import { Effect, Layer, Schema } from "effect";
import { CallFailed, implement, serve, testLayer } from "iii-effect";
import { evidencePut, EvidenceRefused } from "ledger/contracts";
import type { Evidence } from "pool-restore";
import { onTestFinished, test, vi } from "vitest";

import { issue, submit } from "../src/capture/issuer.ts";
import { example } from "./capture-fixture.ts";

test.each([
  ["invalid", "absent"],
  ["conflict", "absent"],
  ["unavailable", "absent"],
  ["invalid", "timed out"],
  ["conflict", "timed out"],
  ["unavailable", "timed out"],
] as const)(
  "redacted Ledger %s keeps its retry decision with %s detail",
  async (reason, detail) => {
    vi.stubEnv("III_EFFECT_FAILURE_WIRE_MODE", "redacted");
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    const { request, arm, evidence, pin, published } = example();
    arm();
    const failures: unknown[] = [];
    const messages: string[] = [];
    let sends = 0;
    let details = 0;
    const ledger = serve(
      implement(evidencePut, () => {
        sends += 1;
        return Effect.fail(new EvidenceRefused({ reason }));
      })
    ).pipe(
      Layer.provideMerge(
        testLayer({
          name: "ledger",
          caller:
            detail === "absent"
              ? { worker: "pools" }
              : { worker: "pools", function: "capture", invocation: "one" },
          intercept: ({ functionId }, proceed) => {
            if (functionId !== "ledger::failure-detail") {
              return proceed.pipe(
                Effect.tapError((failure) =>
                  Effect.sync(() => {
                    messages.push(failure.message);
                  })
                )
              );
            }
            details += 1;
            return Effect.fail(
              new CallFailed({ functionId, code: "TIMEOUT", message: "late" })
            );
          },
        })
      )
    );
    const put = (input: Evidence) =>
      submit(input).pipe(
        Effect.tapError((failure) =>
          Effect.sync(() => {
            failures.push(failure);
          })
        ),
        Effect.provide(ledger)
      );
    const result = await Effect.runPromise(
      Effect.flip(
        issue({ ...request, put }, evidence.message, pin.capturedAtMs)
      )
    );
    assert.equal(result._tag, "HourlyUnavailable");
    assert.equal(published(), undefined);
    assert.equal(sends, reason === "unavailable" ? 2 : 1);
    assert.equal(details, detail === "absent" ? 0 : sends);
    assert.equal(messages.length, sends);
    const envelope = Schema.decodeUnknownSync(
      Schema.fromJsonString(
        Schema.Struct({
          redacted: Schema.Literal(true),
          complete: Schema.Literal(true),
          reference: Schema.optionalKey(Schema.String),
        })
      )
    );
    for (const message of messages) {
      assert.equal(
        envelope(message).reference === undefined,
        detail === "absent"
      );
    }
    assert.equal(failures.length, sends);
    for (const failure of failures) {
      assert.ok(failure instanceof EvidenceRefused);
      assert.equal(failure.reason, reason);
    }
  }
);
