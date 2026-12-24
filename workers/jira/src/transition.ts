// Which transition a call means by `to`: its id, its name, or the status it moves to, in that
// order. Several can share a name or lead to one status ("Approve" and "Reject" both close an
// issue), and then none is chosen for the person: the call has to give the id.

export interface Offered {
  readonly id: string;
  readonly name: string;
  readonly to: string;
}

const same = (one: string, other: string) =>
  one.toLowerCase() === other.toLowerCase();

/** Every transition `wanted` can mean; the call is clear when it is one. */
export const transitionsCalled = (
  offered: readonly Offered[],
  wanted: string
): readonly Offered[] => {
  const byId = offered.filter(({ id }) => id === wanted);
  const byName = offered.filter(({ name }) => same(name, wanted));
  return (
    [byId, byName].find((found) => found.length > 0) ??
    offered.filter(({ to }) => same(to, wanted))
  );
};

/** Whether `to` is what the person reads: the transition's id, its name or the status. */
export const isSaid = (
  to: string,
  names: { readonly status: string; readonly transition: string }
) => /^\d+$/u.test(to) || same(to, names.transition) || same(to, names.status);
