// What a worker needs to be connected, held to its source: package.json's `connections.needs`
// says it (an account through connect, a sign-in by hand through web-sessions, a key of its own,
// or nothing), its source hands it to layer() so the engine serves it as `<worker>::connections`,
// and the Connections overview reads every worker's from there. A worker cannot leave itself out
// of the overview, nor say less than its imports show.
import path from "node:path";

import { Option, Schema } from "effect";

import { Connections } from "../packages/iii-effect/src/connections-contract.ts";
import type { AnySpec } from "../packages/iii-effect/src/contract.ts";
import { jsonFormat } from "../packages/iii-effect/src/json-format.ts";

/** A file of the worker's `src/`, its path relative to the worker. */
export interface SourceFile {
  readonly path: string;
  readonly text: string;
}

/** What the rule reads of one worker. */
export interface ConnectionsInput {
  /** package.json's `connections`, as it is written. */
  readonly declared: unknown;
  /** package.json's `dependencies`' names. */
  readonly dependencies: readonly string[];
  /** The contracts the worker exports. */
  readonly contracts: readonly AnySpec[];
  /** The worker's name. */
  readonly name: string;
  /** Every file of src/. */
  readonly sources: readonly SourceFile[];
}

const decode = Schema.decodeUnknownOption(Connections);

const imports = (sources: readonly SourceFile[], module: string) =>
  sources.some((file) =>
    new RegExp(`from ["']${module}["']`, "u").test(file.text)
  );

const escaped = (word: string) =>
  word.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&");

/** A field, in a file of settings (one that calls `defineSettings`, or named for them), named `setting` whose schema is iii-effect's `SecretRef`. */
const secretSetting = (sources: readonly SourceFile[], setting: string) => {
  // A nested setting is named by its path (history.adminKey); its field is the last part.
  const name = setting.split(".").at(-1) ?? setting;
  const field = new RegExp(
    `(?:^|[\\s{,])["']?${escaped(name)}["']?\\s*:\\s*(?:Schema\\.\\w+\\(\\s*)?SecretRef\\b`,
    "mu"
  );
  return sources.some(
    (file) =>
      (file.text.includes("defineSettings(") ||
        path.basename(file.path).includes("settings")) &&
      field.test(file.text)
  );
};

/** What JSON Schema says of a failure's `_tag`: the one value it can have. */
const decodeTag = Schema.decodeUnknownOption(
  Schema.Struct({
    const: Schema.optionalKey(Schema.String),
    enum: Schema.optionalKey(Schema.Array(Schema.String)),
  })
);

/** The variable read in src/: `process.env.NAME`, `process.env["NAME"]` or its name as a string. */
const readsEnv = (sources: readonly SourceFile[], env: string) => {
  const read = new RegExp(
    `env\\.${escaped(env)}\\b|["'\`]${escaped(env)}["'\`]`,
    "u"
  );
  return sources.some((file) => read.test(file.text));
};

/** The tags of the failures a contract declares. */
const failuresOf = (spec: AnySpec): ReadonlySet<string> => {
  const tags = new Set<string>();
  if (spec.error === undefined) {
    return tags;
  }
  JSON.stringify(jsonFormat(spec.error), (key, value: Schema.Json) => {
    if (key === "_tag") {
      const tag = Option.getOrUndefined(decodeTag(value));
      for (const each of [...(tag?.enum ?? []), tag?.const]) {
        if (each !== undefined) {
          tags.add(each);
        }
      }
    }
    return value;
  });
  return tags;
};

/** Why connect cannot ask the read a worker names `at` one place; nothing where it can. */
export const ownReadProblems = (
  at: string,
  read: string,
  { contracts, name }: Pick<ConnectionsInput, "contracts" | "name">
): string[] => {
  const spec = contracts.find(({ id }) => id === read);
  if (!read.startsWith(`${name}::`) || spec === undefined) {
    return [
      `${at} is ${read}, which is no function of its own in src/contracts.ts. Fix: name one, ${name}::<name>`,
    ];
  }
  const problems: string[] = [];
  if (spec.readOnly !== true) {
    problems.push(
      `${at} is ${read}, which is not readOnly, and connect calls it whenever its page is read. Fix: name a function that changes nothing`
    );
  }
  if (spec.private || spec.callers === "app") {
    problems.push(
      `${at} is ${read}, which connect may not call. Fix: name a function that is neither private nor callers: "app"`
    );
  }
  if (Option.isNone(Schema.decodeUnknownOption(spec.json.input)({}))) {
    problems.push(
      `${at} is ${read}, which refuses {}, all connect sends. Fix: name a function that needs no input`
    );
  }
  if (spec.returnsCredential !== undefined) {
    problems.push(
      `${at} is ${read}, which hands out a credential. Fix: name a function that does not`
    );
  }
  return problems;
};

/** Why `connections.works` names a function connect cannot ask, or failures it never has. */
const worksProblems = (
  { needs, settings, works }: typeof Connections.Type,
  { contracts, name }: ConnectionsInput
): string[] => {
  if (works === undefined) {
    return [];
  }
  const problems: string[] = [];
  // Connect's words send the person to the settings, and its page links there.
  if (
    settings === undefined ||
    !needs.some(
      (need) =>
        need !== "account" &&
        need !== "sign_in_by_hand" &&
        "setting" in need.key
    )
  ) {
    problems.push(
      'its connections.works is about a key in its settings, and connections does not name both. Fix: add { "key": { "setting": "<name>" } } to needs and "settings": { "field": "<name>" }, or drop works'
    );
  }
  problems.push(
    ...ownReadProblems("its connections.works.read", works.read, {
      contracts,
      name,
    })
  );
  const spec = contracts.find(({ id }) => id === works.read);
  if (spec === undefined) {
    return problems;
  }
  const named = [...works.not_set, ...works.refused];
  if (named.length === 0 || new Set(named).size !== named.length) {
    problems.push(
      "its connections.works names no failure, or one twice. Fix: put each tag that is about the key in not_set or in refused, once"
    );
  }
  const failures = failuresOf(spec);
  for (const tag of named) {
    if (!failures.has(tag)) {
      problems.push(
        `its connections.works names the failure ${tag}, which ${works.read} does not declare. Fix: name the tag of one in its error schema`
      );
    }
  }
  return problems;
};

const FIX =
  'Fix: "connections": { "needs": [...] } in package.json: "account" (connect), "sign_in_by_hand" (web-sessions), { "key": { "setting": "<secret:// setting>" } }, { "key": { "env": "<NAME>", "why": "<why not a setting>" } }, or [] for nothing';

/** Why the worker's declaration of what it needs is wrong or missing, if it is. */
export const connectionsProblems = (input: ConnectionsInput): string[] => {
  if (input.declared === undefined) {
    return [
      `package.json says nothing of what it needs to be connected. ${FIX}`,
    ];
  }
  const decoded = decode(input.declared);
  if (Option.isNone(decoded)) {
    return [`package.json's connections is not a declaration. ${FIX}`];
  }
  const { needs } = decoded.value;
  const problems = worksProblems(decoded.value, input);
  const says = (need: "account" | "sign_in_by_hand") =>
    needs.some((each) => each === need);
  const keys = needs.flatMap((each) =>
    each === "account" || each === "sign_in_by_hand" ? [] : [each.key]
  );
  const usesConnect = imports(input.sources, "connect/service");
  const usesSites = imports(input.sources, "web-sessions/site");
  if (usesConnect && !says("account")) {
    problems.push(
      'it signs in through connect (connect/service), and its connections.needs does not say "account". Fix: add "account"'
    );
  }
  if (says("account") && !input.dependencies.includes("connect")) {
    problems.push(
      'its connections.needs says "account", and it does not depend on connect. Fix: drop "account", or use connect/service'
    );
  }
  if (usesSites && !says("sign_in_by_hand")) {
    problems.push(
      'it drives a site through web-sessions (web-sessions/site), and its connections.needs does not say "sign_in_by_hand". Fix: add "sign_in_by_hand"'
    );
  }
  if (says("sign_in_by_hand") && !input.dependencies.includes("web-sessions")) {
    problems.push(
      'its connections.needs says "sign_in_by_hand", and it does not depend on web-sessions. Fix: drop it, or use web-sessions/site'
    );
  }
  for (const key of keys) {
    if ("setting" in key) {
      if (!secretSetting(input.sources, key.setting)) {
        problems.push(
          `its connections.needs names the key setting ${key.setting}, and no setting of that name is a SecretRef in src/. Fix: declare it with defineSettings as SecretRef (secret://NAME), or name the one it has`
        );
      }
    } else if (key.why.trim() === "") {
      problems.push(
        `its connections.needs names the key ${key.env} with no why. Fix: say why it is not a secret:// setting`
      );
    } else if (!readsEnv(input.sources, key.env)) {
      problems.push(
        `its connections.needs names the key ${key.env}, which src/ never reads. Fix: name the variable it reads, or drop the entry`
      );
    }
  }
  if (
    !input.sources.some((file) =>
      /\bconnections:\s*manifest\.connections\b/u.test(file.text)
    )
  ) {
    problems.push(
      "its layer({ … }) is not handed its declaration, so the engine never serves it. Fix: connections: manifest.connections in layer({ … })"
    );
  }
  return problems;
};
