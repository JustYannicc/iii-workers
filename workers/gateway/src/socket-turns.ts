import { createHash } from "node:crypto";
import type { IncomingMessage } from "node:http";

import * as Schema from "effect/Schema";

import { present } from "./fields.ts";
import { callerOf, pathOf } from "./relay-headers.ts";
import { clientEvents } from "./socket-client-events.ts";
import { responseEnding, responseUsage } from "./team/answer.ts";
import { decodeObject } from "./team/request.ts";
import type { SocketErrorFacts, TurnFacts } from "./turn-contract.ts";

type Message = typeof Schema.JsonObject.Type;
type Ending = NonNullable<ReturnType<typeof responseEnding>>;

const read = (bytes: Buffer) => {
  try {
    return decodeObject(bytes.toString("utf-8"));
  } catch {
    // A decoder error can contain the message itself.
    return null;
  }
};

const object = (value: Schema.Json | undefined) =>
  Schema.is(Schema.JsonObject)(value) ? value : undefined;

const identifier = (value: Schema.Json | undefined) =>
  Schema.is(Schema.NonEmptyString)(value) && value.trim() ? value : undefined;

const fingerprint = (id: string) =>
  createHash("sha256").update(id).digest("hex").slice(0, 32);

interface ResponseRecord {
  readonly release?: (() => void) | undefined;
  readonly started: number;
  readonly preparation: boolean;
  readonly requestAttribution: NonNullable<TurnFacts["requestAttribution"]>;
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
  socketError: (facts: SocketErrorFacts) => void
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
    setImmediate(record, {
      ...socket,
      ...present({ status }),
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
    const facts: TurnFacts = {
      ...socket,
      ...present({
        closedBy: ending ? undefined : ("socket" as const),
        model: ending?.model,
        tokens: ending ? ending.tokens : current.tokens,
      }),
      responseKey,
      requestAttribution: current.requestAttribution,
      durationMs: Math.round(performance.now() - current.started),
      outcome,
      status: 101,
    };
    setImmediate(current.preparation ? prepare : record, facts);
  };

  const sent = (bytes: Buffer) => {
    const message = read(bytes);
    if (!message || identifier(message.type) === undefined) {
      return false;
    }
    clients.sent(message);
    return true;
  };

  const begin = (
    responseKey: string,
    prewarm: boolean,
    event: Message,
    response: Message | undefined
  ) => {
    const link = clients.link(event, response);
    const associated =
      link && link.kind !== "ambiguous" ? "client-event" : "unknown";
    const opened: ResponseRecord = {
      release: link?.release,
      started: performance.now(),
      preparation: prewarm || link?.kind === "prepare",
      requestAttribution: prewarm ? "prewarm" : associated,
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
    setImmediate(socketError, {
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
    const id =
      identifier(response?.id) ??
      identifier(event.response_id) ??
      identifier(object(event.error)?.response_id);
    if (id === undefined) {
      if (ending?.failed === true) {
        refused(event);
      }
      return;
    }
    const key = fingerprint(id);
    if (finished.has(key)) {
      return;
    }
    const current = open.get(key);
    if (ending) {
      if (current) {
        finish(key, current, outcomeOf(ending), ending);
      } else if (ending.hasUsage) {
        // A terminal-only snapshot carries real usage but no request link.
        finish(
          key,
          {
            started: performance.now(),
            preparation: false,
            requestAttribution: "unknown",
          },
          outcomeOf(ending),
          ending
        );
      }
      return;
    }
    // The proxy marks local warm-ups with resp_prewarm_. Native passthrough
    // can leave a generate:false request unlinked. It then counts as a turn.
    const opened =
      current ?? begin(key, id.startsWith("resp_prewarm_"), event, response);
    const usage = responseUsage(event).tokens;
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
