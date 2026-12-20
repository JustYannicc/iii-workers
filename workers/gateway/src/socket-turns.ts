import { createHash } from "node:crypto";
import type { IncomingMessage } from "node:http";

import * as Schema from "effect/Schema";

import { present } from "./fields.ts";
import { callerOf, pathOf } from "./relay-headers.ts";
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

// The duplex executor trims client event IDs before returning them in errors.
const clientEventKey = (value: Schema.Json | undefined) => {
  const id = identifier(value);
  return id === undefined ? undefined : fingerprint(id.trim());
};

const MAX_CLIENT_EVENTS = 128;

interface ResponseRecord {
  readonly clientKey: string | undefined;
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
  // A repeated synthetic ending must not cancel another response. Its
  // target still has no record of its own and can later report usage.
  const fallbackInterrupts = new Set<string>();
  // Only recent client metadata is needed for explicit references. Once a
  // response opens, its link lives until that response ends.
  const requests = new Map<string, "prepare" | "generate" | "control">();
  const linked = new Set<string>();

  const finish = (
    responseKey: string,
    current: ResponseRecord,
    outcome: TurnFacts["outcome"],
    ending?: Ending
  ) => {
    open.delete(responseKey);
    if (current.clientKey !== undefined) {
      linked.delete(current.clientKey);
    }
    finished.add(responseKey);
    const facts: TurnFacts = {
      ...socket,
      ...present({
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
    // No queue of client messages. A late interrupt may get no reply at all.
    const key = clientEventKey(message.event_id);
    if (key !== undefined && message.type !== "response.interrupt") {
      if (requests.size >= MAX_CLIENT_EVENTS) {
        const oldest = requests.keys().next().value;
        if (oldest !== undefined) {
          requests.delete(oldest);
        }
      }
      if (message.type === "response.create" && message.generate === false) {
        requests.set(key, "prepare");
      } else {
        const generate =
          message.type === "response.create" ||
          message.type === "response.append";
        requests.set(key, generate ? "generate" : "control");
      }
    }
    return true;
  };

  const begin = (
    responseKey: string,
    prewarm: boolean,
    event: Message,
    response: Message | undefined
  ) => {
    const key =
      clientEventKey(response?.event_id) ??
      clientEventKey(event.client_event_id);
    const request = key === undefined ? undefined : requests.get(key);
    let clientKey: string | undefined;
    if (
      key !== undefined &&
      (request === "prepare" || request === "generate") &&
      !linked.has(key)
    ) {
      clientKey = key;
      requests.delete(key);
      linked.add(key);
    }
    const association = clientKey === undefined ? "unknown" : "client-event";
    const opened: ResponseRecord = {
      clientKey,
      started: performance.now(),
      preparation:
        prewarm || (clientKey !== undefined && request === "prepare"),
      requestAttribution: prewarm ? "prewarm" : association,
    };
    open.set(responseKey, opened);
    return opened;
  };

  // A refusal identifies a client event, never the end of its response.
  const refused = (event: Message) => {
    const error = object(event.error) ?? object(object(event.response)?.error);
    const key =
      clientEventKey(error?.event_id) ?? clientEventKey(event.event_id);
    const matched =
      key !== undefined && (requests.delete(key) || linked.has(key));
    const status = Schema.is(Schema.Int)(event.status)
      ? event.status
      : undefined;
    setImmediate(socketError, {
      instance,
      attribution: matched ? "client-event" : "unattributed",
      ...present({ status }),
    });
  };

  const unopened = (key: string, ending: Ending) => {
    // Usage, including an explicit zero, must survive a missing opening event.
    if (ending.tokens !== undefined) {
      finish(
        key,
        {
          clientKey: undefined,
          started: performance.now(),
          preparation: false,
          requestAttribution: "unknown",
        },
        outcomeOf(ending),
        ending
      );
      return;
    }
    if (!ending.interrupted || open.size === 0 || fallbackInterrupts.has(key)) {
      return;
    }
    fallbackInterrupts.add(key);
    // HTTP fallback echoes the interrupt target. It may differ from the
    // running response ID, so only a sole open response is unambiguous.
    if (open.size > 1) {
      setImmediate(socketError, {
        instance,
        attribution: "unattributed",
        event: "response.incomplete",
      });
      return;
    }
    const sole = open.entries().next().value;
    if (sole) {
      finish(sole[0], sole[1], "client-gone", ending);
    }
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
      } else {
        unopened(key, ending);
      }
      return;
    }
    // The proxy marks local warm-ups with resp_prewarm_. Native passthrough
    // can leave a generate:false request unlinked. It then counts as a turn.
    const opened =
      current ?? begin(key, id.startsWith("resp_prewarm_"), event, response);
    const usage = responseUsage(event);
    if (usage) {
      opened.tokens = { ...opened.tokens, ...usage };
    }
  };

  const close = (outcome: TurnFacts["outcome"]) => {
    for (const [key, current] of open) {
      finish(key, current, outcome);
    }
    requests.clear();
    finished.clear();
    fallbackInterrupts.clear();
  };
  return { sent, received, close, handshake };
};
