// A function whose work is one operation of the bridge: the input goes over as it is, the answer
// is decoded with the contract's own output schema. The wide event gets the operation and the
// counts the answer carries (ids, totals, dry run), never a field's text: that is a person's own.
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import type { FunctionSpec, WireSchema } from "iii-effect/contract";

import { Bridge } from "./bridge.ts";
import type { Failure } from "./contract/failures.ts";

const COUNTS = [
  "dry_run",
  "matched",
  "changed",
  "total",
  "id",
  "would_add",
  "would_change",
  "notes",
  "cards",
  "bytes",
  "new",
  "updated",
  "duplicate",
  "created",
  "renamed",
] as const;

const COUNTED = new Set<string>(COUNTS);

const countsOf = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null
    ? Object.fromEntries(
        Object.entries(value).filter(
          ([key, field]) =>
            COUNTED.has(key) &&
            (typeof field === "number" || typeof field === "boolean")
        )
      )
    : {};

/** Sends a call's input to the bridge's `op` and decodes the answer as `output` describes. */
export const askBridge = <O>(
  output: WireSchema<O>,
  op: string,
  args: unknown
) =>
  Effect.gen(function* askBridgeRun() {
    const bridge = yield* Bridge;
    const wide = yield* EvlogLogger;
    wide.set({ anki: { op } });
    const answer = yield* bridge
      .run(op, args)
      .pipe(
        Effect.tapError((failure) =>
          failure._tag === "SyncFailed" && failure.auth
            ? bridge.forgetAccount
            : Effect.void
        )
      );
    const decoded = yield* Schema.decodeUnknownEffect(
      Schema.toCodecJson(output)
    )(answer.result).pipe(Effect.orDie);
    wide.set({ anki: { ...countsOf(decoded), wrote: answer.wrote } });
    return decoded;
  });

/**
 * The bridge operation a function is: its id without the worker's prefix, :: as dots
 * (`anki::notes::add` is `notes.add`), the key of python/bridge/main.py's table.
 */
export const operationOf = (id: string) =>
  id.replace(/^anki::/u, "").replaceAll("::", ".");

/** The implementation of a contract that is one bridge operation. */
export const bridged = <I, O, R = never>(
  spec: FunctionSpec<I, O, Failure>,
  prepare: (input: I) => Effect.Effect<unknown, Failure, R> = Effect.succeed
) =>
  implement(spec, (input) =>
    prepare(input).pipe(
      Effect.flatMap((args) =>
        askBridge(spec.output, operationOf(spec.id), args)
      )
    )
  );
