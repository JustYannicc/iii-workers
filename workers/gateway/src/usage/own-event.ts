import { randomUUID } from "node:crypto";

import type { TurnFacts } from "../turn-contract.ts";
import type { HistoryEvent } from "./history-db.ts";
import {
  historyAccountId,
  historyName,
  protectHistoryId,
} from "./history-ids.ts";
import type { HistoryKey } from "./history-ids.ts";
import { HOUR_MS } from "./manager-event.ts";

// FormatCPATraceID uses YYYYMMDDhhmmss. The request id can itself contain hyphens.
const trace = /^\d{14}-(?<index>[a-f0-9]{16})-\w+(?:-\w+)*$/u;
const identityOf = ({ websocket, proxyTrace, responseKey }: TurnFacts) => {
  const identity = websocket ? responseKey : proxyTrace;
  const value =
    identity === undefined || identity === "" ? randomUUID() : identity;
  return {
    id: `gateway-${websocket ? "ws" : "http"}:${value}`,
    index: websocket ? "" : (trace.exec(proxyTrace ?? "")?.groups?.index ?? ""),
  };
};

const labs = [
  [/^claude(?:-|$)/u, "claude"],
  [/^(?:gpt|chatgpt|codex|o\d+)(?:-|$)/u, "codex"],
  [/^grok(?:-|$)/u, "xai"],
  [/^gemini(?:-|$)/u, "antigravity"],
  [/^kimi(?:-|$)/u, "kimi"],
  [/^devin(?:-|$)/u, "devin"],
  [/^llama(?:-|$)/u, "meta"],
] as const;

const labOf = (model: string) => {
  const name = model.toLowerCase().split("/").at(-1) ?? "";
  return labs.find(([pattern]) => pattern.test(name))?.[1] ?? "";
};

// Only keep what the history needs while it waits for the file or the identifier key.
export const ownTurn = (facts: TurnFacts, at: number) => {
  const { model, path, websocket, status } = facts;
  if (
    model === undefined ||
    model.trim() === "" ||
    facts.cleanup ||
    facts.upstreamSent === false ||
    path.endsWith("/count_tokens") ||
    path.endsWith(":countTokens") ||
    (!websocket && facts.method === "GET")
  ) {
    return;
  }
  const failed = facts.outcome !== "completed" || (status ?? 0) >= 400;
  return {
    at,
    model,
    ...identityOf(facts),
    opened:
      websocket &&
      !facts.usageUnknown &&
      facts.tokens?.input !== undefined &&
      facts.tokens.output !== undefined
        ? at - facts.durationMs
        : undefined,
    messages: path.endsWith("/messages"),
    failed,
    status: status !== undefined && status >= 400 ? status : null,
    tokens: facts.usageUnknown ? undefined : facts.tokens,
  };
};

export type OwnTurn = NonNullable<ReturnType<typeof ownTurn>>;

// Only Messages reports its cache separately. Reasoning is part of output.
// A spending cap's estimates live in chargedInput and chargedOutput, never here.
const reported = (turn: OwnTurn): HistoryEvent["tokens"] => {
  const {
    input = 0,
    output = 0,
    cacheRead = 0,
    cacheWrite = 0,
    reasoning = 0,
    total,
  } = turn.tokens ?? {};
  const prompt = turn.messages ? input + cacheRead + cacheWrite : input;
  const counts = [
    prompt,
    output,
    cacheRead,
    cacheWrite,
    reasoning,
    total ?? prompt + output,
  ] as const;
  return counts.every(Number.isSafeInteger) ? counts : [0, 0, 0, 0, 0, 0];
};

export const ownEvent = (key: HistoryKey, turn: OwnTurn): HistoryEvent => {
  const tokens = reported(turn);
  return {
    id: protectHistoryId(key, turn.id),
    at: turn.at,
    opened: turn.opened,
    hour: Math.floor(turn.at / HOUR_MS) * HOUR_MS,
    model: historyName(key, turn.model),
    lab: labOf(turn.model),
    account: historyAccountId(key, turn.index),
    failed: turn.failed,
    status: turn.status,
    known: Number(tokens.some((value) => value > 0)),
    tokens,
  };
};
