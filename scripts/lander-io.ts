// The calls the lander (scripts/lander.ts, scripts/lander-runs.ts) makes to git and GitHub, each
// bounded so no one call holds the queue.
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { appendFileSync } from "node:fs";
import { text as readText } from "node:stream/consumers";

import { Schema } from "effect";

import { GH_TIMEOUT_MS } from "./lander-decision.ts";

// A call to GitHub's API answers in seconds or not at all (GH_TIMEOUT_MS, which finish's budget
// counts); a fetch or a push moves the repository's objects, and gets longer.
export const GIT_TIMEOUT_MS = 5 * 60 * 1000;
const API_BATCH_CONCURRENCY = 4;
const REST_ENDPOINT = /^\/?[a-z\d_.-]+(?:\/[a-z\d_.-]+)+(?:\?.*)?$/iu;

export type LanderStep = "pick" | "finish";

const REST_REQUEST_TERMS = [
  "W",
  "W6",
  "M",
  "M6",
  "S",
  "S6",
  "P",
  "A",
  "A6",
  "N",
  "K",
  "C",
  "U",
  "V",
  "L",
  "L6",
  "D",
  "E",
  "other",
] as const;

export type RestRequestTerm = (typeof REST_REQUEST_TERMS)[number];

/** How a paginated REST request is split between its first and later pages. */
export interface RestRequestAccounting {
  readonly firstPage: RestRequestTerm;
  readonly subsequentPages?: RestRequestTerm;
}

const OTHER_REQUEST: RestRequestAccounting = { firstPage: "other" };

const emptyRestRequestCounts = (): Record<RestRequestTerm, number> => ({
  W: 0,
  W6: 0,
  M: 0,
  M6: 0,
  S: 0,
  S6: 0,
  P: 0,
  A: 0,
  A6: 0,
  N: 0,
  K: 0,
  C: 0,
  U: 0,
  V: 0,
  L: 0,
  L6: 0,
  D: 0,
  E: 0,
  other: 0,
});

/** Counts one request for each command sent through the lander's IO seam. */
export interface IoRequestCounts {
  readonly rest: number;
  readonly restTerms: Readonly<Record<RestRequestTerm, number>>;
  readonly candidateReads: number;
  readonly graphql: number;
  readonly gitFetch: number;
  readonly gitPush: number;
}

const emptyIoRequestCounts = (): IoRequestCounts => ({
  rest: 0,
  restTerms: emptyRestRequestCounts(),
  candidateReads: 0,
  graphql: 0,
  gitFetch: 0,
  gitPush: 0,
});

let ioRequestCounts = emptyIoRequestCounts();

const ghRequestKind = (
  args: readonly string[]
): "rest" | "graphql" | undefined => {
  const api = args.indexOf("api");
  if (api !== -1) {
    return args.slice(api + 1).includes("graphql") ? "graphql" : "rest";
  }
  if (args[0] === "pr" && args[1] === "view") {
    return "graphql";
  }
  return undefined;
};

const countRequest = (
  command: string,
  args: readonly string[],
  restTerm: RestRequestTerm
): void => {
  if (command === "gh") {
    const kind = ghRequestKind(args);
    if (kind !== undefined) {
      ioRequestCounts =
        kind === "rest"
          ? {
              ...ioRequestCounts,
              rest: ioRequestCounts.rest + 1,
              restTerms: {
                ...ioRequestCounts.restTerms,
                [restTerm]: ioRequestCounts.restTerms[restTerm] + 1,
              },
            }
          : {
              ...ioRequestCounts,
              graphql: ioRequestCounts.graphql + 1,
            };
    }
    return;
  }
  if (command === "git") {
    const operation = args.find(
      (argument) => argument === "fetch" || argument === "push"
    );
    if (operation === "fetch") {
      ioRequestCounts = {
        ...ioRequestCounts,
        gitFetch: ioRequestCounts.gitFetch + 1,
      };
    } else if (operation === "push") {
      ioRequestCounts = {
        ...ioRequestCounts,
        gitPush: ioRequestCounts.gitPush + 1,
      };
    }
  }
};

const diagnosticLine = (line: string): void => {
  console.log(line);
  const summary = process.env.GITHUB_STEP_SUMMARY;
  if (summary !== undefined) {
    try {
      appendFileSync(summary, `${line}\n`);
    } catch {
      // Diagnostics must not change whether a lander operation succeeds.
    }
  }
};

export const reportDiagnosticLine = (line: string): void => {
  diagnosticLine(line);
};

export const measurePhase = <Value>(
  step: LanderStep,
  phase: string,
  work: () => Value
): Value => {
  if (!/^[a-z][a-z0-9-]*$/u.test(phase)) {
    throw new Error("phase names must be lowercase words separated by hyphens");
  }
  const started = process.hrtime.bigint();
  try {
    return work();
  } finally {
    const duration = Number((process.hrtime.bigint() - started) / 1_000_000n);
    diagnosticLine(`lander phase=${step}.${phase} duration_ms=${duration}`);
  }
};

export const measurePhaseAsync = async <Value>(
  step: LanderStep,
  phase: string,
  work: () => Promise<Value>
): Promise<Value> => {
  if (!/^[a-z][a-z0-9-]*$/u.test(phase)) {
    throw new Error("phase names must be lowercase words separated by hyphens");
  }
  const started = process.hrtime.bigint();
  try {
    return await work();
  } finally {
    const duration = Number((process.hrtime.bigint() - started) / 1_000_000n);
    diagnosticLine(`lander phase=${step}.${phase} duration_ms=${duration}`);
  }
};

export const reportRequestCounts = (step: LanderStep): void => {
  const { gitFetch, gitPush, graphql, rest } = ioRequestCounts;
  const terms =
    step === "pick"
      ? ` ${REST_REQUEST_TERMS.flatMap((term) =>
          term === "N"
            ? [
                `N=${ioRequestCounts.candidateReads}`,
                `2N=${ioRequestCounts.restTerms.N}`,
              ]
            : [`${term}=${ioRequestCounts.restTerms[term]}`]
        ).join(" ")}`
      : "";
  diagnosticLine(
    `lander requests step=${step} rest_calls=${rest} graphql_calls=${graphql} git_fetch=${gitFetch} git_push=${gitPush}${terms}`
  );
};

/** One confirmed candidate whose current PR state and check/status pages are being re-read. */
export const recordCandidateRead = (): void => {
  ioRequestCounts = {
    ...ioRequestCounts,
    candidateReads: ioRequestCounts.candidateReads + 1,
  };
};

/** Read-only snapshot for tests. */
export const requestCounts = (): IoRequestCounts => ({
  ...ioRequestCounts,
  restTerms: { ...ioRequestCounts.restTerms },
});

/** Clear counters only between isolated tests. */
export const resetRequestCountsForTests = (): void => {
  ioRequestCounts = emptyIoRequestCounts();
};

export class RateLimitPauseError extends Error {
  resetAt: number | undefined;
  readonly details: string;
  readonly context: string[] = [];
  readonly completedWrites: string[] = [];

  constructor(message: string, resetAt?: number) {
    super("GitHub API rate limit reached");
    this.name = "RateLimitPauseError";
    this.details = message;
    this.resetAt = resetAt;
  }

  addContext(message: string): void {
    if (!this.context.includes(message)) {
      this.context.push(message);
    }
  }

  addCompletedWrite(message: string): void {
    if (!this.completedWrites.includes(message)) {
      this.completedWrites.push(message);
    }
  }
}

let rateLimitPause: RateLimitPauseError | undefined;

const CommandErrorSchema = Schema.Struct({
  message: Schema.optional(Schema.String),
  stdout: Schema.optional(Schema.String),
  stderr: Schema.optional(Schema.String),
});
type CommandError = typeof CommandErrorSchema.Type;
const decodeCommandError = Schema.decodeUnknownSync(CommandErrorSchema);

const errorText = (error: CommandError): string =>
  [error.message ?? "", error.stdout ?? "", error.stderr ?? ""].join("\n");

const resetFrom = (text: string): number | undefined => {
  const reset = /(?:^|\n)\s*x-ratelimit-reset:\s*(?<seconds>\d+)/iu.exec(text)
    ?.groups?.seconds;
  if (reset !== undefined) {
    return Number(reset);
  }
  const retry = /(?:^|\n)\s*retry-after:\s*(?<value>[^\r\n]+)/iu
    .exec(text)
    ?.groups?.value?.trim();
  if (retry === undefined) {
    return undefined;
  }
  const seconds = Number(retry);
  if (Number.isFinite(seconds)) {
    return Math.floor(Date.now() / 1000) + seconds;
  }
  const date = Date.parse(retry);
  return Number.isFinite(date) ? Math.floor(date / 1000) : undefined;
};

export const isRateLimitError = (text: string): boolean => {
  if (/\bRATE_LIMITED\b/iu.test(text)) {
    return true;
  }
  if (/\b(?:API|secondary) rate[ -]limit(?: exceeded)?\b/iu.test(text)) {
    return true;
  }
  if (/(?:HTTP(?:\/[\d.]+)?\s*|status(?:Code)?\s*[:=]?\s*)429\b/iu.test(text)) {
    return true;
  }
  return (
    /rate[ -]limit/iu.test(text) &&
    /(?:HTTP(?:\/[\d.]+)?\s*|status(?:Code)?\s*[:=]?\s*)403\b/iu.test(text)
  );
};

const rememberRateLimit = (message: string): RateLimitPauseError => {
  const resetAt = resetFrom(message);
  if (rateLimitPause === undefined) {
    rateLimitPause = new RateLimitPauseError(message, resetAt);
  } else if (rateLimitPause.resetAt === undefined && resetAt !== undefined) {
    rateLimitPause.resetAt = resetAt;
  }
  return rateLimitPause;
};

export const currentRateLimitPause = (): RateLimitPauseError | undefined =>
  rateLimitPause;

export const throwIfRateLimited = (): void => {
  if (rateLimitPause !== undefined) {
    throw rateLimitPause;
  }
};

const execute = (
  command: string,
  args: readonly string[],
  cwd?: string,
  restTerm: RestRequestTerm = "other"
): string => {
  countRequest(command, args, restTerm);
  try {
    return execFileSync(command, args, {
      cwd,
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: command === "git" ? GIT_TIMEOUT_MS : GH_TIMEOUT_MS,
    }).trim();
  } catch (error) {
    if (command === "gh" || (command === "git" && args.includes("push"))) {
      const message = errorText(decodeCommandError(error));
      if (isRateLimitError(message)) {
        throw rememberRateLimit(message);
      }
    }
    throw error;
  }
};

const executeAsync = async (
  command: string,
  args: readonly string[],
  cwd?: string,
  restTerm: RestRequestTerm = "other"
): Promise<string> => {
  countRequest(command, args, restTerm);
  const timeoutMs = command === "git" ? GIT_TIMEOUT_MS : GH_TIMEOUT_MS;
  const child = spawn(command, [...args], {
    cwd,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const stdoutStream = child.stdout;
  const stderrStream = child.stderr;
  if (stdoutStream === null || stderrStream === null) {
    throw new Error("Child process output was not piped");
  }
  let timedOut = false;
  let forceKill: ReturnType<typeof setTimeout> | undefined;
  const timeout = setTimeout(() => {
    timedOut = true;
    child.kill("SIGTERM");
    forceKill = setTimeout(() => {
      child.kill("SIGKILL");
    }, 1000);
  }, timeoutMs);
  try {
    const stdoutPromise = readText(stdoutStream);
    const stderrPromise = readText(stderrStream);
    await once(child, "close");
    const [stdout, stderr] = await Promise.all([stdoutPromise, stderrPromise]);
    const code = child.exitCode;
    const signal = child.signalCode;
    if (timedOut) {
      throw Object.assign(new Error(`Command timed out after ${timeoutMs}ms`), {
        stdout,
        stderr,
      });
    }
    if (code !== 0) {
      throw Object.assign(
        new Error(
          `Command failed: ${command} exited with ${code ?? signal ?? "unknown"}`
        ),
        { stdout, stderr }
      );
    }
    return stdout.trim();
  } catch (error) {
    if (command === "gh" || (command === "git" && args.includes("push"))) {
      const message = errorText(decodeCommandError(error));
      if (isRateLimitError(message)) {
        throw rememberRateLimit(message);
      }
    }
    throw error;
  } finally {
    clearTimeout(timeout);
    if (forceKill !== undefined) {
      clearTimeout(forceKill);
    }
  }
};

export const run = (
  command: string,
  args: readonly string[],
  cwd?: string,
  restTerm: RestRequestTerm = "other"
): string => {
  if (command === "gh" && rateLimitPause !== undefined) {
    throw rateLimitPause;
  }
  return execute(command, args, cwd, restTerm);
};

/** Used only to confirm a merge that may have completed before a rate limit response. */
export const runAfterRateLimit = (
  command: string,
  args: readonly string[],
  cwd?: string,
  restTerm: RestRequestTerm = "other"
): string => execute(command, args, cwd, restTerm);

const runAsync = async (
  command: string,
  args: readonly string[],
  cwd?: string,
  restTerm: RestRequestTerm = "other"
): Promise<string> => {
  if (command === "gh" && rateLimitPause !== undefined) {
    throw rateLimitPause;
  }
  return await executeAsync(command, args, cwd, restTerm);
};

interface IncludedResponse {
  readonly body: string;
  readonly hasNextPage: boolean;
  readonly remainingZero: boolean;
  readonly resetAt: number | undefined;
}

const includedResponse = (response: string): IncludedResponse => {
  const body: string[] = [];
  let headers = false;
  let hasNextPage = false;
  let remainingZero = false;
  let resetAt: number | undefined;
  for (const line of response.split(/\r?\n/u)) {
    if (/^HTTP\/\S+/u.test(line)) {
      headers = true;
      continue;
    }
    if (headers) {
      if (line === "") {
        headers = false;
      } else if (/^x-ratelimit-remaining:\s*0\s*$/iu.test(line)) {
        remainingZero = true;
      } else if (/^x-ratelimit-reset:\s*\d+\s*$/iu.test(line)) {
        resetAt = Number(line.split(":")[1]?.trim());
      } else if (/^retry-after:/iu.test(line)) {
        resetAt = resetFrom(line);
      } else if (/^link:/iu.test(line) && /\brel="?next"?/iu.test(line)) {
        hasNextPage = true;
      }
      continue;
    }
    body.push(line);
  }
  return {
    body: body.join("\n").trim(),
    hasNextPage,
    remainingZero,
    resetAt,
  };
};

const apiIncludedResponse = (
  args: readonly string[],
  response: string
): IncludedResponse => {
  const included = includedResponse(response);
  if (included.remainingZero) {
    const pause = rememberRateLimit(
      `x-ratelimit-remaining: 0\nx-ratelimit-reset: ${included.resetAt ?? ""}`
    );
    const write = successfulApiWrite(args);
    if (write !== undefined) {
      pause.addCompletedWrite(write);
    }
    throw pause;
  }
  return included;
};

const apiResponse = (args: readonly string[], response: string): string =>
  apiIncludedResponse(args, response).body;

const apiResponseAfterRateLimit = (
  args: readonly string[],
  response: string
): string => {
  const included = includedResponse(response);
  if (included.remainingZero) {
    const pause = rememberRateLimit(
      `x-ratelimit-remaining: 0\nx-ratelimit-reset: ${included.resetAt ?? ""}`
    );
    const write = successfulApiWrite(args);
    if (write !== undefined) {
      pause.addCompletedWrite(write);
    }
  }
  return included.body;
};

const successfulApiWrite = (args: readonly string[]): string | undefined => {
  const methodIndex = args.findIndex(
    (argument) => argument === "-X" || argument === "--method"
  );
  let method = "GET";
  if (methodIndex !== -1) {
    method = (args[methodIndex + 1] ?? "GET").toUpperCase();
  } else if (
    args.some((argument) =>
      ["-f", "-F", "--field", "--raw-field"].includes(argument)
    )
  ) {
    method = "POST";
  }
  if (!["POST", "PUT", "PATCH", "DELETE"].includes(method)) {
    return undefined;
  }
  const endpoint = args.find((argument) => argument.startsWith("repos/"));
  if (endpoint === undefined) {
    return undefined;
  }
  const path = endpoint.split("?", 1)[0] ?? endpoint;
  const comment =
    /^repos\/[^/]+\/[^/]+\/issues\/(?<number>\d+)\/comments$/u.exec(path)
      ?.groups?.number;
  if (method === "POST" && comment !== undefined) {
    return `posted a comment on #${comment}`;
  }
  const merge = /^repos\/[^/]+\/[^/]+\/pulls\/(?<number>\d+)\/merge$/u.exec(
    path
  )?.groups?.number;
  if (method === "PUT" && merge !== undefined) {
    return `merged pull request #${merge}`;
  }
  return `completed a GitHub ${method} request to ${path}`;
};

/** The first line of what an error said (`String(error)`, so `Error: …` for one). */
export const firstLine = (said: string): string => said.split("\n")[0] ?? "";

// Every git call runs with hooks and filters off: a hook in the pull request's tree (core.hooksPath
// is a path inside the working tree) would otherwise run its code with this job's token, and a
// git-lfs filter would act on the pull request's .gitattributes.
export const NO_HOOKS = [
  "-c",
  "core.hooksPath=/dev/null",
  "-c",
  "filter.lfs.process=",
  "-c",
  "filter.lfs.smudge=",
  "-c",
  "filter.lfs.required=false",
] as const;

export const git = (args: readonly string[], cwd?: string): string =>
  run("git", [...NO_HOOKS, ...args], cwd);

export const attempt = (command: string, args: readonly string[]): boolean => {
  try {
    run(command, args);
    return true;
  } catch {
    throwIfRateLimited();
    return false;
  }
};

export const repo = (): string => {
  const name = process.env.GITHUB_REPOSITORY;
  if (name === undefined || !/^[\w.-]+\/[\w.-]+$/u.test(name)) {
    throw new Error("GITHUB_REPOSITORY is not set to owner/name");
  }
  return name;
};

export const paginatedArgs = (
  args: readonly string[],
  page: number
): readonly string[] => {
  const request = args.filter((argument) => argument !== "--paginate");
  const endpointIndex = request.findIndex(
    (argument) =>
      argument !== "graphql" &&
      !argument.startsWith("-") &&
      REST_ENDPOINT.test(argument)
  );
  const endpoint = request[endpointIndex];
  if (endpointIndex === -1 || endpoint === undefined) {
    throw new Error("paginated REST request has no REST endpoint");
  }
  let endpointWithPage: string;
  if (/[?&]page=\d+/u.test(endpoint)) {
    endpointWithPage = endpoint.replace(
      /(?<separator>[?&])page=\d+/u,
      `$<separator>page=${page}`
    );
  } else {
    const separator = endpoint.includes("?") ? "&" : "?";
    endpointWithPage = `${endpoint}${separator}page=${page}`;
  }
  const paginated = [...request];
  paginated[endpointIndex] = endpointWithPage;
  return paginated;
};

const restTermForPage = (
  accounting: RestRequestAccounting,
  page: number
): RestRequestTerm =>
  page === 1
    ? accounting.firstPage
    : (accounting.subsequentPages ?? accounting.firstPage);

const apiPage = (
  args: readonly string[],
  page: number,
  accounting: RestRequestAccounting
): IncludedResponse =>
  apiIncludedResponse(
    args,
    run(
      "gh",
      ["api", "--include", ...paginatedArgs(args, page)],
      undefined,
      restTermForPage(accounting, page)
    )
  );

const apiPageAsync = async (
  args: readonly string[],
  page: number,
  accounting: RestRequestAccounting
): Promise<IncludedResponse> =>
  apiIncludedResponse(
    args,
    await runAsync(
      "gh",
      ["api", "--include", ...paginatedArgs(args, page)],
      undefined,
      restTermForPage(accounting, page)
    )
  );

const apiPaginated = (
  args: readonly string[],
  accounting: RestRequestAccounting
): string => {
  const pages: string[] = [];
  let page = 1;
  while (true) {
    const response = apiPage(args, page, accounting);
    if (response.body !== "") {
      pages.push(response.body);
    }
    if (!response.hasNextPage) {
      return pages.join("\n");
    }
    page += 1;
  }
};

const apiPaginatedAsync = async (
  args: readonly string[],
  accounting: RestRequestAccounting
): Promise<string> => {
  const read = async (page: number, output: string): Promise<string> => {
    const response = await apiPageAsync(args, page, accounting);
    let combined = output;
    if (response.body !== "") {
      combined = output === "" ? response.body : `${output}\n${response.body}`;
    }
    return response.hasNextPage ? await read(page + 1, combined) : combined;
  };
  return await read(1, "");
};

export const api = (
  args: readonly string[],
  accounting: RestRequestAccounting = OTHER_REQUEST
): string =>
  args.includes("--paginate")
    ? apiPaginated(args, accounting)
    : apiResponse(
        args,
        run(
          "gh",
          ["api", "--include", ...args],
          undefined,
          accounting.firstPage
        )
      );

export const apiAsync = async (
  args: readonly string[],
  accounting: RestRequestAccounting = OTHER_REQUEST
): Promise<string> =>
  args.includes("--paginate")
    ? await apiPaginatedAsync(args, accounting)
    : apiResponse(
        args,
        await runAsync(
          "gh",
          ["api", "--include", ...args],
          undefined,
          accounting.firstPage
        )
      );

/** Bounded parallel reads for the earlier-run history; no write uses this path. */
export const apiBatch = async (
  requests: readonly (readonly string[])[],
  request: (
    args: readonly string[],
    accounting?: RestRequestAccounting
  ) => Promise<string> = apiAsync,
  concurrency = API_BATCH_CONCURRENCY,
  accounting: RestRequestAccounting = OTHER_REQUEST
): Promise<string[]> => {
  if (!Number.isSafeInteger(concurrency) || concurrency < 1) {
    throw new Error("API batch concurrency must be a positive integer");
  }
  const results = Array.from({ length: requests.length }, () => "");
  let failed = false;
  let failure: unknown;
  const worker = async (index: number): Promise<void> => {
    if (failed || index >= requests.length) {
      return;
    }
    const pause = currentRateLimitPause();
    if (pause !== undefined) {
      failed = true;
      failure = pause;
      return;
    }
    const args = requests[index];
    if (args === undefined) {
      return;
    }
    try {
      results[index] = await request(args, accounting);
    } catch (error) {
      if (!failed) {
        failed = true;
        failure = error;
      }
      return;
    }
    await worker(index + concurrency);
  };
  await Promise.all(
    Array.from(
      { length: Math.min(concurrency, requests.length) },
      async (_, index) => {
        await worker(index);
      }
    )
  );
  if (failed) {
    throw failure;
  }
  return results;
};

/** Makes one recovery request after a rate limit, such as CI for an uncertain merge. */
export const apiAfterRateLimit = (
  args: readonly string[],
  accounting: RestRequestAccounting = OTHER_REQUEST
): string =>
  apiResponseAfterRateLimit(
    args,
    runAfterRateLimit(
      "gh",
      ["api", "--include", ...args],
      undefined,
      accounting.firstPage
    )
  );

/** The primary budget's reset, read after a rate-limited call when its response had no header. */
export const rateLimitResetAt = (
  pause: RateLimitPauseError = rateLimitPause ??
    new RateLimitPauseError("GitHub API rate limit reached")
): number | undefined => {
  if (pause.resetAt !== undefined) {
    return pause.resetAt;
  }
  try {
    const response = includedResponse(
      runAfterRateLimit(
        "gh",
        [
          "api",
          "--include",
          "rate_limit",
          "--jq",
          "[.resources.core, .resources.graphql] | map(select(.remaining == 0)) | first | .reset",
        ],
        undefined,
        "E"
      )
    );
    const reset = Number(response.body);
    return Number.isFinite(reset) && reset > 0 ? reset : response.resetAt;
  } catch {
    return rateLimitPause?.resetAt;
  }
};

/** A best-effort API write that still stops on exhausted rate-limit responses. */
export const attemptApi = (
  args: readonly string[],
  accounting: RestRequestAccounting = OTHER_REQUEST
): boolean => {
  try {
    api(args, accounting);
    return true;
  } catch {
    throwIfRateLimited();
    return false;
  }
};

/** Clear the remembered response only between isolated invocations in tests. */
export const resetRateLimitPauseForTests = (): void => {
  rateLimitPause = undefined;
};

/** What a paginated `gh api … --jq` printed, a line per value. */
export const lines = (said: string): string[] =>
  said.split("\n").filter((line) => line !== "");

export const output = (values: Readonly<Record<string, string>>): void => {
  const file = process.env.GITHUB_OUTPUT;
  const text = Object.entries(values)
    .map(([key, value]) => `${key}=${value}\n`)
    .join("");
  if (file === undefined) {
    process.stdout.write(text);
    return;
  }
  appendFileSync(file, text);
};

export const SHA = /^[0-9a-f]{40}$/u;

export const given = (name: string, pattern: RegExp): string => {
  const value = process.env[name] ?? "";
  if (!pattern.test(value)) {
    throw new Error(`${name} is not set as expected`);
  }
  return value;
};

/** A workflow command's message, with what would end it or start a new one escaped. */
export const commandText = (text: string): string =>
  text.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
