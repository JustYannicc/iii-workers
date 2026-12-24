// Which transition a call means by `to`: its id, its name, or the status it moves to, in that
// order. Several can share a name or lead to one status ("Approve" and "Reject" both close an
// issue), and then none is chosen for the person: the call has to give the id. A number is an id and
// nothing else: a transition can be named "31" too, and the line would show another's id.

export interface Offered {
  readonly id: string;
  readonly name: string;
  readonly to: string;
}

/** Whether a call gives a transition by its id. */
export const isId = (wanted: string) => /^\d+$/u.test(wanted);

const same = (one: string, other: string) =>
  one.toLowerCase() === other.toLowerCase();

/** Every transition `wanted` can mean; the call is clear when it is one. */
export const transitionsCalled = (
  offered: readonly Offered[],
  wanted: string
): readonly Offered[] => {
  if (isId(wanted)) {
    return offered.filter(({ id }) => id === wanted);
  }
  const byName = offered.filter(({ name }) => same(name, wanted));
  return byName.length > 0
    ? byName
    : offered.filter(({ to }) => same(to, wanted));
};

/** Whether `to` is what the person reads: the transition's id, its name or the status. */
export const isSaid = (
  to: string,
  names: { readonly status: string; readonly transition: string }
) => isId(to) || same(to, names.transition) || same(to, names.status);
