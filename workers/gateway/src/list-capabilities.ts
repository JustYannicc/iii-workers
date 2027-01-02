import { isUtf8 } from "node:buffer";
import type { IncomingMessage } from "node:http";

import { Option, Schema } from "effect";

import { clientKeyOf } from "./limits-keys.ts";
import { rowEnds } from "./list-rows.ts";
import { effortsReader } from "./model-efforts.ts";
import type { EffortsTiming } from "./model-efforts.ts";
import type { Target } from "./relay.ts";

/** The levels Anthropic's format has a field for. */
const LEVELS = ["low", "medium", "high", "xhigh", "max"] as const;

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

export const capabilitiesReader = (timing: EffortsTiming) => {
  const effortsFor = effortsReader(timing);
  return async (req: IncomingMessage, target: Target, body: Buffer) => {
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
};
