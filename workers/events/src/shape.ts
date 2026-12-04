// A stored event as the worker returns it: the event, and what leads on from it pulled out (its
// trace, the sessions it belongs to), so the next step needs no knowledge of how events are laid out.
import { timeOf } from "./db.ts";
import { isRecord } from "./facts.ts";
import type { Hit } from "./search.ts";
import { iso } from "./when.ts";

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value !== "" ? value : undefined;

export interface SessionRef {
  readonly id: string;
  readonly key?: string;
  readonly name: string;
  readonly own: boolean;
  /** On a session's own event: the id of the session it continues, when it continues one. */
  readonly continues?: string;
}

/**
 * The sessions an event belongs to. A session's own event carries `session.{id, name, key}`, and
 * `session.continues` when it continues another; an invocation that touched a session carries
 * `session.<name>.{id, key}` (iii-effect, Sessions). An event that names no id (an invocation
 * whose session was not known yet, a report of a dropped write) belongs to none.
 */
export const sessionsOf = (
  event: Record<string, unknown>
): readonly SessionRef[] => {
  const { session } = event;
  if (!isRecord(session)) {
    return [];
  }
  const ref = (
    name: string | undefined,
    holder: Record<string, unknown>,
    own: boolean
  ): SessionRef[] => {
    const id = text(holder.id);
    const key = text(holder.key);
    const continues = own ? text(holder.continues) : undefined;
    return id === undefined || name === undefined
      ? []
      : [
          {
            id,
            name,
            own,
            ...(continues === undefined ? {} : { continues }),
            ...(key === undefined ? {} : { key }),
          },
        ];
  };
  const own = ref(text(session.name), session, true);
  if (own.length > 0) {
    return own;
  }
  return Object.entries(session).flatMap(([name, holder]) =>
    isRecord(holder) ? ref(name, holder, false) : []
  );
};

const at = (event: Record<string, unknown>, path: string): unknown => {
  let current: unknown = event;
  for (const key of path.split(".")) {
    // Only what the event itself holds: never something inherited, such as `constructor`.
    if (!isRecord(current) || !Object.hasOwn(current, key)) {
      return undefined;
    }
    current = current[key];
  }
  return current;
};

const put = (into: Record<string, unknown>, path: string, value: unknown) => {
  const keys = path.split(".");
  let current = into;
  for (const key of keys.slice(0, -1)) {
    const next = current[key];
    if (isRecord(next)) {
      current = next;
    } else {
      const made: Record<string, unknown> = {};
      current[key] = made;
      current = made;
    }
  }
  const last = keys.at(-1);
  if (last !== undefined) {
    current[last] = value;
  }
};

/** Only the fields `select` names, each where it sits in the event. */
export const selected = (
  event: Record<string, unknown>,
  select: readonly string[]
): Record<string, unknown> => {
  const picked: Record<string, unknown> = {};
  for (const path of select) {
    const value = at(event, path);
    // A path through `__proto__` would write to every object's prototype.
    if (value !== undefined && !path.split(".").includes("__proto__")) {
      put(picked, path, value);
    }
  }
  return picked;
};

/** A hit as `StoredEvent` (contracts.ts). */
export const shaped = ({ event, id }: Hit, select?: readonly string[]) => {
  const iii = isRecord(event.iii) ? event.iii : {};
  const sessions = sessionsOf(event);
  const action = text(event.action);
  const outcome = text(event.outcome);
  const trace = text(event.traceId);
  const worker = text(iii.worker) ?? text(event.service);
  return {
    event: select === undefined ? event : selected(event, select),
    id: id.toString(36),
    time: iso(timeOf(id)),
    ...(action === undefined ? {} : { action }),
    ...(outcome === undefined ? {} : { outcome }),
    ...(sessions.length === 0 ? {} : { sessions }),
    ...(trace === undefined ? {} : { trace }),
    ...(worker === undefined ? {} : { worker }),
  };
};
