// A message as it is written, taken apart without changing a byte, so that a part or a header can go
// into another message as it is. Every character stands for one byte (latin1).
// MIME parts: https://www.rfc-editor.org/rfc/rfc2046#section-5.1

/** One header of a message or a part: its name in small letters, and its lines as written. */
interface Field {
  readonly name: string;
  readonly written: string;
}

export interface Node {
  readonly body: string;
  /** What stands between its parts; null for one that holds none. */
  readonly boundary: string | null;
  readonly fields: readonly Field[];
  /** The parts inside; null for one that holds none, or that cannot be taken apart. */
  readonly parts: readonly Node[] | null;
  /** All of it as written. */
  readonly source: string;
  /** Its type in small letters, such as text/plain. */
  readonly type: string;
}

const CRLF = "\r\n";
// A tree deeper than this is no real message.
const MOST_DEPTH = 32;

export const fieldOf = ({ fields }: Pick<Node, "fields">, name: string) =>
  fields
    .find((field) => field.name === name)
    ?.written.replace(/^[^:]*:/u, "")
    .replaceAll(/\r?\n(?=[ \t])/gu, "")
    .trim();

const fieldsIn = (head: string): readonly Field[] =>
  head.split(/\r?\n(?![ \t])/u).flatMap((written) => {
    const colon = written.indexOf(":");
    return colon <= 0
      ? []
      : [{ name: written.slice(0, colon).trim().toLowerCase(), written }];
  });

/** What stands between the lines of a boundary; null when the last of them is missing. */
const between = (body: string, boundary: string) => {
  const pieces: string[] = [];
  let piece: string[] | null = null;
  for (const line of body.split("\n")) {
    const plain = line.trimEnd();
    const isLast = plain === `--${boundary}--`;
    if (isLast || plain === `--${boundary}`) {
      if (piece !== null) {
        // The line end before a boundary belongs to the boundary.
        pieces.push(piece.join("\n").replace(/\r$/u, ""));
      }
      if (isLast) {
        return pieces;
      }
      piece = [];
    } else {
      piece?.push(line);
    }
  }
  return null;
};

/** A message or a part of one, and the parts inside it. */
export const treeOf = (source: string, depth = 0): Node => {
  // A part may begin with its body, after an empty line.
  const end = /^\r?\n|\r?\n\r?\n/u.exec(source);
  const head = end === null ? source : source.slice(0, end.index);
  const body = end === null ? "" : source.slice(end.index + end[0].length);
  const fields = fieldsIn(head);
  const content = fieldOf({ fields }, "content-type") ?? "text/plain";
  const type = (content.split(";")[0] ?? "").trim().toLowerCase();
  const boundary =
    /;\s*boundary\s*=\s*(?:"(?<quoted>[^"]+)"|(?<bare>[^\s;]+))/iu.exec(
      content
    )?.groups;
  const named = boundary?.quoted ?? boundary?.bare;
  const pieces =
    type.startsWith("multipart/") && named !== undefined && depth < MOST_DEPTH
      ? between(body, named)
      : null;
  return {
    body,
    boundary: pieces === null ? null : (named ?? null),
    fields,
    parts: pieces?.map((each) => treeOf(each, depth + 1)) ?? null,
    source,
    type,
  };
};

/** A part made of several with others in the place of its own, its headers `fields` as they are. */
export const holding = (
  { boundary }: Node,
  fields: readonly Field[],
  parts: readonly string[]
) =>
  [
    ...fields.map(({ written }) => written),
    "",
    ...parts.flatMap((part) => [`--${boundary ?? ""}`, part]),
    `--${boundary ?? ""}--`,
    "",
  ].join(CRLF);

/** The headers that say what a part's content is. */
export const contentFields = ({ fields }: Node) =>
  fields.filter(({ name }) => name.startsWith("content-"));

/** A message's content as a part: what its headers say of it, and its body. */
export const contentIn = (node: Node) =>
  [...contentFields(node).map(({ written }) => written), "", node.body].join(
    CRLF
  );

export const isMultipart = (node: Node) => node.type.startsWith("multipart/");

/** Whether a part is a file to whoever gets the mail; one made of several is when it has a name. */
export const isFile = (node: Node) =>
  !(isMultipart(node) || ["text/html", "text/plain"].includes(node.type)) ||
  /^attachment/iu.test(fieldOf(node, "content-disposition") ?? "") ||
  ["content-disposition", "content-type"].some((name) =>
    /;\s*(?:file)?name(?:\*\d*\*?)?\s*=/iu.test(fieldOf(node, name) ?? "")
  );
