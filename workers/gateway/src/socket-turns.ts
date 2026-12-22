import { createHash } from "node:crypto";
import type { IncomingMessage } from "node:http";

import * as Schema from "effect/Schema";

import { present } from "./fields.ts";
import { callerOf, pathOf } from "./relay-headers.ts";
import { clientEvents } from "./socket-client-events.ts";
import { object, responseEnding, responseUsage } from "./socket-usage.ts";
import type { SocketErrorFacts, TurnFacts } from "./turn-contract.ts";

type Message = typeof Schema.JsonObject.Type;
type Ending = NonNullable<ReturnType<typeof responseEnding>>;

const decodeObject = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.JsonObject)
);

const read = (bytes: Buffer) => {
  try {
    return decodeObject(bytes.toString("utf-8"));
  } catch {
    // A decoder error can contain the message itself.
    return null;
  }
};

const identifier = (value: Schema.Json | undefined) =>
  Schema.is(Schema.NonEmptyString)(value) && value.trim() ? value : undefined;

const responseId = (event: Message, response: Message | undefined) =>
  identifier(response?.id) ??
  identifier(event.response_id) ??
  identifier(object(event.error)?.response_id);

const fingerprint = (id: string) =>
  createHash("sha256").update(id).digest("hex").slice(0, 32);

interface ResponseRecord {
  readonly release?: (() => void) | undefined;
  readonly started: number;
  preparation: boolean;
  requestAttribution: NonNullable<TurnFacts["requestAttribution"]>;
  tokens?: TurnFacts["tokens"];
}

const outcomeOf = (ending: Ending) => {
  if (ending.interrupted) {
    return "client-gone";
  }
  return ending.failed ? "upstream-failed" : "completed";
};

export type RecordTurn = (facts: TurnFacts) => void;

// Shared by the personal listeners across reconnects. Only fingerprints
// survive a socket. Keep the active socket's own duplicate check as well.
const RECENT_RESPONSES = 65_536;
export const responseHistory = () => {
  const recent = new Set<string>();
  const claim = (instance: string, key: string) => {
    const id = `${instance}:${key}`;
    if (recent.has(id)) {
      return false;
    }
    recent.add(id);
    if (recent.size > RECENT_RESPONSES) {
      const oldest = recent.values().next().value;
      if (oldest !== undefined) {
        recent.delete(oldest);
      }
    }
    return true;
  };
  return {
    claim,
    seen: (instance: string, key: string) => recent.has(`${instance}:${key}`),
  };
};
export type ResponseHistory = ReturnType<typeof responseHistory>;

export const socketTurns = (
  req: IncomingMessage,
  instance: string,
  record: RecordTurn,
  prepare: RecordTurn,
  socketError: (facts: SocketErrorFacts) => void,
  history: ResponseHistory
) => {
  const started = performance.now();
  const socket = {
    ...callerOf(req),
    instance,
    method: "GET",
    path: pathOf(req.url),
    streamed: true,
    transport: "websocket",
    websocket: true,
  } as const;
  const handshake = (outcome: TurnFacts["outcome"], status?: number) => {
    record({
      ...socket,
      ...present({
        status,
        usageUnknown: outcome === "interrupted" ? (true as const) : undefined,
      }),
      outcome,
      durationMs: Math.round(performance.now() - started),
    });
  };

  // Only the proxy opens a response. Keep finished keys until socket close
  // so a repeated terminal or a late event cannot open it again.
  const open = new Map<string, ResponseRecord>();
  const finished = new Set<string>();
  const clients = clientEvents();

  const finish = (
    responseKey: string,
    current: ResponseRecord,
    outcome: TurnFacts["outcome"],
    ending?: Ending
  ) => {
    open.delete(responseKey);
    current.release?.();
    finished.add(responseKey);
    if (!history.claim(instance, responseKey)) {
      return;
    }
    const tokens =
      ending?.tokens || current.tokens
        ? { ...current.tokens, ...ending?.tokens }
        : undefined;
    const facts: TurnFacts = {
      ...socket,
      ...present({
        usageUnknown: tokens ? undefined : (true as const),
        closedBy: ending ? undefined : ("socket" as const),
        model: ending?.model,
        tokens,
      }),
      responseKey,
      requestAttribution:
        current.requestAttribution === "ambiguous" && (tokens?.output ?? 0) > 0
          ? "unknown"
          : current.requestAttribution,
      durationMs: Math.round(performance.now() - current.started),
      outcome,
      status: 101,
    };
    if (current.preparation) {
      prepare(facts);
    } else {
      record(facts);
    }
  };

  const sent = (bytes: Buffer) => {
    const message = read(bytes);
    if (!message || identifier(message.type) === undefined) {
      return false;
    }
    clients.sent(message);
    return true;
  };

  const attribution = (link: ReturnType<typeof clients.link>) => {
    if (link?.kind === "ambiguous") {
      return "ambiguous";
    }
    if (link?.explicit === true) {
      return "client-event";
    }
    return link?.kind === "prepare" ? "preparation" : "unknown";
  };
  const begin = (
    responseKey: string,
    prewarm: boolean,
    event: Message,
    response: Message | undefined
  ) => {
    const link = clients.link(event, response, prewarm);
    const opened: ResponseRecord = {
      release: link?.release,
      started: performance.now(),
      preparation: prewarm || link?.kind === "prepare",
      requestAttribution: prewarm ? "prewarm" : attribution(link),
    };
    open.set(responseKey, opened);
    return opened;
  };

  // A refusal identifies a client event, never the end of its response.
  const refused = (event: Message) => {
    const error = object(event.error) ?? object(object(event.response)?.error);
    const matched = clients.refused(event, error);
    const status = Schema.is(Schema.Int)(event.status)
      ? event.status
      : undefined;
    socketError({
      instance,
      attribution: matched ? "client-event" : "unattributed",
      ...present({ status }),
    });
  };

  const received = (bytes: Buffer) => {
    const event = read(bytes);
    if (!event) {
      return;
    }
    const response = object(event.response);
    const ending = responseEnding(event);
    const id = responseId(event, response);
    if (id === undefined) {
      if (ending?.failed === true) {
        refused(event);
      }
      return;
    }
    const key = fingerprint(id);
    if (finished.has(key) || history.seen(instance, key)) {
      return;
    }
    const current = open.get(key);
    const prewarm =
      id.startsWith("resp_prewarm_") || response?.generate === false;
    // A proxy may echo an unrelated HTTP interruption target. Such an
    // acknowledgement cannot consume the pending request or reserve its ID.
    if (
      ending &&
      !current &&
      !ending.tokens &&
      !prewarm &&
      event.type !== "response.completed" &&
      event.type !== "response.done"
    ) {
      return;
    }
    const opened = current ?? begin(key, prewarm, event, response);
    if (prewarm) {
      opened.preparation = true;
      opened.requestAttribution = "prewarm";
    }
    if (ending) {
      finish(key, opened, outcomeOf(ending), ending);
      return;
    }
    const usage = responseUsage(event);
    if (usage) {
      opened.tokens = { ...opened.tokens, ...usage };
    }
  };

  const close = (outcome: TurnFacts["outcome"]) => {
    for (const [key, current] of open) {
      finish(key, current, outcome);
    }
    finished.clear();
  };
  return { sent, received, close, handshake };
};
