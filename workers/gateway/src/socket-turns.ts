import { createHash } from "node:crypto";
import type { IncomingMessage } from "node:http";

import * as Schema from "effect/Schema";

import { present } from "./fields.ts";
import { callerOf, pathOf } from "./relay-headers.ts";
import type { ResponseHistory, Reading } from "./response-history.ts";
import { clientEvents } from "./socket-client-events.ts";
import {
  combineUsage,
  read,
  identifier,
  responseId,
  isPreparation,
  unmatchedEnding,
  object,
  responseEnding,
  responseUsage,
} from "./socket-usage.ts";
import type { SocketErrorFacts, TurnFacts } from "./turn-contract.ts";

type Message = typeof Schema.JsonObject.Type;
type Ending = NonNullable<ReturnType<typeof responseEnding>>;

const fingerprint = (id: string) =>
  createHash("sha256").update(id).digest("hex").slice(0, 32);

interface ResponseRecord {
  readonly release?: (() => void) | undefined;
  readonly started: number;
  preparation: boolean;
  model?: string;
  steered?: boolean;
  requestAttribution: NonNullable<TurnFacts["requestAttribution"]>;
  tokens?: TurnFacts["tokens"];
}

const progress = (
  opened: ResponseRecord,
  response: Message | undefined,
  event: Message
) => {
  if (Schema.is(Schema.NonEmptyString)(response?.model)) {
    opened.model = response.model;
  }
  const usage = responseUsage(event);
  if (usage) {
    opened.tokens = combineUsage(opened.tokens, usage);
  }
};

const readingOf = (
  current: ResponseRecord,
  tokens: TurnFacts["tokens"]
): Reading => {
  if (current.preparation || tokens) {
    return "settled";
  }
  return current.requestAttribution === "ambiguous"
    ? "ambiguous"
    : "unmeasured";
};

const outcomeOf = (ending: Ending) => {
  if (ending.interrupted) {
    return "client-gone";
  }
  return ending.failed ? "upstream-failed" : "completed";
};

// The turn event names only the final model. History can also use the model on an earlier frame.
export type RecordTurn = (facts: TurnFacts, earlierModel?: string) => void;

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
  const finished = history(instance);
  const clients = clientEvents((key) => finished.lookup(key) !== undefined);

  const finish = (
    responseKey: string,
    current: ResponseRecord,
    outcome: TurnFacts["outcome"],
    ending?: Ending
  ) => {
    open.delete(responseKey);
    clients.ended(responseKey);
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
    if (!finished.claim(responseKey, readingOf(current, tokens))) {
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
      record(facts, current.model);
    }
  };

  const sent = (bytes: Buffer) => {
    const message = read(bytes);
    if (!message || identifier(message.type) === undefined) {
      return false;
    }
    const target =
      message.type === "response.interrupt"
        ? identifier(message.response_id)
        : undefined;
    clients.sent(
      message,
      target === undefined ? undefined : fingerprint(target)
    );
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
    replay: Reading | undefined
  ) => {
    const link = replay ? undefined : clients.link(event, response, prewarm);
    const opened: ResponseRecord = {
      release: link?.release,
      started: performance.now(),
      preparation: prewarm || link?.kind === "prepare",
      requestAttribution: prewarm ? "prewarm" : attribution(link),
    };
    if (replay === "ambiguous" && !prewarm) {
      opened.requestAttribution = "ambiguous";
    }
    if (!replay) {
      clients.opened(responseKey);
    }
    open.set(responseKey, opened);
    return opened;
  };

  // A refusal identifies a client event, never the end of its response.
  const refused = (event: Message, namedResponse = false) => {
    const error = object(event.error) ?? object(object(event.response)?.error);

    const status = Schema.is(Schema.Int)(event.status)
      ? event.status
      : undefined;
    const matched = !namedResponse && clients.refused(event, error);
    socketError({
      instance,
      attribution: matched ? "client-event" : "unattributed",
      ...present({ status }),
    });
  };

  const accepted = (event: Message) => {
    clients.controlAnswered("steer");
    const previous =
      identifier(object(event.steer)?.previous_response_id) ??
      identifier(event.previous_response_id);
    const target =
      previous === undefined ? undefined : open.get(fingerprint(previous));
    if (target) {
      target.steered = true;
    }
  };

  const end = (
    key: string,
    opened: ResponseRecord,
    event: Message,
    ending: Ending
  ) => {
    if (event.status === 429) {
      refused(event, true);
    }
    // Only a successful steer can precede an automatic generation. An
    // accepted steer on a response that subsequently failed expires with it.
    if (
      ending.steered ||
      (opened.steered === true && !ending.failed && !ending.interrupted)
    ) {
      clients.steered();
    }
    finish(key, opened, outcomeOf(ending), ending);
  };

  const duplicate = (
    known: Reading | undefined,
    current: ResponseRecord | undefined,
    event: Message
  ) => {
    if (known === "settled") {
      return true;
    }
    return known !== undefined && !current && !responseUsage(event);
  };

  const received = (bytes: Buffer) => {
    const event = read(bytes);
    if (!event) {
      return;
    }
    if (event.type === "response.steer.accepted") {
      accepted(event);
      return;
    }
    if (event.type === "session.updated") {
      clients.controlAnswered("session");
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
    const known = finished.lookup(key);
    const current = open.get(key);
    if (ending?.interrupted === true) {
      clients.interrupted(key, !current && !ending.tokens);
    }
    if (duplicate(known, current, event)) {
      return;
    }
    const prewarm = isPreparation(id, response);
    if (!current && !prewarm && unmatchedEnding(ending, event)) {
      if (event.status === 429) {
        refused(event, true);
      }
      return;
    }
    // A late measured terminal for an unmeasured response is independent
    // of the new requests the client has sent in the meantime.
    const opened = current ?? begin(key, prewarm, event, response, known);
    if (prewarm) {
      opened.preparation = true;
      opened.requestAttribution = "prewarm";
    }
    if (ending) {
      end(key, opened, event, ending);
      return;
    }
    progress(opened, response, event);
  };

  const close = (outcome: TurnFacts["outcome"]) => {
    for (const [key, current] of open) {
      finish(key, current, outcome);
    }
  };
  return { sent, received, close, handshake };
};
