// The parts of Miro's answers this worker reads, and how they become the contracts' shapes. Miro
// keeps a note's words as HTML; callers get plain text.
import { Schema } from "effect";

import type { Board, Item } from "./contracts.ts";

const text = Schema.optionalKey(Schema.NullOr(Schema.String));
const MiroSomeone = Schema.optionalKey(
  Schema.NullOr(Schema.Struct({ id: Schema.String, name: Schema.String }))
);

export const MiroBoard = Schema.Struct({
  createdAt: text,
  description: text,
  id: Schema.String,
  modifiedAt: text,
  name: Schema.String,
  owner: MiroSomeone,
  team: MiroSomeone,
  viewLink: text,
});

export const BoardPage = Schema.Struct({
  data: Schema.Array(MiroBoard),
  offset: Schema.optionalKey(Schema.Int),
  size: Schema.optionalKey(Schema.Int),
  total: Schema.optionalKey(Schema.Int),
});

export const MiroItem = Schema.Struct({
  createdAt: text,
  data: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({
        content: text,
        description: text,
        documentUrl: text,
        imageUrl: text,
        title: text,
        url: text,
      })
    )
  ),
  id: Schema.String,
  modifiedAt: text,
  parent: Schema.optionalKey(
    Schema.NullOr(Schema.Struct({ id: Schema.String }))
  ),
  position: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({
        x: Schema.optionalKey(Schema.Finite),
        y: Schema.optionalKey(Schema.Finite),
      })
    )
  ),
  type: Schema.String,
});

export const ItemPage = Schema.Struct({
  cursor: text,
  data: Schema.Array(MiroItem),
});

const NAMED: Readonly<Record<string, string>> = {
  amp: "&",
  apos: "'",
  gt: ">",
  lt: "<",
  nbsp: " ",
  quot: '"',
};

// `ref` is what sits between & and ;: a name, #<decimal> or #x<hex>.
const decode = (entity: string, ref: string) => {
  const lower = ref.toLowerCase();
  if (!lower.startsWith("#")) {
    return NAMED[lower] ?? entity;
  }
  const point = Number(
    lower.startsWith("#x") ? `0x${lower.slice(2)}` : lower.slice(1)
  );
  return Number.isInteger(point) && point > 0 && point <= 0x10_ff_ff
    ? String.fromCodePoint(point)
    : entity;
};

/** Miro's rich text as plain text: paragraphs and line breaks become new lines. */
export const plain = (html: string) =>
  html
    .replaceAll(/<br\s*\/?>|<\/(?:p|div|li|h[1-6])>/giu, "\n")
    .replaceAll(/<[^>]*>/gu, "")
    // One pass, so an escaped entity such as &amp;lt; stays &lt;.
    .replaceAll(/&(?<ref>#x[0-9a-f]+|#\d+|[a-z]+);/giu, decode)
    .replaceAll(/\n{2,}/gu, "\n")
    .trim();

const words = (...parts: readonly (string | null | undefined)[]) => {
  const found = parts
    .filter((part): part is string => typeof part === "string")
    .map(plain)
    .filter((part) => part !== "");
  return found.length === 0 ? null : found.join("\n");
};

export const board = (found: typeof MiroBoard.Type): Board => ({
  created_at: found.createdAt ?? null,
  description: found.description ?? "",
  id: found.id,
  modified_at: found.modifiedAt ?? null,
  name: found.name,
  owner: found.owner ?? null,
  team: found.team ?? null,
  view_link: found.viewLink ?? null,
});

export const item = (found: typeof MiroItem.Type): Item => {
  const data = found.data ?? {};
  const url = data.url ?? data.documentUrl ?? data.imageUrl ?? null;
  return {
    created_at: found.createdAt ?? null,
    id: found.id,
    modified_at: found.modifiedAt ?? null,
    parent_id: found.parent?.id ?? null,
    text:
      words(data.title, data.content, data.description) ??
      (found.type === "embed" ? url : null),
    type: found.type,
    url,
    x: found.position?.x ?? null,
    y: found.position?.y ?? null,
  };
};

const line = (it: Item) =>
  `- ${it.type.replaceAll("_", " ")}: ${(it.text ?? "(nothing written)").replaceAll("\n", " / ")}`;

/** A board as Markdown: what sits outside frames first, then a heading per frame. */
export const markdown = (name: string, items: readonly Item[]) => {
  const frames = items.filter((it) => it.type === "frame");
  const frameIds = new Set(frames.map((frame) => frame.id));
  const loose = items.filter(
    (it) =>
      it.type !== "frame" &&
      (it.parent_id === null || !frameIds.has(it.parent_id))
  );
  const sections = [
    `# ${name}`,
    ...(loose.length === 0 ? [] : [loose.map(line).join("\n")]),
    ...frames.map((frame) => {
      const inside = items.filter((it) => it.parent_id === frame.id);
      return [`## ${frame.text ?? "Untitled frame"}`, ...inside.map(line)].join(
        "\n"
      );
    }),
  ];
  return sections.join("\n\n");
};
