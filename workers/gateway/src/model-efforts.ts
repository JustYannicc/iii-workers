// Which effort levels the proxy knows for each model. Its Anthropic-format list leaves them out,
// and its Codex-format one (`?client_version=…`) fills a model it knows nothing of with a GPT
// model's levels. The list it gives Grok's client states a model's own levels, under the same ids
// and from the same registry entry as the Anthropic one, and none for a Claude model it knows none
// of (only a model of an OpenAI-compatible provider gets low, medium and high by default, so
// model-list.ts takes Anthropic's models alone). That client is told by `grok-shell` in the user
// agent; nothing else selects the format.
import { createHash } from "node:crypto";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";

import { Option, Schema } from "effect";

import { dial, DOOR_HEADER } from "./dial.ts";
import type { ClientKey } from "./limits-keys.ts";
import type { Target } from "./relay.ts";

/** The levels the proxy states, by model id; a model it states none for is not in it. */
export type Efforts = ReadonlyMap<string, readonly string[]>;

export interface EffortsTiming {
  /**
   * The most one read may take, connecting included. Claude Code gives up on the whole list after
   * three seconds.
   */
  readonly readMs: number;
  /** How long an answer is used for the same key and the same list. */
  readonly keepMs: number;
  /** How long after a failed read the next one waits. */
  readonly retryMs: number;
  readonly now: () => number;
}

export const EFFORTS_TIMING: EffortsTiming = {
  keepMs: 60_000,
  now: () => performance.now(),
  readMs: 1500,
  retryMs: 10_000,
};

/** The most of a model list the door holds: some thousands of models. */
export const MAX_LIST = 1024 * 1024;
/** Past this many keys the oldest answer goes. */
const MAX_KEPT = 256;

const USER_AGENT = "iii-gateway (model list format: grok-shell)";

const decode = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      data: Schema.Array(
        Schema.Struct({
          id: Schema.String,
          reasoning_efforts: Schema.optionalKey(
            Schema.Array(Schema.Struct({ value: Schema.String }))
          ),
        })
      ),
    })
  )
);

/**
 * The proxy's answer to one read, on a connection of its own; undefined for anything but a list.
 * The timer alone ends it in time: Node reports some endings, such as a switch of protocols, as
 * neither an answer nor an error.
 */
const read = async (target: Target, key: ClientKey, readMs: number) => {
  const { promise, resolve } = Promise.withResolvers<string | undefined>();
  const nothing = () => {
    resolve(undefined);
  };
  const bound = setTimeout(nothing, readMs);
  const send = target.url.protocol === "https:" ? httpsRequest : httpRequest;
  const upstream = send({
    agent: false,
    headers: {
      accept: "application/json",
      "accept-encoding": "identity",
      [key.header]: key.sent,
      "user-agent": USER_AGENT,
      ...(target.door?.key !== undefined && {
        [DOOR_HEADER]: target.door.key,
      }),
    },
    ...dial(target),
    method: "GET",
    path: "/v1/models",
  });
  upstream.on("error", nothing);
  upstream.on("upgrade", (_answer, socket) => {
    socket.destroy();
    nothing();
  });
  upstream.on("response", (answer) => {
    if (answer.statusCode !== 200) {
      nothing();
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    answer.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_LIST) {
        nothing();
        return;
      }
      chunks.push(chunk);
    });
    answer.on("end", () => {
      resolve(Buffer.concat(chunks).toString("utf-8"));
    });
    answer.on("error", nothing);
    answer.on("close", nothing);
  });
  upstream.end();
  try {
    return Option.getOrUndefined(decode(await promise));
  } finally {
    clearTimeout(bound);
    upstream.destroy();
  }
};

const readEfforts = async (
  target: Target,
  key: ClientKey,
  readMs: number
): Promise<Efforts | undefined> => {
  try {
    const list = await read(target, key, readMs);
    return (
      list &&
      new Map(
        list.data.map((model) => [
          model.id,
          (model.reasoning_efforts ?? []).map(({ value }) =>
            value.trim().toLowerCase()
          ),
        ])
      )
    );
  } catch {
    // The list then goes out as the proxy sent it: the same answer as for any other failure.
    return undefined;
  }
};

interface Kept {
  readonly list: string;
  readonly efforts: Promise<Efforts | undefined>;
  until: number;
}

/**
 * The levels for a caller's list, read with the caller's own key. An answer is kept in memory for
 * a minute under the key's SHA-256, so it serves that key alone, and only while the key's list
 * stays the same, so a model that has just appeared is asked about at once. Callers with the same
 * key and list share one read.
 */
export const effortsReader = (timing: EffortsTiming) => {
  const kept = new Map<string, Kept>();
  return async (target: Target, key: ClientKey, list: Buffer) => {
    const id = `${target.url.origin} ${key.digest}`;
    const digest = createHash("sha256").update(list).digest("hex");
    const known = kept.get(id);
    if (known?.list === digest && timing.now() < known.until) {
      return await known.efforts;
    }
    const entry: Kept = {
      efforts: readEfforts(target, key, timing.readMs),
      list: digest,
      until: timing.now() + timing.keepMs,
    };
    kept.delete(id);
    kept.set(id, entry);
    if (kept.size > MAX_KEPT) {
      const oldest = kept.keys().next().value;
      if (oldest !== undefined) {
        kept.delete(oldest);
      }
    }
    const efforts = await entry.efforts;
    if (efforts === undefined) {
      entry.until = timing.now() + timing.retryMs;
    }
    return efforts;
  };
};
