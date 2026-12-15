// Puts a compiled sheet under one worker's page: every selector starts with
// [data-iii-ui="<scope>"] [data-console-blocks], the page's blocks within its scope (`:root`,
// `:host`, `html` and `body` become that element itself, so shadcn's variables are set there and
// inherited; one with a condition of its own, `html.dark`, then matches nothing), every
// @keyframes name starts with `<scope>-blocks-` (a page's own, in its styles.css, keep
// `<scope>-…`) and the animations that name it follow, and these go: Tailwind's layer order
// statement, its `properties` layer (a `*` fallback for browsers without @property), and every
// other at-rule (@page, @font-face, the prefixed @-webkit-keyframes the console's browsers do
// without, …). What stays is in the layer it was written in (the kit's own `base`) or in none.
// iii's console mounts every worker's page in one document, and buildWorkerUi refuses a sheet
// that breaks any of this (assertScoped).
//
// lightningcss flattens nesting and minifies; PostCSS does the rewriting, since lightningcss'
// visitor cannot hand back a declaration that uses var() with a fallback.
import { transform } from "lightningcss";
import { AtRule, parse } from "postcss";
import type { Rule } from "postcss";

/** lightningcss' form of a browser version: major·2¹⁶ + minor·2⁸. */
const version = (major: number, minor = 0) => major * 65_536 + minor * 256;

/** The browsers iii's console supports; nesting is flattened for them. */
const targets = {
  chrome: version(111),
  firefox: version(128),
  safari: version(16, 4),
};

// `:host(…)` is a function of a shadow host, not the document: it gets the scope in front, and
// matches nothing inside a page, as it should.
const ROOT = /^(?::root|:host|html|body)(?![\w(-])/u;

const flatten = (css: string, minify: boolean) =>
  transform({
    code: Buffer.from(css),
    filename: "console-blocks.css",
    minify,
    targets,
  }).code.toString();

const insideKeyframes = (rule: Rule) =>
  rule.parent instanceof AtRule && rule.parent.name === "keyframes";

/** The at-rules a page's sheet keeps: conditions and layers around its rules, and the names it registers. */
const KEPT_AT_RULES = new Set([
  "container",
  "keyframes",
  "layer",
  "media",
  "property",
  "starting-style",
  "supports",
]);

/** Renames `from` to `to` where it stands as a whole word in an animation value. */
const renamed = (value: string, names: ReadonlyMap<string, string>) =>
  value
    .split(/(?<separator>\s+|,)/u)
    .map((part) => names.get(part) ?? part)
    .join("");

/**
 * The element a page's blocks are drawn in (react.tsx's `Blocks`, and portal.ts' root for
 * popups). iii's console draws its own components inside a page's scope too (the page's frame,
 * the worker's settings form), and they carry Tailwind classes of the console's own sheet: under
 * this element the kit's rules reach the blocks and nothing the console draws.
 */
export const BLOCKS = "[data-console-blocks]";

/** `css` put under the page's `Blocks` within [data-iii-ui="<scope>"]; minified. */
export const scopeCss = (css: string, scope: string) => {
  if (!/^[a-z0-9][a-z0-9-]*$/u.test(scope)) {
    throw new Error(`not a worker's name: ${scope}`);
  }
  const root = parse(flatten(css, false));
  const attribute = `[data-iii-ui="${scope}"]`;
  const names = new Map<string, string>();
  root.walkAtRules("layer", (rule) => {
    if (rule.nodes === undefined || rule.params === "properties") {
      rule.remove();
    }
  });
  // An at-rule that is the whole document's (@page, @font-face, @counter-style, @view-transition,
  // @position-try, …) goes: none of them can be put under one page.
  root.walkAtRules((rule) => {
    if (!KEPT_AT_RULES.has(rule.name)) {
      rule.remove();
    }
  });
  root.walkAtRules("keyframes", (rule) => {
    const name = `${scope}-blocks-${rule.params}`;
    names.set(rule.params, name);
    rule.params = name;
  });
  root.walkRules((rule) => {
    if (insideKeyframes(rule)) {
      return;
    }
    rule.selectors = rule.selectors.map((selector) =>
      ROOT.test(selector)
        ? selector.replace(ROOT, `${attribute} ${BLOCKS}`)
        : `${attribute} ${BLOCKS} ${selector}`
    );
  });
  root.walkDecls(/^animation(?:-name)?$/u, (declaration) => {
    declaration.value = renamed(declaration.value, names);
  });
  return flatten(root.toString(), true);
};

/** A comma escaped by the backslash before it: one after an escaped backslash (`\\,`) is a list's comma. */
const ESCAPED_COMMA = /(?<!\\)(?<backslashes>(?:\\\\)*)\\,/gu;

/**
 * `css` with each escaped comma of a class name (`[&>[role=checkbox],[role=radio]]:mt-px`) written
 * as its hex escape, which names the same class: buildWorkerUi's check splits a selector list at
 * every comma, escaped or not, and would read the rest as a selector of its own. esbuild writes
 * the short escape again when it bundles, so build.ts applies this to what esbuild wrote.
 */
export const commasEscaped = (css: string) =>
  css.replaceAll(ESCAPED_COMMA, String.raw`$<backslashes>\2c `);

/** The custom properties `css` declares. */
export const declaredIn = (css: string): ReadonlySet<string> => {
  const names = new Set<string>();
  parse(css).walkDecls(/^--/u, (declaration) => {
    names.add(declaration.prop);
  });
  return names;
};

const VARIABLE = /var\(\s*(?<name>--[\w-]+)/gu;
// Within Blocks: the page's scope, then the Blocks element or something inside it, the form every
// kit rule takes. The mark anywhere else (`:not([data-console-blocks])`) is not within it.
const WITHIN_BLOCKS =
  /^\[data-iii-ui=(?:"[^"]*"|[\w-]+)\]\s+\[data-console-blocks\](?![\w-])(?!\s*[+~])/u;

/**
 * The rules of `css` outside `Blocks` that name one of `kitOnly`, variables the kit's sheet
 * declares only within it. iii's token check counts any variable the sheet declares as known, so
 * it lets such a rule through, but outside `Blocks` the variable has no value. Keyframes are left
 * alone: where they run is not in their selectors.
 */
export const kitVariablesOutside = (
  css: string,
  kitOnly: ReadonlySet<string>
): string[] => {
  const found: string[] = [];
  parse(css).walkRules((rule) => {
    if (
      insideKeyframes(rule) ||
      rule.selectors.every((selector) => WITHIN_BLOCKS.test(selector.trim()))
    ) {
      return;
    }
    rule.walkDecls((declaration) => {
      const namesKit = [...declaration.value.matchAll(VARIABLE)].some((match) =>
        kitOnly.has(match.groups?.name ?? "")
      );
      if (namesKit) {
        found.push(
          `${rule.selector} { ${declaration.prop}: ${declaration.value} }`
        );
      }
    });
  });
  return found;
};
