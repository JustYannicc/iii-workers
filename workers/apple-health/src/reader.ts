// The export's bytes in, its elements out, a step at a time and without ever holding the file: a
// zip is unpacked as it streams (only the export's own XML is inflated), the XML is parsed as it
// streams (document.ts), and each element goes to the visitor. Each `step` does one bounded piece
// of work (unpack one piece of the zip, or parse one piece of XML reporting at most so many
// elements) and says what it needs next, so whoever drives it can hand on what came out between
// two steps. The first document whose root is `HealthData` is the export: no XML file after it is
// read, a document is let go once parsed, and a zip with more than MAX_XML_FILES candidates is
// refused.
import { Unzip } from "fflate";

import { Document } from "./document.ts";
import type { Visitor, XmlCounts } from "./document.ts";
import { ExportCutShortError } from "./failures/cut-short.ts";
import { NotAnExportError } from "./failures/not-an-export.ts";
import {
  LimitExceededError,
  MAX_XML_FILES,
  tooManyXmlFiles,
  ZIP_PIECE,
} from "./limits.ts";
import type { XmlBudget } from "./limits.ts";
import { selectiveInflate } from "./selective.ts";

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

/** What a step needs next: another step, the next chunk of the object, or nothing. */
export type Next = "step" | "input" | "done";

/**
 * Reads an export pushed in chunks, as a zip (`export.zip`) or as its XML alone. `push` takes a
 * chunk, `end` says there are no more, and `step` works through them; it throws what stopped the
 * read (a cap, a cut, a broken zip, no export at all).
 */
export class ExportReader {
  private readonly counts: XmlCounts;
  private readonly visitor: Visitor;
  private readonly budget: XmlBudget;
  private unzip: Unzip | undefined;
  /** The XML alone, when the object is not a zip. */
  private plain: Document | undefined;
  /** The zip's files that may be the export, as documents, until each is parsed. */
  private documents: Document[] = [];
  /** How many files of the zip were taken as documents. */
  private candidates = 0;
  /** Whether a document's `HealthData` root opened: it is the export, and no other is. */
  private claimed = false;
  /** Whether a document already let go was an export cut short. */
  private cut = false;
  private failure: Error | undefined;
  private zipError: unknown;
  private started = false;
  private ended = false;
  private finalPushed = false;
  /** The chunk being worked through, and how far. */
  private input: Uint8Array = EMPTY;
  private inputAt = 0;
  /** Whether a document with a `HealthData` root was read. */
  found = false;

  constructor(counts: XmlCounts, visitor: Visitor, budget: XmlBudget) {
    this.counts = counts;
    this.visitor = visitor;
    this.budget = budget;
  }

  /** The first root that is `HealthData` claims the export; any after it is not read. */
  private readonly claim = (): boolean => {
    if (this.claimed) {
      return false;
    }
    this.claimed = true;
    return true;
  };

  /** The next chunk; `step` asks for it with "input" once the last one is worked through. */
  push(chunk: Uint8Array): void {
    if (!this.started) {
      this.started = true;
      // A zip starts with PK; anything else is taken as the XML itself.
      if (chunk[0] === 0x50 && chunk[1] === 0x4b) {
        this.unzip = this.makeUnzip();
      } else {
        this.plain = new Document(this.counts, this.visitor, this.budget);
      }
    }
    this.input = chunk;
    this.inputAt = 0;
  }

  /** No more chunks. */
  end(): void {
    this.ended = true;
  }

  /** One bounded piece of work, reporting at most `tags` elements' opens and closes. */
  step(tags: number): Next {
    this.check();
    const parsing = this.plain ?? this.documents.find((each) => each.waiting);
    if (parsing?.waiting === true) {
      parsing.parse(tags);
      if (parsing.done) {
        this.parsed(parsing);
      }
      return "step";
    }
    if (this.zipError !== undefined) {
      // Everything before the break is parsed: say what it was.
      this.conclude();
      return "done";
    }
    if (this.inputAt < this.input.byteLength) {
      this.feed();
      return "step";
    }
    if (!this.ended) {
      return "input";
    }
    if (!this.finalPushed) {
      this.finalPushed = true;
      if (this.unzip === undefined) {
        this.plain?.finish();
      } else {
        this.pushZip(this.unzip, EMPTY, true);
      }
      return "step";
    }
    this.conclude();
    return "done";
  }

  /** The next piece of the chunk: queued as XML, or unpacked into the documents' queues. */
  private feed(): void {
    const piece = this.input.subarray(this.inputAt, this.inputAt + ZIP_PIECE);
    this.inputAt += piece.byteLength;
    if (this.unzip === undefined) {
      this.plain?.enqueue(piece);
      return;
    }
    // One piece at a time, so what one push inflates stays small, and a cap hit stops it early.
    this.pushZip(this.unzip, piece, false);
    this.check();
  }

  /** A document parsed to its end: whether it was the export, and whether it was cut; then let go. */
  private parsed(document: Document): void {
    if (document.isExport === true) {
      this.found = true;
    }
    if (document !== this.plain) {
      this.cut ||= document.cutShort;
      this.documents = this.documents.filter((each) => each !== document);
    }
  }

  /** After the last byte: what was read must have been an export, read whole. */
  private conclude(): void {
    this.checkLimit();
    const cut =
      this.plain?.cutShort === true ||
      this.cut ||
      this.documents.some((document) => document.cutShort);
    if (this.zipError !== undefined) {
      // fflate throws on a zip that stops mid-file. Cut short when it stopped inside the export,
      // or anywhere after the export's root closed (a route or an ECG behind it); else unreadable.
      if (this.found || cut) {
        throw new ExportCutShortError();
      }
      throw this.zipError instanceof Error
        ? this.zipError
        : new Error("The zip could not be read.");
    }
    if (cut) {
      throw new ExportCutShortError();
    }
    this.check();
    if (!this.found) {
      throw new NotAnExportError(
        "No Apple Health export found: expected export.zip from the Health app, or the export.xml inside it."
      );
    }
  }

  /** A broken zip is held until what came before it is parsed, which says whether it was cut. */
  private pushZip(unzip: Unzip, chunk: Uint8Array, final: boolean): void {
    try {
      unzip.push(chunk, final);
    } catch (error) {
      this.zipError = error;
    }
  }

  /** A cap hit says so, before the cut it leaves in the document is taken for a cut file. */
  private checkLimit(): void {
    if (this.failure instanceof LimitExceededError) {
      throw this.failure;
    }
  }

  private check(): void {
    if (this.failure !== undefined) {
      throw this.failure;
    }
  }

  private makeUnzip(): Unzip {
    const wanted = (name: string) => !this.claimed && mayBeExport(name);
    const unzip = new Unzip((file) => {
      let document: Document | undefined;
      if (wanted(file.name) && this.failure === undefined) {
        this.candidates += 1;
        if (this.candidates > MAX_XML_FILES) {
          this.failure = tooManyXmlFiles();
        } else {
          document = new Document(
            this.counts,
            this.visitor,
            this.budget,
            this.claim
          );
          this.documents.push(document);
        }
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
        try {
          document.enqueue(data);
          if (final) {
            document.finish();
          }
        } catch (error_) {
          this.failure ??=
            error_ instanceof Error ? error_ : new Error("unknown");
        }
      };
      file.start();
    });
    unzip.register(selectiveInflate(wanted));
    return unzip;
  }
}
