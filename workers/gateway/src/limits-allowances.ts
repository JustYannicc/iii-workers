// Of the accounts behind one vendor subscription, the one figure a display window counts: each
// allowance once, whatever order the accounts come in. Pure.
import type { PoolAccount } from "./limits-pool.ts";

/** The allowance behind an account: its subscription when known, else the account itself. */
export const allowanceOf = (account: PoolAccount) => {
  const email = account.email?.trim().toLowerCase();
  return email === undefined || email === ""
    ? `account:${account.index}`
    : `${account.kind}:${email}`;
};

/** One allowance's figures, as the entry counts them; undefined where none can be shown. */
export interface Figure {
  readonly used: number | undefined;
  readonly resetsAt: number | undefined;
  readonly effectiveUsed: number | undefined;
  readonly refill: number | undefined;
  readonly observedAt: number | undefined;
}

/** The value the figures agree on; undefined (withheld) when they disagree. */
const agreed = <T>(values: readonly T[]) =>
  values.every((value) => value === values[0]) ? values[0] : undefined;

/**
 * One figure per allowance. Of the accounts behind one subscription, a strictly newer answer
 * supersedes the others; equal figures count once; otherwise each field they disagree on is
 * withheld, so the figure never depends on the order the accounts come in.
 */
export const perAllowance = (
  figures: readonly (readonly [string, Figure])[]
) => {
  const byAllowance = new Map<string, Figure[]>();
  for (const [key, figure] of figures) {
    const group = byAllowance.get(key) ?? [];
    group.push(figure);
    byAllowance.set(key, group);
  }
  return [...byAllowance.values()].map((group): Figure => {
    const times = group.map((figure) => figure.observedAt);
    const latest = Math.max(...times.map((at) => at ?? Number.NaN));
    const newest = group.filter((figure) => figure.observedAt === latest);
    const [only] = newest;
    if (Number.isFinite(latest) && newest.length === 1 && only !== undefined) {
      return only;
    }
    const known = times.filter((at) => at !== undefined);
    return {
      effectiveUsed: agreed(group.map((figure) => figure.effectiveUsed)),
      observedAt: known.length === 0 ? undefined : Math.min(...known),
      refill: agreed(group.map((figure) => figure.refill)),
      resetsAt: agreed(group.map((figure) => figure.resetsAt)),
      used: agreed(group.map((figure) => figure.used)),
    };
  });
};
