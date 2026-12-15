// A failure with a reason is built only in failures.ts, whose constructors take connect's own words
// (said.ts): so no file of connect's can put a service's message into a failure. This holds it by
// reading each file's syntax, not its text: the failure classes are found where they are declared
// (every `Schema.TaggedError` with a `reason` field), and no file but failures.ts, contracts.ts and
// service-contract.ts may import one as a value, under any name, through a namespace or by a
// dynamic import, nor re-export one (but the kit, connect/service, which passes service-contract.ts's
// on under their own names); and no file but failures.ts builds one with `new`.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { parse } from "@babel/parser";
import { traverseFast } from "@babel/types";
import type { Node } from "@babel/types";
import { test } from "vitest";

const SRC = path.join(import.meta.dirname, "../src");

/** The files that may hold a failure class as a value: where they are built, and declared. */
const MAY_IMPORT = new Set([
  "failures.ts",
  "contracts.ts",
  "service-contract.ts",
]);

/** connect/service: the one file that passes the failures on to service workers. */
const KIT = "kit.ts";

const tree = (file: string, text: string) =>
  parse(text, {
    attachComment: false,
    plugins: ["typescript"],
    sourceFilename: file,
    sourceType: "module",
  });

const sources = (): ReadonlyMap<string, string> =>
  new Map(
    readdirSync(SRC, { recursive: true })
      .map(String)
      .filter((file) => file.endsWith(".ts"))
      .map((file) => [
        file.split(path.sep).join("/"),
        readFileSync(path.join(SRC, file), "utf-8"),
      ])
  );

/** The name a node spells, when it is an identifier or a string. */
const nameOf = (node: Node | null | undefined): string | undefined => {
  if (node?.type === "Identifier") {
    return node.name;
  }
  return node?.type === "StringLiteral" ? node.value : undefined;
};

/** Whether a call chain is `Schema.TaggedError<…>()(…)`, or `TaggedError…` however it is reached. */
const isTaggedError = (node: Node | null | undefined): boolean => {
  if (node?.type !== "CallExpression") {
    return false;
  }
  const { callee } = node;
  if (callee.type === "MemberExpression") {
    return nameOf(callee.property) === "TaggedError";
  }
  return nameOf(callee) === "TaggedError" || isTaggedError(callee);
};

/** The classes a file declares as `Schema.TaggedError` with a `reason` among their fields. */
const reasonedIn = (file: string, text: string): readonly string[] => {
  const found: string[] = [];
  traverseFast(tree(file, text), (node) => {
    if (node.type !== "ClassDeclaration" || !isTaggedError(node.superClass)) {
      return;
    }
    const { superClass } = node;
    const fields =
      superClass?.type === "CallExpression"
        ? superClass.arguments[1]
        : undefined;
    const hasReason =
      fields?.type === "ObjectExpression" &&
      fields.properties.some(
        (field) =>
          field.type === "ObjectProperty" && nameOf(field.key) === "reason"
      );
    if (hasReason && node.id !== null && node.id !== undefined) {
      found.push(node.id.name);
    }
  });
  return found;
};

/** Every failure class of connect's that carries a reason, from where each is declared. */
const reasonedClasses = (
  all: ReadonlyMap<string, string>
): ReadonlySet<string> =>
  new Set([...all].flatMap(([file, text]) => reasonedIn(file, text)));

/** What one file may do, and the names it bound to a module's namespace so far. */
interface Reading {
  readonly file: string;
  readonly mayImport: boolean;
  readonly namespaces: Set<string>;
  readonly reasoned: ReadonlySet<string>;
}

/** A failure class imported as a value, and the namespaces a module is bound to. */
const importBreaches = (node: Node, reading: Reading): readonly string[] => {
  if (
    node.type !== "ImportDeclaration" ||
    node.importKind === "type" ||
    reading.mayImport
  ) {
    return [];
  }
  const found: string[] = [];
  for (const specifier of node.specifiers) {
    if (specifier.type === "ImportNamespaceSpecifier") {
      reading.namespaces.add(specifier.local.name);
    }
    const imported =
      specifier.type === "ImportSpecifier" && specifier.importKind !== "type"
        ? nameOf(specifier.imported)
        : undefined;
    if (imported !== undefined && reading.reasoned.has(imported)) {
      found.push(`imports ${imported} as a value`);
    }
  }
  return found;
};

/** A failure class passed on: by name, or with everything of a module. */
const exportBreaches = (node: Node, reading: Reading): readonly string[] => {
  if (reading.mayImport) {
    return [];
  }
  if (node.type === "ExportAllDeclaration" && node.exportKind !== "type") {
    return [`re-exports everything of ${node.source.value}`];
  }
  if (node.type !== "ExportNamedDeclaration" || node.exportKind === "type") {
    return [];
  }
  return node.specifiers.flatMap((specifier) => {
    if (
      specifier.type !== "ExportSpecifier" ||
      specifier.exportKind === "type"
    ) {
      return [];
    }
    const { exported, local: passed } = specifier;
    const local = nameOf(passed) ?? "";
    // The kit (connect/service) hands service workers their failures under their own names, from
    // service-contract.ts: a file that imports one from it is still found by that name. Under
    // another name, or from any other file, a re-export is a way around the check.
    const passedOn =
      reading.file === KIT &&
      node.source?.value === "./service-contract.ts" &&
      nameOf(exported) === local;
    return reading.reasoned.has(local) && !passedOn
      ? [`re-exports ${local}`]
      : [];
  });
};

/** A module loaded while the file runs, whose names no reading can follow. */
const dynamicBreaches = (node: Node): readonly string[] =>
  node.type === "ImportExpression" ||
  (node.type === "CallExpression" && node.callee.type === "Import")
    ? ["imports a module while it runs"]
    : [];

/** A failure class reached through a namespace, or built with `new` outside failures.ts. */
const useBreaches = (node: Node, reading: Reading): readonly string[] => {
  if (
    node.type === "MemberExpression" &&
    reading.namespaces.has(nameOf(node.object) ?? "") &&
    reading.reasoned.has(nameOf(node.property) ?? "")
  ) {
    return [`reaches ${nameOf(node.property)} through a namespace`];
  }
  if (node.type !== "NewExpression" || reading.file === "failures.ts") {
    return [];
  }
  const { callee } = node;
  const built =
    callee.type === "MemberExpression"
      ? nameOf(callee.property)
      : nameOf(callee);
  return built !== undefined && reading.reasoned.has(built)
    ? [`builds ${built}`]
    : [];
};

/** What in a file reaches a failure class as a value, or builds one, that it may not. */
const breaches = (
  file: string,
  text: string,
  reasoned: ReadonlySet<string>
): readonly string[] => {
  const reading: Reading = {
    file,
    mayImport: MAY_IMPORT.has(file),
    namespaces: new Set(),
    reasoned,
  };
  const found: string[] = [];
  traverseFast(tree(file, text), (node) => {
    found.push(
      ...importBreaches(node, reading),
      ...exportBreaches(node, reading),
      ...dynamicBreaches(node),
      ...useBreaches(node, reading)
    );
  });
  return found;
};

test("the failure classes that carry a reason are found where they are declared", () => {
  const reasoned = reasonedClasses(sources());
  for (const name of [
    "InputRefused",
    "OAuthRejected",
    "OAuthUnavailable",
    "RequestRefused",
    "ServiceRefused",
    "ServiceRejected",
    "ServiceUnavailable",
    "SignInFailed",
    "SignInRequired",
    "UnexpectedAnswer",
  ]) {
    assert.ok(reasoned.has(name), name);
  }
});

test("no file of connect's but failures.ts builds a failure that carries a reason, or holds one's class", () => {
  const all = sources();
  const reasoned = reasonedClasses(all);
  const found = [...all].flatMap(([file, text]) =>
    breaches(file, text, reasoned).map((breach) => `${file}: ${breach}`)
  );
  assert.deepEqual(found, []);
});

test("a failure class is found under another name, through a namespace and as a re-export", () => {
  const reasoned = reasonedClasses(sources());
  const aliased = `
    import { ServiceRefused as Refused } from "./service-contract.ts";
    export const refuse = () => new Refused({ reason: "theirs", service: "x", status: 400 });
  `;
  assert.deepEqual(breaches("aliased.ts", aliased, reasoned), [
    "imports ServiceRefused as a value",
  ]);
  const spaced = `
    import * as contract from "./service-contract.ts";
    export const refuse = () => new contract.ServiceRefused({ reason: "theirs", service: "x", status: 400 });
  `;
  assert.deepEqual(breaches("spaced.ts", spaced, reasoned), [
    "builds ServiceRefused",
    "reaches ServiceRefused through a namespace",
  ]);
  const passed = `export { ServiceRefused as Refused } from "./service-contract.ts";`;
  assert.deepEqual(breaches("passed.ts", passed, reasoned), [
    "re-exports ServiceRefused",
  ]);
  const kitAlias = `export { ServiceRefused as Refused } from "./service-contract.ts";`;
  assert.deepEqual(breaches("kit.ts", kitAlias, reasoned), [
    "re-exports ServiceRefused",
  ]);
  const typed = `
    import type { ServiceRefused } from "./service-contract.ts";
    import { type InputRefused } from "./contracts.ts";
    export type Either = ServiceRefused | InputRefused;
  `;
  assert.deepEqual(breaches("typed.ts", typed, reasoned), []);
});

test("building an InputRefused outside failures.ts is found, however it was reached", () => {
  const reasoned = reasonedClasses(sources());
  const built = `
    import { InputRefused } from "./contracts.ts";
    export const refuse = (input: string) => new InputRefused({ reason: input });
  `;
  assert.deepEqual(breaches("input-functions.ts", built, reasoned), [
    "imports InputRefused as a value",
    "builds InputRefused",
  ]);
  // contracts.ts may hold the class, and still may not build one.
  assert.deepEqual(breaches("contracts.ts", built, reasoned), [
    "builds InputRefused",
  ]);
});
