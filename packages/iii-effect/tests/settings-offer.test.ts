// How a worker offers its settings form to consoles of either age, on a stand-in SDK client whose
// observers a test moves through their states as the engine does.
import assert from "node:assert/strict";

import { Duration, Effect, Fiber, Layer, Queue, Stream } from "effect";
import { constVoid } from "effect/Function";
import { loggerLayer } from "evlog/effect";
import { test } from "vitest";

import { settingsForm } from "../src/console-page.ts";
import { fromClient } from "../src/sdk-client.ts";
import type { SdkClient } from "../src/sdk-client.ts";
import { IIIWorker } from "../src/service.ts";
import type { ObserverState } from "../src/service.ts";
import { waitFor } from "../src/wait-for.ts";
import { activeObserver, fakeSdk } from "./fake-sdk.ts";

interface Reason {
  readonly code: string;
  readonly message: string;
}

type Tell = (state: ObserverState, reason?: Reason) => void;

/** Offers the form for as long as `body` runs; `open` are the observers not disposed yet. */
const offering = async (
  body: (tools: {
    /** The kind of the one observer the worker holds, once there is one of `kind`. */
    readonly holds: (kind: string) => Promise<void>;
    readonly move: Tell;
    readonly offered: readonly string[];
    /** The engine is back after the connection to it was lost. */
    readonly reconnect: () => Promise<void>;
  }) => Promise<void>
) => {
  // Who waits for the engine to come back.
  const waiting = new Set<Queue.Enqueue<undefined>>();
  const reconnects = Stream.callback<undefined>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => waiting.add(queue)),
      () => Effect.sync(() => waiting.delete(queue))
    )
  );
  const open = new Map<
    number,
    { readonly kind: string; readonly tell: Tell }
  >();
  const offered: string[] = [];
  const observe: SdkClient["observe"] = (source) => {
    const id = offered.length;
    const kind = String(source.args?.kind);
    offered.push(kind);
    let tell: Tell = constVoid;
    open.set(id, {
      kind,
      tell: (state, reason) => {
        tell(state, reason);
      },
    });
    return activeObserver({
      dispose: async () => {
        open.delete(id);
        await Promise.resolve();
      },
      onStateChange: (listener) => {
        tell = listener;
        return () => {
          tell = constVoid;
        };
      },
      state: "pending",
    });
  };
  const worker = Layer.mergeAll(
    Layer.succeed(
      IIIWorker,
      fromClient(
        { ...fakeSdk().client, observe },
        {
          name: "todoist",
          reconnects,
          shutdownGrace: Duration.zero,
        }
      )
    ),
    loggerLayer()
  );
  const running = Effect.runFork(
    Effect.gen(function* offer() {
      yield* settingsForm("todoist");
      return yield* Effect.never;
    }).pipe(Effect.scoped, Effect.provide(worker))
  );
  await body({
    holds: async (kind) => {
      await Effect.runPromise(
        waitFor(
          `one observer of kind ${kind}`,
          () => {
            const kinds = [...open.values()].map((one) => one.kind);
            return kinds.join(",") === kind;
          },
          { seen: () => offered }
        )
      );
    },
    move: (state, reason) => {
      for (const one of open.values()) {
        one.tell(state, reason);
      }
    },
    offered,
    reconnect: async () => {
      await Effect.runPromise(
        waitFor("the worker to wait for the engine", () => waiting.size > 0)
      );
      for (const queue of waiting) {
        Queue.offerUnsafe(queue, undefined);
      }
    },
  });
  await Effect.runPromise(Fiber.interrupt(running));
  assert.equal(open.size, 0);
};

const unknownKind = {
  code: "INVALID_ARGS",
  message: '"form" is not one of "script", "style" or "module"',
};

test("a console that knows settings forms is offered one and nothing else, through its restarts", async () => {
  await offering(async ({ holds, move, offered }) => {
    await holds("form");
    move("active");
    move("pending");
    move("active");
    await holds("form");
    assert.deepEqual(offered, ["form"]);
  });
});

test("a console from before settings forms gets the script, and the next console is asked afresh", async () => {
  await offering(async ({ holds, move, offered }) => {
    await holds("form");
    move("error", unknownKind);
    await holds("script");
    move("active");
    await holds("script");
    // The console stops; what comes up in its place may be newer.
    move("pending");
    await holds("form");
    move("active");
    // And it may be replaced by the older one again.
    move("error", unknownKind);
    await holds("script");
    assert.deepEqual(offered, ["form", "script", "form", "script"]);
  });
});

test("a form the console took and could not load is offered again once the engine is back", async () => {
  await offering(async ({ holds, move, offered, reconnect }) => {
    await holds("form");
    move("active");
    move("error", {
      code: "UI_ASSET_FETCH_FAILED",
      message: "the content function did not answer",
    });
    await holds("");
    assert.deepEqual(offered, ["form"]);
    await reconnect();
    await holds("form");
  });
});

test("a console that refuses both kinds is asked once for each until the engine is back", async () => {
  await offering(async ({ holds, move, offered, reconnect }) => {
    await holds("form");
    move("error", unknownKind);
    await holds("script");
    move("error", unknownKind);
    await holds("");
    assert.deepEqual(offered, ["form", "script"]);
    await reconnect();
    await holds("form");
    assert.deepEqual(offered, ["form", "script", "form"]);
  });
});
