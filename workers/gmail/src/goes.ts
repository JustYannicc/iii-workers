// What a change takes out of a draft that nothing gives back. Gmail replaces a draft's message and
// keeps no old one, and the worker hands back its headers and texts, but of a file only its name.
// https://developers.google.com/workspace/gmail/api/guides/drafts
import { createHash } from "node:crypto";

import {
  fileParts,
  fileSaid,
  htmlOf,
  isBesideText,
  isReadExactly,
  isText,
  typeOf,
} from "./body.ts";
import { header } from "./google.ts";
import type { Part } from "./google.ts";
import { fieldOf, isFile, treeOf } from "./mime-tree.ts";
import type { Node } from "./mime-tree.ts";
import { fromQuoted } from "./raw-head.ts";
import { showsId } from "./redraft.ts";

/** Everything in a draft beside its text, in its order: said as `before` says it. */
export const filesHeld = (payload: Part | undefined) => {
  const html = htmlOf(payload) ?? "";
  return fileParts(payload).map((part) => {
    const id = (header(part.headers ?? [], "Content-ID") ?? "")
      .trim()
      .replaceAll(/^<|>$/gu, "");
    return {
      in_text:
        typeOf(part).startsWith("image/") && id !== "" && showsId(html, id),
      name: fileSaid(part),
    };
  });
};

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/u;

/** A file's bytes; one written in a way that is not known here is only itself. */
const bytesOf = (node: Node) => {
  const how = (fieldOf(node, "content-transfer-encoding") ?? "").toLowerCase();
  if (how === "base64") {
    const written = node.body.replaceAll(/\s+/gu, "");
    if (BASE64.test(written)) {
      return Buffer.from(written, "base64");
    }
  }
  if (["", "7bit", "8bit", "binary"].includes(how)) {
    return Buffer.from(node.body, "latin1");
  }
  return how === "quoted-printable"
    ? Buffer.from(fromQuoted(node.body), "latin1")
    : Buffer.from(node.source, "latin1");
};

/** What asks for an answer, such as an invitation, is one only with the method its type names. */
const methodOf = (node: Node) =>
  /;\s*method\s*=\s*"?(?<method>[\w-]+)/iu
    .exec(fieldOf(node, "content-type") ?? "")
    ?.groups?.method?.toUpperCase() ?? "";

/** What a file is: its type and its bytes. The same bytes of another type open as something else. */
const contentOf = (node: Node) =>
  createHash("sha256")
    .update(`${node.type}\n${methodOf(node)}\n`)
    .update(bytesOf(node))
    .digest("hex");

/** The files of a message as it is written, in their order, each whole. */
const filesIn = (node: Node): readonly Node[] => {
  if (isFile(node)) {
    return [node];
  }
  return (node.parts ?? []).flatMap(filesIn);
};

/**
 * The files of a message, once every part of it as written, `node`, is accounted for by what Gmail
 * says of it, `part`: a file, which the draft's `files` name, or a text, which `before` hands back
 * to the letter. Null when any part is neither, or the two do not match: nobody can say then what
 * would go with it.
 */
const accounted = (node: Node, part: Part): readonly Node[] | null => {
  if (isBesideText(part)) {
    return isFile(node) ? [node] : null;
  }
  if (isFile(node)) {
    return null;
  }
  if (isText(part)) {
    return node.type === typeOf(part) && isReadExactly(part) ? [] : null;
  }
  const said = part.parts ?? [];
  if (node.parts?.length !== said.length) {
    return null;
  }
  const inside = node.parts.map((each, at) => {
    const same = said[at];
    return same === undefined ? null : accounted(each, same);
  });
  return inside.every((files) => files !== null) ? inside.flat() : null;
};

/**
 * The places, from 0 and as `filesHeld` has them, of the files of the message `old` that `next` does
 * not have: one given again with the same type and bytes is no loss. Null when nobody can say.
 */
export const placesGone = (
  old: string,
  payload: Part | undefined,
  next: string
): readonly number[] | null => {
  const files = payload === undefined ? null : accounted(treeOf(old), payload);
  if (files === null) {
    return null;
  }
  const there = new Set(filesIn(treeOf(next)).map(contentOf));
  return files.flatMap((node, at) => (there.has(contentOf(node)) ? [] : [at]));
};
