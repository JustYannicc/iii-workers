// Shape each format as its client expects. Only an uncapped key may fall
// back to the original bytes when the answer cannot be changed.
import type { IncomingMessage, ServerResponse } from "node:http";

import { holdCappedList } from "./cap-list-answer.ts";
import { withCleanupModel } from "./cleanup-list.ts";
import { capabilitiesReader } from "./list-capabilities.ts";
import { isListEncoding } from "./list-encoding.ts";
import { EFFORTS_TIMING, MAX_LIST } from "./model-efforts.ts";
import type { EffortsTiming } from "./model-efforts.ts";
import type { Hider } from "./not-for-chat.ts";
import { header, passOn, pathOf } from "./relay-headers.ts";
import type { Target } from "./relay.ts";

/** The most of a Codex-format list the door holds. Each row has instructions, so a hundred are 1 MiB. */
const MAX_CODEX_LIST = 8 * MAX_LIST;

/** The format of the list the proxy answers `req` with, by the proxy's own rules. */
const listFormat = (req: IncomingMessage) => {
  if (req.method !== "GET" || pathOf(req.url) !== "/v1/models") {
    return;
  }
  const query = new URLSearchParams((req.url ?? "").split("?")[1]);
  const agent = header(req, "user-agent") ?? "";
  if (agent.toLowerCase().includes("grok-shell")) {
    return "grok";
  }
  if (query.has("client_version")) {
    return "codex";
  }
  return (header(req, "anthropic-version") ?? "") !== "" ||
    agent.startsWith("claude-cli")
    ? "anthropic"
    : "openai";
};

const encodingOf = (answer: IncomingMessage) =>
  (answer.headers["content-encoding"] ?? "").trim().toLowerCase();

const isJson = (answer: IncomingMessage) =>
  answer.statusCode === 200 &&
  /^application\/json\s*(?:;|$)/iu.test(answer.headers["content-type"] ?? "");

/** Headers that describe the exact bytes of a body, which a changed one no longer has. */
const OF_THE_BODY = new Set([
  "content-digest",
  "content-encoding",
  "content-length",
  "content-md5",
  "digest",
  "etag",
  "repr-digest",
]);

const headersFor = (answer: IncomingMessage, length: number, encoding = "") => {
  const raw = passOn(answer.rawHeaders);
  const kept: string[] = [];
  for (let i = 0; i + 1 < raw.length; i += 2) {
    const name = raw[i] ?? "";
    if (!OF_THE_BODY.has(name.toLowerCase())) {
      kept.push(name, raw[i + 1] ?? "");
    }
  }
  if (encoding !== "") {
    kept.push("Content-Encoding", encoding);
  }
  return [...kept, "Content-Length", String(length)];
};

/**
 * `cleanupListed` says whether the door's own model (cleanup-door.ts) goes into the lists, `hider`
 * what hides the models that are not for chatting, if any are named.
 */
export const modelLists = (
  timing: EffortsTiming = EFFORTS_TIMING,
  cleanupListed: () => boolean = () => false,
  hider?: () => Hider | undefined
) => {
  const withCapabilities = capabilitiesReader(timing);

  /** Whether the door may add to `answer`, by its format. */
  const mayAdd = (req: IncomingMessage, answer: IncomingMessage) => {
    const format = listFormat(req);
    const encoding = encodingOf(answer);
    if (format === undefined || format === "grok" || !isJson(answer)) {
      return false;
    }
    if (format === "anthropic") {
      return ["", "identity"].includes(encoding);
    }
    const adds = format === "codex" ? hider?.() !== undefined : cleanupListed();
    return adds && isListEncoding(encoding);
  };

  /** The list as the caller gets it; undefined when it goes out as it came. */
  const changedList = async (
    req: IncomingMessage,
    target: Target,
    body: Buffer,
    encoding: string
  ) => {
    const format = listFormat(req);
    if (format === "anthropic") {
      return await withCapabilities(req, target, body);
    }
    if (format === "codex") {
      return hider?.()?.(body, encoding, MAX_CODEX_LIST);
    }
    return withCleanupModel(body, encoding, MAX_LIST);
  };

  /**
   * Holds the proxy's `answer` when it is a list the door may add to, and sends it once it is
   * whole. Undefined for any other answer, which the caller relays. `untouched` writes the
   * proxy's own head; `waiting` is called when the proxy's last byte is in, and `sending` when
   * the caller's first goes out. The returned function lets go of what is held, as it came, for
   * an answer that breaks off: it calls `sent` once that has gone out, and says whether anything
   * was still held.
   */
  const hold = (
    {
      answer,
      req,
      res,
      target,
    }: {
      readonly answer: IncomingMessage;
      readonly req: IncomingMessage;
      readonly res: ServerResponse;
      readonly target: Target;
    },
    {
      sending,
      untouched,
      waiting,
    }: {
      readonly sending: () => void;
      readonly untouched: () => void;
      readonly waiting: () => void;
    }
  ) => {
    if (!mayAdd(req, answer)) {
      return;
    }
    const format = listFormat(req);
    const most = format === "codex" ? MAX_CODEX_LIST : MAX_LIST;
    const encoding = encodingOf(answer);
    const chunks: Buffer[] = [];
    let size = 0;
    let released = false;
    const release = (sent?: () => void) => {
      if (released) {
        return false;
      }
      released = true;
      untouched();
      const last = chunks.pop();
      for (const chunk of chunks) {
        res.write(chunk);
      }
      if (last === undefined) {
        sent?.();
      } else {
        res.write(last, () => sent?.());
      }
      return true;
    };
    const keep = (chunk: Buffer) => {
      chunks.push(chunk);
      size += chunk.length;
      if (size > most) {
        answer.off("data", keep);
        release();
        answer.pipe(res);
      }
    };
    const send = async () => {
      const body = Buffer.concat(chunks);
      const changed = await changedList(req, target, body, encoding);
      if (released || res.destroyed) {
        return;
      }
      sending();
      if (changed === undefined) {
        release();
        res.end();
        return;
      }
      released = true;
      res.writeHead(
        200,
        answer.statusMessage,
        headersFor(answer, changed.length, format === "codex" ? encoding : "")
      );
      res.end(changed);
    };
    answer.on("data", keep);
    answer.on("end", () => {
      if (!released) {
        waiting();
        void send();
      }
    });
    return release;
  };

  const forKey = (models: readonly string[] | undefined) => {
    if (models === undefined) {
      return { hold };
    }
    return {
      limited: (
        req: IncomingMessage,
        res: ServerResponse,
        target: Target,
        answer: IncomingMessage,
        touch: () => void,
        fail: () => void
      ) => {
        const format = listFormat(req);
        if (!format || !isJson(answer)) {
          fail();
          return;
        }
        holdCappedList(
          {
            answer,
            res,
            format,
            models,
            most: format === "codex" ? MAX_CODEX_LIST : MAX_LIST,
            encoding: encodingOf(answer),
            edit: async (body) =>
              format === "grok" || (format === "openai" && !cleanupListed())
                ? undefined
                : await changedList(req, target, body, ""),
          },
          touch
        );
      },
    };
  };
  return { hold, forKey };
};

export type ModelLists = ReturnType<ReturnType<typeof modelLists>["forKey"]>;
