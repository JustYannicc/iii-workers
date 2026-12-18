import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import * as Schema from "effect/Schema";

const marker = /^(?:alive|fault|revoked|intent|listening)\./u;
const pidPattern = /^[1-9]\d*$/u;
const parsePid = (raw: string) => {
  const pid = Number(raw);
  assert.ok(pidPattern.test(raw) && pid >= 2 && pid <= 2_147_483_647);
  return pid;
};

const noncePattern = /^[a-f0-9]{32}$/u;
const pulsePattern = /^(?<nonce>[a-f0-9]{32}):(?<beat>[1-9]\d{12})$/u;

export type Kind = "socks" | "http";
export type Host = "127.0.0.1" | "::1";

export interface Listener {
  host: Host;
  port: number;
  at: number;
}

export interface Instance {
  pid: number;
  nonce: string;
  heartbeat: number | null;
  advanced: boolean;
  revoked: boolean;
  fault: boolean;
  intents: Set<Kind>;
  socks?: Listener;
  http?: Listener;
}

const decodeListener = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      pid: Schema.Int,
      nonce: Schema.String,
      kind: Schema.Literals(["socks", "http"]),
      host: Schema.Literals(["127.0.0.1", "::1"]),
      port: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65_535 })),
      at: Schema.Int.check(Schema.isGreaterThan(0)),
    })
  ),
  { onExcessProperty: "error" }
);

const readListener = (entry: Instance, kind: Kind, raw: string) => {
  const value = decodeListener(raw);
  assert.equal(value.pid, entry.pid);
  assert.equal(value.nonce, entry.nonce);
  assert.equal(value.kind, kind);
  const { host, port, at } = value;
  const previous = entry[kind];
  if (previous) {
    assert.deepEqual(previous, { host, port, at });
  } else {
    entry[kind] = { host, port, at };
  }
};

export const complete = (entry: Instance, httpRequired: boolean) =>
  entry.heartbeat !== null &&
  entry.intents.has("socks") &&
  entry.socks !== undefined &&
  (!httpRequired || (entry.intents.has("http") && entry.http !== undefined));

// Marker filenames survive PID reuse. Their contents identify the writer.
// Keep every observed instance, including one that never managed to listen.
export const inventory = (state: string, httpRequired = false) => {
  const instances = new Map<string, Instance>();
  const get = (pid: number, nonce: string | undefined) => {
    assert.ok(nonce !== undefined && noncePattern.test(nonce));
    const key = `${pid}.${nonce}`;
    let entry = instances.get(key);
    if (!entry) {
      entry = {
        pid,
        nonce,
        heartbeat: null,
        advanced: false,
        intents: new Set(),
        fault: false,
        revoked: false,
      };
      instances.set(key, entry);
    }
    return entry;
  };

  // The worker writes the PID before the first heartbeat can be required.
  const observed = new Set<number>();
  const matched = (pid: number) =>
    [...instances.values()].some(
      (entry) => entry.pid === pid && complete(entry, httpRequired)
    );
  const unmatched = () => [...observed].filter((pid) => !matched(pid));
  const pidfile = () => {
    try {
      const pid = parsePid(
        readFileSync(path.join(state, "tailscaled.pid"), "utf-8")
      );
      observed.add(pid);
      return matched(pid) ? pid : null;
    } catch {
      return null;
    }
  };
  let invalid = false;
  let everUnreadable = false;
  let leftAfterShutdown = false;
  // Only the pidfile is removed on reap. A later rewrite cannot repair a gap.
  const observedMarkers = new Set<string>();
  const vanished = new Set<string>();
  const running = new Set<number>();
  let beforeStop: number | null = null;
  const snapshot = () => {
    let changed = false;
    let unreadable = false;
    let hasPidfile = false;
    const advancing = new Set<Instance>();
    const unpaired = new Set<string>();
    const read = (file: string) => {
      const parts = file.split(".");
      const [name, id, nonce, kind] = parts;
      assert.ok(id !== undefined);
      const entry = get(parsePid(id), nonce);
      let raw: string;
      try {
        raw = readFileSync(path.join(state, file), "utf-8");
      } catch (error) {
        if (
          error instanceof Error &&
          "code" in error &&
          error.code === "ENOENT"
        ) {
          vanished.add(file);
        }
        unreadable = true;
        return;
      }
      if (name === "listening" || name === "intent") {
        assert.ok(parts.length === 4 && (kind === "socks" || kind === "http"));
        if (name === "intent") {
          assert.equal(raw, entry.nonce);
          entry.intents.add(kind);
        } else {
          readListener(entry, kind, raw);
        }
        const key = `${id}.${nonce}.${kind}`;
        if (!unpaired.delete(key)) {
          unpaired.add(key);
        }
        return;
      }
      assert.equal(parts.length, 3);
      if (name === "revoked" || name === "fault") {
        assert.equal(raw, entry.nonce);
        entry[name] = true;
        return;
      }
      const pulse = pulsePattern.exec(raw)?.groups;
      assert.ok(pulse);
      assert.equal(pulse.nonce, entry.nonce);
      const beat = Number(pulse.beat);
      if (entry.heartbeat !== null && beat > entry.heartbeat) {
        entry.advanced = true;
        advancing.add(entry);
      }
      changed ||= entry.heartbeat !== beat;
      entry.heartbeat = beat;
    };
    try {
      const files = new Set(readdirSync(state));
      hasPidfile = files.has("tailscaled.pid");
      for (const file of observedMarkers) {
        if (!files.has(file)) {
          vanished.add(file);
        }
      }
      for (const file of files) {
        if (!marker.test(file)) {
          continue;
        }
        observedMarkers.add(file);
        try {
          read(file);
        } catch {
          if (file.startsWith("listening.") || file.startsWith("intent.")) {
            invalid = true;
          } else {
            unreadable = true;
          }
        }
      }
    } catch {
      unreadable = true;
    }
    const incomplete =
      unpaired.size > 0 ||
      [...instances.values()].some(
        (entry) =>
          entry.intents.has("socks") !== Boolean(entry.socks) ||
          entry.intents.has("http") !== Boolean(entry.http)
      );
    everUnreadable ||= unreadable;
    const pid = hasPidfile ? pidfile() : null;
    return {
      hasPidfile,
      pid,
      advancing,
      changed,
      unreadable,
      everUnreadable,
      vanished: [...vanished].toSorted(),
      invalid,
      incomplete,
    };
  };
  const observeRunning = () => {
    const reading = snapshot();
    if (reading.pid !== null) {
      running.add(reading.pid);
    }
    return reading;
  };
  const stopping = () => {
    beforeStop = observeRunning().pid;
  };
  const stopped = () => {
    const reading = snapshot();
    leftAfterShutdown ||= reading.hasPidfile;
    return reading;
  };
  const evidence = () => ({
    observed: [...observed],
    unmatched: unmatched(),
    running: [...running],
    beforeStop,
    leftAfterShutdown,
  });
  return {
    instances,
    snapshot,
    observeRunning,
    stopping,
    stopped,
    evidence,
    unmatched,
  };
};

export type Inventory = ReturnType<typeof inventory>;
