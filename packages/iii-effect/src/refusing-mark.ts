// A write that says `refuses` is served by person-approval's `refusing` alone. `refusing` marks the
// handler it builds, for its contract, and `implement` refuses any other handler for such a
// contract; `serve` refuses an implementation `implement` did not build. The mark is a WeakMap
// entry this module keeps, keyed by the handler itself, so a wrapper, a copy or a handler built for
// another contract has none. `markRefusing` is exported only from the `iii-effect/refusing-mark`
// entry, which person-approval alone imports (`pnpm check:worker` and `pnpm check:imports` hold
// that); the rest stays inside this package. Any code in the process can still import that entry:
// this stops a mistake, not code that means to get past it.
import type { AnySpec } from "./contract.ts";

const marked = new WeakMap<WeakKey, string>();
const checked = new WeakSet<{ readonly spec: AnySpec }>();

/**
 * Marks `handler` as the refusing handler of `spec`. person-approval's `refusing` calls it on the
 * handler it builds, through `iii-effect/refusing-mark`; nothing else does.
 */
export const markRefusing = <F extends WeakKey>(
  spec: { readonly id: string },
  handler: F
): F => {
  marked.set(handler, spec.id);
  return handler;
};

/** Throws unless `handler` is `refusing`'s, built for `spec`, when `spec` says `refuses`. */
export const checkRefusingHandler = (spec: AnySpec, handler: WeakKey) => {
  if (spec.refuses === undefined) {
    return;
  }
  const madeFor = marked.get(handler);
  if (madeFor === spec.id) {
    return;
  }
  const what =
    madeFor === undefined
      ? "its handler is not person-approval's refusing"
      : `its handler is refusing(${madeFor}, …), built for another contract`;
  throw new Error(
    `${spec.id}: says refuses (onBehalf "${spec.onBehalf}"), and ${what}; serve it with implement(<contract>, refusing(<contract>, (input) => <the refusal>)) and nothing else`
  );
};

/** Notes an implementation `implement` built after checking its handler. */
export const noteChecked = <T extends { readonly spec: AnySpec }>(
  implementation: T
): T => {
  checked.add(implementation);
  return implementation;
};

/** Why `serve` refuses this implementation, if it does: one `implement` did not build for a `refuses` contract. */
export const unchecked = (implementation: {
  readonly spec: AnySpec;
}): string | undefined =>
  implementation.spec.refuses === undefined || checked.has(implementation)
    ? undefined
    : `${implementation.spec.id}: says refuses, and was not built by implement(<contract>, refusing(<contract>, …)); serve only what implement returns for it`;
