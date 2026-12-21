import { Effect, Layer } from "effect";
import { TestClock } from "effect/testing";
import { test } from "vitest";

import { deadline } from "./team-deadline.ts";
import { postgres } from "./team-postgres.ts";

test.each(["stream", "retry", "queued"] as const)(
  "one transport deadline settles the %s request once",
  async (mode) => {
    await Effect.runPromise(
      deadline(mode).pipe(
        Effect.provide(Layer.merge(postgres, TestClock.layer()))
      )
    );
  }
);
