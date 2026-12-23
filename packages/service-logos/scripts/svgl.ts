import type { Drawing, Ink } from "../src/drawing.ts";
import { pinnedText } from "./blob.ts";
import { svgl as pin } from "./pins.ts";
import { projectedSvg } from "./svg-structure.ts";
import { gradientId, readSvg } from "./svg.ts";

export const notice = pinnedText("svgl", {
  file: "LICENSE",
  blob: pin.licenseBlob,
});

interface FilePin {
  readonly file: string;
  readonly blob: string;
}

interface Mark {
  readonly title: string;
  readonly license: string;
  readonly redistribution: string;
  readonly light: FilePin;
  readonly dark?: FilePin;
}

const namedColours = new Map([
  ["red", "FF0000"],
  ["white", "FFFFFF"],
  ["black", "000000"],
  ["currentColor", "000000"],
]);

const solid = (fill: string) => {
  const hex = namedColours.get(fill) ?? fill.replace(/^#/u, "").toUpperCase();
  if (/^[A-F\d]{3}$/u.test(hex)) {
    return hex.replaceAll(/./gu, "$&$&");
  }
  if (!/^[A-F\d]{6}$/u.test(hex)) {
    throw new Error(`Expected a solid colour, got ${fill}`);
  }
  return hex;
};

interface Projection {
  readonly inks: Ink[];
  readonly clip?: Drawing["clip"];
  readonly box?: string;
}

// Masks in these marks are opaque silhouettes. Clip the original paints to
// those paths, including the soft highlights. No original filter is copied.
const project = (
  slug: string,
  { paths, colours }: ReturnType<typeof readSvg>
): Projection => {
  const at = (index: number, colour?: string): Ink => {
    const item = paths[index];
    if (!item) {
      throw new Error(`Missing path ${index} in ${slug}`);
    }
    const strokeOnly = item.fill === "none" && item.stroke !== undefined;
    const fill = colour ?? (strokeOnly ? item.stroke : item.fill);
    const gradient = gradientId(fill);
    const hex = gradient === undefined ? solid(fill) : colours.get(gradient);
    if (hex === undefined) {
      throw new Error(`Unknown gradient in ${slug}`);
    }
    return {
      path: item.path,
      hex,
      ...(gradient !== undefined && { gradient }),
      ...(strokeOnly && { strokeWidth: item.strokeWidth }),
      ...(item.evenOdd && { evenOdd: true }),
    };
  };
  switch (slug) {
    case "1password": {
      return { inks: [at(0)] };
    }
    case "google": {
      return {
        clip: {
          path: at(0).path,
          start: 0,
          count: 9,
          transform: "matrix(.95792 0 0 .98525 -90.174 -78.856)",
        },
        inks: paths.slice(1).map((_, index) => ({
          ...at(index + 1),
          blur: index === 6 ? 1.701 : 0.242,
          ...(index === 8 && { opacity: 0.5 }),
        })),
      };
    }
    case "googlecalendar": {
      return {
        clip: { path: at(2).path, start: 2, count: 2 },
        inks: [
          at(0),
          at(1),
          { ...at(3), transform: "matrix(1 0 0 -1 13 172)" },
          { ...at(5), blur: 6 },
          at(6),
        ],
      };
    }
    case "googledrive": {
      return {
        clip: { path: at(0).path, start: 0, count: 3 },
        inks: [at(1), at(2), at(3)],
      };
    }
    case "googlemeet": {
      return {
        clip: { path: at(2).path, start: 2, count: 1, blur: 14 },
        inks: [
          at(0),
          at(1),
          at(3),
          { hex: "FFFFFF", path: "M24 135a14 14 0 1 0 28 0a14 14 0 1 0-28 0" },
        ],
      };
    }
    case "googlesheets": {
      // Both rounded rectangles in the source become paths.
      const outline =
        "M44 32h120a20 20 0 0 1 20 20v88a20 20 0 0 1-20 20H44a20 20 0 0 1-20-20V52a20 20 0 0 1 20-20Z";
      return {
        clip: { path: outline, start: 1, count: 2 },
        inks: [
          at(0),
          at(1),
          {
            ...at(1, "url(#gsheets-c)"),
            path: "M25.6 0h92.8a25.6 25.6 0 0 1 25.6 25.6v50.8a25.6 25.6 0 0 1-25.6 25.6H25.6A25.6 25.6 0 0 1 0 76.4V25.6A25.6 25.6 0 0 1 25.6 0Z",
            transform: "matrix(1 0 0 -1 8 147)",
            blur: 6,
          },
          at(2),
        ],
      };
    }
    case "googleslides": {
      return {
        clip: { path: at(2).path, start: 2, count: 2, blur: 6 },
        inks: [at(0), at(1), at(3), at(4), at(5)],
      };
    }
    case "obsidian": {
      return {
        inks: paths.map((_, index) =>
          index === 0 ? { ...at(0), opacity: 0.3 } : at(index)
        ),
      };
    }
    case "openai": {
      // The file leaves a sixth of its width empty on each side; at 16 px the mark was too small.
      return { box: "100 100 411 411", inks: [at(0)] };
    }
    case "posthog": {
      // The hedgehog's black body comes first, since the first colour decides whether the mark
      // needs its dark drawing. No path overlaps another.
      return { inks: [at(2), at(0), at(1), at(3), at(4)] };
    }
    case "todoist": {
      return {
        box: "25.8 249.8 152 152",
        inks: [at(0, "E44332"), at(1, "FFFFFF")],
      };
    }
    default: {
      return { inks: paths.map((_, index) => at(index)) };
    }
  }
};

const drawing = (slug: string, file: FilePin): Drawing => {
  const text = pinnedText("svgl", file);
  const source = readSvg(projectedSvg(slug, file, text), file.file);
  const { box, inks, clip } = project(slug, source);
  const [first, ...layers] = inks;
  if (!first) {
    throw new Error(`${file.file}: no SVG paths for ${slug}`);
  }
  return {
    ...first,
    viewBox: box ?? source.viewBox,
    ...(source.clipToViewport && { overflow: "hidden" as const }),
    layers,
    ...(clip && { clip }),
    ...(source.gradients.length > 0 && { gradients: source.gradients }),
  };
};

export const svglIcon = (slug: string, mark: Mark) => {
  if (mark.license !== "MIT" || mark.redistribution !== "repository-license") {
    throw new Error(`Refused svgl terms for ${slug}`);
  }
  const drawn = drawing(slug, mark.light);
  const light = {
    ...drawn,
    slug,
    title: mark.title,
    collection: "svgl" as const,
    license: { type: mark.license },
  };
  if (slug === "posthog") {
    // svgl has a dark file only of the wordmark, where the hedgehog is white, as PostHog draws it.
    return { ...light, dark: { ...drawn, hex: "FFFFFF" } };
  }
  return mark.dark ? { ...light, dark: drawing(slug, mark.dark) } : light;
};

export const svglIcons = () =>
  Object.entries(pin.marks).map(([slug, mark]) => svglIcon(slug, mark));
