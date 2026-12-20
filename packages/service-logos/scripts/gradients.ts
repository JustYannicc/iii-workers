import type { Gradient } from "../src/drawing.ts";

type Attributes = ReadonlyMap<string, string>;
const LENGTH = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?%?$/u;
const TRANSFORM =
  /^(?:(?:matrix|translate|scale|rotate|skewX|skewY)\([\d.eE+,\s-]+\)\s*)+$/u;

const fraction = (value: string) => {
  const number = Number(value.replace(/%$/u, ""));
  if (
    !LENGTH.test(value) ||
    number < 0 ||
    number > (value.endsWith("%") ? 100 : 1)
  ) {
    throw new Error("Invalid SVG gradient fraction");
  }
  return value;
};

const stop = (attrs: Attributes) => {
  const colour = attrs.get("stop-color") ?? "#000000";
  if (!/^#(?:[a-f\d]{3}|[a-f\d]{6})$/iu.test(colour)) {
    throw new Error("Invalid SVG stop colour");
  }
  const hex = colour.slice(1).toUpperCase();
  return {
    hex: hex.length === 3 ? hex.replaceAll(/./gu, "$&$&") : hex,
    offset: fraction(attrs.get("offset") ?? "0"),
    opacity: fraction(attrs.get("stop-opacity") ?? "1"),
  };
};

const coordinatesOf = (attrs: Attributes) => {
  const coordinates: Gradient["coordinates"] = {};
  for (const key of [
    "x1",
    "x2",
    "y1",
    "y2",
    "cx",
    "cy",
    "r",
    "fx",
    "fy",
    "fr",
  ] as const) {
    const value = attrs.get(key);
    if (value !== undefined) {
      if (!LENGTH.test(value)) {
        throw new Error("Invalid SVG gradient coordinate");
      }
      coordinates[key] = value;
    }
  }
  return coordinates;
};

export const gradientOf = (
  kind: Gradient["kind"],
  attrs: Attributes,
  stops: Attributes[]
): Gradient => {
  const id = attrs.get("id");
  const parent = attrs.get("href") ?? attrs.get("xlink:href");
  const gradientUnits = attrs.get("gradientUnits");
  const gradientTransform = attrs.get("gradientTransform");
  const spreadMethod = attrs.get("spreadMethod");
  if (
    id === undefined ||
    (attrs.has("href") && attrs.has("xlink:href")) ||
    (gradientUnits !== undefined &&
      gradientUnits !== "userSpaceOnUse" &&
      gradientUnits !== "objectBoundingBox") ||
    (gradientTransform !== undefined && !TRANSFORM.test(gradientTransform)) ||
    (spreadMethod !== undefined &&
      spreadMethod !== "pad" &&
      spreadMethod !== "reflect" &&
      spreadMethod !== "repeat")
  ) {
    throw new Error("Invalid SVG gradient");
  }
  return {
    id,
    kind,
    coordinates: coordinatesOf(attrs),
    stops: stops.map(stop),
    ...(parent !== undefined && { parent: parent.slice(1) }),
    ...(gradientUnits !== undefined && { gradientUnits }),
    ...(gradientTransform !== undefined && { gradientTransform }),
    ...(spreadMethod !== undefined && { spreadMethod }),
  };
};

// Collect all definitions first. Google uses radial gradients that inherit
// their stops from linear gradients, and paint may precede its definition.
export const gradientColours = (gradients: Gradient[]) => {
  const byId = new Map(gradients.map((gradient) => [gradient.id, gradient]));
  const colours = new Map<string, string>();
  for (const gradient of gradients) {
    const seen = new Set<string>();
    let current = gradient;
    let colour = current.stops[0]?.hex;
    while (current.parent !== undefined) {
      const parent = byId.get(current.parent);
      if (!parent || seen.has(parent.id)) {
        throw new Error("Missing or cyclic SVG gradient reference");
      }
      seen.add(parent.id);
      current = parent;
      colour ??= current.stops[0]?.hex;
    }
    if (colour === undefined) {
      throw new Error("SVG gradient has no stops");
    }
    colours.set(gradient.id, colour);
  }
  return colours;
};
