import { constants, lstatSync, realpathSync } from "node:fs";
import { open } from "node:fs/promises";
import path from "node:path";

import { Effect, Option, Schema } from "effect";

import { WatchUnavailable } from "./failure.ts";

const minute = 60_000;
const limit = 1024;
const Envelope = Schema.Struct({
  owner: Schema.NonEmptyString,
  checkedAt: Schema.Int,
  minutes: Schema.Array(
    Schema.Struct({ at: Schema.Int, failed: Schema.Boolean })
  ).check(Schema.isMinLength(1), Schema.isMaxLength(3)),
});
const decode = Schema.decodeUnknownOption(Schema.fromJsonString(Envelope), {
  onExcessProperty: "error",
});

export const parseSupervisor = (text: string, owner: string) => {
  const decoded = decode(text);
  if (Option.isNone(decoded)) {
    return;
  }
  const { checkedAt, minutes } = decoded.value;
  const current = Math.floor(checkedAt / minute) * minute;
  // Only fixed fields and a task UUID are sent. Count fields as well as
  // decoding the schema so duplicate JSON keys cannot hide a failed check.
  if (
    decoded.value.owner !== owner ||
    text.split(":").length !== 4 + 2 * minutes.length ||
    minutes.at(-1)?.at !== current
  ) {
    return;
  }
  let previous = 0;
  for (const row of minutes) {
    if (
      row.at <= previous ||
      row.at % minute !== 0 ||
      // The supervisor reports the current minute and the preceding two.
      row.at < current - 2 * minute
    ) {
      return;
    }
    previous = row.at;
  }
  return { checkedAt, minutes };
};

export const observe = (file: string, owner: string) =>
  Effect.tryPromise({
    try: async () => {
      const input = await open(
        file,
        constants.O_RDONLY + constants.O_NOFOLLOW + constants.O_NONBLOCK
      );
      try {
        const stat = await input.stat();
        if (
          !stat.isFile() ||
          stat.nlink !== 1 ||
          stat.uid !== process.geteuid?.() ||
          stat.mode % 4096 !== 384 ||
          stat.size > limit
        ) {
          return;
        }
        const buffer = Buffer.alloc(limit + 1);
        const { bytesRead } = await input.read(buffer, 0, buffer.length, 0);
        if (bytesRead !== stat.size || bytesRead > limit) {
          return;
        }
        return parseSupervisor(buffer.toString("utf-8", 0, bytesRead), owner);
      } finally {
        await input.close();
      }
    },
    catch: () =>
      new WatchUnavailable({ message: "Supervisor sample unavailable" }),
  }).pipe(Effect.option, Effect.map(Option.getOrUndefined));

const location = (file: string) =>
  lstatSync(file, { throwIfNoEntry: false }) === undefined
    ? path.join(realpathSync(path.dirname(file)), path.basename(file))
    : realpathSync(file);
const reserved = new Set([
  "watch.json",
  "usage.json",
  "audit.json",
  "owner",
  "admin.key",
  "egress.json",
]);
export const availabilityPath = (
  file: string | undefined,
  others: readonly (string | undefined)[]
) => {
  if (file === undefined) {
    return;
  }
  const entry = lstatSync(file, { throwIfNoEntry: false });
  if (
    !path.isAbsolute(file) ||
    reserved.has(path.basename(file)) ||
    (entry !== undefined && (!entry.isFile() || entry.nlink !== 1))
  ) {
    throw new WatchUnavailable({ message: "Invalid supervisor sample path" });
  }
  const input = location(file);
  if (
    others.some((other) => other !== undefined && location(other) === input)
  ) {
    throw new WatchUnavailable({
      message: "Supervisor sample needs its own path",
    });
  }
  return input;
};
