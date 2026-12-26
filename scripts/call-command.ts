// Parse and print `pnpm call` requests without exposing payload or credential values by default.
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
} from "node:fs";
import type { Stats } from "node:fs";
import path from "node:path";

import * as Schema from "effect/Schema";

import {
  managerToken,
  takesManagerToken,
} from "../packages/iii-effect-adapters/src/manager-token.ts";
import type { AnySpec } from "../packages/iii-effect/src/contract.ts";
import { jsonFormat } from "../packages/iii-effect/src/json-format.ts";
import { ownerOf } from "./stock-workers.ts";
import { namedContracts } from "./worker-contracts.ts";

export const SHOW_PAYLOAD_FLAG = "--show-payload";
export const PAYLOAD_FILE_FLAG = "--payload-file";

const root = path.resolve(import.meta.dirname, "..");
const credentialContractFile = (worker: string) =>
  path.join(root, "workers", worker, "src", "contracts.ts");

export type PayloadFileStat = Pick<
  Stats,
  "dev" | "ino" | "isFile" | "mode" | "uid"
>;

/** Filesystem operations used to validate and read a protected payload file. */
export interface PayloadFileSystem {
  readonly close: (fd: number) => void;
  readonly fstat: (fd: number) => PayloadFileStat;
  readonly getuid: () => number | undefined;
  readonly lstat: (file: string) => PayloadFileStat;
  readonly open: (file: string) => number;
  readonly read: (fd: number) => string;
}

export const nodePayloadFileSystem: PayloadFileSystem = {
  close: (fd) => {
    closeSync(fd);
  },
  fstat: (fd) => fstatSync(fd),
  getuid: () => process.getuid?.(),
  lstat: (file) => lstatSync(file),
  // Open defaults to O_RDONLY (zero); O_NOFOLLOW rejects a final symlink.
  open: (file) => openSync(file, constants.O_NOFOLLOW),
  read: (fd) => readFileSync(fd, "utf-8"),
};

const contractFor = async (
  functionId: string
): Promise<AnySpec | undefined> => {
  const worker = ownerOf(functionId);
  const file = credentialContractFile(worker);
  if (!/^[a-z0-9-]+$/u.test(worker) || !existsSync(file)) {
    return undefined;
  }
  try {
    const contracts = await namedContracts(path.dirname(path.dirname(file)));
    return contracts.find(({ spec }) => spec.id === functionId)?.spec;
  } catch {
    return undefined;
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

interface ProtectionRule {
  readonly input?: true;
  readonly pattern: RegExp;
  readonly result?: true;
}

// Keep known protected routes together. Other statically marked secret inputs use JSON Schema's
// writeOnly annotation; unresolvable result contracts are hidden below.
const PROTECTED_FUNCTIONS: readonly ProtectionRule[] = [
  { input: true, pattern: /^secrets::set$/u, result: true },
  { input: true, pattern: /^[a-z0-9-]+::sign-in::step$/u, result: true },
  { input: true, pattern: /^connect::steps::step$/u, result: true },
  { pattern: /^secrets::/u, result: true },
  { pattern: /^[a-z0-9-]+::sign-in::/u, result: true },
  { pattern: /^connect::steps::/u, result: true },
];

const matchesProtectionRule = (
  functionId: string,
  protection: "input" | "result"
): boolean =>
  PROTECTED_FUNCTIONS.some(
    (rule) => rule[protection] === true && rule.pattern.test(functionId)
  );

// The engine's own reads that AGENTS.md's proof steps rely on: the wide events of a call chain
// and the registered functions. Wide events are written to carry no private content.
const ENGINE_READS_SHOWN = new Set([
  "engine::functions::list",
  "engine::logs::list",
]);

const isJsonObject = Schema.is(Schema.JsonObject);

const hasWriteOnly = (schema: Schema.Json): boolean => {
  if (Array.isArray(schema)) {
    return schema.some(hasWriteOnly);
  }
  return (
    isJsonObject(schema) &&
    (schema.writeOnly === true || Object.values(schema).some(hasWriteOnly))
  );
};

/** Whether a contract's input schema marks any field as write-only secret material. */
export const hasSecretAnswerInput = (spec: AnySpec): boolean =>
  hasWriteOnly(Schema.decodeUnknownSync(Schema.Json)(jsonFormat(spec.input)));

/** Whether an inline payload may contain a secret answer. */
export const protectsInput = async (functionId: string): Promise<boolean> => {
  if (matchesProtectionRule(functionId, "input")) {
    return true;
  }
  const spec = await contractFor(functionId);
  return spec !== undefined && hasSecretAnswerInput(spec);
};

/** Whether a function's result can carry credentials or a service's secret answer. */
export const protectsResult = async (functionId: string): Promise<boolean> => {
  if (matchesProtectionRule(functionId, "result")) {
    return true;
  }
  if (ENGINE_READS_SHOWN.has(functionId)) {
    return false;
  }
  if (hasSecretAnswersService(ownerOf(functionId))) {
    return true;
  }
  const spec = await contractFor(functionId);
  // Stock workers have no workspace contract to inspect. Keep their results safe by default;
  // workspace functions retain full results when their resolvable contract does not mark them.
  return spec === undefined || spec.returnsCredential !== undefined;
};

interface PayloadFileFailure {
  readonly message: string;
  readonly tag: "invalid";
  readonly exitCode: 2;
}

type PayloadFileRead =
  | { readonly contents: string; readonly tag: "ready" }
  | PayloadFileFailure;

const payloadFileFailure = (reason: string): PayloadFileFailure => ({
  exitCode: 2,
  message: `${PAYLOAD_FILE_FLAG} ${reason}.`,
  tag: "invalid",
});

const readPayloadFile = (
  file: string,
  files: PayloadFileSystem
): PayloadFileRead => {
  let entry: PayloadFileStat;
  try {
    entry = files.lstat(file);
  } catch {
    return payloadFileFailure("is not a regular file");
  }
  if (!entry.isFile()) {
    return payloadFileFailure("is not a regular file");
  }

  let fd: number;
  try {
    fd = files.open(file);
  } catch {
    return payloadFileFailure("could not be opened safely");
  }
  try {
    let opened: PayloadFileStat;
    try {
      opened = files.fstat(fd);
    } catch {
      return payloadFileFailure("could not be checked safely");
    }
    if (
      !opened.isFile() ||
      opened.dev !== entry.dev ||
      opened.ino !== entry.ino
    ) {
      return payloadFileFailure("changed while being checked");
    }
    const uid = files.getuid();
    if (uid === undefined || opened.uid !== uid) {
      return payloadFileFailure("is not yours");
    }
    // Modulo keeps the same lower nine permission bits as `mode & 0o777`.
    if (opened.mode % 0o1000 !== 0o600) {
      return payloadFileFailure("mode is not 0600");
    }
    try {
      return { contents: files.read(fd), tag: "ready" };
    } catch {
      return payloadFileFailure("could not be read");
    }
  } finally {
    files.close(fd);
  }
};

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

/**
 * `payload` with the secrets worker's manager token, when the call takes one, that worker announces
 * one and this process can read it. A token already in the payload stays.
 */
export const withManagerToken = async (
  functionId: string,
  payload: Schema.Json,
  askStatus: () => Promise<Schema.Json>
): Promise<Schema.Json> => {
  if (!takesManagerToken(functionId) || !isJsonObject(payload)) {
    return payload;
  }
  try {
    const token = managerToken(await askStatus());
    const fields = new Map<string, Schema.Json>(Object.entries(payload));
    if (token !== undefined && !fields.has("manager_token")) {
      fields.set("manager_token", token);
    }
    return Object.fromEntries<Schema.Json>(fields);
  } catch {
    return payload;
  }
};

export const keySummary = (value: Schema.Json | undefined): string =>
  value === undefined ? "{}" : `{${keyPaths(value).join(", ")}}`;

export interface ParsedCall {
  readonly functionId: string;
  readonly payload: Schema.Json;
  readonly payloadSource: "file" | "inline";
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

interface FunctionAndPayloadArguments {
  readonly functionId: string;
  readonly inlinePayload: string | undefined;
  readonly payloadFile: string | undefined;
}

const invalidUsage = (): InvalidCall => ({
  exitCode: 2,
  message: `usage: pnpm call [${SHOW_PAYLOAD_FLAG}] <function-id> [json-payload | ${PAYLOAD_FILE_FLAG} <path>]`,
  tag: "invalid",
});

const functionAndPayloadArguments = (
  args: readonly string[]
): FunctionAndPayloadArguments | InvalidCall => {
  const payloadFileIndexes: number[] = [];
  for (const [index, argument] of args.entries()) {
    if (argument === PAYLOAD_FILE_FLAG) {
      payloadFileIndexes.push(index);
    }
  }
  const [payloadFileIndex] = payloadFileIndexes;
  if (payloadFileIndexes.length > 1) {
    return invalidUsage();
  }
  if (payloadFileIndex === undefined) {
    const [functionId, inlinePayload] = args.filter(
      (argument) => argument !== SHOW_PAYLOAD_FLAG
    );
    if (functionId === undefined || functionId === "") {
      return invalidUsage();
    }
    return { functionId, inlinePayload, payloadFile: undefined };
  }

  const [payloadFile] = args.slice(payloadFileIndex + 1);
  if (payloadFile === undefined || payloadFile === SHOW_PAYLOAD_FLAG) {
    return {
      exitCode: 2,
      message: `${PAYLOAD_FILE_FLAG} requires a path.`,
      tag: "invalid",
    };
  }
  const positional = args.filter(
    (argument, index) =>
      argument !== SHOW_PAYLOAD_FLAG &&
      index !== payloadFileIndex &&
      index !== payloadFileIndex + 1
  );
  const [functionId, inlinePayload, ...unexpected] = positional;
  if (
    functionId === undefined ||
    functionId === "" ||
    inlinePayload !== undefined ||
    unexpected.length > 0
  ) {
    return invalidUsage();
  }
  return { functionId, inlinePayload: undefined, payloadFile };
};

/** Parse arguments with stdout's real TTY state; parse failures never include the input text. */
export const parseCallArguments = async (
  args: readonly string[],
  stdoutIsTTY: boolean,
  files: PayloadFileSystem = nodePayloadFileSystem
): Promise<ParsedCallResult> => {
  const showPayload = args.includes(SHOW_PAYLOAD_FLAG);
  if (showPayload && !stdoutIsTTY) {
    return {
      exitCode: 2,
      message: `${SHOW_PAYLOAD_FLAG} requires stdout to be a terminal.`,
      tag: "invalid",
    };
  }
  const functionAndPayload = functionAndPayloadArguments(args);
  if ("tag" in functionAndPayload) {
    return functionAndPayload;
  }
  let rawPayload: string;
  let payloadSource: ParsedCall["payloadSource"];
  if (functionAndPayload.payloadFile === undefined) {
    rawPayload = functionAndPayload.inlinePayload ?? "{}";
    payloadSource = "inline";
  } else {
    const contents = readPayloadFile(functionAndPayload.payloadFile, files);
    if (contents.tag === "invalid") {
      return contents;
    }
    rawPayload = contents.contents;
    payloadSource = "file";
  }
  let payload: Schema.Json;
  try {
    payload = Schema.decodeUnknownSync(Schema.Json)(JSON.parse(rawPayload));
  } catch {
    return {
      exitCode: 2,
      message:
        payloadSource === "file"
          ? "The payload file is not valid JSON."
          : "The payload is not valid JSON.",
      tag: "invalid",
    };
  }
  if (
    payloadSource === "inline" &&
    functionAndPayload.inlinePayload !== undefined &&
    !(isJsonObject(payload) && Object.keys(payload).length === 0) &&
    (await protectsInput(functionAndPayload.functionId))
  ) {
    return {
      exitCode: 2,
      message: "This input may contain a secret; pass --payload-file <path>.",
      tag: "invalid",
    };
  }
  return {
    call: {
      functionId: functionAndPayload.functionId,
      payload,
      payloadSource,
      showPayload,
    },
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
  readonly payloadFileSystem?: PayloadFileSystem;
  readonly writeStderr: (line: string) => void;
  readonly writeStdout: (line: string) => void;
}

/** Execute the command with injectable I/O, span and transport seams. */
export const runParsedCall = async (
  { functionId, payload, payloadSource, showPayload }: ParsedCall,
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
    let renderedPayload = keySummary(payload);
    if (showPayload && payloadSource === "inline") {
      renderedPayload = inlineJson(payload);
    }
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
        protectedResult ? `result keys: ${keySummary(result)}` : json(result)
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
  const parsed = await parseCallArguments(
    args,
    runtime.stdoutIsTTY,
    runtime.payloadFileSystem ?? nodePayloadFileSystem
  );
  if (parsed.tag === "invalid") {
    runtime.writeStderr(parsed.message);
    return parsed.exitCode;
  }
  return await runParsedCall(parsed.call, runtime);
};
