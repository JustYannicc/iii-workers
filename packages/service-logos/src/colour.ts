// Which of a mark's colours show on a light and on a dark page.

/** Relative luminance of a six-digit hex colour, as WCAG defines it. */
const luminanceOf = (hex: string): number => {
  const channel = (at: number) => {
    const c = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
    return c <= 0.04 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(0) + 0.7152 * channel(2) + 0.0722 * channel(4);
};

const contrast = (a: number, b: number) =>
  (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);

/** A near-black page and a white one, the two a logo must show on. */
const DARK = luminanceOf("121212");
const LIGHT = 1;

/**
 * Whether a brand colour would all but vanish on one of the two themes: under 1.5:1 against a
 * near-black or a white background. Pass "dark" when choosing between two variants on a dark tile.
 */
export const vanishes = (hex: string, theme?: "dark"): boolean => {
  if (!/^[0-9a-f]{6}$/iu.test(hex)) {
    return true;
  }
  const own = luminanceOf(hex);
  return (
    contrast(own, DARK) < 1.5 ||
    (theme !== "dark" && contrast(own, LIGHT) < 1.5)
  );
};

/**
 * Whether a mark in these colours is drawn in the page's text colour instead: each would vanish on
 * one of the themes, and no two stand apart from each other. Notion's black on white does, and
 * shows on both.
 */
export const takesTextColour = (hexes: readonly string[]): boolean => {
  const own = hexes.map(luminanceOf);
  return (
    hexes.every((hex) => vanishes(hex)) &&
    contrast(Math.max(...own), Math.min(...own)) < 1.5
  );
};
