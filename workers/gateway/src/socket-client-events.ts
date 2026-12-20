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

interface ClientEvent {
  kind: "prepare" | "generate" | "control" | "ambiguous";
  pending: number;
  active: number;
}

const kindOf = (message: Message) => {
  if (message.type === "response.create" && message.generate === false) {
    return "prepare";
  }
  return message.type === "response.create" ||
    message.type === "response.append"
    ? "generate"
    : "control";
};

// References to a reused ID remain ambiguous until the colliding frames
// have all been answered. No client frame can open or end a response.
export const clientEvents = () => {
  const pending = new Map<string, ClientEvent>();
  const active = new Map<string, ClientEvent>();

  const sent = (message: Message) => {
    const key = keyOf(message.event_id);
    if (key === undefined || message.type === "response.interrupt") {
      return;
    }
    const previous = pending.get(key) ?? active.get(key);
    const entry: ClientEvent = previous ?? {
      kind: kindOf(message),
      pending: 0,
      active: 0,
    };
    if (previous) {
      entry.kind = "ambiguous";
    }
    if (!pending.has(key) && pending.size >= MAX_CLIENT_EVENTS) {
      const oldest = pending.keys().next().value;
      if (oldest !== undefined) {
        pending.delete(oldest);
      }
    }
    entry.pending += 1;
    pending.set(key, entry);
  };

  const consume = (key: string, entry: ClientEvent) => {
    entry.pending -= 1;
    if (entry.pending === 0) {
      pending.delete(key);
    }
  };

  const link = (event: Message, response: Message | undefined) => {
    const key = keyOf(response?.event_id) ?? keyOf(event.client_event_id);
    if (key === undefined) {
      return;
    }
    const entry = pending.get(key);
    if (!entry || entry.kind === "control") {
      return;
    }
    consume(key, entry);
    entry.active += 1;
    active.set(key, entry);
    return {
      kind: entry.kind,
      release: () => {
        entry.active -= 1;
        if (entry.active === 0) {
          active.delete(key);
        }
      },
    };
  };

  const refused = (event: Message, error: Message | undefined) => {
    const key = keyOf(error?.event_id) ?? keyOf(event.event_id);
    if (key === undefined) {
      return false;
    }
    const entry = pending.get(key) ?? active.get(key);
    if (!entry) {
      return false;
    }
    if (entry.pending > 0) {
      consume(key, entry);
    }
    return entry.kind !== "ambiguous";
  };
  return { sent, link, refused };
};
