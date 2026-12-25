// What Google has under two names, of which a request gives one and an answer has both.

/** A color, or a style with one: one value to a person, whose zeros Google leaves out. */
export const isColor = (name: string) => /color(?:Style)?$/iu.test(name);

/** The other name of a color, or of a filter's criteria. */
export const twinOf = (name: string): string | undefined => {
  if (name === "criteria") {
    return "filterSpecs";
  }
  if (name === "filterSpecs") {
    return "criteria";
  }
  if (!isColor(name)) {
    return undefined;
  }
  return name.endsWith("Style")
    ? name.slice(0, -"Style".length)
    : `${name}Style`;
};
