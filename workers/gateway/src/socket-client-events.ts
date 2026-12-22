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

// Native responses often omit the client event ID. In that case only a
// homogeneous set of pending requests identifies the kind of the next reply.
// Never assign a mixed batch to responses by the order of completion.
export const clientEvents = () => {
  const pending: ClientEvent[] = [];
  const active = new Set<ClientEvent>();
  // An accepted steer may start a generation before queued creates.
  let successor = false;
  let controlPending = false;
  const controlAnswered = () => {
    controlPending = false;
  };
  const steered = () => {
    successor = true;
  };
  let overflow = 0;
  let overflowPreparation = false;

  const sent = (message: Message) => {
    const key = keyOf(message.event_id);
    const kind = kindOf(message);
    if (kind === "control") {
      controlPending = true;
    }
    if (
      message.type === "response.interrupt" ||
      (kind === "control" && key === undefined)
    ) {
      return;
    }
    if (pending.length >= MAX_CLIENT_EVENTS) {
      const old = pending.shift();
      if (old && old.kind !== "control") {
        overflow += 1;
        overflowPreparation ||= old.kind !== "generate";
      }
    }
    const entry = { key, kind };
    if (key !== undefined) {
      for (const item of [...pending, ...active]) {
        if (item.key === key) {
          item.kind = "ambiguous";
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
    const key = keyOf(response?.event_id) ?? keyOf(event.client_event_id);
    if (key === undefined) {
      const kind = unnamed(prewarm);
      return { kind, explicit: false };
    }
    const entry = pending.find((item) => item.key === key);
    if (!entry || entry.kind === "control") {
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

  const refused = (
    event: Message,
    error: Message | undefined,
    status: number | undefined
  ) => {
    const key = keyOf(error?.event_id) ?? keyOf(event.event_id);
    if (key === undefined) {
      // A control refusal can arrive ahead of queued creates. Quota
      // errors belong to inference, not an interrupt or a session update.
      const requests = pending.filter((item) => item.kind !== "control");
      const [only] = requests;
      if (
        only &&
        requests.length === 1 &&
        overflow === 0 &&
        (!controlPending || status === 429)
      ) {
        pending.splice(pending.indexOf(only), 1);
      }
      controlAnswered();
      return false;
    }
    const index = pending.findIndex((item) => item.key === key);
    const entry =
      index === -1
        ? [...active].find((item) => item.key === key)
        : pending.splice(index, 1)[0];
    if (entry?.kind === "control") {
      controlAnswered();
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
  return { sent, link, refused, restorePreparation, steered, controlAnswered };
};
