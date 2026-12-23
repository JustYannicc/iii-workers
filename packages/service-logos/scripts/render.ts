// Resolve one drawing per slug at generation time. Never copy source markup, URLs
// or licence metadata into a page's icon data.
import * as simpleIcons from "simple-icons";

import type { Icon } from "../src/drawing.ts";
import { SERVICES } from "../src/services.ts";
import { checkSize } from "./blob.ts";
import { ownIcons } from "./own.ts";
import { logos as pin, svgl } from "./pins.ts";
import { notice, svglIcons } from "./svgl.ts";
import { vendoredIcons } from "./vendor.ts";

/** All sources use Simple Icons’ slug and colour conventions. */
export interface SimpleIcon extends Icon {
  readonly collection?: "svgl";
  readonly slug: string;
  readonly license?: { readonly type: string } | undefined;
}

/** The slugs `src/services.ts` names and ServiceLogo's plug, once each, sorted. */
export const wantedSlugs = (): string[] =>
  [
    ...new Set([
      "own-service",
      ...Object.values(SERVICES).flatMap((service) =>
        "icon" in service ? [service.icon] : []
      ),
    ]),
  ].toSorted();

/** `own-gateway` is exported as `iconOwnGateway`, `1password` as `icon1password`. */
const exportName = (slug: string) =>
  `icon${slug
    .split("-")
    .map((word) => `${word[0]?.toUpperCase() ?? ""}${word.slice(1)}`)
    .join("")}`;

/** `src/icons.ts`, from the pinned icons by slug; throws on a missing or refused icon. */
export const render = (
  bySlug: ReadonlyMap<string, SimpleIcon>,
  version: string
): string => {
  const entries = wantedSlugs().map((slug) => {
    const icon = bySlug.get(slug);
    if (icon === undefined) {
      throw new Error(
        `No source has an icon "${slug}": fix its slug in src/services.ts, or give "site" in place of "icon"`
      );
    }
    checkSize(icon.path, slug);
    const licence = icon.license?.type;
    if (
      icon.collection === "svgl"
        ? licence !== "MIT"
        : licence !== undefined && licence !== "CC0-1.0"
    ) {
      throw new Error(
        `"${slug}" is under ${licence}, which this package does not carry: give "site" in place of "icon"`
      );
    }
    const {
      hex,
      path,
      evenOdd,
      strokeWidth,
      viewBox,
      overflow,
      layers,
      dark,
      title,
      gradient,
      gradients,
      clip,
      blur,
      transform,
      opacity,
    } = icon;
    const fields = Object.entries({
      hex,
      path,
      gradient,
      gradients,
      clip,
      blur,
      transform,
      opacity,
      evenOdd,
      strokeWidth,
      viewBox,
      overflow,
      layers,
      dark,
      title,
    })
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => `  ${key}: ${JSON.stringify(value)},`)
      .join("\n");
    return { name: exportName(slug), slug, source: fields };
  });
  return `// Written by scripts/generate.ts from simple-icons ${version},
// ${pin.repository} at ${pin.commit} and
// ${svgl.repository} at ${svgl.commit}.
// The marks are their owners' trademarks; the own- ones are drawn in scripts/own.ts. Run
// \`pnpm --filter service-logos generate\` to update.
/*!
${notice.trim()}
*/
import type { Icon } from "./drawing.ts";

// One export per mark, so a page that draws a few it knows (service-logos/icons) carries those.
${entries.map(({ name, source }) => `export const ${name} = {\n${source}\n} as const satisfies Icon;`).join("\n")}

export const ICONS = {
${entries.map(({ name, slug }) => `  ${JSON.stringify(slug)}: ${name},`).join("\n")}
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

/** Later sources override earlier ones, including Firecrawl in both vendored sets. */
export const installedIcons = (): ReadonlyMap<string, SimpleIcon> => {
  const values: readonly unknown[] = Object.values(simpleIcons);
  const bySlug = new Map<string, SimpleIcon>();
  for (const icon of [
    ...vendoredIcons(),
    ...values.filter(isIcon),
    ...svglIcons(),
    ...ownIcons,
  ]) {
    bySlug.set(icon.slug, icon);
  }
  return bySlug;
};
