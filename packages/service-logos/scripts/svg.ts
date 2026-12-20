// Use the workspace's JSX parser for structure only. It never runs JS, resolves
// XML entities or loads external documents. No source attributes are spread into React.
import { parseExpression } from "@babel/parser";
import type { JSXElement } from "@babel/types";

import type { Gradient } from "../src/drawing.ts";
import { gradientColours, gradientOf } from "./gradients.ts";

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

const localPaint = /^url\(#(?<id>[\w-]+)\)$/u;
export const gradientId = (value: string) => localPaint.exec(value)?.groups?.id;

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
    if (name === "style" && /url\s*\(/iu.test(value)) {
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
  const strokeWidth = Number(attrs.get("stroke-width") ?? "1");
  if (
    path === undefined ||
    !/^[Mm][MmZzLlHhVvCcSsQqTtAaEe\d.,+\s-]+$/u.test(path) ||
    !Number.isFinite(strokeWidth) ||
    strokeWidth <= 0
  ) {
    throw new Error("Invalid SVG path data");
  }
  return {
    path,
    fill,
    evenOdd: attrs.get("fill-rule") === "evenodd",
    ...(stroke !== undefined && stroke !== "none" && { stroke, strokeWidth }),
  };
};

const collect = (node: JSXElement, inherited: string, source: Source) => {
  const { name } = node.openingElement;
  if (name.type !== "JSXIdentifier" || !ELEMENTS.has(name.name)) {
    throw new Error("Refused SVG element");
  }
  const attrs = attributes(node);
  const fill = attrs.get("fill") ?? inherited;
  const gradient =
    name.name === "linearGradient" || name.name === "radialGradient";
  references(source, attrs, gradient);
  if (name.name === "path") {
    source.paths.push(pathOf(attrs, fill));
  }
  const stops = [];
  for (const child of node.children) {
    if (child.type === "JSXElement") {
      if (gradient) {
        const tag = child.openingElement.name;
        if (tag.type !== "JSXIdentifier" || tag.name !== "stop") {
          throw new Error("Expected an SVG gradient stop");
        }
        stops.push(attributes(child));
      }
      collect(child, fill, source);
    } else if (child.type !== "JSXText") {
      throw new Error("Refused non-static SVG content");
    }
  }
  if (name.name === "linearGradient" || name.name === "radialGradient") {
    source.gradients.push(gradientOf(name.name, attrs, stops));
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
  const source: Source = {
    paths: [],
    gradients: [],
    ids: new Set(),
    paints: new Set(),
  };
  collect(root, "black", source);
  const colours = gradientColours(source.gradients);
  for (const id of source.paints) {
    if (!colours.has(id)) {
      throw new Error("Missing SVG gradient for paint");
    }
  }
  return { viewBox, paths: source.paths, gradients: source.gradients, colours };
};
