import { createHash } from "node:crypto";

import * as Schema from "effect/Schema";

type Message = typeof Schema.JsonObject.Type;
const MAX_CLIENT_EVENTS = 128;
const space = /\p{White_Space}/u;

// strings.TrimSpace follows Unicode White_Space, which includes U+0085
// and excludes U+FEFF. All of those characters fit in one UTF-16 unit.
export const trimEventId = (value: string) => {
  let start = 0;
  let end = value.length;
  while (start < end && space.test(value.charAt(start))) {
    start += 1;
  }
  while (end > start && space.test(value.charAt(end - 1))) {
    end -= 1;
  }
  return value.slice(start, end);
};

const keyOf = (value: Schema.Json | undefined) => {
  if (!Schema.is(Schema.String)(value)) {
    return;
  }
  const id = trimEventId(value);
  return id.length
    ? createHash("sha256").update(id).digest("hex").slice(0, 32)
    : undefined;
};

type Kind = "prepare" | "generate" | "control" | "ambiguous";
interface ClientEvent {
  key: string | undefined;
  kind: Kind;
  control?: "interrupt" | "steer" | "session" | "other";
  target?: string;
  fallback?: string;
}

const kindOf = (message: Message): Kind => {
  if (message.type === "response.create" && message.generate === false) {
    return "prepare";
  }
  return message.type === "response.create" ||
    message.type === "response.append"
    ? "generate"
    : "control";
};

const controlOf = (message: Message) => {
  if (message.type === "response.interrupt") {
    return "interrupt";
  }
  if (message.type === "response.steer") {
    return "steer";
  }
  return message.type === "session.update" ? "session" : "other";
};

// Native responses often omit the client event ID. In that case only a
// homogeneous set of pending requests identifies the kind of the next reply.
// Never assign a mixed batch to responses by the order of completion.
export const clientEvents = (finished: (key: string) => boolean) => {
  // After an HTTP interrupt the original ID can still report usage,
  // but is no longer a candidate for an anonymous refusal.
  const live = new Set<string>();
  let possiblyFailed: string | undefined;
  const ended = (key: string) => {
    live.delete(key);
    if (possiblyFailed === key) {
      possiblyFailed = undefined;
    }
  };
  // A proxy can recover under another response ID without ever sending
  // an ending for the first. Late counters still belong to the first ID.
  const opened = (key: string) => {
    if (possiblyFailed !== undefined) {
      ended(possiblyFailed);
    }
    live.add(key);
  };
  const pending: ClientEvent[] = [];
  const active = new Set<ClientEvent>();
  // An accepted steer may start a generation before queued creates.
  let successor = false;
  const controlAnswered = (kind?: ClientEvent["control"]) => {
    // HTTP fallback grants the first interrupt and refuses a competing
    // one immediately, before echoing the first target.
    const index = pending.findLastIndex(
      (item) => item.kind === "control" && (!kind || item.control === kind)
    );
    if (index === -1) {
      return false;
    }
    pending.splice(index, 1);
    return true;
  };
  const interrupted = (key: string, unmatched: boolean) => {
    const index = pending.findIndex((item) => item.target === key);
    if (index === -1) {
      return;
    }
    const [control] = pending.splice(index, 1);
    if (unmatched && control?.fallback !== undefined) {
      ended(control.fallback);
    }
  };
  // A late interrupt can get an immediate 400 or succeed silently. Once
  // the next request gets a reply it cannot own any more refusals.
  const expireLateInterrupts = () => {
    for (let index = pending.length - 1; index >= 0; index -= 1) {
      const target = pending[index]?.target;
      if (target !== undefined && finished(target)) {
        pending.splice(index, 1);
      }
    }
  };
  const steered = () => {
    successor = true;
  };
  let overflow = 0;
  let overflowPreparation = false;

  const sent = (message: Message, target: string | undefined) => {
    const key = keyOf(message.event_id);
    const kind = kindOf(message);
    if (pending.length >= MAX_CLIENT_EVENTS) {
      const old = pending.shift();
      if (old && old.kind !== "control") {
        overflow += 1;
        overflowPreparation ||= old.kind !== "generate";
      }
    }
    const entry: ClientEvent = { key, kind };
    if (kind === "control") {
      entry.control = controlOf(message);
      if (target !== undefined) {
        entry.target = target;
        const sole = live.size === 1 ? live.values().next().value : undefined;
        if (sole !== undefined && sole !== target) {
          entry.fallback = sole;
        }
      }
    }
    if (key !== undefined) {
      for (const item of [...pending, ...active]) {
        if (item.key !== key) {
          continue;
        }
        if (item.kind !== "control") {
          item.kind = "ambiguous";
        }
        if (entry.kind !== "control") {
          entry.kind = "ambiguous";
        }
      }
    }
    pending.push(entry);
  };

  const unnamed = (prewarm: boolean) => {
    if (successor && !prewarm) {
      successor = false;
      // A later unmarked preparation must still have a candidate. Without
      // output or a client reference, do not count a possible warm-up.
      return overflowPreparation ||
        pending.some(
          (item) => item.kind === "prepare" || item.kind === "ambiguous"
        )
        ? "ambiguous"
        : "generate";
    }
    const waiting = pending.filter((item) => item.kind !== "control");
    const frame = prewarm
      ? waiting.find((item) => item.kind === "prepare")
      : waiting[0];
    if (prewarm && frame) {
      pending.splice(pending.indexOf(frame), 1);
      return "prepare";
    }
    const mixed =
      overflowPreparation ||
      (waiting.some((item) => item.kind === "prepare") &&
        (overflow > 0 || waiting.some((item) => item.kind === "generate")));
    if (mixed) {
      for (const item of waiting) {
        item.kind = "ambiguous";
      }
    }
    if (overflow > 0) {
      overflow -= 1;
      if (overflow === 0) {
        overflowPreparation = false;
      }
    } else if (frame) {
      pending.splice(pending.indexOf(frame), 1);
    }
    return mixed ? "ambiguous" : frame?.kind;
  };

  const link = (
    event: Message,
    response: Message | undefined,
    prewarm: boolean
  ) => {
    expireLateInterrupts();
    const key = keyOf(response?.event_id) ?? keyOf(event.client_event_id);
    if (key === undefined) {
      const kind = unnamed(prewarm);
      return { kind, explicit: false };
    }
    const entry = pending.find(
      (item) => item.key === key && item.kind !== "control"
    );
    if (!entry) {
      return;
    }
    pending.splice(pending.indexOf(entry), 1);
    active.add(entry);
    return {
      kind: entry.kind,
      explicit: true,
      release: () => {
        active.delete(entry);
      },
    };
  };

  const anonymousRefusal = (event: Message) => {
    // Interrupts and session changes can be rejected before buffered creates.
    if (event.status !== 429 && event.status !== 503 && controlAnswered()) {
      return;
    }
    const requests = pending.filter((item) => item.kind !== "control");
    const [only] = requests;
    if (live.size === 1) {
      const response = live.values().next().value;
      // With nothing queued, only this response could have failed. When
      // several frames could own the error, wait for recovery instead.
      if (response !== undefined && !only && overflow === 0) {
        ended(response);
      } else {
        possiblyFailed = response;
      }
      return;
    }
    if (live.size === 0 && only && requests.length === 1 && overflow === 0) {
      pending.splice(pending.indexOf(only), 1);
      expireLateInterrupts();
    }
  };

  const refused = (event: Message, error: Message | undefined) => {
    const key = keyOf(error?.event_id) ?? keyOf(event.event_id);
    if (key === undefined) {
      anonymousRefusal(event);
      return false;
    }
    const index = pending.findIndex((item) => item.key === key);
    const entry =
      index === -1
        ? [...active].find((item) => item.key === key)
        : pending.splice(index, 1)[0];
    if (entry && entry.kind !== "control") {
      expireLateInterrupts();
    }
    return entry !== undefined && entry.kind !== "ambiguous";
  };
  const restorePreparation = () => {
    if (pending.length < MAX_CLIENT_EVENTS) {
      pending.unshift({ key: undefined, kind: "prepare" });
    } else {
      overflow += 1;
      overflowPreparation = true;
    }
  };
  return {
    sent,
    link,
    refused,
    restorePreparation,
    steered,
    controlAnswered,
    interrupted,
    opened,
    ended,
  };
};
