import { Effect } from "effect";
import type { AnySpec } from "iii-effect/contract";

const isSpec = (value: unknown): value is AnySpec =>
  typeof value === "object" &&
  value !== null &&
  "id" in value &&
  "input" in value &&
  "json" in value;

/** Functions the worker can run, by the id used for their service requests. */
export const functionIds = (
  worker: string,
  exported: Iterable<readonly [string, unknown]>
) =>
  [...exported].flatMap(([, each]) =>
    isSpec(each) &&
    each.id.startsWith(`${worker}::`) &&
    !each.private &&
    each.refuses === undefined &&
    !each.id.endsWith("::describe")
      ? [each.id]
      : []
  );

/** The contracts use the service kit, so read them once the worker has started. */
export const functionsOf = <Contracts extends object>(
  worker: string,
  contracts: () => Promise<Contracts>,
  additional: readonly string[] = []
) =>
  Effect.promise(contracts).pipe(
    Effect.map((module) => [
      ...functionIds(worker, Object.entries(module)),
      ...additional,
    ])
  );
