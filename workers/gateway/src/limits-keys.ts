// The caller's client key for `GET /v1/iii/limits`: taken from where model calls carry it, checked
// by the proxy on `GET /v1/models` (whose answer is the key's visible models), and held to a rate.
// Only the key's SHA-256 is kept, and only for refused keys and the rate; a valid key is never
// cached, so a revoked one is refused on its next read.
import { createHash } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";

import { Effect, Option, Schema } from "effect";

import { dial, doorHeaders } from "./dial.ts";
import { header } from "./relay-headers.ts";
import type { Target } from "./relay.ts";

/** The key as the caller sent it, and the header it came in. */
export interface ClientKey {
  readonly digest: string;
  readonly header: "authorization" | "x-api-key";
  readonly sent: string;
}

const BEARER = /^bearer\s+(?<key>\S.*)$/iu;

/** The caller's key, from `Authorization: Bearer …` or else `x-api-key`; undefined for none. */
export const clientKeyOf = (req: IncomingMessage): ClientKey | undefined => {
  const authorization = header(req, "authorization");
  const bearer = BEARER.exec(authorization ?? "")?.groups?.key?.trim();
  const apiKey = header(req, "x-api-key")?.trim();
  const key = bearer === undefined || bearer === "" ? apiKey : bearer;
  if (key === undefined || key === "") {
    return undefined;
  }
  return {
    digest: createHash("sha256").update(key).digest("hex"),
    header: key === bearer ? "authorization" : "x-api-key",
    sent: key === bearer ? (authorization ?? "") : key,
  };
};

export interface KeyLimits {
  /** How long a key the proxy refused is refused here without asking it again. */
  readonly refusedMs: number;
  /** Reads a key may make in any minute. */
  readonly perMinute: number;
}

const MINUTE_MS = 60_000;
/** Five keys at the full per-key rate, or 150 devices polling at the pool's refresh interval. */
const CHECKS_PER_MINUTE = 300;
/** Past this many keys held, entries that no longer matter are swept out. */
const SWEEP_AT = 4096;

/** Drop expired times and, if full, give the seconds until the oldest leaves the window. */
const waitSeconds = (times: number[], limit: number, now: number) => {
  while (times[0] !== undefined && times[0] <= now - MINUTE_MS) {
    times.shift();
  }
  const [oldest] = times;
  return times.length >= limit && oldest !== undefined
    ? Math.max(1, Math.ceil((oldest + MINUTE_MS - now) / 1000))
    : undefined;
};

type Admission =
  | "check"
  | "refused"
  | { readonly wait: number; readonly why: string };

/** The door's upstream checks, and each key digest's reads and remembered refusal. */
export const keyGuard = (limits: KeyLimits) => {
  const checks: number[] = [];
  const reads = new Map<string, number[]>();
  const refused = new Map<string, number>();
  const sweep = (now: number) => {
    for (const [digest, times] of reads) {
      if ((times.at(-1) ?? 0) <= now - MINUTE_MS) {
        reads.delete(digest);
      }
    }
    for (const [digest, until] of refused) {
      if (until <= now) {
        refused.delete(digest);
      }
    }
  };
  return {
    /** Reserve a check before any I/O. A remembered refusal costs only a per-key read. */
    admit: (digest: string, now: number): Admission => {
      if (reads.size > SWEEP_AT || refused.size > SWEEP_AT) {
        sweep(now);
      }
      const recent = reads.get(digest) ?? [];
      const wait = waitSeconds(recent, limits.perMinute, now);
      if (wait !== undefined) {
        return { wait, why: "too many reads of the limits for this key" };
      }
      const remembered = (refused.get(digest) ?? 0) > now;
      if (!remembered) {
        const delay = waitSeconds(checks, CHECKS_PER_MINUTE, now);
        if (delay !== undefined) {
          return { wait: delay, why: "too many key checks for the limits" };
        }
        checks.push(now);
      }
      recent.push(now);
      reads.set(digest, recent);
      return remembered ? "refused" : "check";
    },
    refuse: (digest: string, now: number) => {
      refused.set(digest, now + limits.refusedMs);
    },
  };
};

export type KeyCheck =
  | { readonly visible: readonly string[] }
  | "refused"
  | "unavailable";

const ModelList = Schema.Struct({
  data: Schema.Array(Schema.Struct({ id: Schema.String })),
});
const decodeModels = Schema.decodeUnknownOption(
  Schema.fromJsonString(ModelList)
);

/** The most of a model list the door reads, and how long it waits for one. */
const MAX_BODY = 4 * 1024 * 1024;
const CHECK_MS = 10_000;

/**
 * Asks the proxy for the models of the caller's key, on a request the door builds: `GET
 * /v1/models` with the key in the header it came in, the caller's user agent (the proxy shapes
 * the list by it) and nothing else, on a connection of its own.
 */
export const checkKey = (
  target: Target,
  key: ClientKey,
  userAgent: string | undefined
) =>
  Effect.callback<KeyCheck>((resume) => {
    const send = target.url.protocol === "https:" ? httpsRequest : httpRequest;
    const headers = [
      "Host",
      target.url.host,
      "Accept",
      "application/json",
      ...doorHeaders(target),
    ];
    headers.push(
      key.header === "authorization" ? "Authorization" : "x-api-key",
      key.sent
    );
    if (userAgent !== undefined) {
      headers.push("User-Agent", userAgent);
    }
    const upstream = send({
      agent: false,
      headers,
      ...dial(target),
      method: "GET",
      path: "/v1/models",
      timeout: target.connectMs,
    });
    let settled = false;
    const done = (check: KeyCheck) => {
      clearTimeout(total);
      upstream.destroy();
      if (!settled) {
        settled = true;
        resume(Effect.succeed(check));
      }
    };
    const total = setTimeout(() => {
      done("unavailable");
    }, CHECK_MS);
    upstream.on("timeout", () => {
      done("unavailable");
    });
    upstream.on("error", () => {
      done("unavailable");
    });
    upstream.on("response", (answer) => {
      const status = answer.statusCode ?? 0;
      if (status === 401 || status === 403) {
        answer.resume();
        done("refused");
        return;
      }
      if (status < 200 || status >= 300) {
        answer.resume();
        done("unavailable");
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      answer.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > MAX_BODY) {
          done("unavailable");
          return;
        }
        chunks.push(chunk);
      });
      answer.on("error", () => {
        done("unavailable");
      });
      answer.on("end", () => {
        const list = decodeModels(Buffer.concat(chunks).toString("utf-8"));
        done(
          Option.isSome(list)
            ? { visible: list.value.data.map((model) => model.id) }
            : "unavailable"
        );
      });
    });
    upstream.end();
    return Effect.sync(() => {
      clearTimeout(total);
      upstream.destroy();
    });
  });
