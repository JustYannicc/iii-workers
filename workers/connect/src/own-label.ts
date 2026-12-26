// The names connect gives an account by itself, before anyone chose one: main, then main-2, or
// account-2 for a sign-in a worker drives. Nobody means them as a name, so none is ever shown as
// one. No Node here: the page reads this too.
const OWN = /^(?:main|(?:main|account)-\d+)$/u;

/** Whether a name is connect's own, whoever typed it. */
export const isOwnLabel = (label: string): boolean => OWN.test(label);

/** A name nobody has taken yet: main first, then main-2, main-3, or from the one given on. */
export const freeName = (taken: readonly string[], from = "main"): string => {
  let next = Number(/^main-(?<at>\d+)$/u.exec(from)?.groups?.at ?? 1);
  const name = () => (next === 1 ? "main" : `main-${next}`);
  while (taken.includes(name())) {
    next += 1;
  }
  return name();
};
