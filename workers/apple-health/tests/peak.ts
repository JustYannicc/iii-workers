// What a test holds, measured: the heap and array buffers in use after a full collection, and the
// most of it while an export goes through the reader a step at a time. Also a zip written as it is
// deflated, so a test can build a file of hundreds of MiB of XML without holding it.
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

import { Schema } from "effect";
import { strToU8, Zip, ZipDeflate } from "fflate";

import type { Visitor } from "../src/document.ts";
import { ExportReader } from "../src/reader.ts";

setFlagsFromString("--expose-gc");
const collect = Schema.decodeUnknownSync(
  Schema.declare((input): input is () => void => typeof input === "function")
)(runInNewContext("gc"));

export const MIB = 1024 * 1024;

/** Heap and array buffers in use after a full collection. */
export const held = () => {
  collect();
  const { arrayBuffers, heapUsed } = process.memoryUsage();
  return heapUsed + arrayBuffers;
};

/**
 * The heap alone in use after a full collection. Array buffers are freed on another thread, so
 * right after a collection they can still count what an earlier test let go of; what the reader
 * keeps (text, attributes, origins, spans' objects) is on the heap.
 */
export const heapHeld = () => {
  collect();
  return process.memoryUsage().heapUsed;
};

/** What reading an export held on the heap at its most, and what stopped it. */
export interface Holding {
  readonly peak: number;
  readonly stopped: unknown;
}

/**
 * Reads `bytes` (a zip, or the XML) through an ExportReader into `visitor`, as an import does, a
 * step at a time until it is done, it throws, or the visitor says `stop`; the heap is sampled
 * every `every` steps and at the end. `visitor` is made after the first measure, so what it holds
 * counts.
 */
export const readHolding = (
  bytes: Uint8Array,
  makeVisitor: () => Visitor & { readonly stop?: boolean },
  every: number
): Holding => {
  const before = heapHeld();
  const visitor = makeVisitor();
  const reader = new ExportReader({ xmlBytes: 0, xmlErrors: 0 }, visitor, {
    bytes: 4096 * MIB,
    setting: "max_xml_mib",
  });
  let peak = 0;
  let stopped: unknown;
  reader.push(bytes);
  reader.end();
  try {
    for (
      let steps = 1;
      visitor.stop !== true && reader.step(4096) !== "done";
      steps += 1
    ) {
      if (steps % every === 0) {
        peak = Math.max(peak, heapHeld() - before);
      }
    }
  } catch (error) {
    stopped = error;
  }
  return { peak: Math.max(peak, heapHeld() - before), stopped };
};

/** A zip holding `export.xml` deflated from `parts` as they come. */
export const zipOf = (parts: Iterable<string>): Uint8Array => {
  const chunks: Uint8Array[] = [];
  const zip = new Zip((error, data) => {
    if (error !== null) {
      throw error;
    }
    chunks.push(data);
  });
  const file = new ZipDeflate("export.xml", { level: 6 });
  zip.add(file);
  for (const part of parts) {
    file.push(strToU8(part));
  }
  file.push(new Uint8Array(0), true);
  zip.end();
  const out = new Uint8Array(
    chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0)
  );
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.byteLength;
  }
  return out;
};
