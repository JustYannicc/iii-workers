// How large a value the engine's stock `state` worker takes, on the engine in III_URL: writes a
// value of growing size with state::set, then a compare-and-set of that size from it, and reads it
// back. Prints the largest size each took. Deletes its key.
//   pnpm --filter iii-effect-adapters live live/state-size.ts
import { Effect } from "effect";
import { call, layer } from "iii-effect";
import { stateGet, stateSet, stateSwap, stateTake } from "iii-effect/state";

const at = { key: `size-${process.pid}`, scope: "changes-size-probe" };
const sizes = [64, 256, 512, 1024, 2048, 4096, 8192, 16_384].map(
  (kib) => kib * 1024
);

const program = Effect.gen(function* probe() {
  for (const bytes of sizes) {
    const value = { cursor: "x".repeat(bytes) };
    const set = yield* call(
      stateSet,
      { ...at, value },
      { timeout: "20 seconds" }
    ).pipe(Effect.result);
    const next = { cursor: "y".repeat(bytes) };
    const swap = yield* call(
      stateSwap,
      { ...at, expected: value, value: next },
      { timeout: "20 seconds" }
    ).pipe(Effect.result);
    const read = yield* call(stateGet, at, { timeout: "20 seconds" }).pipe(
      Effect.result
    );
    const back =
      read._tag === "Success" ? JSON.stringify(read.success).length : -1;
    const wrote =
      set._tag === "Success"
        ? "ok"
        : `failed (${set.failure.message.slice(0, 120)})`;
    let swapped = "swapped";
    if (swap._tag === "Failure") {
      swapped = `failed (${swap.failure.message.slice(0, 120)})`;
    } else if (!swap.success.swapped) {
      swapped = "not swapped";
    }
    console.log(
      `${bytes / 1024} KiB: set ${wrote}, compare-and-set ${swapped}, read back ${back} bytes`
    );
  }
  yield* call(stateTake, at).pipe(Effect.ignore);
});

await Effect.runPromise(
  program.pipe(
    Effect.provide(
      layer({
        description: "Throwaway state size probe.",
        name: `size-probe-${process.pid}`,
        version: "0.0.0-live",
      })
    )
  )
);
process.exit(0);
