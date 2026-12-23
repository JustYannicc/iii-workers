// The one answer the front door changes: Anthropic's `GET /v1/models`, whose models get the
// `capabilities` Anthropic's own API states and the proxy leaves out, as far as the proxy knows
// them. Clients read a model's effort levels there. The fields are written into the proxy's own
// text, so every other byte of the list stays as it was, and a list the door cannot read or knows
// nothing about goes out untouched.
import { isUtf8 } from "node:buffer";
import type { IncomingMessage, ServerResponse } from "node:http";

import { Option, Schema } from "effect";

import { clientKeyOf } from "./limits-keys.ts";
import { EFFORTS_TIMING, effortsReader, MAX_LIST } from "./model-efforts.ts";
import type { EffortsTiming } from "./model-efforts.ts";
import { header, passOn, pathOf } from "./relay-headers.ts";
import type { Target } from "./relay.ts";

/** The levels Anthropic's format has a field for. */
const LEVELS = ["low", "medium", "high", "xhigh", "max"] as const;

/** Whether the proxy answers `req` with its Anthropic-format list, by the proxy's own rules. */
const asksForList = (req: IncomingMessage) => {
  if (req.method !== "GET" || pathOf(req.url) !== "/v1/models") {
    return false;
  }
  const query = new URLSearchParams((req.url ?? "").split("?")[1]);
  const agent = header(req, "user-agent") ?? "";
  return (
    !query.has("client_version") &&
    !agent.toLowerCase().includes("grok-shell") &&
    ((header(req, "anthropic-version") ?? "") !== "" ||
      agent.startsWith("claude-cli"))
  );
};

const isPlainJson = (answer: IncomingMessage) =>
  answer.statusCode === 200 &&
  /^application\/json\s*(?:;|$)/iu.test(answer.headers["content-type"] ?? "") &&
  ["", "identity"].includes(
    (answer.headers["content-encoding"] ?? "").trim().toLowerCase()
  );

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
const decodeName = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.String)
);

/**
 * Where each object of the top-level `data` array ends (its closing brace). For JSON that has been
 * parsed already: strings are the only place a bracket means nothing.
 */
const rowEnds = (text: string) => {
  const ends: number[] = [];
  let depth = 0;
  let quoted = false;
  let start = 0;
  let name = "";
  let inData = false;
  for (let at = 0; at < text.length; at += 1) {
    const ch = text[at];
    if (quoted) {
      if (ch === "\\") {
        at += 1;
      } else if (ch === '"') {
        quoted = false;
        if (depth === 1) {
          name = text.slice(start, at + 1);
        }
      }
    } else if (ch === '"') {
      quoted = true;
      start = at;
    } else if (ch === "{" || ch === "[") {
      depth += 1;
      if (depth === 2) {
        inData = ch === "[" && decodeName(name) === "data";
      }
    } else if (ch === "}" || ch === "]") {
      if (depth === 3 && inData) {
        ends.push(at);
      }
      depth -= 1;
    }
  }
  return ends;
};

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

/**
 * What the proxy's levels say in Anthropic's words; undefined when they say nothing there. The
 * proxy's list of levels is complete, so one it leaves out is not supported. It sends a model that
 * has levels `thinking: {"type": "adaptive"}`. What it does not tell (the other thinking types,
 * images, batches, …) is left out, which readers take as unknown.
 */
const capabilitiesOf = (levels: readonly string[] | undefined) => {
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

/** Headers that describe the exact bytes of a body, which a changed one no longer has. */
const OF_THE_BODY = new Set([
  "content-digest",
  "content-length",
  "content-md5",
  "digest",
  "etag",
  "repr-digest",
]);

const headersFor = (answer: IncomingMessage, length: number) => {
  const raw = passOn(answer.rawHeaders);
  const kept: string[] = [];
  for (let i = 0; i + 1 < raw.length; i += 2) {
    const name = raw[i] ?? "";
    if (!OF_THE_BODY.has(name.toLowerCase())) {
      kept.push(name, raw[i + 1] ?? "");
    }
  }
  return [...kept, "Content-Length", String(length)];
};

export const modelLists = (timing: EffortsTiming = EFFORTS_TIMING) => {
  const effortsFor = effortsReader(timing);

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
      const capabilities = capabilitiesOf(efforts?.get(id));
      if (capabilities !== undefined) {
        text += `${list.text.slice(from, end)},"capabilities":${JSON.stringify(capabilities)}`;
        from = end;
      }
    }
    return from === 0 ? undefined : Buffer.from(text + list.text.slice(from));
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
    if (!asksForList(req) || !isPlainJson(answer)) {
      return;
    }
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
      if (size > MAX_LIST) {
        answer.off("data", keep);
        release();
        answer.pipe(res);
      }
    };
    const send = async () => {
      const changed = await withCapabilities(
        req,
        target,
        Buffer.concat(chunks)
      );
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
        headersFor(answer, changed.length)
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
