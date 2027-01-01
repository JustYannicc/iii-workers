// The one kind of answer the front door changes. Anthropic's `GET /v1/models`, whose models get the
// `capabilities` Anthropic's own API states and the proxy leaves out, as far as they are known here.
// Clients read there whether a model takes pictures and which effort levels it has. The fields are
// written into the proxy's own text, so every other byte of the list stays as it was, and a list the
// door cannot read or knows nothing about goes out untouched. In OpenAI's format it only adds its own model, when that is on,
// and in Codex's it hides the models that are not for chatting (not-for-chat.ts).
import { isUtf8 } from "node:buffer";
import type { IncomingMessage, ServerResponse } from "node:http";

import { Option, Schema } from "effect";

import { withCleanupModel } from "./cleanup-list.ts";
import { clientKeyOf } from "./limits-keys.ts";
import { isListEncoding } from "./list-encoding.ts";
import { rowEnds } from "./list-rows.ts";
import { EFFORTS_TIMING, effortsReader, MAX_LIST } from "./model-efforts.ts";
import type { EffortsTiming } from "./model-efforts.ts";
import type { Hider } from "./not-for-chat.ts";
import { header, passOn, pathOf } from "./relay-headers.ts";
import type { Target } from "./relay.ts";

/** The most of a Codex-format list the door holds. Each row has instructions, so a hundred are 1 MiB. */
const MAX_CODEX_LIST = 8 * MAX_LIST;

/** The levels Anthropic's format has a field for. */
const LEVELS = ["low", "medium", "high", "xhigh", "max"] as const;

/** The format of the list the proxy answers `req` with, by the proxy's own rules. */
const listFormat = (req: IncomingMessage) => {
  if (req.method !== "GET" || pathOf(req.url) !== "/v1/models") {
    return;
  }
  const query = new URLSearchParams((req.url ?? "").split("?")[1]);
  const agent = header(req, "user-agent") ?? "";
  if (agent.toLowerCase().includes("grok-shell")) {
    return;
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

const decodeList = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      data: Schema.Array(Schema.Record(Schema.String, Schema.Unknown)),
      has_more: Schema.Boolean,
    })
  )
);
/**
 * A Claude model, by the owner the proxy gives it. The id cannot tell: another vendor's model may
 * be given a `claude-` alias, and the proxy assumes levels for those of an OpenAI-compatible
 * provider, whose owner is the provider's name.
 */
const isClaude = Schema.is(
  Schema.Struct({ id: Schema.String, owned_by: Schema.Literal("anthropic") })
);

/** A list in Anthropic's format, with the Claude models that state no capabilities, and their ends. */
const listOf = (body: Buffer) => {
  if (!isUtf8(body)) {
    return;
  }
  const text = body.toString("utf-8");
  const list = Option.getOrUndefined(decodeList(text));
  if (list === undefined) {
    return;
  }
  const ends = rowEnds(text);
  // They differ when `data` is there twice; which one a client reads is not the door's to say.
  if (list.data.length !== ends.length) {
    return;
  }
  const open: { id: string; end: number }[] = [];
  for (const [index, row] of list.data.entries()) {
    const end = ends[index];
    if (isClaude(row) && !("capabilities" in row) && end !== undefined) {
      open.push({ end, id: row.id });
    }
  }
  return { open, text };
};

/** Claude up to generation 3, all retired: what those take is left unsaid. */
const isOldClaude = (id: string) =>
  /^claude-(?:instant|v?[1-3])(?!\d)/iu.test(id);

/**
 * What the proxy's levels say in Anthropic's words; undefined when they say nothing there. The
 * proxy's list of levels is complete, so one it leaves out is not supported. It sends a model that
 * has levels `thinking: {"type": "adaptive"}`.
 */
const effortsIn = (levels: readonly string[] | undefined) => {
  if (levels === undefined || !LEVELS.some((level) => levels.includes(level))) {
    return;
  }
  const effort = LEVELS.map(
    (level) => [level, { supported: levels.includes(level) }] as const
  );
  return {
    effort: { supported: true, ...Object.fromEntries(effort) },
    thinking: { supported: true, types: { adaptive: { supported: true } } },
  };
};

/**
 * What is known of a Claude model; undefined for nothing. Pictures come from Anthropic's own pages,
 * by which every model since generation 4 takes them, and not from the proxy, which does not say:
 * a client that takes a missing field for a no leaves pictures out. What nobody tells here (the other
 * thinking types, PDFs, batches, …) is left out, which readers take as unknown.
 */
const capabilitiesOf = (
  id: string,
  levels: readonly string[] | undefined
): object | undefined => {
  const efforts = effortsIn(levels);
  return isOldClaude(id)
    ? efforts
    : { ...efforts, image_input: { supported: true } };
};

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
  const effortsFor = effortsReader(timing);

  /** Whether the door may add to `answer`, by its format. */
  const mayAdd = (req: IncomingMessage, answer: IncomingMessage) => {
    const format = listFormat(req);
    const encoding = encodingOf(answer);
    if (format === undefined || !isJson(answer)) {
      return false;
    }
    if (format === "anthropic") {
      return ["", "identity"].includes(encoding);
    }
    const adds = format === "codex" ? hider?.() !== undefined : cleanupListed();
    return adds && isListEncoding(encoding);
  };

  const withCapabilities = async (
    req: IncomingMessage,
    target: Target,
    body: Buffer
  ) => {
    const key = clientKeyOf(req);
    const list = listOf(body);
    if (key === undefined || list === undefined || list.open.length === 0) {
      return;
    }
    const efforts = await effortsFor(target, key, body);
    let text = "";
    let from = 0;
    for (const { end, id } of list.open) {
      const capabilities = capabilitiesOf(id, efforts?.get(id));
      if (capabilities !== undefined) {
        text += `${list.text.slice(from, end)},"capabilities":${JSON.stringify(capabilities)}`;
        from = end;
      }
    }
    return from === 0 ? undefined : Buffer.from(text + list.text.slice(from));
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
    return format === "codex"
      ? hider?.()?.(body, encoding, MAX_CODEX_LIST)
      : withCleanupModel(body, encoding, MAX_LIST);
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

  return { hold };
};

export type ModelLists = ReturnType<typeof modelLists>;
