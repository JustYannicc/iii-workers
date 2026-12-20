import type { IncomingMessage } from "node:http";

import * as Schema from "effect/Schema";

import { present } from "./fields.ts";
import { callerOf, pathOf } from "./relay-headers.ts";
import { responseEnding } from "./team/answer.ts";
import { decodeObject } from "./team/request.ts";
import type { TurnFacts } from "./turn-contract.ts";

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

const identifier = (value: Schema.Json | undefined) =>
  Schema.is(Schema.String)(value) && value.length <= 256 ? value : undefined;

const responseId = (event: Message) =>
  Schema.is(Schema.JsonObject)(event.response)
    ? identifier(event.response.id)
    : identifier(event.response_id);

interface Pending {
  readonly started: number;
  readonly preparation: boolean;
  id?: string;
  firstByteMs?: number;
}

interface Control {
  readonly control: true;
  readonly interrupt: string | undefined;
}

const outcomeOf = (ending: Ending) => {
  if (ending.interrupted) {
    return "client-gone";
  }
  return ending.failed ? "upstream-failed" : "completed";
};

const MAX_PENDING = 128;
export type RecordTurn = (facts: TurnFacts) => void;

export const socketTurns = (
  req: IncomingMessage,
  instance: string,
  record: RecordTurn,
  prepare: RecordTurn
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
  const finish = (
    current: Pending,
    outcome: TurnFacts["outcome"],
    ending?: Ending
  ) => {
    const facts: TurnFacts = {
      ...socket,
      ...present({
        firstByteMs: current.firstByteMs,
        model: ending?.model,
        tokens: ending?.tokens,
      }),
      durationMs: Math.round(performance.now() - current.started),
      outcome,
      status: 101,
    };
    setImmediate(current.preparation ? prepare : record, facts);
  };

  // CLIProxyAPI starts one response at a time. Controls can get their own
  // error even while a response is running, so keep their place in line.
  const unanswered: (Pending | Control)[] = [];
  let active: Pending | undefined;
  let discarded = 0;

  const sent = (bytes: Buffer) => {
    const message = read(bytes);
    if (!message || !Schema.is(Schema.String)(message.type)) {
      return false;
    }
    const type = message.type.trim();
    if (!type) {
      return false;
    }
    if (unanswered.length >= MAX_PENDING) {
      const oldest = unanswered.shift();
      if (oldest && !("control" in oldest)) {
        finish(oldest, "unknown");
      }
      // Its eventual reply must not be charged to the next request.
      discarded += 1;
    }
    if (type === "response.create" || type === "response.append") {
      unanswered.push({
        started: performance.now(),
        preparation: type === "response.create" && message.generate === false,
      });
    } else {
      unanswered.push({
        control: true,
        interrupt:
          type === "response.interrupt"
            ? identifier(message.response_id)
            : undefined,
      });
    }
    return true;
  };

  const nextResponse = () => {
    const next = unanswered.find(
      (item): item is Pending => !("control" in item)
    );
    if (next) {
      unanswered.splice(unanswered.indexOf(next), 1);
    }
    return next;
  };

  const acknowledgeInterrupt = (target: string | undefined) => {
    if (target === undefined) {
      return;
    }
    const at = unanswered.findIndex(
      (item) => "control" in item && item.interrupt === target
    );
    if (at !== -1) {
      unanswered.splice(at, 1);
    }
  };

  // An error without a response ID answers the oldest outstanding frame,
  // including a rejected interrupt. A running response already got its ID.
  const answerError = (ending: Ending | undefined) => {
    const request = unanswered.shift();
    if (request && !("control" in request)) {
      finish(request, "upstream-failed", ending);
    }
  };

  const received = (bytes: Buffer) => {
    const event = read(bytes);
    if (!event) {
      return;
    }
    const id = responseId(event);
    const ending = responseEnding(event);
    const anonymousError = event.type === "error" && id === undefined;
    if (discarded > 0 && (active === undefined || anonymousError)) {
      if (ending) {
        discarded -= 1;
      }
      return;
    }
    if (anonymousError && unanswered.length > 0) {
      answerError(ending);
      return;
    }
    if (!active && (ending || event.type === "response.created")) {
      active = nextResponse();
    }
    if (!active) {
      return;
    }
    if (id !== undefined && active.id !== undefined && id !== active.id) {
      return;
    }
    if (id !== undefined) {
      active.id = id;
    }
    active.firstByteMs ??= Math.round(performance.now() - active.started);
    if (ending) {
      if (ending.interrupted) {
        acknowledgeInterrupt(active.id);
      }
      finish(active, outcomeOf(ending), ending);
      active = undefined;
    }
  };

  const close = (outcome: TurnFacts["outcome"]) => {
    if (active) {
      finish(active, outcome);
    }
    for (const current of unanswered) {
      if (!("control" in current)) {
        finish(current, outcome);
      }
    }
  };
  return { sent, received, close, handshake };
};
