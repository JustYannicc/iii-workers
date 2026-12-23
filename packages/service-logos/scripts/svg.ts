// Use the workspace's JSX parser for structure only. It never runs JS, resolves
// XML entities or loads external documents. No source attributes are spread into React.
import { parseExpression } from "@babel/parser";
import type { JSXElement } from "@babel/types";

import type { Gradient } from "../src/drawing.ts";
import { checkSize } from "./blob.ts";
import { gradientColours, gradientOf } from "./gradients.ts";
import { checkAttribute, checkChild } from "./svg-structure.ts";

const localPaint = /^url\(#(?<id>[\w-]+)\)$/u;
export const gradientId = (value: string) => localPaint.exec(value)?.groups?.id;

const tagName = (node: JSXElement) => {
  const { name } = node.openingElement;
  if (name.type === "JSXNamespacedName") {
    return `${name.namespace.name}:${name.name.name}`;
  }
  if (name.type === "JSXMemberExpression") {
    throw new Error(`Unsupported SVG member element .${name.property.name}`);
  }
  return name.name;
};

const attributes = (node: JSXElement, tag: string) => {
  const values = new Map<string, string>();
  for (const attr of node.openingElement.attributes) {
    if (attr.type !== "JSXAttribute") {
      throw new Error(`Unsupported SVG spread on <${tag}>`);
    }
    const name =
      attr.name.type === "JSXIdentifier"
        ? attr.name.name
        : `${attr.name.namespace.name}:${attr.name.name.name}`;
    if (attr.value?.type !== "StringLiteral") {
      throw new Error(`Expected a literal SVG attribute ${name} on <${tag}>`);
    }
    const { value } = attr.value;
    checkAttribute(tag, name, value);
    if (name === "style") {
      // Convert a single local paint declaration. Never copy CSS.
      const match =
        /^\s*(?<property>fill|stroke)\s*:\s*(?<paint>url\(#[\w-]+\))\s*;?\s*$/u.exec(
          value
        )?.groups;
      if (
        match?.property === undefined ||
        match.paint === undefined ||
        values.has(match.property)
      ) {
        throw new Error("Refused SVG style");
      }
      values.set(match.property, match.paint);
      continue;
    }
    if (
      values.has(name) ||
      /^(?:\w+:)?on/iu.test(name) ||
      value.includes("\\") ||
      (/url\s*\(/iu.test(value) &&
        (!(name === "fill" || name === "stroke") || !localPaint.test(value)))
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
  readonly stroke?: string;
  readonly strokeWidth?: number;
  readonly evenOdd: boolean;
}

interface Source {
  paths: SourcePath[];
  gradients: Gradient[];
  ids: Set<string>;
  paints: Set<string>;
}

const references = (
  source: Source,
  attrs: Map<string, string>,
  gradient: boolean
) => {
  const id = attrs.get("id");
  if (id !== undefined) {
    if (!/^[\w-]+$/u.test(id) || source.ids.has(id)) {
      throw new Error("Invalid or duplicate SVG id");
    }
    source.ids.add(id);
  }
  for (const [name, value] of attrs) {
    if (
      /(?:^|:)href$/iu.test(name) &&
      (!gradient ||
        !(name === "href" || name === "xlink:href") ||
        !/^#[\w-]+$/u.test(value))
    ) {
      throw new Error("Invalid SVG gradient href");
    }
    const target = gradientId(value);
    if (target !== undefined) {
      source.paints.add(target);
    }
  }
};

const pathOf = (
  attrs: ReadonlyMap<string, string>,
  fill: string
): SourcePath => {
  const path = attrs.get("d")?.trim();
  const stroke = attrs.get("stroke");
  if (
    attrs.has("clip-rule") &&
    attrs.get("fill-rule") !== attrs.get("clip-rule")
  ) {
    throw new Error("Unsupported SVG clip-rule");
  }
  if (stroke === undefined || stroke === "none") {
    if (fill === "none") {
      throw new Error("SVG path has neither fill nor stroke");
    }
    if (attrs.has("stroke-width") || attrs.has("stroke-linecap")) {
      throw new Error("SVG stroke-width or stroke-linecap without a stroke");
    }
  } else if (fill !== "none" || attrs.get("stroke-linecap") !== "round") {
    throw new Error("Only a round SVG stroke without fill is supported");
  }
  const strokeWidth = Number(attrs.get("stroke-width") ?? "1");
  if (
    path === undefined ||
    !/^[Mm][MmZzLlHhVvCcSsQqTtAaEe\d.,+\s-]+$/u.test(path)
  ) {
    throw new Error("Invalid SVG path data in d");
  }
  if (!Number.isFinite(strokeWidth) || strokeWidth <= 0) {
    throw new Error("Invalid SVG stroke-width");
  }
  return {
    path,
    fill,
    evenOdd: attrs.get("fill-rule") === "evenodd",
    ...(stroke !== undefined && stroke !== "none" && { stroke, strokeWidth }),
  };
};

const collect = (
  node: JSXElement,
  tag: string,
  inherited: string,
  source: Source,
  depth: number
) => {
  if (depth > 32) {
    throw new Error("SVG nesting exceeds 32 levels");
  }
  const attrs = attributes(node, tag);
  const fill = attrs.get("fill") ?? inherited;
  const gradient = tag === "linearGradient" || tag === "radialGradient";
  references(source, attrs, gradient);
  if (tag === "path") {
    source.paths.push(pathOf(attrs, fill));
  }
  const stops = [];
  for (const child of node.children) {
    if (
      child.type === "JSXText" &&
      (child.value.trim() === "" || tag === "desc")
    ) {
      continue;
    }
    if (child.type !== "JSXElement") {
      throw new Error(`Unsupported SVG content in <${tag}>`);
    }
    const childTag = tagName(child);
    checkChild(tag, childTag);
    const childAttrs = collect(child, childTag, fill, source, depth + 1);
    if (gradient) {
      stops.push(childAttrs);
    }
  }
  if (gradient) {
    source.gradients.push(gradientOf(tag, attrs, stops));
  }
  return attrs;
};

// Todoist has the SVG 1.1 public doctype. Discard that fixed preamble
// before parsing. Nothing can request the DTD.
const PREAMBLE =
  /^<\?xml version="1\.0" encoding="UTF-8" standalone="no" \?>\s*<!DOCTYPE svg PUBLIC "-\/\/W3C\/\/DTD SVG 1\.1\/\/EN" "http:\/\/www\.w3\.org\/Graphics\/SVG\/1\.1\/DTD\/svg11\.dtd">\s*/u;

const parseSvg = (text: string) => {
  const root = parseExpression(text.trim().replace(PREAMBLE, ""), {
    plugins: ["jsx"],
  });
  if (root.type !== "JSXElement") {
    throw new Error("Expected an SVG");
  }
  const tag = tagName(root);
  if (tag !== "svg") {
    throw new Error(`Expected SVG root, found <${tag}>`);
  }
  const source: Source = {
    paths: [],
    gradients: [],
    ids: new Set(),
    paints: new Set(),
  };
  const attrs = collect(root, "svg", "black", source, 1);
  const viewBox = attrs.get("viewBox");
  if (
    viewBox === undefined ||
    !/^-?\d+ -?\d+ \d+(?:\.\d+)? \d+(?:\.\d+)?$/u.test(viewBox)
  ) {
    throw new Error("Invalid SVG viewBox");
  }
  const colours = gradientColours(source.gradients);
  for (const id of source.paints) {
    if (!colours.has(id)) {
      throw new Error(`Missing SVG gradient #${id} for paint`);
    }
  }
  return {
    viewBox,
    clipToViewport: attrs.get("overflow") === "hidden",
    paths: source.paths,
    gradients: source.gradients,
    colours,
  };
};

export const readSvg = (text: string, file = "logo.svg") => {
  checkSize(text, file);
  try {
    return parseSvg(text);
  } catch (error) {
    throw new Error(
      `${file}: ${error instanceof Error ? error.message : "Invalid SVG"}`,
      { cause: error }
    );
  }
};
