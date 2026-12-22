import type { Schema } from "effect";
import { isString } from "effect/Predicate";

import { copiedField, sharedReference } from "./request-fields.ts";
import type { Operation } from "./request.ts";

// Positions apply to exactly one object or one level of array elements.
// An unrecognized branch keeps the reference checks all the way down.
type Position =
  | "root"
  | "strict"
  | "data"
  | "input"
  | "message"
  | "block"
  | "system"
  | "tool"
  | "function"
  | "format"
  | "formatOwner"
  | "responseFormat"
  | "definition";

const object = (value: Schema.Json | undefined): value is Schema.JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const clientTool = (tool: Schema.Json | undefined, path: Operation) =>
  object(tool) &&
  (tool.type === "function" ||
    tool.type === "custom" ||
    (tool.type === undefined && path === "/v1/messages") ||
    (tool.type === "namespace" && Array.isArray(tool.tools)) ||
    (path === "/v1/responses" &&
      tool.type === "tool_search" &&
      tool.execution === "client"));

const rootField = (
  path: Operation,
  key: string,
  field: Schema.Json
): Position => {
  if (!copiedField(key)) {
    return "data";
  }
  if (key === "tools") {
    return "tool";
  }
  if (path === "/v1/responses") {
    if (key === "input" && Array.isArray(field)) {
      return "input";
    }
    if (key === "text" && object(field)) {
      return "formatOwner";
    }
  }
  if (path === "/v1/messages") {
    if (key === "system" && Array.isArray(field)) {
      return "system";
    }
    if (key === "messages" && Array.isArray(field)) {
      return "message";
    }
    if (key === "output_config" && object(field)) {
      return "formatOwner";
    }
  }
  if (
    path === "/v1/chat/completions" &&
    key === "response_format" &&
    object(field) &&
    field.type === "json_schema"
  ) {
    return "responseFormat";
  }
  return "strict";
};

const toolField = (
  path: Operation,
  tool: Schema.JsonObject,
  key: string
): Position => {
  if (tool.type === "namespace" && key === "tools") {
    return "tool";
  }
  if (!object(tool[key])) {
    return "strict";
  }
  if (
    path === "/v1/messages" &&
    (tool.type === undefined || tool.type === "custom") &&
    key === "input_schema"
  ) {
    return "data";
  }
  if (
    path === "/v1/responses" &&
    (tool.type === "function" || tool.type === "tool_search") &&
    key === "parameters"
  ) {
    return "data";
  }
  if (
    path === "/v1/chat/completions" &&
    tool.type === "function" &&
    key === "function"
  ) {
    return "function";
  }
  return "strict";
};

type Child = (
  path: Operation,
  parent: Schema.JsonObject,
  key: string,
  field: Schema.Json
) => Position;
const children: Record<Position, Child> = {
  root: (path, _, key, field) => rootField(path, key, field),
  tool: toolField,
  function: (_, __, key, field) =>
    key === "parameters" && object(field) ? "data" : "strict",
  input: (_, item, key, field) => {
    if (
      key === "tools" &&
      (item.type === "additional_tools" || item.type === "tool_search_output")
    ) {
      return "tool";
    }
    if (
      key === "arguments" &&
      item.type === "tool_search_call" &&
      object(field)
    ) {
      return "data";
    }
    return "strict";
  },
  message: (_, message, key, field) => {
    if (key !== "content" || !Array.isArray(field)) {
      return "strict";
    }
    if (message.role === "system") {
      return "system";
    }
    return message.role === "assistant" ? "block" : "strict";
  },
  block: (_, block, key, field) =>
    key === "input" && block.type === "tool_use" && object(field)
      ? "data"
      : "strict",
  system: (_, block, key) =>
    key === "tool" && block.type === "tool_addition" ? "definition" : "strict",
  definition: (_, __, key) => (key === "definition" ? "tool" : "strict"),
  formatOwner: (_, __, key, field) =>
    key === "format" && object(field) && field.type === "json_schema"
      ? "format"
      : "strict",
  responseFormat: (_, __, key, field) =>
    key === "json_schema" && object(field) ? "format" : "strict",
  format: (_, __, key, field) =>
    key === "schema" && object(field) ? "data" : "strict",
  data: () => "data",
  strict: () => "strict",
};

// The Codex proxy can restore web search from history even without a declaration.
const hostedHistory = new Set([
  "web_search_call",
  "file_search_call",
  "code_interpreter_call",
  "image_generation_call",
  "mcp_call",
  "mcp_list_tools",
  "mcp_approval_request",
  "mcp_approval_response",
  "server_tool_use",
  "mcp_tool_use",
]);
const invalidObject = (
  path: Operation,
  value: Schema.JsonObject,
  at: Position
) => {
  // Go's TrimSpace includes U+0085. Reject padded protocol types before
  // the proxy can interpret them differently.
  const type = isString(value.type) ? value.type : "";
  if (/^[\s\u0085]|[\s\u0085]$/u.test(type)) {
    return true;
  }
  if (
    type === "item_reference" ||
    (type === "file" && value.id !== undefined) ||
    hostedHistory.has(type)
  ) {
    return true;
  }
  if (type === "tool_search") {
    return path !== "/v1/responses" || value.execution !== "client";
  }
  if (type === "tool_search_call" || type === "tool_search_output") {
    return (
      at !== "input" ||
      value.execution !== "client" ||
      (type === "tool_search_call"
        ? value.tools !== undefined
        : !Array.isArray(value.tools))
    );
  }
  if (type === "tool_addition") {
    return (
      !object(value.tool) ||
      value.tool.type !== "tool_definition" ||
      !clientTool(value.tool.definition, path)
    );
  }
  return type === "additional_tools" && !Array.isArray(value.tools);
};

const choices = new Set([
  "auto",
  "none",
  "required",
  "any",
  "tool",
  "allowed_tools",
  "function",
  "custom",
]);
const invalidChoice = (field: Schema.Json) => {
  if (field === null) {
    return false;
  }
  const type = object(field) ? field.type : field;
  return !isString(type) || !choices.has(type);
};

export const forbidden = (path: Operation, body: Schema.JsonObject) => {
  const visit = (value: Schema.Json, at: Position, depth: number): boolean => {
    if (depth > 64) {
      return true;
    }
    if (Array.isArray(value)) {
      return value.some((item: Schema.Json) =>
        visit(
          item,
          at !== "data" && Array.isArray(item) ? "strict" : at,
          depth + 1
        )
      );
    }
    if (!object(value)) {
      return false;
    }
    if (at !== "data" && invalidObject(path, value, at)) {
      return true;
    }
    return Object.entries(value).some(([key, field]) => {
      if (at !== "data") {
        if (
          (sharedReference(key) ||
            key === "prompt" ||
            (at !== "root" &&
              (key === "container" || key === "web_search_options"))) &&
          field !== null
        ) {
          return true;
        }
        if (
          key === "tools" &&
          (!Array.isArray(field) ||
            !field.every((tool: Schema.Json) => clientTool(tool, path)))
        ) {
          return true;
        }
        if (key === "tool_choice" && invalidChoice(field)) {
          return true;
        }
      }
      const next = children[at](path, value, key, field);
      return visit(field, next, depth + 1);
    });
  };
  return visit(body, "root", 0);
};
