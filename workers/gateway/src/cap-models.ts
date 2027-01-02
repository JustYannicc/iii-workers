// Keep each permitted row, including client instructions and fields the door
// doesn't know yet. Only model offers, Anthropic aliases and the door's usual
// list edits can change it. Prose in a description or instructions stays.
import { Option, Schema } from "effect";

export type ListFormat = "codex" | "openai" | "anthropic" | "grok";
const record = Schema.Record(Schema.String, Schema.Unknown);
const isObject = Schema.is(record);
const isName = Schema.is(Schema.NonEmptyString);
interface Model {
  readonly id: string;
  readonly row: typeof record.Type;
}
const decode = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Unknown)
);
const isRows = Schema.is(Schema.Array(Schema.Unknown));

const rowsOf = (text: string, format: ListFormat) => {
  const list = Option.getOrUndefined(decode(text));
  if (!isObject(list)) {
    return;
  }
  const rows = format === "codex" ? list.models : list.data;
  if (!isRows(rows)) {
    return;
  }
  const field = format === "codex" ? "slug" : "id";
  const readable: Model[] = [];
  for (const row of rows) {
    if (isObject(row)) {
      const id = row[field];
      if (isName(id)) {
        readable.push({ id, row });
      }
    }
  }
  // The visibility and dictation edits need readable IDs on every row.
  const plain =
    readable.length === rows.length
      ? text
      : JSON.stringify({
          ...list,
          [format === "codex" ? "models" : "data"]: readable.map(
            ({ row }) => row
          ),
        });
  return { plain, readable };
};

// CLIProxyAPI's EnsureClaudeModelIDPrefix reverses the original by Unicode
// code point. A display name is never evidence of a model's identity.
const PREFIX = "claude-fable-5-dd-";
const realId = (id: string) => {
  if (!id.startsWith(PREFIX)) {
    return id;
  }
  const points = [];
  for (const point of id.slice(PREFIX.length)) {
    points.push(point);
  }
  return points.toReversed().join("");
};

// Codex also sends availability notices with only a promotional message.
// Recognize whole catalogue names there, never a prefix of another ID.
const part = /[\p{L}\p{N}_-]/u;
const namesModel = (message: string, name: string) => {
  let at = message.indexOf(name);
  while (at !== -1) {
    if (
      !part.test(message[at - 1] ?? "") &&
      !part.test(message[at + name.length] ?? "")
    ) {
      return true;
    }
    at = message.indexOf(name, at + name.length);
  }
  return false;
};

const offersFor = (rows: readonly Model[], allowed: ReadonlySet<string>) => {
  const hidden = new Set<string>();
  for (const { id, row } of rows) {
    if (!allowed.has(id)) {
      hidden.add(id);
      if (isName(row.display_name)) {
        hidden.add(row.display_name);
      }
    }
  }
  const names = [...hidden];
  return (row: Model["row"]) => {
    const kept = { ...row };
    for (const field of [
      "upgrade",
      "availability_nux",
      "auto_review_model_override",
    ]) {
      const offer = row[field];
      const target = isObject(offer)
        ? (offer.model ?? offer.model_id ?? offer.slug ?? offer.id)
        : offer;
      if (isName(target) && !allowed.has(target)) {
        kept[field] = null;
      } else if (
        field === "availability_nux" &&
        isObject(offer) &&
        target === undefined
      ) {
        const { message } = offer;
        if (
          isName(message) &&
          names.some((name) => namesModel(message, name))
        ) {
          kept[field] = null;
        }
      }
    }
    return kept;
  };
};

export const allowedList = async (
  text: string,
  format: ListFormat,
  models: readonly string[],
  edit: (plain: Buffer) => Promise<Buffer | undefined>
) => {
  const list = rowsOf(text, format);
  if (!list) {
    return;
  }
  const changed = await edit(Buffer.from(list.plain));
  const rows =
    changed === undefined
      ? list.readable
      : rowsOf(changed.toString(), format)?.readable;
  if (rows === undefined) {
    return;
  }
  const allowed = new Set(models);
  const identified =
    format === "anthropic"
      ? rows.map(({ id, row }) => ({ id: realId(id), row }))
      : rows;
  const keep = offersFor(identified, allowed);
  const selected = identified.filter(({ id }) => allowed.has(id));
  if (format === "codex") {
    return { models: selected.map(({ row }) => keep(row)) };
  }
  const data = selected.map(({ id, row }) => ({ ...keep(row), id }));
  return format === "anthropic"
    ? {
        data,
        first_id: data[0]?.id ?? "",
        last_id: data.at(-1)?.id ?? "",
        has_more: false,
      }
    : { object: "list", data };
};
