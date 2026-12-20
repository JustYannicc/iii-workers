// What `src/icons.ts` holds, rendered from both pinned sources: the title, colour and path of each icon
// `src/services.ts` names, and nothing else, so a page carries only our services' logos. Simple
// Icons' package is CC0-1.0, and its disclaimer says not every icon in it need be: an icon whose
// data names any licence but CC0-1.0 (Anki's AGPL-3.0-only) is refused, not copied. The marks are
// their owners' trademarks, shown only to name each service.
import * as simpleIcons from "simple-icons";

import { SERVICES } from "../src/services.ts";
import pin from "../vendor/logos-pin.json" with { type: "json" };
import { vendoredIcons } from "./vendor.ts";

/** One icon as Simple Icons gives it. */
export interface SimpleIcon {
  readonly slug: string;
  readonly title: string;
  readonly hex: string;
  readonly path: string;
  readonly license?: { readonly type: string } | undefined;
}

/** The one licence an icon may carry into this package when its data gives one. */
const ALLOWED = new Set(["CC0-1.0"]);

/** The slugs `src/services.ts` names, once each, sorted. */
export const wantedSlugs = (): string[] =>
  [
    ...new Set(
      Object.values(SERVICES).flatMap((service) =>
        "icon" in service ? [service.icon] : []
      )
    ),
  ].toSorted();

/** `src/icons.ts`, from both sets of icons by slug; throws on a missing or refused icon. */
export const render = (
  bySlug: ReadonlyMap<string, SimpleIcon>,
  version: string
): string => {
  const entries = wantedSlugs().map((slug) => {
    const icon = bySlug.get(slug);
    if (icon === undefined) {
      throw new Error(
        `Neither source has an icon "${slug}": fix its slug in src/services.ts, or drop "icon" for a monogram`
      );
    }
    const licence = icon.license?.type;
    if (licence !== undefined && !ALLOWED.has(licence)) {
      throw new Error(
        `"${slug}" is under ${licence}, which this package does not carry: drop "icon" for a monogram`
      );
    }
    return `  ${JSON.stringify(slug)}: {\n    hex: ${JSON.stringify(icon.hex)},\n    path: ${JSON.stringify(icon.path)},\n    title: ${JSON.stringify(icon.title)},\n  },`;
  });
  return `// Written by scripts/generate.ts from simple-icons ${version} and
// ${pin.repository} at ${pin.commit}.
// The marks are their owners' trademarks. Do not edit; change src/services.ts and run
// \`pnpm --filter service-logos generate\`.

/** An icon's colour, its 24 by 24 path and the brand's name. */
export interface Icon {
  readonly hex: string;
  readonly path: string;
  readonly title: string;
}

export const ICONS = {
${entries.join("\n")}
} as const satisfies Readonly<Record<string, Icon>>;
`;
};

/** One of the package's exports that is an icon (it also exports a default). */
const isIcon = (value: unknown): value is SimpleIcon =>
  typeof value === "object" &&
  value !== null &&
  "slug" in value &&
  typeof value.slug === "string" &&
  "path" in value &&
  typeof value.path === "string";

/** Both pinned sources by slug. */
export const installedIcons = (): ReadonlyMap<string, SimpleIcon> => {
  const values: readonly unknown[] = Object.values(simpleIcons);
  const bySlug = new Map<string, SimpleIcon>();
  for (const value of values) {
    if (isIcon(value)) {
      bySlug.set(value.slug, value);
    }
  }
  for (const icon of vendoredIcons()) {
    if (bySlug.has(icon.slug)) {
      throw new Error(`Both sources supply "${icon.slug}": choose one`);
    }
    bySlug.set(icon.slug, icon);
  }
  return bySlug;
};
