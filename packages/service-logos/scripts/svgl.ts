import type { Drawing, Ink } from "../src/drawing.ts";
import pin from "../vendor/svgl-pin.json" with { type: "json" };
import { pinnedText } from "./blob.ts";
import { readSvg } from "./svg.ts";
import type { SourcePath } from "./svg.ts";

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

const colours = new Map([
  ["red", "FF0000"],
  ["white", "FFFFFF"],
  ["black", "000000"],
  ["currentColor", "000000"],
]);

const solid = (fill: string) => {
  const hex = colours.get(fill) ?? fill.replace(/^#/u, "").toUpperCase();
  if (/^[A-F\d]{3}$/u.test(hex)) {
    return hex.replaceAll(/./gu, "$&$&");
  }
  if (!/^[A-F\d]{6}$/u.test(hex)) {
    throw new Error(`Expected a solid colour, got ${fill}`);
  }
  return hex;
};

// The three bands end where they meet the rounded triangle in drive.svg.
// Cut them there at generation time instead of shipping a mask or a paint server.
const driveBands = (outline: string): Ink[] => {
  const [top, right, left] = outline.match(/c[\d. -]+/gu) ?? [];
  if (top === undefined || right === undefined || left === undefined) {
    throw new Error("Expected Drive's three rounded corners");
  }
  return [
    { hex: "FEC700", path: `M141.95 59.5L173.942 115${right}H115L96 139.086Z` },
    { hex: "3186FF", path: `M115 172.001H50.967${left}L31.048 92.422H69.052Z` },
    {
      hex: "0EBC5F",
      path: `M31.048 92.428L63.09 37${top}L141.954 59.5L122.943 92.428Z`,
    },
  ];
};

// Select solid paths in paint order. Gradients use a colour from their stops,
// shadow layers drop out and the Google G uses its clip outline in its own coordinates.
const project = (slug: string, paths: SourcePath[], box: string) => {
  const at = (index: number, colour?: string): Ink => {
    const item = paths[index];
    if (!item) {
      throw new Error(`Missing path ${index} in ${slug}`);
    }
    const ink = { path: item.path, hex: solid(colour ?? item.fill) };
    return item.evenOdd ? { ...ink, evenOdd: true } : ink;
  };
  switch (slug) {
    case "1password": {
      return { box, inks: [at(0)] };
    }
    case "atlassian": {
      return { box, inks: [at(0, "0052CC"), at(1)] };
    }
    case "gmail": {
      return { box, inks: [at(0, "0EBC5F"), at(1), at(2, "FC413D")] };
    }
    case "google": {
      return { box: "94.135 80.038 279.932 277.982", inks: [at(0, "3086FF")] };
    }
    case "googlecalendar": {
      return { box, inks: [at(0), at(1), at(6)] };
    }
    case "googledrive": {
      return { box, inks: driveBands(at(0).path) };
    }
    case "googlemeet": {
      // The white indicator is the source circle (38,135), radius 14.
      return {
        box,
        inks: [
          at(0, "F6A100"),
          at(1, "FEC700"),
          { hex: "FFFFFF", path: "M24 135a14 14 0 1 0 28 0a14 14 0 1 0-28 0" },
        ],
      };
    }
    case "googlesheets": {
      // The front sheet takes its rounded outline from the mask's rect.
      return {
        box,
        inks: [
          at(0),
          {
            ...at(1),
            path: "M44 32h120a20 20 0 0 1 20 20v88a20 20 0 0 1-20 20H44a20 20 0 0 1-20-20V52a20 20 0 0 1 20-20Z",
          },
          { ...at(2, "FFFFFF"), strokeWidth: 12 },
        ],
      };
    }
    case "googleslides": {
      return { box, inks: [at(0, "FFDB0F"), at(1, "FFBE00"), at(5)] };
    }
    case "grafana": {
      return { box, inks: [at(0, "F05A28")] };
    }
    case "todoist": {
      // Both paths share the same net translation after their group transforms.
      return {
        box: "25.8 249.8 152 152",
        inks: [at(0, "E44332"), at(1, "FFFFFF")],
      };
    }
    case "trello": {
      return { box, inks: [at(0, "0052CC")] };
    }
    default: {
      return { box, inks: paths.map((_, index) => at(index)) };
    }
  }
};

const drawing = (slug: string, file: FilePin): Drawing => {
  const { paths, viewBox } = readSvg(pinnedText("svgl", file));
  const { box, inks } = project(slug, paths, viewBox);
  const [first, ...layers] = inks;
  if (!first) {
    throw new Error(`No paths for ${slug}`);
  }
  return { ...first, viewBox: box, layers };
};

export const svglIcon = (slug: string, mark: Mark) => {
  if (
    slug === "aws" ||
    slug === "linkedin" ||
    mark.license !== "MIT" ||
    mark.redistribution !== "repository-license"
  ) {
    throw new Error(`Refused svgl terms for ${slug}`);
  }
  const light = {
    ...drawing(slug, mark.light),
    slug,
    title: mark.title,
    collection: "svgl" as const,
    license: { type: mark.license },
  };
  return mark.dark ? { ...light, dark: drawing(slug, mark.dark) } : light;
};

export const svglIcons = () =>
  Object.entries(pin.marks).map(([slug, mark]) => svglIcon(slug, mark));
