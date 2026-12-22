import { createHash } from "node:crypto";
import type { IncomingMessage } from "node:http";

import * as Schema from "effect/Schema";

import { present } from "./fields.ts";
import { callerOf, pathOf } from "./relay-headers.ts";
import type { ResponseHistory } from "./response-history.ts";
import { clientEvents } from "./socket-client-events.ts";
import {
  combineUsage,
  object,
  responseEnding,
  responseUsage,
} from "./socket-usage.ts";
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

// The proxy can echo an unrelated interruption target on HTTP fallback.
// An unmeasured rejection cannot reserve that ID or consume a queued create.
const unmatchedEnding = (ending: Ending | undefined, event: Message) =>
  ending !== undefined &&
  !ending.tokens &&
  event.type !== "response.completed" &&
  event.type !== "response.done";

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

  // Only the proxy opens a response. A measured replay can fill in a missing reading once.
  const open = new Map<string, ResponseRecord>();
  const finished = new Map<string, boolean>();
  const clients = clientEvents();

  const finish = (
    responseKey: string,
    current: ResponseRecord,
    outcome: TurnFacts["outcome"],
    ending?: Ending
  ) => {
    open.delete(responseKey);
    current.release?.();
    const tokens = combineUsage(current.tokens, ending?.tokens);
    // An automatic successor after steering can arrive before the client's
    // queued warm-up. Positive output rules out an inferred preparation.
    if (
      current.requestAttribution === "preparation" &&
      (tokens?.output ?? 0) > 0
    ) {
      clients.restorePreparation();
      current.preparation = false;
      current.requestAttribution = "unknown";
    }
    const final = current.preparation || tokens !== undefined;
    finished.set(responseKey, final);
    if (!history.claim(instance, responseKey, final)) {
      return;
    }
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
    response: Message | undefined,
    replay: boolean
  ) => {
    const link = replay ? undefined : clients.link(event, response, prewarm);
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
    const known = history.settled(instance, key) ?? finished.get(key);
    if (known === true || (known === false && !ending?.tokens)) {
      return;
    }
    const current = open.get(key);
    const prewarm =
      id.startsWith("resp_prewarm_") || response?.generate === false;
    if (!current && !prewarm && unmatchedEnding(ending, event)) {
      return;
    }
    // A late measured terminal for an unmeasured response is independent
    // of the new requests the client has sent in the meantime.
    const opened =
      current ?? begin(key, prewarm, event, response, known === false);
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
      opened.tokens = combineUsage(opened.tokens, usage);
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
