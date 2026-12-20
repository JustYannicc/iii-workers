// Use the workspace's JSX parser for structure only. It never runs JS, resolves
// XML entities or loads external documents. No source attributes are spread into React.
import { parseExpression } from "@babel/parser";
import type { JSXElement } from "@babel/types";

const ELEMENTS = new Set([
  "svg",
  "g",
  "path",
  "desc",
  "defs",
  "clipPath",
  "mask",
  "circle",
  "rect",
  "linearGradient",
  "radialGradient",
  "stop",
  "filter",
  "feFlood",
  "feBlend",
  "feGaussianBlur",
]);

const attributes = (node: JSXElement) => {
  const values = new Map<string, string>();
  for (const attr of node.openingElement.attributes) {
    if (attr.type !== "JSXAttribute" || attr.value?.type !== "StringLiteral") {
      throw new Error("Only literal SVG attributes are allowed");
    }
    const name =
      attr.name.type === "JSXIdentifier"
        ? attr.name.name
        : `${attr.name.namespace.name}:${attr.name.name.name}`;
    const { value } = attr.value;
    if (
      values.has(name) ||
      /^on/iu.test(name) ||
      (/^(?:xlink:)?href$/iu.test(name) && !/^#[\w-]+$/u.test(value)) ||
      (/url\s*\(/iu.test(value) &&
        (name === "style" || !/^url\(#[\w-]+\)$/u.test(value)))
    ) {
      throw new Error(`Refused SVG attribute ${name}`);
    }
    values.set(name, value);
  }
  return values;
};

export interface SourcePath {
  readonly path: string;
  readonly fill: string;
  readonly evenOdd: boolean;
}

// Keep paths in document order, including silhouettes used as masks. The
// per-mark selection chooses which of those paths to paint and drops effects.
const collect = (node: JSXElement, inherited: string, paths: SourcePath[]) => {
  const { name } = node.openingElement;
  if (name.type !== "JSXIdentifier" || !ELEMENTS.has(name.name)) {
    throw new Error("Refused SVG element");
  }
  const attrs = attributes(node);
  const fill = attrs.get("fill") ?? inherited;
  if (name.name === "path") {
    const path = attrs.get("d")?.trim();
    if (
      path === undefined ||
      !/^[Mm][MmZzLlHhVvCcSsQqTtAaEe\d.,+\s-]+$/u.test(path)
    ) {
      throw new Error("Invalid SVG path data");
    }
    paths.push({ path, fill, evenOdd: attrs.get("fill-rule") === "evenodd" });
  }
  for (const child of node.children) {
    if (child.type === "JSXElement") {
      collect(child, fill, paths);
    } else if (child.type !== "JSXText") {
      throw new Error("Refused non-static SVG content");
    }
  }
};

// Todoist has the SVG 1.1 public doctype. Discard that fixed preamble
// before parsing. Nothing can request the DTD.
const PREAMBLE =
  /^<\?xml version="1\.0" encoding="UTF-8" standalone="no" \?>\s*<!DOCTYPE svg PUBLIC "-\/\/W3C\/\/DTD SVG 1\.1\/\/EN" "http:\/\/www\.w3\.org\/Graphics\/SVG\/1\.1\/DTD\/svg11\.dtd">\s*/u;

export const readSvg = (text: string) => {
  const root = parseExpression(text.trim().replace(PREAMBLE, ""), {
    plugins: ["jsx"],
  });
  if (
    root.type !== "JSXElement" ||
    root.openingElement.name.type !== "JSXIdentifier" ||
    root.openingElement.name.name !== "svg"
  ) {
    throw new Error("Expected an SVG");
  }
  const viewBox = attributes(root).get("viewBox");
  if (
    viewBox === undefined ||
    !/^0 0 \d+(?:\.\d+)? \d+(?:\.\d+)?$/u.test(viewBox)
  ) {
    throw new Error("Invalid SVG viewBox");
  }
  const paths: SourcePath[] = [];
  collect(root, "black", paths);
  return { viewBox, paths };
};
