// What a worker needs to be connected, held to its source: package.json's `connections.needs`
// says it (an account through connect, a sign-in by hand through web-sessions, a key of its own,
// or nothing), its source hands it to layer() so the engine serves it as `<worker>::connections`,
// and the Connections overview reads every worker's from there. A worker cannot leave itself out
// of the overview, nor say less than its imports show.
import path from "node:path";

import { Option, Schema } from "effect";

import { Connections } from "../packages/iii-effect/src/connections-contract.ts";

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

/** The variable read in src/: `process.env.NAME`, `process.env["NAME"]` or its name as a string. */
const readsEnv = (sources: readonly SourceFile[], env: string) => {
  const read = new RegExp(
    `env\\.${escaped(env)}\\b|["'\`]${escaped(env)}["'\`]`,
    "u"
  );
  return sources.some((file) => read.test(file.text));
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
  const problems: string[] = [];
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
