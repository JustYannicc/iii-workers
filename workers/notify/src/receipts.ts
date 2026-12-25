import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

import { Clock, Effect } from "effect";
import { CurrentInvocation, implement } from "iii-effect";

import { delivery, withdraw } from "./contracts.ts";
import { publish } from "./ntfy.ts";
import { refreshStatus } from "./status-change.ts";
import { lookup, replace } from "./store.ts";
import type { Row } from "./store.ts";

const runtimePath = (path: string) => {
  if (!path.startsWith("%t/")) {
    return path;
  }
  const uid = process.getuid?.();
  const runtime =
    process.env.XDG_RUNTIME_DIR ??
    (uid === undefined ? "" : `/run/user/${uid}`);
  return runtime.startsWith("/") ? `${runtime}/${path.slice(3)}` : "";
};
export const route = () => runtimePath(process.env.NOTIFY_NTFY_SOCKET ?? "");
export const generation = Effect.promise(async () => {
  const file = process.env.NOTIFY_NTFY_GENERATION_FILE;
  if (file === undefined) {
    return "";
  }
  const value = await readFile(runtimePath(file), "utf-8").catch(() => "");
  return /^[a-f0-9]{32}$/u.test(value) ? value : "";
});
export const receiptKey = (caller: string, id: string) =>
  createHash("sha256")
    .update(JSON.stringify([caller, id]))
    .digest("hex");

export const receiptLive = implement(delivery, ({ deliveryId }) =>
  Effect.gen(function* receipt() {
    const caller = (yield* CurrentInvocation)?.caller?.worker;
    if (caller === undefined || process.env.NOTIFY_BACKEND !== "ntfy") {
      return { status: "unknown_id" as const };
    }
    const row = yield* lookup(receiptKey(caller, deliveryId));
    if (row?.state !== "accepted") {
      return { status: "unknown_id" as const };
    }
    const instance = yield* generation;
    if (
      instance !== "" &&
      row.generation !== undefined &&
      row.generation !== "" &&
      row.generation !== instance
    ) {
      return { status: "possibly_lost" as const };
    }
    return { status: "accepted" as const };
  })
);

/** Asks the device to dismiss one it has. Says so in the row only once the service took that. */
export const retract = (row: Row, send = publish) =>
  Effect.gen(function* takeOffDevice() {
    const answer = yield* send(route(), { withdraw: row.receipt });
    const gone =
      answer.kind === "accepted" &&
      (yield* replace({ ...row, retry: 0, state: "withdrawn" }, row));
    return { status: gone ? ("withdrawn" as const) : ("unconfirmed" as const) };
  });

/** An attempt to send it may move the row meanwhile: read again and try as often. */
const TRIES = 3;

export const dismiss = (
  caller: string | undefined,
  id: string,
  send = publish
) =>
  Effect.gen(function* closeNotice() {
    if (caller === undefined) {
      return { status: "unknown_id" as const };
    }
    const now = yield* Clock.currentTimeMillis;
    // The key holds the caller's name, so nobody reaches another worker's notice.
    const key = receiptKey(caller, id);
    for (let tried = 0; tried < TRIES; tried += 1) {
      const found = yield* lookup(key);
      if (!found) {
        return { status: "unknown_id" as const };
      }
      if (found.state === "withdrawn") {
        return { status: "withdrawn" as const };
      }
      // What it was about is over: its words go, and iii stops showing it, whatever the device does.
      const { notice: _notice, payload: _payload, ...row } = found;
      if (found.state === "pending" || found.state === "expired") {
        if (yield* replace({ ...row, retry: 0, state: "withdrawn" }, found)) {
          return { status: "withdrawn" as const };
        }
        continue;
      }
      const over: Row = { ...row, over: found.over ?? now };
      if (yield* replace(over, found)) {
        // Only a confirmed receipt identifies a sequence. Never guess after a lost reply. One still
        // on its way is taken off the device by the attempt that sends it.
        return over.state === "accepted"
          ? yield* retract(over, send)
          : { status: "unconfirmed" as const };
      }
    }
    return { status: "unconfirmed" as const };
  }).pipe(Effect.ensuring(refreshStatus));

export const withdrawLive = implement(withdraw, ({ deliveryId }) =>
  Effect.gen(function* withdrawNotice() {
    if (process.env.NOTIFY_BACKEND !== "ntfy") {
      return { status: "unknown_id" as const };
    }
    return yield* dismiss(
      (yield* CurrentInvocation)?.caller?.worker,
      deliveryId
    );
  })
);
