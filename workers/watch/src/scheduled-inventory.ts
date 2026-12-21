import { createHash } from "node:crypto";
import { constants, lstatSync, realpathSync } from "node:fs";
import { open } from "node:fs/promises";
import path from "node:path";

import { Clock, Effect, Option, Schema } from "effect";

import { inventory } from "./metered-coverage.ts";
import type { MeteredInventory } from "./metered-coverage.ts";
import type { Reading } from "./readings.ts";
import { forecastHorizon } from "./runway.ts";

const limit = 1024 * 1024;
const alias = /^[a-f0-9]{64}$/u;
const timestamp = Schema.Int.check(
  Schema.isBetween({ minimum: 0, maximum: 8_640_000_000_000_000 })
);
const snapshot = Schema.Struct({
  schema: Schema.Literal("watch-inventory-v1"),
  pool: Schema.NonEmptyString.check(Schema.isMaxLength(128)),
  issuedAt: timestamp,
  expiresAt: timestamp,
  effectiveFrom: timestamp,
  effectiveUntil: timestamp,
  declarations: Schema.Array(inventory).check(Schema.isMaxLength(64)),
});
const decode = Schema.decodeUnknownOption(snapshot, {
  onExcessProperty: "error",
});
const compact = (text: string) => text.replaceAll(/[ \t\r\n]/gu, "");

export type MonitorInventory = ReadonlyMap<string, MeteredInventory | null>;
// The digest and issue time name this exact file to the inventory head.
interface TimedInventory {
  readonly declarations: MonitorInventory;
  readonly pool: string;
  readonly issuedAt: number;
  readonly digest: string;
  readonly checkedAt: number;
  readonly expiresAt: number;
  readonly effectiveFrom: number;
}
export type InventoryInput = MonitorInventory | TimedInventory;

const recorded = (entry: MeteredInventory) => {
  const { windows, aliases } = entry;
  if (
    !aliases.every((name) => alias.test(name)) ||
    !windows.some((w) => w.kind === "spend") ||
    !windows.some((w) => w.kind === "rate") ||
    new Set(windows.map((w) => w.bucket)).size !== windows.length
  ) {
    return false;
  }
  return windows.every((w) => {
    if (
      !alias.test(w.bucket) ||
      aliases.includes(w.bucket) ||
      (w.kind === "spend") !== (w.unit === "micros")
    ) {
      return false;
    }
    if (w.schedule.cadence !== "fixed") {
      new Intl.DateTimeFormat("en-US", {
        timeZone: w.schedule.timeZone,
      }).format(0);
    }
    return true;
  });
};

const emptyScope = (providers: readonly string[]) =>
  new Map<string, MeteredInventory | null>(
    providers.map((provider) => [provider, null])
  );

// The file can supply evidence but can never choose which providers need it.
export const parseInventory = (
  providers: readonly string[],
  pool: string,
  bytes: Uint8Array,
  now: number
): InventoryInput => {
  const missing = emptyScope(providers);
  if (bytes.length > limit || !Number.isSafeInteger(now)) {
    return missing;
  }
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    const value: unknown = JSON.parse(text);
    if (compact(JSON.stringify(value)) !== compact(text)) {
      return missing;
    }
    const parsed = decode(value);
    if (Option.isNone(parsed)) {
      return missing;
    }
    const row = parsed.value;
    if (
      row.pool !== pool ||
      row.issuedAt > now ||
      now >= row.expiresAt ||
      // Limit the lifetime of the inventory declaration itself.
      row.expiresAt - row.issuedAt > 120_000 ||
      row.effectiveFrom > row.issuedAt ||
      row.effectiveUntil < row.expiresAt + forecastHorizon ||
      new Set(row.declarations.map((item) => item.provider)).size !==
        row.declarations.length ||
      !row.declarations.every(
        (item) => missing.has(item.provider) && recorded(item)
      )
    ) {
      return missing;
    }
    const declarations = new Map(missing);
    for (const item of row.declarations) {
      declarations.set(item.provider, item);
    }
    return {
      declarations,
      pool,
      issuedAt: row.issuedAt,
      digest: createHash("sha256").update(bytes).digest("hex"),
      checkedAt: now,
      expiresAt: row.expiresAt,
      effectiveFrom: row.effectiveFrom,
    };
  } catch {
    // JSON and calendar exceptions can include the input.
    return missing;
  }
};

export const scopeOf = (input?: InventoryInput) =>
  input && "declarations" in input ? input.declarations : input;

// Forecasts need the whole selected history. Readings recovery only needs
// its current capture, including the observation times behind cached values.
export const inventoryAt = (
  input: InventoryInput | undefined,
  rows: readonly Reading[],
  now: number
): MonitorInventory | undefined => {
  if (!input || !("declarations" in input)) {
    return input;
  }
  const result = new Map(input.declarations);
  const { checkedAt, expiresAt, effectiveFrom } = input;
  if (
    !Number.isSafeInteger(now) ||
    now < checkedAt ||
    now >= expiresAt ||
    rows.some((row) => row.at < effectiveFrom)
  ) {
    return emptyScope([...result.keys()]);
  }
  for (const row of rows) {
    for (const route of row.routes) {
      if (
        result.has(route.provider) &&
        (route.observedAt < effectiveFrom ||
          route.windows.some((w) => w.observedAt < effectiveFrom))
      ) {
        result.set(route.provider, null);
      }
    }
  }
  return result;
};

const readSnapshot = (file: string) => async () => {
  const handle = await open(
    file,
    constants.O_RDONLY + constants.O_NOFOLLOW + constants.O_NONBLOCK
  );
  try {
    const stat = await handle.stat();
    if (
      !stat.isFile() ||
      stat.nlink !== 1 ||
      stat.uid !== process.geteuid?.() ||
      stat.mode % 4096 !== 384 ||
      stat.size > limit
    ) {
      return;
    }
    const bytes = Buffer.alloc(stat.size + 1);
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    return bytesRead === stat.size ? bytes.subarray(0, bytesRead) : undefined;
  } finally {
    await handle.close();
  }
};

// Pin scope and the directory at startup. Reopen a privately published
// regular file each tick. Never fall back to a previous successful read.
export const inventorySource = (
  providers: readonly string[] | undefined,
  pool: string,
  configFile: string,
  reserved: readonly (string | undefined)[]
) => {
  if (!providers) {
    return;
  }
  const scope = [...providers];
  const file = path.join(
    realpathSync(path.dirname(configFile)),
    `${path.basename(configFile)}.metered`
  );
  if (
    reserved.some((other) => {
      if (other === undefined) {
        return false;
      }
      const target =
        lstatSync(other, { throwIfNoEntry: false }) === undefined
          ? path.join(realpathSync(path.dirname(other)), path.basename(other))
          : realpathSync(other);
      return target === file;
    })
  ) {
    throw new Error("Inventory requires a separate file");
  }
  return Effect.gen(function* readInventory() {
    const bytes = yield* Effect.tryPromise({
      try: readSnapshot(file),
      catch: () => null,
    }).pipe(Effect.orElseSucceed(() => null));
    return bytes
      ? parseInventory(scope, pool, bytes, yield* Clock.currentTimeMillis)
      : emptyScope(scope);
  });
};
