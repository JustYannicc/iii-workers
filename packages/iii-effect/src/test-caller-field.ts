// The field the engine puts into a call's payload, as `testLayer` puts it there. iii 0.28.0:
//
// - `spawn_invoke_function` (engine/src/engine/mod.rs) writes the calling connection's id into every
//   payload that is an object, over one the caller sent. It does so for every connection alike: a
//   worker, the command line, a page of the console. A list, a text or null stays as it is.
// - An observer's activation (a cron tick, a queue or HTTP delivery, an observed event) comes from
//   the engine itself, without the field; one that was sent goes (`unstamped`,
//   engine/src/observer/dispatch.rs).
// - A function the worker hosts, called from inside it, runs in the same process (the SDK's
//   `invokeLocal`) and never meets the engine: it gets what was sent. With `dispatch: "remote"`, as
//   `raise` calls, it goes through the engine.
import { createHash } from "node:crypto";

import { Option, Predicate, Schema } from "effect";

import { ownerOfId } from "./owner-of-id.ts";
import type { Request } from "./service.ts";

/** The field, by the engine's name for it. */
const FIELD = "_caller_worker_id";

/** Whose name a call from outside any invocation goes by when the test names no caller. */
const UNNAMED = "a connection without a name";

/**
 * In tests only: a call whose metadata names `__test_connection` comes from the connection with that
 * id, for a function that asks the engine which worker a connection is.
 */
const TestConnection = Schema.Struct({
  __test_connection: Schema.NonEmptyString,
});
const connectionOf = (metadata: Request["metadata"]) =>
  Schema.decodeUnknownOption(TestConnection)(metadata).pipe(
    Option.map((named) => named.__test_connection)
  );

/** A made-up connection id, always the same for one caller, in the form the engine's have. */
const madeUpId = (caller: string) => {
  const hex = createHash("sha256").update(caller).digest("hex");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `4${hex.slice(13, 16)}`,
    `8${hex.slice(17, 20)}`,
    hex.slice(20, 32),
  ].join("-");
};

/** Who sends a call, as far as its payload depends on it. */
export interface Sender {
  /** The function whose invocation makes the call; undefined for one from outside any. */
  readonly from: string | undefined;
  /** Whether it arrives as an observer's activation. */
  readonly activation: boolean;
  /** The worker that calls; undefined when the test names none. */
  readonly worker: string | undefined;
}

/**
 * The connection the engine names for a call, in its payload and in the invocation alike. Undefined
 * where no connection makes it: an observer's activation, and a call that never meets the engine.
 */
export const connectionFor = (
  { dispatch, functionId, metadata }: Request,
  { activation, from, worker }: Sender
): string | undefined => {
  const inProcess =
    from !== undefined &&
    dispatch !== "remote" &&
    ownerOfId(from) === ownerOfId(functionId);
  return activation || inProcess
    ? undefined
    : Option.getOrElse(connectionOf(metadata), () =>
        madeUpId(worker ?? UNNAMED)
      );
};

/** The payload as the function gets it on an engine. */
export const asDelivered = (
  request: Request,
  sender: Sender
): Request["payload"] => {
  const { payload } = request;
  if (!Predicate.isObject(payload)) {
    return payload;
  }
  if (sender.activation) {
    const { [FIELD]: _sent, ...rest } = payload;
    return rest;
  }
  const connection = connectionFor(request, sender);
  return connection === undefined
    ? payload
    : { ...payload, [FIELD]: connection };
};
