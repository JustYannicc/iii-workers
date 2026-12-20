// The adapters build these ids outside contracts.ts. Read the worker's top-level declarations,
// not jobs built inside a conditional layer (such as optional maintenance).
import { readFileSync } from "node:fs";
import path from "node:path";

import type { Node } from "@babel/types";

import { pollId } from "../packages/iii-effect-adapters/src/changes.ts";
import { settingsModelsId } from "../packages/iii-effect/src/ids.ts";
import { tsFiles } from "./contract-imports.ts";
import {
  nameOf,
  nodesWithin,
  pathOf,
  stringOf,
  treeOf,
} from "./source-tree.ts";
import type { Named } from "./worker-contracts.ts";
import { workflowSweeps } from "./workflow-sweep.ts";

const field = (arg: Node | undefined, key: string) => {
  if (arg?.type === "ObjectExpression") {
    for (const property of arg.properties) {
      if (property.type === "ObjectProperty" && nameOf(property.key) === key) {
        return property.value;
      }
    }
  }
  return null;
};

const scheduleId = (
  node: Node | null | undefined,
  name: string,
  nodes: readonly Node[]
) => {
  if (
    node?.type === "TemplateLiteral" &&
    node.expressions.length === 1 &&
    pathOf(node.expressions[0])?.at(-1) === "name" &&
    node.quasis[0]?.value.raw === ""
  ) {
    return name + node.quasis[1]?.value.raw;
  }
  if (node?.type === "Identifier") {
    for (const declaration of nodes) {
      if (
        declaration.type === "VariableDeclarator" &&
        nameOf(declaration.id) === node.name
      ) {
        return stringOf(declaration.init);
      }
    }
  }
  return stringOf(node);
};

export const generatedRegistrations = (
  name: string,
  dir: string,
  contracts: readonly Named[]
) => {
  const files = tsFiles(path.join(dir, "src")).map((file) => ({
    file,
    text: readFileSync(file, "utf-8"),
  }));
  const ids = workflowSweeps(name, files);
  for (const { file, text } of files) {
    if (
      !text.includes("iii-effect-adapters/changes") &&
      !text.includes("iii-effect-adapters/schedule") &&
      !text.includes("chatModels")
    ) {
      continue;
    }
    const nodes = nodesWithin(treeOf(text, file), { intoFunctions: false });
    for (const node of nodes) {
      if (node.type !== "CallExpression") {
        continue;
      }
      const callee = nameOf(node.callee);
      const [options] = node.arguments;
      if (callee === "changes") {
        // Only event owns the poll. The events in also share it.
        const event = nameOf(field(options, "event"));
        const contract = contracts.find(({ exported }) => exported === event);
        if (contract === undefined) {
          throw new Error(
            `Cannot identify the primary changes event in ${file}`
          );
        }
        const poll = pollId(contract.spec.id);
        ids.push(poll, `${poll}::reset`);
      }
      if (callee === "schedule") {
        const id = scheduleId(field(options, "id"), name, nodes);
        if (id !== undefined) {
          ids.push(id);
        }
      }
      if (callee === "defineSettings") {
        const models = field(options, "chatModels");
        if (
          models?.type === "ObjectExpression" &&
          models.properties.length > 0
        ) {
          ids.push(settingsModelsId(name));
        }
      }
    }
  }
  return ids;
};
