// Parse and print `pnpm call` requests without exposing payload or credential values by default.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import * as Schema from "effect/Schema";

import { namedContracts } from "./worker-contracts.ts";

export const SHOW_PAYLOAD_FLAG = "--show-payload";

const root = path.resolve(import.meta.dirname, "..");
const credentialContractFile = (worker: string) =>
  path.join(root, "workers", worker, "src", "contracts.ts");

const hasCredentialContract = async (functionId: string): Promise<boolean> => {
  const [worker] = functionId.split("::");
  const file = credentialContractFile(worker ?? "");
  if (!/^[a-z0-9-]+$/u.test(worker ?? "") || !existsSync(file)) {
    return false;
  }
  try {
    const contracts = await namedContracts(path.dirname(path.dirname(file)));
    return contracts.some(
      ({ spec }) =>
        spec.id === functionId && spec.returnsCredential !== undefined
    );
  } catch {
    // If a workspace contract exists but cannot be resolved, hide the result until it can.
    return true;
  }
};

const hasSecretAnswersService = (worker: string): boolean => {
  if (!/^[a-z0-9-]+$/u.test(worker) || worker === "connect") {
    return false;
  }
  const serviceFile = path.join(root, "workers", worker, "src", "service.ts");
  if (!existsSync(serviceFile)) {
    return false;
  }
  try {
    return /\bsecret_answers\s*:/u.test(readFileSync(serviceFile, "utf-8"));
  } catch {
    // A service descriptor we cannot read may carry a secret answer; fail closed.
    return true;
  }
};

/** Whether a function's result can carry credentials or a service's secret answer. */
export const protectsResult = async (functionId: string): Promise<boolean> => {
  if (
    functionId.startsWith("secrets::") ||
    functionId.includes("::sign-in::") ||
    functionId.startsWith("connect::steps::")
  ) {
    return true;
  }
  const [worker] = functionId.split("::");
  if (hasSecretAnswersService(worker ?? "")) {
    return true;
  }
  return await hasCredentialContract(functionId);
};

const isJsonObject = Schema.is(Schema.JsonObject);

/** Leaf key paths in a JSON value, without copying any of its values. */
export const keyPaths = (value: Schema.Json): string[] => {
  const paths = new Set<string>();
  const add = (keyPath: string) => {
    if (keyPath !== "") {
      paths.add(keyPath);
    }
  };
  const visit = (current: Schema.Json, parent: string): void => {
    if (Schema.is(Schema.Array(Schema.Json))(current)) {
      if (current.length === 0) {
        add(parent);
        return;
      }
      for (const item of current) {
        visit(item, parent === "" ? "[]" : `${parent}[]`);
      }
      return;
    }
    if (isJsonObject(current)) {
      const entries = Object.entries(current);
      if (entries.length === 0) {
        add(parent);
        return;
      }
      for (const [key, item] of entries) {
        visit(item, parent === "" ? key : `${parent}.${key}`);
      }
      return;
    }
    add(parent);
  };
  visit(value, "");
  return [...paths];
};

export const keySummary = (value: Schema.Json | undefined): string =>
  value === undefined ? "{}" : `{${keyPaths(value).join(", ")}}`;

export interface ParsedCall {
  readonly functionId: string;
  readonly payload: Schema.Json;
  readonly showPayload: boolean;
}

export interface InvalidCall {
  readonly exitCode: 2;
  readonly message: string;
  readonly tag: "invalid";
}

export type ParsedCallResult =
  | { readonly call: ParsedCall; readonly tag: "ready" }
  | InvalidCall;

/** Parse arguments with stdout's real TTY state; parse failures never include the input text. */
export const parseCallArguments = (
  args: readonly string[],
  stdoutIsTTY: boolean
): ParsedCallResult => {
  const showPayload = args.includes(SHOW_PAYLOAD_FLAG);
  if (showPayload && !stdoutIsTTY) {
    return {
      exitCode: 2,
      message: `${SHOW_PAYLOAD_FLAG} requires stdout to be a terminal.`,
      tag: "invalid",
    };
  }
  const [functionId, rawPayload = "{}"] = args.filter(
    (arg) => arg !== SHOW_PAYLOAD_FLAG
  );
  if (functionId === undefined || functionId === "") {
    return {
      exitCode: 2,
      message: `usage: pnpm call [${SHOW_PAYLOAD_FLAG}] <function-id> [json-payload]`,
      tag: "invalid",
    };
  }
  let payload: Schema.Json;
  try {
    payload = Schema.decodeUnknownSync(Schema.Json)(JSON.parse(rawPayload));
  } catch {
    return {
      exitCode: 2,
      message: "The payload is not valid JSON.",
      tag: "invalid",
    };
  }
  return {
    call: { functionId, payload, showPayload },
    tag: "ready",
  };
};

const field = (
  value: Schema.Json | undefined,
  key: string
): Schema.Json | undefined =>
  value !== undefined && isJsonObject(value) ? value[key] : undefined;

const fieldText = (value: Schema.Json | undefined): string => {
  if (value === undefined) {
    return "undefined";
  }
  return Schema.is(Schema.String)(value)
    ? value
    : (JSON.stringify(value) ?? "undefined");
};

/** A failure as a person reads it: an iii-effect envelope decoded, anything else as iii sent it. */
const readable = (error: Error): string => {
  const code = "code" in error ? String(error.code) : "error";
  const sent = error.message;
  const message = sent.startsWith(`${code}: `)
    ? sent.slice(code.length + 2)
    : sent;
  if (!message.startsWith('{"iii-effect":')) {
    return `${code}: ${message}`;
  }
  try {
    const body = Schema.decodeUnknownSync(Schema.Json)(JSON.parse(message));
    const origin = fieldText(field(body, "origin"));
    const own = field(body, "error");
    if (own !== undefined) {
      return `${origin}: ${fieldText(field(own, "code"))}: ${fieldText(field(own, "message"))}`;
    }
    const failure = field(body, "failure");
    const failureFields =
      failure !== undefined && isJsonObject(failure) ? failure : {};
    const fields = Object.fromEntries(
      Object.entries(failureFields).filter(([key]) => key !== "_tag")
    );
    const redacted = field(body, "redacted") === true;
    const failureCode = field(body, "code");
    const codeText = Schema.is(Schema.String)(failureCode)
      ? failureCode
      : "unknown";
    return `${origin} failed${redacted ? ` (${codeText})` : ""} with ${fieldText(field(failure, "_tag"))} ${JSON.stringify(fields)}`;
  } catch {
    return `${code}: ${message}`;
  }
};

const json = (value: Schema.Json | undefined): string => {
  if (value === undefined) {
    return "undefined";
  }
  try {
    return JSON.stringify(value, null, 2) ?? "undefined";
  } catch {
    return "The result could not be serialized.";
  }
};

const inlineJson = (value: Schema.Json): string => {
  try {
    return JSON.stringify(value) ?? "undefined";
  } catch {
    return "The payload could not be serialized.";
  }
};

export interface CallRuntime {
  readonly call: (
    functionId: string,
    payload: Schema.Json
  ) => Promise<Schema.Json | undefined>;
  readonly runWithSpan: (
    name: string,
    run: (traceId: string) => Promise<number>
  ) => Promise<number>;
  readonly stdoutIsTTY: boolean;
  readonly writeStderr: (line: string) => void;
  readonly writeStdout: (line: string) => void;
}

/** Execute the command with injectable I/O, span and transport seams. */
export const runParsedCall = async (
  { functionId, payload, showPayload }: ParsedCall,
  runtime: CallRuntime
): Promise<number> => {
  if (showPayload && !runtime.stdoutIsTTY) {
    runtime.writeStderr(
      `${SHOW_PAYLOAD_FLAG} requires stdout to be a terminal.`
    );
    return 2;
  }
  const protectedResult = await protectsResult(functionId);
  return await runtime.runWithSpan(`call ${functionId}`, async (traceId) => {
    const renderedPayload = showPayload
      ? inlineJson(payload)
      : keySummary(payload);
    const commandLine = `$ iii call ${functionId} ${renderedPayload}`;
    if (showPayload) {
      runtime.writeStdout(commandLine);
    } else {
      runtime.writeStderr(commandLine);
    }
    runtime.writeStderr(
      `trace ${traceId}\n  wide events: pnpm call engine::logs::list '{"trace_id":"${traceId}"}'`
    );
    try {
      const result = await runtime.call(functionId, payload);
      runtime.writeStdout(
        protectedResult && !showPayload
          ? `result keys: ${keySummary(result)}`
          : json(result)
      );
      return 0;
    } catch (error) {
      runtime.writeStderr(
        protectedResult
          ? "call failed; error values hidden"
          : readable(error instanceof Error ? error : new Error(String(error)))
      );
      return 1;
    }
  });
};

/** Full command entry used by tests; production validates before opening an engine connection. */
export const runCall = async (
  args: readonly string[],
  runtime: CallRuntime
): Promise<number> => {
  const parsed = parseCallArguments(args, runtime.stdoutIsTTY);
  if (parsed.tag === "invalid") {
    runtime.writeStderr(parsed.message);
    return parsed.exitCode;
  }
  return await runParsedCall(parsed.call, runtime);
};
