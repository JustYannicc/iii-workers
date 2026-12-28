import { deflateRawSync, inflateRawSync } from "node:zlib";

import { Schema, Struct } from "effect";

import { invalidHistory } from "./aliases.ts";
import {
  ClaudeWindow,
  RecordedMinute,
  recordedRoute,
  recordedWindow,
} from "./contracts.ts";

type Minute = typeof RecordedMinute.Type;
type Route = Minute["routes"][number];
type Window = Route["windows"][number];

export const captureBytes = 128 * 1024;
const maxModels = 8;
const maxModelBytes = 128;
const isClaudeWindow = Schema.is(ClaudeWindow);

export const counterName = (provider: string, bucket: string) => {
  const separator = bucket.lastIndexOf("-");
  const name = bucket.slice(separator + 1);
  return provider === "claude" && separator > 0 && isClaudeWindow(name)
    ? { claudeWindow: name }
    : {};
};

export const modelLimit = (
  routes: readonly Pick<Route, "account" | "provider" | "model">[]
) => {
  const counts = new Map<string, number>();
  for (const route of routes) {
    if (Buffer.byteLength(route.model) > maxModelBytes) {
      return "model_label_bytes";
    }
    const id = JSON.stringify([route.provider, route.account]);
    const count = (counts.get(id) ?? 0) + 1;
    if (count > maxModels) {
      return "models_per_account";
    }
    counts.set(id, count);
  }
  return null;
};

/** Names an account across providers. */
export const accountKey = (row: Pick<Route, "provider" | "account">) =>
  JSON.stringify([row.provider, row.account]);

// Every capture is self-contained. Repeated layout text can be decoded
// once per read, even when every timestamp and balance changes.
const index = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const terms = Schema.Struct({
  ...Struct.omit(recordedWindow.fields, [
    "observedAt",
    "remaining",
    "reserved",
    "resetAt",
  ]),
});
const slot = Schema.Struct({
  ...Struct.omit(recordedRoute.fields, [
    "model",
    "windows",
    "streams",
    "observedAt",
  ]),
  windows: Schema.Array(terms),
});
const layout = Schema.Struct({
  slots: Schema.Array(slot),
  routes: Schema.Array(
    Schema.Struct({
      slot: index,
      model: recordedRoute.fields.model,
      windows: Schema.Array(index).check(Schema.isMaxLength(12)),
    })
  ),
});
type Layout = typeof layout.Type;

const isStamp = (value: unknown): value is { readonly observedAt: number } =>
  typeof value === "object" &&
  value !== null &&
  Object.hasOwn(value, "observedAt") &&
  "observedAt" in value &&
  typeof value.observedAt === "number" &&
  Number.isSafeInteger(value.observedAt) &&
  value.observedAt >= 0 &&
  Object.keys(value).length === 1;

const envelope = Schema.Struct({
  ...Struct.omit(RecordedMinute.fields, ["routes"]),
  v: Schema.Literal(2),
  layout: Schema.String,
  // The previous restore verifier takes its cutoff from this exact path.
  // Each stamp belongs to one slot or one of its distinct counters.
  routes: Schema.declare(
    (input): input is readonly { readonly observedAt: number }[] =>
      Array.isArray(input) && input.every(isStamp)
  ),
  values: Schema.declare(
    (input): input is readonly number[] =>
      Array.isArray(input) && input.every(Number.isFinite)
  ),
});
const decodeLayout = Schema.decodeUnknownSync(Schema.fromJsonString(layout));
export const decodeCapture = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Union([envelope, RecordedMinute]))
);
export type Envelope = typeof envelope.Type;

/** The compact form of a minute, before it becomes text. */
export const packCapture = ({ routes, ...minute }: Minute): Envelope => {
  const slots: {
    row: Omit<Route, "model" | "windows">;
    windows: Window[];
    ids: Map<string, number>;
  }[] = [];
  const bySlot = new Map<string, number>();
  // Models may disagree about route health or occupancy. The first
  // slot owns this account's counters, including those seen only later.
  const owner = new Map<string, number>();
  const links = routes.map(({ model, windows, ...row }) => {
    const key = JSON.stringify(row);
    const at = bySlot.get(key) ?? slots.length;
    if (at === slots.length) {
      slots.push({ row, windows: [], ids: new Map() });
      bySlot.set(key, at);
    }
    const account = accountKey(row);
    const source = owner.get(account) ?? at;
    owner.set(account, source);
    const entry = slots[source];
    if (!entry) {
      throw invalidHistory();
    }
    return {
      slot: at,
      model,
      windows: windows.map((w) => {
        const identity = JSON.stringify(w);
        const prior = entry.ids.get(identity);
        if (prior !== undefined) {
          return prior;
        }
        const id = entry.windows.push(w) - 1;
        entry.ids.set(identity, id);
        return id;
      }),
    };
  });
  const values: number[] = [];
  const times: number[] = [];
  const definitions = slots.map(({ row, windows }) => {
    const { observedAt, streams, ...rest } = row;
    times.push(observedAt);
    values.push(streams);
    return {
      ...rest,
      windows: windows.map(
        ({ observedAt: time, remaining, reserved, resetAt, ...definition }) => {
          times.push(time);
          values.push(remaining, reserved, resetAt ?? -1);
          return definition;
        }
      ),
    };
  });
  const description = JSON.stringify({
    slots: definitions,
    routes: links,
  } satisfies Layout);
  // Bound both the stored row and the allocation on the first decode.
  // A layout that exceeds this bound must also fail the writer's byte check.
  const oversized = Buffer.byteLength(description) > captureBytes;
  return {
    ...minute,
    v: 2,
    layout: oversized
      ? description
      : deflateRawSync(description).toString("base64url"),
    routes: times.map((observedAt) => ({ observedAt })),
    values,
  };
};
export const encodeCapture = (minute: Minute) =>
  JSON.stringify(packCapture(minute));

/** An account's state in one minute, for one or more of its models. */
type CapturedSlot = Layout["slots"][number] & {
  /** Only the plan sets this, never a capture. */
  readonly waits?: true;
};
interface Entry {
  readonly s: CapturedSlot;
  readonly offset: number;
}
interface Link {
  readonly model: string;
  readonly windowsAt: number;
  readonly ids: readonly number[];
}

const privateCounters = (entries: readonly Entry[], links: readonly Link[]) => {
  const scopes = entries.map(({ s }) => s.windows.map(() => new Set<string>()));
  const positions = new Map<Set<string>, number>();
  for (const { model, windowsAt, ids } of links) {
    for (const i of ids) {
      const scope = scopes[windowsAt]?.[i];
      if (!scope) {
        throw invalidHistory();
      }
      scope.add(model);
      if (!positions.has(scope)) {
        positions.set(scope, positions.size);
      }
    }
  }
  const counters = entries.flatMap(({ s, offset }, at) =>
    s.windows.map((w, i) => {
      const scope = scopes[at]?.[i];
      if (!scope || scope.size === 0) {
        throw invalidHistory();
      }
      return {
        ...w,
        provider: s.provider,
        account: s.account,
        position: positions.get(scope) ?? 0,
        models: [...scope].toSorted(),
        offset: offset + 2 + i * 4,
        key: [
          s.provider,
          w.shared ? "shared" : s.account,
          w.bucket,
          w.unit,
          w.kind,
        ].join("\u0000"),
      };
    })
  );
  // Models can be interleaved across accounts. Retain first encounter
  // order even when a later model introduces an additional counter.
  const ordered = counters.toSorted((a, b) => a.position - b.position);
  // Only private, unambiguous counters can be folded directly. Leave
  // disconnected slots, conflicting samples and shared meters to the
  // normal scope and ownership checks on the expanded inventory.
  const simple =
    links.every((l) => l.ids.length > 0) &&
    entries.every(
      ({ s }) => s.billing === "quota" && s.connected && !s.unavailable
    ) &&
    counters.every(
      (w) => !w.shared && w.bucket.trim() !== "" && w.unit.trim() !== ""
    ) &&
    new Set(counters.map((w) => w.bucket)).size === counters.length;
  return simple ? Map.groupBy(ordered, (c) => c.provider) : undefined;
};

export const compile = (text: string) => {
  const { slots, routes } = decodeLayout(
    inflateRawSync(Buffer.from(text, "base64url"), {
      maxOutputLength: captureBytes,
    }).toString(),
    { onExcessProperty: "error" }
  );
  const accounts = new Map<string, number>();
  const providers = new Set<string>();
  let length = 0;
  let windows = 0;
  const entries = slots.map((s, i) => {
    const offset = length;
    length += 2 + s.windows.length * 4;
    windows += s.windows.length;
    const key = accountKey(s);
    const owner = accounts.get(key) ?? i;
    const prior = slots[owner];
    if (
      (s.hold &&
        (s.connected || s.healthy || s.unavailable || s.windows.length)) ||
      (s.unavailableReason &&
        (!s.unavailable || s.connected || s.healthy || s.windows.length)) ||
      s.hold?.kind !== prior?.hold?.kind ||
      s.hold?.occurrence !== prior?.hold?.occurrence
    ) {
      throw invalidHistory();
    }
    accounts.set(key, owner);
    providers.add(s.provider);
    return { s, offset, owner };
  });
  const links = routes.map(({ model, slot: at, windows: ids }) => {
    const entry = entries[at];
    const source = entry && entries[entry.owner];
    if (!entry || !source || ids.some((i) => i >= source.s.windows.length)) {
      throw invalidHistory();
    }
    return {
      provider: entry.s.provider,
      account: entry.s.account,
      model,
      at,
      windowsAt: entry.owner,
      ids,
    };
  });
  if (modelLimit(links)) {
    throw invalidHistory();
  }
  return {
    entries: entries.map(({ s, offset }): Entry => ({ s, offset })),
    links,
    providers,
    accounts: accounts.size,
    windows,
    length,
    privateCounters: privateCounters(entries, links),
  };
};

/** The layout without some accounts of a provider. The values of a capture
 * keep their places. */
export const omitAccounts = (
  pattern: ReturnType<typeof compile>,
  provider: string,
  left: ReadonlySet<string>
): ReturnType<typeof compile> & { readonly kept: readonly number[] } => {
  const places = new Map<number, number>();
  const entries = pattern.entries.filter(({ s }, i) => {
    const stays = s.provider !== provider || !left.has(s.account);
    if (stays) {
      places.set(i, places.size);
    }
    return stays;
  });
  const kept: number[] = [];
  const links = pattern.links.flatMap((link, i) => {
    const at = places.get(link.at);
    const windowsAt = places.get(link.windowsAt);
    if (at === undefined || windowsAt === undefined) {
      return [];
    }
    kept.push(i);
    return [{ ...link, at, windowsAt }];
  });
  return {
    entries,
    links,
    kept,
    providers: new Set(entries.map(({ s }) => s.provider)),
    accounts: new Set(entries.map(({ s }) => accountKey(s))).size,
    windows: entries.reduce((n, { s }) => n + s.windows.length, 0),
    length: pattern.length,
    privateCounters: privateCounters(entries, links),
  };
};
/** What the plan adds to an account that waits. */
export interface WaitMark {
  /** Models that stay out, because its provider refuses them anyway. */
  readonly refused: ReadonlySet<string>;
  /** Whether the pool can still rely on it. */
  readonly serves: boolean;
}

/** The layout with some accounts marked as waiting, by their key. The values of
 * a capture keep their places. */
export const markAccounts = (
  pattern: ReturnType<typeof compile>,
  marks: ReadonlyMap<string, WaitMark>
): ReturnType<typeof compile> => {
  const entries = pattern.entries.map((entry): Entry => {
    const mark = marks.get(accountKey(entry.s));
    return mark
      ? { ...entry, s: { ...entry.s, healthy: mark.serves, waits: true } }
      : entry;
  });
  // A refused model gets a state of its own, as in a minute without a wait. The
  // first entry of the account still owns the limits.
  const apart = new Map<number, number>();
  const links = pattern.links.map((link) => {
    const entry = pattern.entries[link.at];
    if (
      !entry ||
      marks.get(accountKey(link))?.refused.has(link.model) !== true
    ) {
      return link;
    }
    const { offset, s } = entry;
    const at =
      apart.get(link.at) ??
      entries.push({ offset, s: { ...s, windows: [] } }) - 1;
    apart.set(link.at, at);
    return { ...link, at };
  });
  return { ...pattern, entries, links };
};
export type LayoutCache = Map<string, ReturnType<typeof compile>>;
