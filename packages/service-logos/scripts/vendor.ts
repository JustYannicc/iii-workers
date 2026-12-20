import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import pin from "../vendor/logos-pin.json" with { type: "json" };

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

// Only absolute moves, lines and cubic curves occur here. Every coordinate
// is an x,y pair, so the same scale and offset apply to control points too.
export const iconData = (svg: string) => {
  const { width: w, height: h, data, hex } = SVG.exec(svg.trim())?.groups ?? {};
  const width = Number(w);
  const height = Number(h);
  if (data === undefined || hex === undefined || !(width > 0 && height > 0)) {
    throw new Error("Expected a plain single-path SVG");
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
  Object.entries(pin.files).map(([file, { blob, license, slug, title }]) => {
    const bytes = readFileSync(
      new URL(`../vendor/logos/${file}`, import.meta.url)
    );
    const id = createHash("sha1")
      .update(`blob ${bytes.length}\0`)
      .update(bytes)
      .digest("hex");
    if (id !== blob) {
      throw new Error(
        `${file} differs from ${pin.repository} at ${pin.commit}`
      );
    }
    return {
      ...iconData(bytes.toString("utf-8")),
      license: { type: license },
      slug,
      title,
    };
  });
