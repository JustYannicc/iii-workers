// The names connect gives an account by itself, before anyone chose one: main, then main-2, or
// account-2 for a sign-in a worker drives. Nobody means them as a name, so none is ever shown as
// one. No Node here: the page reads this too.
const OWN = /^(?:main|(?:main|account)-\d+)$/u;

/** Whether a name is connect's own, whoever typed it. */
export const isOwnLabel = (label: string): boolean => OWN.test(label);

/** A name nobody has taken yet: main first, then main-2, main-3. */
export const freeName = (taken: readonly string[]): string => {
  if (!taken.includes("main")) {
    return "main";
  }
  let next = 2;
  while (taken.includes(`main-${next}`)) {
    next += 1;
  }
  return `main-${next}`;
};
