/* oxlint-disable max-classes-per-file -- the reader, the document it parses, the zip decoder it hands fflate, and the two ways it fails. */
// The export's bytes in, its elements out, without ever holding the file: a zip is unpacked as it
// streams (only the export's own XML is inflated), the XML is parsed as it streams, and each
// top-level element goes to the translator when it closes.
import { Unzip, UnzipInflate } from "fflate";
import type { AsyncFlateStreamHandler, UnzipDecoder } from "fflate";
import type { HealthRecord } from "health/contracts";
import { SaxesParser } from "saxes";
import type { SaxesTagPlain } from "saxes";

import { Translator } from "./records.ts";
import type { Attributes, TranslateOptions } from "./records.ts";

/** The bytes held no Apple Health export: no XML with a `HealthData` root. */
export class NotAnExportError extends Error {
  override readonly name = "NotAnExportError";
}

/** The export's XML ends before its root closes: the file was cut short. */
export class ExportCutShortError extends Error {
  override readonly name = "ExportCutShortError";
  constructor() {
    super(
      "The export ends before its last record: the file was cut short, as by an upload or a copy that stopped. Batches handed in before the cut stay; make or copy the export again and import it whole, which is safe since records keep their keys."
    );
  }
}

const EMPTY = new Uint8Array(0);

/**
 * Whether a file in the zip may be the export: an XML at the top or one folder down that is not
 * the clinical document (`export_cda.xml`). Its name is localised, so the root decides.
 */
const mayBeExport = (name: string): boolean => {
  const parts = name.split("/");
  const base = (parts.at(-1) ?? "").toLowerCase();
  return parts.length <= 2 && base.endsWith(".xml") && !base.includes("cda");
};

interface Open {
  readonly kind: "record" | "workout";
  readonly attrs: Attributes;
  zone: string | undefined;
  /** WorkoutStatistics by type, with the depth each was found at. */
  readonly stats: Map<string, { depth: number; attrs: Attributes }>;
}

/** One XML document fed in pieces; it stops listening when its root is not `HealthData`. */
class Document {
  private readonly decoder = new TextDecoder("utf-8");
  private readonly parser = new SaxesParser<{ position: false; xmlns: false }>({
    position: false,
    xmlns: false,
  });
  private readonly translator: Translator;
  private depth = 0;
  private ended = false;
  private open: Open | undefined;
  /** undefined until the root is seen. */
  isExport: boolean | undefined;

  constructor(translator: Translator) {
    this.translator = translator;
    this.parser.on("error", () => {
      // Lenient: iOS 16 wrote a broken DTD and repeated attributes. Counted, never fatal; an
      // unclosed root is counted too, and `cutShort` tells it apart.
      translator.tally.xmlErrors += 1;
    });
    this.parser.on("opentag", (tag) => {
      this.opened(tag);
    });
    this.parser.on("closetag", () => {
      this.closed();
    });
  }

  write(bytes: Uint8Array): void {
    if (this.isExport !== false) {
      this.parser.write(this.decoder.decode(bytes, { stream: true }));
    }
  }

  close(): void {
    if (this.isExport !== false) {
      this.parser.write(this.decoder.decode());
      this.parser.close();
    }
    this.ended = true;
  }

  /**
   * An export whose bytes stopped, or ended with elements still open. saxes reports neither as
   * more than an error, and emits no close for what was left open, so the depth says it.
   */
  get cutShort(): boolean {
    return this.isExport === true && (!this.ended || this.depth !== 0);
  }

  private opened(tag: SaxesTagPlain): void {
    const { depth } = this;
    this.depth += 1;
    if (this.isExport === false) {
      return;
    }
    const attrs: Attributes = tag.attributes;
    if (depth === 0) {
      this.isExport = tag.name === "HealthData";
      return;
    }
    const { tally } = this.translator;
    if (depth === 1) {
      this.open = undefined;
      if (tag.name === "Record" || tag.name === "Workout") {
        tally.recordsSeen += 1;
        this.open = {
          attrs,
          kind: tag.name === "Record" ? "record" : "workout",
          stats: new Map(),
          zone: undefined,
        };
      } else if (tag.name === "ActivitySummary") {
        tally.recordsSeen += 1;
        this.translator.activity(attrs);
      } else if (tag.name === "ExportDate") {
        tally.exported = attrs.value;
      }
      return;
    }
    // Inside a Record or a Workout. Records nested in a Workout or a Correlation repeat
    // top-level ones and are ignored with the rest.
    const { open } = this;
    if (open === undefined) {
      return;
    }
    if (
      depth === 2 &&
      tag.name === "MetadataEntry" &&
      attrs.key === "HKTimeZone"
    ) {
      open.zone = attrs.value;
    }
    if (open.kind === "workout" && tag.name === "WorkoutStatistics") {
      const type = attrs.type ?? "";
      const known = open.stats.get(type);
      if (known === undefined || known.depth > depth) {
        open.stats.set(type, { attrs, depth });
      }
    }
  }

  private closed(): void {
    this.depth -= 1;
    const { open } = this;
    if (this.depth !== 1 || open === undefined) {
      return;
    }
    this.open = undefined;
    if (open.kind === "record") {
      this.translator.record(open.attrs, open.zone);
    } else {
      const stats = new Map(
        [...open.stats].map(([type, found]) => [type, found.attrs])
      );
      this.translator.workout(open.attrs, open.zone, stats);
    }
  }
}

/**
 * Reads an export pushed in chunks, as a zip (`export.zip`) or as its XML alone, and hands each
 * record to `emit` synchronously; `end` hands the buffered sleep and checks it was an export.
 */
export class ExportReader {
  readonly translator: Translator;
  private unzip: Unzip | undefined;
  private document: Document | undefined;
  /** The zip's files that may be the export, as documents. */
  private readonly documents: Document[] = [];
  private failure: Error | undefined;
  private started = false;
  /** Whether a document with a `HealthData` root was read. */
  private found = false;

  constructor(options: TranslateOptions, emit: (record: HealthRecord) => void) {
    this.translator = new Translator(options, emit);
  }

  get tally() {
    return this.translator.tally;
  }

  push(chunk: Uint8Array): void {
    if (!this.started) {
      this.started = true;
      // A zip starts with PK; anything else is taken as the XML itself.
      if (chunk[0] === 0x50 && chunk[1] === 0x4b) {
        this.unzip = this.makeUnzip();
      } else {
        this.document = new Document(this.translator);
      }
    }
    if (this.unzip === undefined) {
      this.document?.write(chunk);
    } else {
      this.pushZip(this.unzip, chunk, false);
    }
    this.check();
  }

  end(): void {
    if (this.unzip === undefined) {
      this.document?.close();
      this.found = this.document?.isExport === true;
    } else {
      this.pushZip(this.unzip, EMPTY, true);
    }
    if (
      this.document?.cutShort === true ||
      this.documents.some((document) => document.cutShort)
    ) {
      throw new ExportCutShortError();
    }
    this.check();
    if (!this.found) {
      throw new NotAnExportError(
        "No Apple Health export found: expected export.zip from the Health app, or the export.xml inside it."
      );
    }
    this.translator.finish();
  }

  /**
   * fflate throws on a zip that stops mid-file. Cut short when it stopped inside the export, or
   * anywhere after the export's root closed (a route or an ECG behind it); else unreadable.
   */
  private pushZip(unzip: Unzip, chunk: Uint8Array, final: boolean): void {
    try {
      unzip.push(chunk, final);
    } catch (error) {
      if (this.found || this.documents.some((document) => document.cutShort)) {
        throw new ExportCutShortError();
      }
      throw error;
    }
  }

  private check(): void {
    if (this.failure !== undefined) {
      throw this.failure;
    }
  }

  private makeUnzip(): Unzip {
    const wanted = (name: string) => !this.found && mayBeExport(name);
    // Inflates only a file that may be the export; every other file passes by uninflated.
    class Selective implements UnzipDecoder {
      static readonly compression = 8;
      // fflate replaces it before any data arrives.
      // oxlint-disable-next-line class-methods-use-this, no-empty-function -- a placeholder until then
      ondata: AsyncFlateStreamHandler = () => {};
      private readonly inner: UnzipInflate | undefined;
      constructor(name: string) {
        if (wanted(name)) {
          this.inner = new UnzipInflate();
          this.inner.ondata = (error, data, final) => {
            this.ondata(error, data, final);
          };
        }
      }
      push(data: Uint8Array, final: boolean): void {
        if (this.inner !== undefined) {
          this.inner.push(data, final);
        } else if (final) {
          this.ondata(null, EMPTY, true);
        }
      }
    }
    const unzip = new Unzip((file) => {
      const document = wanted(file.name)
        ? new Document(this.translator)
        : undefined;
      if (document !== undefined) {
        this.documents.push(document);
      }
      file.ondata = (error, data, final) => {
        if (error !== null) {
          // After the export's root closed, a file behind it breaking means the zip stopped.
          this.failure ??= this.found
            ? new ExportCutShortError()
            : new Error(`The zip could not be read: ${error.message}`);
          return;
        }
        if (document === undefined || this.failure !== undefined) {
          return;
        }
        document.write(data);
        if (final) {
          document.close();
          if (document.isExport === true) {
            this.found = true;
          }
        }
      };
      file.start();
    });
    unzip.register(Selective);
    return unzip;
  }
}
