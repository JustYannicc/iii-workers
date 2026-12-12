/** Elements kept inside one collected element. Apple's hold a few hundred at most (an HRV list's beats). */
export const MAX_CHILDREN = 10_000;

/** An element a read collects held more than MAX_CHILDREN elements. */
export class TooManyChildrenError extends Error {
  override readonly name = "TooManyChildrenError";
  constructor() {
    super(
      `An element of the export holds more than ${MAX_CHILDREN} elements; Apple's hold a few hundred. This is not an Apple Health export, or it is damaged.`
    );
  }
}
