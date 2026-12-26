// What a pull request may not do to the lint counts: raise one, add one, or turn a rule off for a
// file. Counts are exact both ways, so a count that is too high already fails `pnpm check`; this
// catches the other direction, a finding blessed by raising its count in the same change. It
// compares against the merge base, so a pull request is not blamed for what landed after it
// branched. A count that moves to another file with its code (`pnpm lint:counts --move`) keeps
// its rule's total, and passes. The config is compared as oxlint resolves it (oxlint-config.ts).
// Besides the counts and the config, it fails on what lets a finding past oxlint without a count:
// a disable comment over code it did not cover at the merge base, an oxlint config in a folder
// (oxlint reads it for that folder), an .eslintignore (oxlint's default ignore file), a tracked
// file a .gitignore hides (oxlint never lints it), a pin the change adds or changes, a lint
// dependency resolution/override/patch change, or a config text edit other than lowering a numeric
// landmines allow count (which needs an independent read).
import { spawnSync } from "node:child_process";
import path from "node:path";

import { Schema } from "effect";
import { parseAllDocuments } from "yaml";

import {
  commitOf,
  git,
  GITLINK,
  readBlobs,
  SYMLINK,
  treeEntries,
} from "./git-objects.ts";
import type { Entry } from "./git-objects.ts";
import {
  allowsIn,
  configProblems,
  configTextProblems,
  CONFIG_BY_HAND,
  configuredPlugins,
  resolveConfig,
  rulesForFile,
} from "./oxlint-config.ts";
import type { Resolved } from "./oxlint-config.ts";
import { directivesIn, LINTED } from "./oxlint-directives.ts";
import type { Directive, Scope } from "./oxlint-directives.ts";
import { LINT_DIRECTIVES, PINS_FILE, pinOf, readPins } from "./pins.ts";
import { BUILT_IN_REASONS } from "./public-patterns.ts";

const COUNTS = "lint-counts.json";
const CONFIG = "oxlint.config.ts";
const LOCKFILE = "pnpm-lock.yaml";
const MANIFEST = "package.json";

/** `rule` and `file`, as one key. */
const key = (rule: string, file: string) => `${rule}\u0000${file}`;
const split = (entry: string): [string, string] => {
  const [rule = "", file = ""] = entry.split("\u0000");
  return [rule, file];
};

const CountsFile = Schema.fromJsonString(
  Schema.Record(Schema.String, Schema.Record(Schema.String, Schema.Int))
);

/** lint-counts.json as `rule + file` to count. Empty text is no counts. */
export const countsOf = (json: string): Map<string, number> => {
  const found = new Map<string, number>();
  if (json.trim() === "") {
    return found;
  }
  for (const [rule, files] of Object.entries(
    Schema.decodeUnknownSync(CountsFile)(json)
  )) {
    for (const [file, count] of Object.entries(files)) {
      found.set(key(rule, file), count);
    }
  }
  return found;
};

const totals = (counts: ReadonlyMap<string, number>) => {
  const byRule = new Map<string, number>();
  for (const [entry, count] of counts) {
    const [rule] = split(entry);
    byRule.set(rule, (byRule.get(rule) ?? 0) + count);
  }
  return byRule;
};

/** Counts that rose or appeared, where the rule's total rose too; one line each, with its fix. */
export const raisedCounts = (
  base: ReadonlyMap<string, number>,
  head: ReadonlyMap<string, number>,
  where: string
): string[] => {
  const before = totals(base);
  const after = totals(head);
  const problems: string[] = [];
  for (const [entry, count] of head) {
    const [rule, file] = split(entry);
    const was = base.get(entry);
    if (
      count > (was ?? 0) &&
      (after.get(rule) ?? 0) > (before.get(rule) ?? 0)
    ) {
      problems.push(
        was === undefined
          ? `${file}: ${rule} is counted (${count}) in ${where} here and not at the merge base. Fix the finding: new code gets no counts, and a pull request whose count check fails fixes the finding.`
          : `${file}: ${rule} is counted ${count} in ${where} here and ${was} at the merge base. Fix the finding: a count goes up only when a rule set is adopted, and a pull request whose count check fails fixes the finding.`
      );
    }
  }
  return problems;
};

const describe = (rule: string) => (rule === "*" ? "every rule" : rule);
const ruleName = (rule: string) => rule.slice(rule.lastIndexOf("/") + 1);

/** Whether a directive names a bypassable rule among the plugins active for its file. */
export const directiveIsBlessable = (
  rule: string,
  activeRules: ReadonlySet<string>,
  configured: ReadonlySet<string>,
  blessable: (rule: string) => boolean
): boolean => {
  const name = ruleName(rule);
  const slash = rule.lastIndexOf("/");
  const plugin = slash === -1 ? undefined : rule.slice(0, slash);
  const configPlugin = plugin === "jsx-a11y" ? "jsx_a11y" : plugin;
  const isBlessable = (id: string) =>
    blessable(id.replace(/^jsx_a11y\//u, "jsx-a11y/"));
  if (plugin !== undefined && configured.has(plugin)) {
    const exact = `${configPlugin}/${name}`;
    return activeRules.has(exact) && isBlessable(exact);
  }
  return [...activeRules].some(
    (id) => id.endsWith(`/${name}`) && isBlessable(id)
  );
};
const SCOPE_WORDS: Record<Scope, string> = {
  file: "from there on",
  line: "on its line",
  "next-line": "on the next line",
};

interface Seen {
  readonly scope: Scope;
  readonly rule: string;
  readonly lines: number[];
  /** How many cover each piece of code (by its digest). */
  readonly covers: Map<string, number>;
}

/** The comments of one kind, by scope and rule, with the lines each is on and what each covers. */
const tally = (
  directives: readonly Directive[],
  kind: Directive["kind"]
): Map<string, Seen> => {
  const found = new Map<string, Seen>();
  for (const directive of directives) {
    if (directive.kind === kind) {
      for (const [index, rule] of directive.rules.entries()) {
        const at = `${directive.scope}\u0000${rule}`;
        const seen = found.get(at) ?? {
          covers: new Map<string, number>(),
          lines: [],
          rule,
          scope: directive.scope,
        };
        const covers = directive.covers[index] ?? "";
        seen.lines.push(directive.line);
        seen.covers.set(covers, (seen.covers.get(covers) ?? 0) + 1);
        found.set(at, seen);
      }
    }
  }
  return found;
};

/** How many of `head`'s disables cover code that as many of `base`'s did not. */
const beyond = (head: Seen, base: Seen | undefined) => {
  let more = 0;
  let elsewhere = 0;
  for (const [covers, count] of head.covers) {
    const was = base?.covers.get(covers) ?? 0;
    if (count > was) {
      if (was > 0) {
        more += count - was;
      } else {
        elsewhere += count - was;
      }
    }
  }
  return { elsewhere, more };
};

/**
 * What the comments of `file` at the head do that they did not at the merge base: each disable of
 * a rule `blessable` names (or of every rule), by scope and by the code it covers, beyond as many
 * as the base had over the same code; and each `enable` taken away while a range disable of that
 * rule is left, which makes the range reach further. A file with no base (new, renamed or copied)
 * has none there. The third way to bless a finding, besides a count and an override. Disables of
 * other rules, given with their reason, are the code's own business.
 */
export const addedDirectives = (
  file: string,
  base: readonly Directive[],
  head: readonly Directive[],
  blessable: (rule: string, file: string) => boolean
): string[] => {
  const counts = (rule: string) => rule === "*" || blessable(rule, file);
  const problems: string[] = [];
  const before = tally(base, "disable");
  const ranges = tally(head, "disable");
  for (const [at, seen] of ranges) {
    const was = before.get(at);
    const { elsewhere, more } = beyond(seen, was);
    if (counts(seen.rule) && more + elsewhere > 0) {
      let how = `, ${more} more than at the merge base`;
      if (was === undefined) {
        how = " and not at the merge base";
      } else if (elsewhere > 0) {
        how = ", over code it did not cover at the merge base";
      }
      problems.push(
        `${file}:${seen.lines.join(",")}: a comment turns ${describe(ruleName(seen.rule))} off ${SCOPE_WORDS[seen.scope]} here${how}. Fix the finding instead of turning the rule off.`
      );
    }
  }
  const enabled = tally(head, "enable");
  for (const [at, { lines, rule }] of tally(base, "enable")) {
    // An `enable` of every rule ends every range; one of a rule, that rule's and every rule's.
    const left = [...ranges.values()].some(
      (range) =>
        range.scope === "file" &&
        counts(range.rule) &&
        (rule === "*" ||
          range.rule === "*" ||
          ruleName(range.rule) === ruleName(rule))
    );
    if (
      counts(rule) &&
      left &&
      (enabled.get(at)?.lines.length ?? 0) < lines.length
    ) {
      problems.push(
        `${file}: a comment that turned ${describe(ruleName(rule))} back on is gone, and a range that turns it off is left, so the range reaches further than at the merge base. Fix the finding instead of turning the rule off.`
      );
    }
  }
  return problems;
};

/** The counts and the config (as oxlint resolves it) at one commit. */
export interface CountsAndConfig {
  readonly counts: string;
  readonly config: Resolved;
}

/**
 * Everything the change from `base` to `head` does to bless a finding in the counts and the
 * config: a count raised or added in lint-counts.json or a landmines `allow`, and whatever the
 * config turns off, weakens or hides (oxlint-config.ts).
 */
export const blessings = (
  base: CountsAndConfig,
  head: CountsAndConfig
): string[] => {
  const allowed = allowsIn(head.config);
  return [
    ...raisedCounts(
      countsOf(base.counts),
      countsOf(head.counts),
      "lint-counts.json"
    ),
    ...raisedCounts(
      allowsIn(base.config).counts,
      allowed.counts,
      "a landmines allow"
    ),
    ...allowed.unreadable,
    ...configProblems(base.config, head.config),
  ];
};

/** Keep hand-read configuration changes out of static checks and report them only in that gate. */
export const lintSinceFindings = (
  problems: readonly string[],
  mode: "static" | "by-hand"
): string[] =>
  problems.filter((line) =>
    mode === "by-hand"
      ? line.includes(CONFIG_BY_HAND)
      : !line.includes(CONFIG_BY_HAND)
  );

/** The commit where `head` (HEAD unless given) left `ref`. */
export const mergeBase = (root: string, ref: string, head = "HEAD"): string =>
  git(root, ["merge-base", "--end-of-options", head, ref])
    .toString("latin1")
    .trim();

/** A file as it is at `commit`, or empty when it did not exist there. */
export const atCommit = (
  root: string,
  commit: string,
  file: string
): string => {
  const shown = spawnSync("git", ["show", `${commit}:${file}`], {
    cwd: root,
    encoding: "utf-8",
  });
  return shown.status === 0 ? shown.stdout : "";
};

// What oxlint reads as a config: `.oxlintrc.json`, `.oxlintrc.jsonc` and `oxlint.config.*`, in any
// case, since a file system may fold it.
const OXLINT_CONFIG = /(?:^|\/)(?:\.oxlintrc\.jsonc?|oxlint\.config\.[^/]*)$/iu;

/** Every oxlint config at the head but the root's that the merge base does not have as it is. */
const nestedConfigs = (
  before: ReadonlyMap<string, Entry>,
  after: ReadonlyMap<string, Entry>
): string[] =>
  [...after.entries()].flatMap(([at, entry]) =>
    OXLINT_CONFIG.test(entry.name) &&
    !(entry.exact && entry.name === CONFIG) &&
    before.get(at)?.oid !== entry.oid
      ? [
          `${entry.name}: an oxlint config besides the root's oxlint.config.ts, new or changed since the merge base. oxlint reads it for its folder, where it can turn any rule off. Fix: put what it says in oxlint.config.ts.`,
        ]
      : []
  );

// oxlint's default ignore file. Every lint here gives oxlint `--ignore-path` to an empty file
// (OXLINT_FLAGS), so it is not read; one new or changed is still reported, in case a lint runs
// without the flags.
const ESLINTIGNORE = /(?:^|\/)\.eslintignore$/iu;

/** Every .eslintignore at the head that the merge base does not have as it is. */
const ignoreFiles = (
  before: ReadonlyMap<string, Entry>,
  after: ReadonlyMap<string, Entry>
): string[] =>
  [...after.entries()].flatMap(([at, entry]) =>
    ESLINTIGNORE.test(entry.name) && before.get(at)?.oid !== entry.oid
      ? [
          `${entry.name}: an .eslintignore, new or changed since the merge base. oxlint skips every file it names when it runs without --ignore-path. Fix: lint those files, and take it out.`,
        ]
      : []
  );

/**
 * Every tracked file oxlint lints by its name that a .gitignore (or git's other excludes) names in
 * the checkout at `root`: oxlint skips ignored files even when they are tracked, and even with
 * --no-ignore. This reads the checkout, where oxlint runs, not git's objects.
 */
export const ignoredLinted = (root: string): string[] =>
  git(root, ["ls-files", "-z", "--cached", "--ignored", "--exclude-standard"])
    .toString("utf-8")
    .split("\0")
    .flatMap((file) =>
      file !== "" && LINTED.test(file)
        ? [
            `${file}: tracked, and ignored by a .gitignore, so oxlint never lints it. Fix: take it out of the .gitignore.`,
          ]
        : []
    );

const isRecord = Schema.is(Schema.Record(Schema.String, Schema.Json));
const isList = Schema.is(Schema.Array(Schema.Json));
const isString = Schema.is(Schema.String);
const decodeJson = Schema.decodeUnknownSync(Schema.Json);

const LINT_PACKAGES = new Set([
  "@interfere/landmines",
  "oxlint",
  "oxlint-tsgolint",
  "tsrs",
  "ultracite",
]);

const isLintPackage = (name: string): boolean =>
  LINT_PACKAGES.has(name) ||
  name.startsWith("@oxlint/") ||
  name.startsWith("oxlint-");

const packageNameOf = (specifier: string): string | undefined =>
  packageReferences(specifier).find(isLintPackage);

const packageReferences = (text: string): string[] =>
  [...text.matchAll(/@[\w.-]+\/(?:[\w.-]+|\*)|[\w.*-]+/gu)].map(
    ([reference]) => reference
  );

const hasLintReference = (text: string): boolean =>
  packageReferences(text).some(isLintPackage);

/** The relevant parts of an overrides or patchedDependencies object, preserving nested selectors. */
const relevantSubtree = (
  value: Schema.Json | undefined
): Schema.Json | undefined => {
  if (value === undefined) {
    return undefined;
  }
  if (isList(value)) {
    const selected = value.flatMap((item) => {
      const nested = relevantSubtree(item);
      return nested === undefined ? [] : [nested];
    });
    return selected.length === 0 ? undefined : selected;
  }
  if (isRecord(value)) {
    const selected = Object.entries(value).flatMap(([selector, child]) => {
      if (
        selector === "*" ||
        selector === "**" ||
        selector === "**/*" ||
        hasLintReference(selector)
      ) {
        return [[selector, child] as const];
      }
      const nested = relevantSubtree(child);
      return nested === undefined ? [] : [[selector, nested] as const];
    });
    return selected.length === 0 ? undefined : Object.fromEntries(selected);
  }
  return isString(value) && hasLintReference(value) ? value : undefined;
};

const stable = (value: Schema.Json): string =>
  JSON.stringify(value, (_property, item: Schema.Json) =>
    isRecord(item)
      ? Object.fromEntries(
          Object.entries(item).toSorted(([a], [b]) => a.localeCompare(b))
        )
      : item
  ) ?? "";

const relevantPackages = (
  value: Schema.Json | undefined
): Readonly<Record<string, Schema.Json>> =>
  Object.fromEntries(
    Object.entries(isRecord(value) ? value : {}).filter(([packageRef]) =>
      isLintPackage(packageNameOf(packageRef) ?? "")
    )
  );

const lockData = (text: string): Schema.Json | undefined => {
  try {
    const documents = parseAllDocuments(text);
    if (documents.some((document) => document.errors.length > 0)) {
      return undefined;
    }
    return documents.map((document): Schema.Json => {
      const lock = decodeJson(document.toJS());
      if (!isRecord(lock)) {
        return {};
      }
      const importers = isRecord(lock.importers) ? lock.importers : {};
      return {
        importers: relevantSubtree(importers["."]) ?? null,
        packages: relevantPackages(lock.packages),
        patchedDependencies: relevantSubtree(lock.patchedDependencies) ?? null,
        snapshots: relevantPackages(lock.snapshots),
      };
    });
  } catch {
    return undefined;
  }
};

const jsonValue = (text: string): Schema.Json | undefined => {
  try {
    return decodeJson(JSON.parse(text));
  } catch {
    return undefined;
  }
};

const manifestConfig = (text: string): Schema.Json | undefined => {
  if (text.trim() === "") {
    return {};
  }
  const manifest = jsonValue(text);
  if (manifest === undefined) {
    return undefined;
  }
  const pnpm =
    isRecord(manifest) && isRecord(manifest.pnpm) ? manifest.pnpm : {};
  return {
    overrides: relevantSubtree(pnpm.overrides) ?? null,
    patchedDependencies: relevantSubtree(pnpm.patchedDependencies) ?? null,
  };
};

const patchPaths = (text: string): string[] => {
  if (text.trim() === "") {
    return [];
  }
  const manifest = jsonValue(text);
  if (manifest === undefined) {
    return [];
  }
  const pnpm =
    isRecord(manifest) && isRecord(manifest.pnpm) ? manifest.pnpm : {};
  const patched = isRecord(pnpm.patchedDependencies)
    ? pnpm.patchedDependencies
    : {};
  return Object.entries(patched).flatMap(([specifier, setting]) => {
    if (!isLintPackage(packageNameOf(specifier) ?? "")) {
      return [];
    }
    let settingPath: string | undefined;
    if (isString(setting)) {
      settingPath = setting;
    } else if (isRecord(setting) && isString(setting.path)) {
      settingPath = setting.path;
    }
    if (settingPath === undefined) {
      return [];
    }
    const file = path.posix.normalize(settingPath.replaceAll("\\", "/"));
    return file.startsWith("patches/") && !file.startsWith("../") ? [file] : [];
  });
};

const lintDependencyProblems = (
  baseLock: string,
  headLock: string,
  baseManifest: string,
  headManifest: string,
  before: ReadonlyMap<string, Entry>,
  after: ReadonlyMap<string, Entry>
): string[] => {
  const oldLock = lockData(baseLock);
  const newLock = lockData(headLock);
  const oldManifest = manifestConfig(baseManifest);
  const newManifest = manifestConfig(headManifest);
  const patchFiles = new Set([
    ...patchPaths(baseManifest),
    ...patchPaths(headManifest),
  ]);
  const patchChanged = [...patchFiles].some(
    (file) => before.get(file)?.oid !== after.get(file)?.oid
  );
  if (
    oldLock === undefined ||
    newLock === undefined ||
    oldManifest === undefined ||
    newManifest === undefined ||
    stable(oldLock) !== stable(newLock) ||
    stable(oldManifest) !== stable(newManifest) ||
    patchChanged
  ) {
    return [
      `pnpm-lock.yaml or package.json: the resolved version or integrity of a lint package, or its override or patch, changed. Fix: ${CONFIG_BY_HAND}.`,
    ];
  }
  return [];
};

interface Texts {
  readonly counts: string;
  readonly config: string;
}

/** Both commits' configs as oxlint resolves them; no head when it was only read (`resolveIn`). */
interface Loaded {
  readonly base: ReturnType<typeof resolveConfig>;
  readonly head: ReturnType<typeof resolveConfig> | undefined;
}

/**
 * `blessings` with each commit's oxlint.config.ts resolved by oxlint. A config oxlint cannot
 * resolve is a finding: the counts are still compared, and the config is not guessed at. Nor is one
 * that was not loaded, whose changed text is the finding.
 */
const configBlessings = (
  { base, head }: { readonly base: Texts; readonly head: Texts },
  textProblems: readonly string[],
  loaded: Loaded
): string[] => {
  const before = loaded.base;
  const after = loaded.head;
  if ("config" in before && after !== undefined && "config" in after) {
    return [
      ...textProblems,
      ...blessings(
        { config: before.config, counts: base.counts },
        { config: after.config, counts: head.counts }
      ),
    ];
  }
  return [
    ...textProblems,
    ...raisedCounts(
      countsOf(base.counts),
      countsOf(head.counts),
      "lint-counts.json"
    ),
    ...[
      ["the merge base", before] as const,
      ["the head", after] as const,
    ].flatMap(([where, resolved]) =>
      resolved !== undefined && "unreadable" in resolved
        ? [
            `${CONFIG}: oxlint could not resolve it at ${where}, so this check cannot tell what it turns off (${resolved.unreadable}). Fix: make \`oxlint --print-config\` read it.`,
          ]
        : []
    ),
  ];
};

/** A path's bytes as a key: latin1 maps every byte to one character and back. */
const keyOf = (entry: Entry) => entry.path.toString("latin1");

/** The text of the file at exactly `file` among `entries`, or nothing when there is none. */
const fileAt = (
  entries: ReadonlyMap<string, Entry>,
  blobs: ReadonlyMap<string, Buffer>,
  file: string
): string | undefined => {
  const entry = entries.get(Buffer.from(file, "utf-8").toString("latin1"));
  return entry === undefined || entry.mode === GITLINK
    ? undefined
    : (blobs.get(entry.oid) ?? Buffer.alloc(0)).toString("utf-8");
};

/** The text of the file at exactly `file` among `entries`, or empty when there is none. */
const textAt = (
  entries: ReadonlyMap<string, Entry>,
  blobs: ReadonlyMap<string, Buffer>,
  file: string
): string => fileAt(entries, blobs, file) ?? "";

/**
 * `blessings` between the merge base of `head` with `ref` and `head`, both read from git's
 * objects: the counts and the config, and the disable comments of every file oxlint lints whose
 * blob differs, compared by the exact path git records (a renamed or copied file has no base). A
 * file pinned for `lint directives` is left out only while its path and bytes match a pin in the
 * head tree. Pin changes themselves are checked by check:public. A link to code is a finding of its
 * own, since oxlint may read through it and this does not; so are a nested oxlint config and a
 * tracked file a .gitignore hides.
 *
 * `resolveIn` is another checkout, whose dependencies resolve the configs; everything of `root` is
 * then only read. Its config is code, so it is loaded there only while its text is the merge base's
 * but for lowered landmines allow counts. Any other text is reported, for an independent read, and
 * not loaded (`configUnread`).
 */
export const blessingsSince = (
  root: string,
  ref: string,
  {
    blessable,
    head = "HEAD",
    resolveIn,
  }: {
    readonly blessable: (rule: string) => boolean;
    readonly head?: string;
    readonly resolveIn?: string | undefined;
  }
) => {
  const tip = commitOf(root, head);
  const base = mergeBase(root, ref, tip);
  const before = new Map(treeEntries(root, base).map((e) => [keyOf(e), e]));
  const after = new Map(treeEntries(root, tip).map((e) => [keyOf(e), e]));
  const changed = [...after.values()].filter(
    (entry) =>
      LINTED.test(entry.name) && before.get(keyOf(entry))?.oid !== entry.oid
  );
  const named = [COUNTS, CONFIG, PINS_FILE, LOCKFILE, MANIFEST].map((file) =>
    Buffer.from(file, "utf-8").toString("latin1")
  );
  const blobs = readBlobs(root, [
    ...changed.flatMap((entry) =>
      entry.mode === GITLINK
        ? []
        : [
            entry.oid,
            ...(before.has(keyOf(entry))
              ? [before.get(keyOf(entry))?.oid ?? ""]
              : []),
          ]
    ),
    ...[before, after].flatMap((entries) =>
      named.flatMap((file) => {
        const entry = entries.get(file);
        return entry === undefined || entry.mode === GITLINK ? [] : [entry.oid];
      })
    ),
  ]);
  const counted = textAt(before, blobs, COUNTS);
  const adopting = counted.trim() === "";
  // check:public owns the hand-read pin finding. The static lint check uses exact head pins so the
  // corresponding directive is not also reported as an ordinary lint failure.
  const basePins = fileAt(before, blobs, PINS_FILE);
  const pins = readPins(basePins ?? "", BUILT_IN_REASONS);
  let headPins = pins;
  try {
    headPins = readPins(textAt(after, blobs, PINS_FILE), BUILT_IN_REASONS);
  } catch {
    // check:public reports malformed or unsafe pins; they cannot exempt lint directives here.
  }
  const baseConfigText = textAt(before, blobs, CONFIG);
  const headConfigText = textAt(after, blobs, CONFIG);
  const textProblems = configTextProblems(baseConfigText, headConfigText);
  const configUnread = resolveIn !== undefined && textProblems.length > 0;
  const loaded: Loaded = {
    base: resolveConfig(resolveIn ?? root, baseConfigText),
    head: configUnread
      ? undefined
      : resolveConfig(resolveIn ?? root, headConfigText),
  };
  const blessableForFile = (rule: string, file: string): boolean => {
    const configs = [loaded.base, loaded.head].flatMap((item) =>
      item !== undefined && "config" in item ? [item.config] : []
    );
    if (configs.length === 0) {
      return blessable(rule);
    }
    const activeRules = new Set(
      configs.flatMap((config) => [...rulesForFile(config, file).rules])
    );
    const configured = new Set(
      configs.flatMap((config) => [...configuredPlugins(config)])
    );
    return directiveIsBlessable(rule, activeRules, configured, blessable);
  };
  const directives = (entry: Entry | undefined): Directive[] =>
    entry === undefined || entry.mode === SYMLINK || entry.mode === GITLINK
      ? []
      : directivesIn(
          entry.name,
          (blobs.get(entry.oid) ?? Buffer.alloc(0)).toString("utf-8")
        );
  const comments = changed.flatMap((entry) => {
    const bytes = blobs.get(entry.oid) ?? Buffer.alloc(0);
    if (entry.mode === SYMLINK || entry.mode === GITLINK) {
      return [
        `${entry.name}: a link to code, new or changed since the merge base. oxlint may read the file it points to under this name, and this check reads only the link. Fix: copy the file, or import it.`,
      ];
    }
    if (
      pinOf(headPins, entry, bytes)?.skips.includes(LINT_DIRECTIVES) === true
    ) {
      return [];
    }
    return addedDirectives(
      entry.name,
      directives(before.get(keyOf(entry))),
      directives(entry),
      blessableForFile
    );
  });
  return {
    adopting,
    base,
    configUnread,
    problems: [
      ...lintDependencyProblems(
        textAt(before, blobs, LOCKFILE),
        textAt(after, blobs, LOCKFILE),
        textAt(before, blobs, MANIFEST),
        textAt(after, blobs, MANIFEST),
        before,
        after
      ),
      ...configBlessings(
        {
          base: { config: baseConfigText, counts: counted },
          head: {
            config: headConfigText,
            counts: textAt(after, blobs, COUNTS),
          },
        },
        textProblems,
        loaded
      ),
      ...nestedConfigs(before, after),
      ...ignoreFiles(before, after),
      ...ignoredLinted(root),
      ...comments,
    ],
  };
};
