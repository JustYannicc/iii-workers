// Which transition a call means by `to`: its id, its name, or the status it moves to, in that order.

export interface Offered {
  readonly id: string;
  readonly name: string;
  readonly to: string;
}

export const findTransition = (
  offered: readonly Offered[],
  wanted: string
): Offered | undefined => {
  const lower = wanted.toLowerCase();
  return (
    offered.find(({ id }) => id === wanted) ??
    offered.find(({ name }) => name.toLowerCase() === lower) ??
    offered.find(({ to }) => to.toLowerCase() === lower)
  );
};
