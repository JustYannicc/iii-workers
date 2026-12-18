// oxlint.config.ts as oxlint resolves it (`oxlint --print-config`: presets merged, spreads and
// variables evaluated, rule names as oxlint keys them), and what a change to it weakens. Reading
// the TypeScript text missed whatever it builds (a rule turned off in a const spread into `rules`,
// an override whose `files` is a variable, an `allow` count of `1 + 5`); the resolved form has them.
// It is loaded with LINT_COUNTED=1, so the overrides lint-counts.json makes are left out: those
// are compared as counts.
import { spawnSync } from "node:child_process";
import {
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { parse } from "@babel/parser";
import type { Node } from "@babel/types";
import {
  isArrayExpression,
  isIdentifier,
  isNumericLiteral,
  isObjectExpression,
  isObjectProperty,
  isStringLiteral,
  isVariableDeclaration,
  isVariableDeclarator,
} from "@babel/types";
import { Schema } from "effect";

import { OXLINT_FLAGS } from "./lint-counts-core.ts";

/**
 * What to do with a pull request that changes lint configuration this check cannot judge (a rule's
 * options, a plugin, env, globals, settings): it is merged by hand after an independent read, as
 * AGENTS.md says, never let through by a label or other switch.
 */
export const CONFIG_BY_HAND =
  "this pull request changes lint configuration: send its number and head for an independent read; it is merged by hand (AGENTS.md)";

const OXLINT = path.join(
  import.meta.dirname,
  "..",
  "node_modules",
  ".bin",
  "oxlint"
);

const Rules = Schema.Record(Schema.String, Schema.Json);
const OverrideSchema = Schema.Struct({
  env: Schema.optional(Schema.Json),
  excludeFiles: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
  files: Schema.Array(Schema.String),
  globals: Schema.optional(Schema.Json),
  jsPlugins: Schema.optional(Schema.Json),
  plugins: Schema.optional(Schema.Json),
  rules: Schema.optional(Schema.NullOr(Rules)),
});
const Printed = Schema.fromJsonString(
  Schema.Record(Schema.String, Schema.Json)
);
const Known = Schema.Struct({
  categories: Schema.optional(Schema.NullOr(Rules)),
  ignorePatterns: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
  jsPlugins: Schema.optional(Schema.NullOr(Schema.Array(Schema.Json))),
  overrides: Schema.optional(Schema.NullOr(Schema.Array(OverrideSchema))),
  plugins: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
  rules: Schema.optional(Schema.NullOr(Rules)),
});
type Override = typeof OverrideSchema.Type;
const isObject = Schema.is(Schema.Record(Schema.String, Schema.Json));
const isList = Schema.is(Schema.Array(Schema.Json));
const isCount = Schema.is(Schema.Int);
const isLevel = Schema.is(Schema.Union([Schema.String, Schema.Finite]));
const isString = Schema.is(Schema.String);

/** The configuration oxlint uses, as `--print-config` prints it. */
export interface Resolved {
  readonly categories: Readonly<Record<string, Schema.Json>>;
  readonly ignorePatterns: readonly string[];
  readonly jsPlugins: readonly Schema.Json[];
  readonly overrides: readonly Override[];
  readonly plugins: readonly string[];
  readonly rules: Readonly<Record<string, Schema.Json>>;
  /** Every other key, compared whole: settings, env, globals, options. */
  readonly rest: Readonly<Record<string, Schema.Json>>;
}

const HANDLED = new Set([
  "categories",
  "ignorePatterns",
  "jsPlugins",
  "overrides",
  "plugins",
  "rules",
]);

/** `--print-config`'s output, read. */
export const resolvedOf = (printed: string): Resolved => {
  const all = Schema.decodeUnknownSync(Printed)(printed);
  const known = Schema.decodeUnknownSync(Known)(all);
  return {
    categories: known.categories ?? {},
    ignorePatterns: known.ignorePatterns ?? [],
    jsPlugins: known.jsPlugins ?? [],
    overrides: known.overrides ?? [],
    plugins: known.plugins ?? [],
    rest: Object.fromEntries(
      Object.entries(all).flatMap((entry) =>
        HANDLED.has(entry[0]) ? [] : [entry]
      )
    ),
    rules: known.rules ?? {},
  };
};

/**
 * The config `text` as oxlint resolves it under the filename `oxlint.config.ts`, in a temporary
 * directory with `root`'s top-level entries beside it; or why it could not be read.
 */
export const resolveConfig = (
  root: string,
  text: string
): { readonly config: Resolved } | { readonly unreadable: string } => {
  const entries = readdirSync(root);
  const directory = mkdtempSync(path.join(root, ".lint-resolution-"));
  const file = path.join(directory, "oxlint.config.ts");
  for (const entry of entries) {
    if (entry !== "oxlint.config.ts" && entry !== ".git") {
      symlinkSync(path.join(root, entry), path.join(directory, entry));
    }
  }
  writeFileSync(file, text === "" ? "export default {};\n" : text);
  try {
    const printed = spawnSync(
      OXLINT,
      [...OXLINT_FLAGS, "-c", file, "--print-config"],
      {
        cwd: root,
        encoding: "utf-8",
        env: { ...process.env, LINT_COUNTED: "1" },
        maxBuffer: 64 * 1024 * 1024,
      }
    );
    if (printed.status !== 0) {
      return {
        unreadable: `${printed.stderr}${printed.stdout}`
          .trim()
          .split("\n")
          .slice(0, 5)
          .join(" "),
      };
    }
    return { config: resolvedOf(printed.stdout) };
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
};

interface AllowText {
  readonly normalized: string;
  readonly counts: ReadonlyMap<string, number>;
  readonly readable: boolean;
}

const propertyName = (
  property: Node | null | undefined
): string | undefined => {
  if (!isObjectProperty(property)) {
    return undefined;
  }
  if (isIdentifier(property.key)) {
    return property.key.name;
  }
  return isStringLiteral(property.key) ? property.key.value : undefined;
};

interface AllowRange {
  readonly start: number;
  readonly end: number;
  readonly key: string;
  readonly count: number;
}

const allowRange = (
  rule: string,
  index: number,
  entry: Node
): AllowRange | undefined => {
  const file = propertyName(entry);
  if (file === undefined || !isObjectProperty(entry)) {
    return undefined;
  }
  if (!isNumericLiteral(entry.value)) {
    return undefined;
  }
  const { value: count, start, end } = entry.value;
  if (
    !Number.isSafeInteger(count) ||
    count < 0 ||
    start === null ||
    start === undefined ||
    end === null ||
    end === undefined
  ) {
    return undefined;
  }
  return { count, end, key: `${rule}\0${file}\0${index}`, start };
};

const allowRanges = (landmines: Node): AllowRange[] => {
  if (!isObjectExpression(landmines)) {
    return [];
  }
  return landmines.properties.flatMap((ruleProperty) => {
    const rule = propertyName(ruleProperty);
    if (
      rule === undefined ||
      !rule.startsWith("landmines/") ||
      !isObjectProperty(ruleProperty) ||
      !isArrayExpression(ruleProperty.value)
    ) {
      return [];
    }
    const [, options] = ruleProperty.value.elements;
    if (!isObjectExpression(options)) {
      return [];
    }
    const allow = options.properties.find(
      (property) => propertyName(property) === "allow"
    );
    if (!isObjectProperty(allow) || !isObjectExpression(allow.value)) {
      return [];
    }
    return allow.value.properties.flatMap((entry, index) => {
      const range = allowRange(rule, index, entry);
      return range === undefined ? [] : [range];
    });
  });
};

/** An object literal behind TypeScript's expression-only wrappers. */
const objectValue = (node: Node | null | undefined): Node | undefined => {
  if (isObjectExpression(node)) {
    return node;
  }
  if (
    node !== null &&
    node !== undefined &&
    (node.type === "TSAsExpression" ||
      node.type === "TSSatisfiesExpression" ||
      node.type === "TSTypeAssertion" ||
      node.type === "TSNonNullExpression")
  ) {
    return objectValue(node.expression);
  }
  return undefined;
};

/** Landmines' statically written numeric `allow` entries, and their source ranges. */
const allowText = (text: string): AllowText => {
  let ast: ReturnType<typeof parse>;
  try {
    ast = parse(text, { sourceType: "module", plugins: ["typescript"] });
  } catch {
    return { counts: new Map(), normalized: text, readable: false };
  }
  const landmines = ast.program.body
    .filter(isVariableDeclaration)
    .flatMap((declaration) => declaration.declarations)
    .find(
      (declaration) =>
        isVariableDeclarator(declaration) &&
        isIdentifier(declaration.id) &&
        declaration.id.name === "landmines"
    );
  if (landmines === undefined || !isVariableDeclarator(landmines)) {
    return { counts: new Map(), normalized: text, readable: true };
  }
  const value = objectValue(landmines.init);
  if (value === undefined) {
    return { counts: new Map(), normalized: text, readable: true };
  }
  const ranges = allowRanges(value);
  let normalized = text;
  for (const range of ranges.toReversed()) {
    normalized = `${normalized.slice(0, range.start)}<ALLOW_COUNT>${normalized.slice(range.end)}`;
  }
  return {
    counts: new Map(ranges.map(({ key, count }) => [key, count])),
    normalized,
    readable: true,
  };
};

/** Any config text change needs an independent read, except a numeric landmines allow count lowered. */
export const configTextProblems = (base: string, head: string): string[] => {
  if (base === head) {
    return [];
  }
  const before = allowText(base);
  const after = allowText(head);
  const onlyLoweredCounts =
    before.readable &&
    after.readable &&
    before.normalized === after.normalized &&
    [...after.counts].every(
      ([key, count]) => count <= (before.counts.get(key) ?? -1)
    ) &&
    [...before.counts.keys()].every((key) => after.counts.has(key));
  return onlyLoweredCounts
    ? []
    : [
        `oxlint.config.ts: its text changes outside lower numeric landmines allow counts. Fix: ${CONFIG_BY_HAND}.`,
      ];
};

/** JSON with every object's keys sorted, so two settings compare by what they say. */
const canonical = (value: Schema.Json): string =>
  JSON.stringify(value, (_key, inner: Schema.Json) =>
    isObject(inner)
      ? Object.fromEntries(
          Object.entries(inner).toSorted(([a], [b]) => a.localeCompare(b))
        )
      : inner
  );

const RANKS = new Map([
  ["0", 0],
  ["1", 1],
  ["2", 2],
  ["allow", 0],
  ["deny", 2],
  ["error", 2],
  ["off", 0],
  ["warn", 1],
]);
const WORDS = ["off", "a warning (which `pnpm check` passes)", "an error"];

/** A setting as a level and its options: `"error"`, or `["error", { … }]`. */
interface Parts {
  readonly level: Schema.Json | undefined;
  readonly options: readonly Schema.Json[];
}
const partsOf = (setting: Schema.Json | undefined): Parts => {
  // Narrowed from `unknown`: narrowing `Json` itself leaves `string` in.
  const value: unknown = setting;
  return isList(value)
    ? { level: value[0], options: value.slice(1) }
    : { level: setting, options: [] };
};

/** How strongly a setting applies its rule: off 0, a warning 1, an error 2; anything else is off. */
const rankOf = (setting: Schema.Json | undefined): number => {
  const { level } = partsOf(setting);
  return isLevel(level) ? (RANKS.get(String(level).toLowerCase()) ?? 0) : 0;
};

export interface RulesForFile {
  readonly plugins: ReadonlySet<string>;
  readonly rules: ReadonlySet<string>;
}

const addPluginNames = (plugins: Set<string>, value: Schema.Json): void => {
  if (isString(value)) {
    plugins.add(value);
  } else if (isObject(value) && isString(value.name)) {
    plugins.add(value.name);
  }
};

/** Every plugin name the configuration can enable, including path-specific overrides. */
export const configuredPlugins = (config: Resolved): ReadonlySet<string> => {
  const plugins = new Set(config.plugins);
  for (const plugin of config.jsPlugins) {
    addPluginNames(plugins, plugin);
  }
  for (const override of config.overrides) {
    if (isList(override.plugins)) {
      for (const plugin of override.plugins) {
        addPluginNames(plugins, plugin);
      }
    }
    if (isList(override.jsPlugins)) {
      for (const plugin of override.jsPlugins) {
        addPluginNames(plugins, plugin);
      }
    }
  }
  return plugins;
};

/** Rule names and plugins enabled for a path, applying matching oxlint overrides in order. */
export const rulesForFile = (config: Resolved, file: string): RulesForFile => {
  const plugins = new Set(config.plugins);
  for (const plugin of config.jsPlugins) {
    addPluginNames(plugins, plugin);
  }
  const rules = new Map(Object.entries(config.rules));
  for (const override of config.overrides) {
    const matches = override.files.some((pattern) =>
      path.matchesGlob(file, pattern)
    );
    const excluded = (override.excludeFiles ?? []).some((pattern) =>
      path.matchesGlob(file, pattern)
    );
    if (!matches || excluded) {
      continue;
    }
    const overridePlugins = override.plugins;
    if (isList(overridePlugins)) {
      for (const plugin of overridePlugins) {
        addPluginNames(plugins, plugin);
      }
    }
    const overrideRules = override.rules;
    if (isObject(overrideRules)) {
      for (const [rule, setting] of Object.entries(overrideRules)) {
        rules.set(rule, setting);
      }
    }
  }
  return {
    plugins,
    rules: new Set(
      [...rules].flatMap(([rule, setting]) =>
        rankOf(setting) > 0 ? [rule] : []
      )
    ),
  };
};

/** A landmines rule's `allow`, when its first option has one. */
const allowOf = (rule: string, setting: Schema.Json | undefined) => {
  const [first] = partsOf(setting).options;
  return rule.startsWith("landmines/") && isObject(first)
    ? first.allow
    : undefined;
};

/** A setting's options, with a landmines rule's `allow` left out (compared as counts). */
const optionsOf = (rule: string, setting: Schema.Json | undefined): string =>
  canonical(
    partsOf(setting).options.map((option, index) =>
      index === 0 && rule.startsWith("landmines/") && isObject(option)
        ? Object.fromEntries(
            Object.entries(option).filter(([name]) => name !== "allow")
          )
        : option
    )
  );

/** The landmines `allow` counts of a config, and what of them could not be read as counts. */
export interface Allows {
  /** `rule + file` to count. */
  readonly counts: Map<string, number>;
  readonly unreadable: string[];
}

/** Every landmines `allow`, at the top and in overrides, summed by rule and file. */
export const allowsIn = (config: Resolved): Allows => {
  const counts = new Map<string, number>();
  const unreadable: string[] = [];
  const places = [config.rules, ...config.overrides.map((o) => o.rules ?? {})];
  for (const rules of places) {
    for (const [rule, setting] of Object.entries(rules)) {
      const allow = allowOf(rule, setting);
      const entries: (readonly [string, Schema.Json])[] = isObject(allow)
        ? Object.entries(allow)
        : [];
      if (allow !== undefined && !isObject(allow)) {
        entries.push(["", allow]);
      }
      for (const [file, count] of entries) {
        if (isCount(count) && count >= 0) {
          const at = `${rule}\u0000${file}`;
          counts.set(at, (counts.get(at) ?? 0) + count);
        } else {
          unreadable.push(
            `oxlint.config.ts: ${rule}'s allow for "${file}" is ${canonical(count)}, not a count this check can compare. Fix: give it as a whole number.`
          );
        }
      }
    }
  }
  return { counts, unreadable };
};

const filesOf = (override: Override) => {
  const excluded = override.excludeFiles ?? [];
  return `${override.files.join(", ")}${excluded.length > 0 ? ` (but not ${excluded.join(", ")})` : ""}`;
};

interface Placed {
  readonly key: string;
  readonly rule: string;
  readonly rank: number;
  readonly options: string;
  readonly files: string;
}

/** Each rule each override sets, keyed by everything that decides where and how it applies. */
const placedOf = (overrides: readonly Override[]): Placed[] =>
  overrides.flatMap((override) => {
    const where = canonical({
      env: override.env ?? null,
      excludeFiles: override.excludeFiles ?? null,
      files: override.files,
      globals: override.globals ?? null,
      jsPlugins: override.jsPlugins ?? null,
      plugins: override.plugins ?? null,
    });
    return Object.entries(override.rules ?? {}).map(([rule, setting]) => ({
      files: filesOf(override),
      key: `${where}\u0000${rule}\u0000${rankOf(setting)}\u0000${optionsOf(rule, setting)}`,
      options: optionsOf(rule, setting),
      rank: rankOf(setting),
      rule,
    }));
  });

const tallyOf = (placed: readonly Placed[]) => {
  const tally = new Map<string, number>();
  for (const { key } of placed) {
    tally.set(key, (tally.get(key) ?? 0) + 1);
  }
  return tally;
};

/** The keys of the overrides that set `rule`, in order, of those `among` has too. */
const orderOf = (
  placed: readonly Placed[],
  rule: string,
  among: ReadonlySet<string>
): string[] =>
  placed.flatMap((each) =>
    each.rule === rule && among.has(each.key) ? [each.key] : []
  );

/** What the overrides at `head` do that those at `base` did not, rule by rule. */
const overrideProblems = (base: Resolved, head: Resolved): string[] => {
  const before = placedOf(base.overrides);
  const after = placedOf(head.overrides);
  const problems: string[] = [];
  const judged = new Set<string>();
  const left = tallyOf(before);
  for (const placed of after) {
    const was = left.get(placed.key) ?? 0;
    if (was > 0) {
      left.set(placed.key, was - 1);
    } else if (placed.rank < 2) {
      judged.add(placed.rule);
      problems.push(
        `oxlint.config.ts: an override makes ${placed.rule} ${WORDS[placed.rank]} for ${placed.files} here and not at the merge base. Fix the finding instead of turning the rule off.`
      );
    } else if (placed.options !== "[]") {
      judged.add(placed.rule);
      problems.push(
        `oxlint.config.ts: an override sets ${placed.rule}'s options for ${placed.files} here, not as at the merge base, and this check cannot tell whether they weaken it. Fix: leave them as they were; or, to change them, ${CONFIG_BY_HAND}.`
      );
    }
  }
  const kept = tallyOf(after);
  for (const placed of before) {
    const is = kept.get(placed.key) ?? 0;
    if (is > 0) {
      kept.set(placed.key, is - 1);
    } else if (placed.rank > 0) {
      judged.add(placed.rule);
      problems.push(
        `oxlint.config.ts: the override that made ${placed.rule} ${WORDS[placed.rank]} for ${placed.files} at the merge base is gone or changed here. Fix: keep it as it was.`
      );
    }
  }
  // A later override wins, so the same overrides in another order can turn a rule off.
  const beforeKeys = new Set(before.map((each) => each.key));
  const afterKeys = new Set(after.map((each) => each.key));
  for (const rule of new Set(after.map((each) => each.rule))) {
    const was = orderOf(before, rule, afterKeys);
    const is = orderOf(after, rule, beforeKeys);
    if (!judged.has(rule) && was.some((key, index) => key !== is[index])) {
      problems.push(
        `oxlint.config.ts: the overrides that set ${rule} are in another order than at the merge base, and the last that matches a file wins. Fix: keep their order.`
      );
    }
  }
  return problems;
};

/**
 * What the config at `head` turns off, weakens or hides that the one at `base` did not, both as
 * oxlint resolves them: a rule weaker for every file (a warning passes `pnpm check`), options
 * changed on a rule that is on, an override that weakens a rule or is gone, overrides reordered, a
 * new ignore pattern, a plugin no longer loaded, a weaker category, or any other setting changed,
 * which this cannot judge. `allow` counts are left to the caller.
 */
export const configProblems = (base: Resolved, head: Resolved): string[] => {
  const problems: string[] = [];
  for (const rule of new Set([
    ...Object.keys(base.rules),
    ...Object.keys(head.rules),
  ])) {
    const was = rankOf(base.rules[rule]);
    const is = rankOf(head.rules[rule]);
    if (is < was) {
      problems.push(
        `oxlint.config.ts: ${rule} is ${WORDS[is]} for every file here and ${WORDS[was]} at the merge base. Fix the finding instead of turning the rule off.`
      );
    } else if (
      was > 0 &&
      optionsOf(rule, base.rules[rule]) !== optionsOf(rule, head.rules[rule])
    ) {
      problems.push(
        `oxlint.config.ts: ${rule}'s options differ from the merge base's, and this check cannot tell whether they weaken it. Fix: leave them as they were; or, to change them, ${CONFIG_BY_HAND}.`
      );
    }
  }
  problems.push(...overrideProblems(base, head));
  for (const pattern of new Set(head.ignorePatterns)) {
    if (!base.ignorePatterns.includes(pattern)) {
      problems.push(
        `oxlint.config.ts: ignorePatterns has ${pattern} here and not at the merge base, so oxlint lints no file it matches. Fix: lint those files.`
      );
    }
  }
  for (const plugin of base.plugins) {
    if (!head.plugins.includes(plugin)) {
      problems.push(
        `oxlint.config.ts: the ${plugin} plugin is loaded at the merge base and not here, so none of its rules run. Fix: keep it; or, to drop it, ${CONFIG_BY_HAND}.`
      );
    }
  }
  const loaded = new Set(head.jsPlugins.map(canonical));
  for (const plugin of base.jsPlugins.map(canonical)) {
    if (!loaded.has(plugin)) {
      problems.push(
        `oxlint.config.ts: the JavaScript plugin ${plugin} is loaded at the merge base and not here, so none of its rules run. Fix: keep it; or, to drop it, ${CONFIG_BY_HAND}.`
      );
    }
  }
  for (const [category, setting] of Object.entries(base.categories)) {
    if (rankOf(head.categories[category]) < rankOf(setting)) {
      problems.push(
        `oxlint.config.ts: the ${category} category is ${WORDS[rankOf(head.categories[category])]} here and ${WORDS[rankOf(setting)]} at the merge base. Fix: keep it.`
      );
    }
  }
  for (const name of new Set([
    ...Object.keys(base.rest),
    ...Object.keys(head.rest),
  ])) {
    if (
      canonical(base.rest[name] ?? null) !== canonical(head.rest[name] ?? null)
    ) {
      problems.push(
        `oxlint.config.ts: its ${name} differ from the merge base's, and this check cannot tell whether that turns a rule off. Fix: leave them as they were; or, to change them, ${CONFIG_BY_HAND}.`
      );
    }
  }
  return problems;
};
