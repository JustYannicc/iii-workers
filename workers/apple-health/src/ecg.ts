// The ECGs in an export.zip, read where they are: the zip's directory says where each
// `electrocardiograms/*.csv` sits, and only that file's bytes are read and inflated. Apple writes
// each as a few header lines (among them the person's name and date of birth, which are never
// returned) and then one voltage per line.
import { Effect } from "effect";
import type { Types } from "effect";

import { SAMPLE_LIMIT } from "./contracts/ecgs.ts";
import type { getEcg } from "./contracts/ecgs.ts";
import { ExportUnreadable } from "./failures/export-unreadable.ts";
import { NoSuchEcg } from "./failures/no-such-ecg.ts";
import { openObject } from "./source.ts";
import { readDirectory, readEntry } from "./zip-index.ts";
import type { ReadRange } from "./zip-index.ts";

type Ecg = Omit<typeof getEcg.output.Type, "next_offset">;
type EcgText = Exclude<keyof Ecg, "ecg" | "sample_rate_hz" | "voltages">;

/** The header lines read, by Apple's English names; any other line, the name among them, is not. */
const FIELDS: ReadonlyMap<string, EcgText | "sample_rate_hz"> = new Map<
  string,
  EcgText | "sample_rate_hz"
>([
  ["Classification", "classification"],
  ["Device", "device"],
  ["Lead", "lead"],
  ["Recorded Date", "recorded"],
  ["Sample Rate", "sample_rate_hz"],
  ["Software Version", "software_version"],
  ["Symptoms", "symptoms"],
  ["Unit", "unit"],
]);

const DAY = /\d{4}-\d{2}-\d{2}/u;

const baseName = (name: string) => name.split("/").at(-1) ?? name;

/** A CSV in the export's `electrocardiograms` folder, by its name in the zip. */
export const isEcg = (name: string): boolean => {
  const parts = name.split("/");
  return (
    parts.length <= 3 &&
    parts.at(-2) === "electrocardiograms" &&
    (parts.at(-1) ?? "").toLowerCase().endsWith(".csv")
  );
};

/** One CSV line's cells, with quoted cells unquoted. */
const cells = (line: string): string[] => {
  const out: string[] = [];
  let cell = "";
  let quoted = false;
  for (let at = 0; at < line.length; at += 1) {
    const char = line[at];
    if (quoted && char === '"' && line[at + 1] === '"') {
      cell += '"';
      at += 1;
    } else if (char === '"') {
      quoted = !quoted;
    } else if (char === "," && !quoted) {
      out.push(cell);
      cell = "";
    } else {
      cell += char;
    }
  }
  out.push(cell);
  return out;
};

/** An ECG's CSV as the contract answers it: its known header fields and every voltage. */
export const parseEcg = (ecg: string, text: string): Ecg => {
  const result: Types.Mutable<Omit<Ecg, "voltages">> = { ecg };
  const voltages: number[] = [];
  for (const line of text.replace(/^﻿/u, "").split(/\r?\n/u)) {
    const [first = "", second = ""] = cells(line).map((cell) => cell.trim());
    const voltage = first === "" ? Number.NaN : Number(first);
    if (Number.isFinite(voltage)) {
      voltages.push(voltage);
      continue;
    }
    const field = FIELDS.get(first);
    if (field === undefined || second === "") {
      continue;
    }
    if (field === "sample_rate_hz") {
      const rate = Number(/^\d+(?:\.\d+)?/u.exec(second)?.[0] ?? Number.NaN);
      if (Number.isFinite(rate)) {
        result.sample_rate_hz = rate;
      }
    } else {
      result[field] = second;
    }
  }
  return { ...result, voltages };
};

interface ExportRequest {
  readonly bucket: string;
  readonly key: string;
}

/** The export's ECG files and a way to read them, from its directory alone. */
const ecgsIn = (request: ExportRequest) =>
  Effect.gen(function* openingEcgs() {
    const source = yield* openObject(
      request.bucket,
      request.key,
      "1 second"
    ).pipe(
      Effect.mapError(
        (refused) => new ExportUnreadable({ reason: refused.reason })
      )
    );
    const read: ReadRange = (offset, length) =>
      source
        .range(offset, length)
        .pipe(
          Effect.mapError(
            (failed) => new ExportUnreadable({ reason: failed.reason })
          )
        );
    const entries = yield* readDirectory(read, source.size, isEcg);
    return { entries, read };
  });

const DEFAULT_LIMIT = 100;

/** A page of the export's ECGs, by name, each with its day and size. */
export const listEcgsIn = (
  request: ExportRequest & { readonly limit?: number; readonly offset?: number }
) =>
  Effect.map(ecgsIn(request), ({ entries }) => {
    const offset = request.offset ?? 0;
    const end = offset + (request.limit ?? DEFAULT_LIMIT);
    const ecgs = entries
      .map((entry) => ({ bytes: entry.size, ecg: baseName(entry.name) }))
      .toSorted((a, b) => a.ecg.localeCompare(b.ecg));
    const page = ecgs.slice(offset, end).map(({ bytes, ecg }) => {
      const day = DAY.exec(ecg)?.[0];
      return day === undefined ? { bytes, ecg } : { bytes, day, ecg };
    });
    return end < ecgs.length
      ? { ecgs: page, next_offset: end }
      : { ecgs: page };
  });

/** One ECG, read and parsed. */
export const getEcgIn = (request: typeof getEcg.input.Type) =>
  Effect.gen(function* gettingEcg() {
    const { entries, read } = yield* ecgsIn(request);
    const entry = entries.find((each) => baseName(each.name) === request.ecg);
    if (entry === undefined) {
      return yield* new NoSuchEcg({ ecg: request.ecg });
    }
    const bytes = yield* readEntry(read, entry);
    const { voltages, ...header } = parseEcg(
      request.ecg,
      new TextDecoder().decode(bytes)
    );
    const offset = request.offset ?? 0;
    const end = offset + (request.limit ?? SAMPLE_LIMIT);
    const page = { ...header, voltages: voltages.slice(offset, end) };
    return end < voltages.length ? { ...page, next_offset: end } : page;
  });
