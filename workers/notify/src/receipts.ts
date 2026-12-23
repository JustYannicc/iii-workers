import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

import { Effect } from "effect";
import { CurrentInvocation, implement } from "iii-effect";

import { delivery, withdraw } from "./contracts.ts";
import { publish } from "./ntfy.ts";
import { refreshStatus } from "./status-change.ts";
import { lookup, replace } from "./store.ts";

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

export const dismiss = (
  caller: string | undefined,
  id: string,
  send = publish
) =>
  Effect.gen(function* closeNotice() {
    if (caller !== "inbox") {
      return { status: "unknown_id" as const };
    }
    const row = yield* lookup(receiptKey(caller, id));
    if (!row) {
      return { status: "unknown_id" as const };
    }
    if (row.state === "withdrawn") {
      return { status: "withdrawn" as const };
    }
    // Only a confirmed receipt identifies a sequence. Never guess after a lost reply.
    if (row.state === "unknown") {
      return { status: "unconfirmed" as const };
    }
    if (row.state === "accepted") {
      const answer = yield* send(route(), { withdraw: row.receipt });
      if (answer.kind !== "accepted") {
        return { status: "unconfirmed" as const };
      }
    }
    const changed = yield* replace(
      { ...row, state: "withdrawn", retry: 0 },
      row
    );
    return {
      status: changed ? ("withdrawn" as const) : ("unconfirmed" as const),
    };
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
