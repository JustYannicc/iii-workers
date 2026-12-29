// The devices that sync the vault, kept beside the repository (`.git/obsidian-devices.json`, so
// one backup of the folder holds them), and the hint the worker sends them when the vault moves.
import { readFile, rename, writeFile } from "node:fs/promises";
import nodePath from "node:path";

import { Effect, Schema, Semaphore } from "effect";
import { call, raise } from "iii-effect";

import { FolderUnavailable } from "./contract/failures.ts";
import { onChange } from "./contract/page.ts";
import { onHead } from "./contract/sync.ts";

const Record = Schema.Struct({
  device: Schema.String,
  name: Schema.String,
  revision: Schema.NullOr(Schema.String),
  seen: Schema.String,
});
export type DeviceRecord = typeof Record.Type;
const readRecords = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Array(Record))
);

const lock = Semaphore.makeUnsafe(1);
const file = (dir: string) =>
  nodePath.join(dir, ".git", "obsidian-devices.json");

/** Every device the vault knows, by id. */
export const devicesOf = (dir: string) =>
  Effect.promise(async () => {
    try {
      return await readFile(file(dir), "utf-8");
    } catch {
      return "[]";
    }
  }).pipe(
    Effect.map((text) => {
      const found = readRecords(text);
      return found._tag === "Some" ? found.value : [];
    })
  );

/** The plugin's name on the engine (plugin/src/engine.ts), with the device's id. */
const PLUGIN = /^obsidian-device-(?<device>.+)$/u;

/** The device a call comes from, by the engine's name for its worker; undefined for any other. */
export const deviceOf = (caller: string | undefined) =>
  PLUGIN.exec(caller ?? "")?.groups?.device;

/** What a device calls itself, or its id while it has not said. */
export const deviceName = (dir: string, device: string) =>
  devicesOf(dir).pipe(
    Effect.map(
      (known) =>
        known.find((record) => record.device === device)?.name ?? device
    )
  );

/** Records that a device called, with its name when it says one and the revision it pulled. */
export const sawDevice = (
  dir: string,
  device: string,
  update: { readonly name?: string; readonly revision?: string | null }
) =>
  lock.withPermits(1)(
    Effect.gen(function* sawDeviceEffect() {
      const known = yield* devicesOf(dir);
      const before = known.find((record) => record.device === device);
      const record: DeviceRecord = {
        device,
        name: update.name ?? before?.name ?? device,
        revision:
          update.revision === undefined
            ? (before?.revision ?? null)
            : update.revision,
        seen: new Date().toISOString(),
      };
      const next = [
        ...known.filter((other) => other.device !== device),
        record,
      ].toSorted((a, b) => a.device.localeCompare(b.device));
      // Written aside, then renamed: a crash never leaves half a file.
      yield* Effect.promise(async () => {
        const temporary = `${file(dir)}.${process.pid}`;
        await writeFile(temporary, JSON.stringify(next, null, 2));
        await rename(temporary, file(dir));
      });
      return record;
    })
  );

/**
 * Tells every known device, except the one that made the change, and whoever observes
 * obsidian::on-change, that the vault moved: in the background, a few seconds each, failures ignored. A hint only; a device that misses it pulls on
 * its next connect or resume.
 */
export const announce = (dir: string, head: string, except?: string) =>
  Effect.gen(function* announceEffect() {
    const others = (yield* devicesOf(dir)).filter(
      (record) => record.device !== except
    );
    yield* Effect.forkDetach(
      raise(onChange, { head }, { timeout: "3 seconds" }).pipe(Effect.ignore)
    );
    yield* Effect.forkDetach(
      Effect.forEach(
        others,
        (record) =>
          call(onHead(record.device), { head }, { timeout: "3 seconds" }).pipe(
            Effect.ignore
          ),
        { concurrency: 8, discard: true }
      )
    );
    return others.length;
  });

/** Tells the devices too when a write is made and only the folder on disk could not follow it. */
export const announcingLanded = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
  dir: string,
  except?: string
) =>
  Effect.tapError(effect, (failure) =>
    failure instanceof FolderUnavailable && failure.landed !== undefined
      ? announce(dir, failure.landed, except)
      : Effect.void
  );
