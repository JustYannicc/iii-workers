/**
 * What all of a suite's services that say something say of it, and nothing where they differ: of a
 * suite of several workers (Google), none of them alone chooses it.
 */
export const agreed = <A>(told: readonly (A | undefined)[]): A | undefined => {
  const said = told.filter((each) => each !== undefined);
  const [one] = said;
  return said.every((each) => JSON.stringify(each) === JSON.stringify(one))
    ? one
    : undefined;
};
