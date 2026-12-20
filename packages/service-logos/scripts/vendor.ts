import { checkSize, pinnedText } from "./blob.ts";
import { logos as pin } from "./pins.ts";

// Accept only the complete layout of these two upstream files. No other elements,
// attributes, references or paint servers can enter the generated data.
const SVG = new RegExp(
  [
    /^<\?xml version="1\.0" encoding="UTF-8"\?>/u.source,
    /<svg width="\d+px" height="\d+px" viewBox="0 0 (?<width>\d+) (?<height>\d+)" version="1\.1" xmlns="http:\/\/www\.w3\.org\/2000\/svg" xmlns:xlink="http:\/\/www\.w3\.org\/1999\/xlink" preserveAspectRatio="xMidYMid">/u
      .source,
    /<title>[a-zA-Z ]+<\/title>/u.source,
    "<g>",
    /<path d="(?<data>[MLCZ\d., -]+)" fill="#(?<hex>[\da-fA-F]{6})"><\/path>/u
      .source,
    "</g>",
    "</svg>$",
  ].join(String.raw`\s*`),
  "u"
);
const POINT = /(?<x>-?\d+(?:\.\d+)?),(?<y>-?\d+(?:\.\d+)?)/gu;

// Give the offending name when a new source adds an element or attribute.
// The complete expression above remains the only acceptance check.
const unexpectedPart = (svg: string) => {
  const allowed = new Map([
    [
      "svg",
      [
        "width",
        "height",
        "viewBox",
        "version",
        "xmlns",
        "xmlns:xlink",
        "preserveAspectRatio",
      ],
    ],
    ["title", []],
    ["g", []],
    ["path", ["d", "fill"]],
  ]);
  const seen = new Set<string>();
  for (const match of svg.matchAll(/<(?<tag>[\w:-]+)(?<attrs>[^>]*)>/gu)) {
    const { tag = "", attrs = "" } = match.groups ?? {};
    const names = allowed.get(tag);
    if (!names || seen.has(tag)) {
      return `<${tag}>`;
    }
    seen.add(tag);
    for (const attribute of attrs.matchAll(/(?<key>[\w:-]+)\s*=/gu)) {
      const key = attribute.groups?.key ?? "";
      if (!names.includes(key)) {
        return `${key} on <${tag}>`;
      }
    }
  }
  return "unexpected structure or geometry";
};

// Only absolute moves, lines and cubic curves occur here. Every coordinate
// is an x,y pair, so the same scale and offset apply to control points too.
export const iconData = (svg: string, file = "logo.svg") => {
  checkSize(svg, file);
  const { width: w, height: h, data, hex } = SVG.exec(svg.trim())?.groups ?? {};
  const width = Number(w);
  const height = Number(h);
  if (data === undefined || hex === undefined || !(width > 0 && height > 0)) {
    throw new Error(
      `${file}: expected a plain single-path SVG, found ${unexpectedPart(svg)}`
    );
  }
  const scale = 24 / Math.max(width, height);
  const fit = (value: string, extent: number) =>
    Number(((Number(value) - extent / 2) * scale + 12).toFixed(5));
  const path = data.replaceAll(
    POINT,
    (_, x: string, y: string) => `${fit(x, width)} ${fit(y, height)}`
  );
  return { hex, path };
};

export const vendoredIcons = () =>
  Object.entries(pin.files).map(([file, { blob, license, slug, title }]) => ({
    ...iconData(pinnedText("logos", { file, blob }), file),
    license: { type: license },
    slug,
    title,
  }));
