// Optional output fields from Google's optional ones. connect's `given` serves request bodies, where
// any shape goes; output is checked against its contract, so each field keeps its own type here.

// T[K] without undefined, in the form TypeScript narrows a value to.
type Defined<T> = { [K in keyof T]?: NonNullable<T[K]> | (T[K] & null) };

/** A copy without the keys whose value is undefined; each kept key keeps its type. */
export const defined = <T extends Record<string, unknown>>(fields: T) => {
  const kept: Defined<T> = {};
  for (const key in fields) {
    if (Object.hasOwn(fields, key)) {
      const value = fields[key];
      if (value !== undefined) {
        kept[key] = value;
      }
    }
  }
  return kept;
};
