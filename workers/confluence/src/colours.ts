// Whether readers can tell a text from what it stands on. White words on a white page are on the page
// and in the line, and nobody who reads the page sees them.

interface Colour {
  readonly red: number;
  readonly green: number;
  readonly blue: number;
  /** How much of it covers what is behind, from 0 to 1. */
  readonly covers: number;
}

/** The names of colours close to white or black: any other is told from its background by its name. */
const NAMED: ReadonlyMap<string, string> = new Map([
  ["aliceblue", "#f0f8ff"],
  ["antiquewhite", "#faebd7"],
  ["azure", "#f0ffff"],
  ["beige", "#f5f5dc"],
  ["black", "#000000"],
  ["cornsilk", "#fff8dc"],
  ["floralwhite", "#fffaf0"],
  ["ghostwhite", "#f8f8ff"],
  ["honeydew", "#f0fff0"],
  ["ivory", "#fffff0"],
  ["lavender", "#e6e6fa"],
  ["lavenderblush", "#fff0f5"],
  ["lemonchiffon", "#fffacd"],
  ["lightcyan", "#e0ffff"],
  ["lightgoldenrodyellow", "#fafad2"],
  ["lightyellow", "#ffffe0"],
  ["linen", "#faf0e6"],
  ["mintcream", "#f5fffa"],
  ["oldlace", "#fdf5e6"],
  ["papayawhip", "#ffefd5"],
  ["seashell", "#fff5ee"],
  ["snow", "#fffafa"],
  ["transparent", "#ffffff00"],
  ["white", "#ffffff"],
  ["whitesmoke", "#f5f5f5"],
]);

const HEX = /^#(?<digits>[0-9a-f]{3,8})$/u;
const RGB = /^rgb\((?<parts>[\d, ]+)\)$/u;
/** Atlassian's own names for colours, each with the colour to take where the name is unknown. */
const TOKEN = /^var\((?<name>--ds-[a-z0-9.-]+)(?:,\s*(?<instead>.*))?\)$/u;
/** The tokens for text on a dark ground, and for the ground itself. */
const LIGHT_TOKEN = /inverse|surface|background/u;
const MOST = 255;

const fromHex = (digits: string): Colour | undefined => {
  const each =
    digits.length < 6
      ? digits.replaceAll(/./gu, (digit) => digit + digit)
      : digits;
  const [red, green, blue, covers = MOST] = (each.match(/../gu) ?? []).map(
    (pair) => Number.parseInt(pair, 16)
  );
  return red === undefined || green === undefined || blue === undefined
    ? undefined
    : { blue, covers: covers / MOST, green, red };
};

/** The colour some CSS says, `isWords` for that of a text; undefined for a name this file has not. */
const colourOf = (css: string, isWords = false): Colour | undefined => {
  const text = css.trim().toLowerCase();
  const token = TOKEN.exec(text)?.groups;
  if (token !== undefined) {
    // A page shows the token's own colour, so words are not taken for the one written beside it.
    return isWords && LIGHT_TOKEN.test(token.name ?? "")
      ? colourOf("white")
      : colourOf(token.instead ?? "");
  }
  const digits = HEX.exec(NAMED.get(text) ?? text)?.groups?.digits;
  if (digits !== undefined) {
    return fromHex(digits);
  }
  const [red, green, blue] = (RGB.exec(text)?.groups?.parts ?? "")
    .split(",")
    .map(Number);
  return red === undefined || green === undefined || blue === undefined
    ? undefined
    : { blue, covers: 1, green, red };
};

/** How bright a colour is to the eye, from 0 to 1, as WCAG counts it. */
const brightness = ({ blue, green, red }: Colour) => {
  const [r = 0, g = 0, b = 0] = [red, green, blue].map((part) => {
    const share = Math.min(part, MOST) / MOST;
    return share <= 0.04045 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

/** Below this contrast words are not read, only found by whoever selects them. */
const UNSEEN = 1.25;
const FAINT = 0.15;
/** What a page stands on. */
export const PAPER = "#ffffff";

/** Whether words of `colour` cannot be told from the `ground` they stand on. */
export const isUnseen = (colour: string, ground: string) => {
  const words = colourOf(colour, true);
  const under = colourOf(ground);
  if (words === undefined || under === undefined) {
    return colour.trim().toLowerCase() === ground.trim().toLowerCase();
  }
  const [low = 0, high = 0] = [brightness(words), brightness(under)].toSorted(
    (one, other) => one - other
  );
  return words.covers < FAINT || (high + 0.05) / (low + 0.05) < UNSEEN;
};
