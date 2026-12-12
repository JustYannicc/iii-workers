// One XML document of the export, fed in pieces and parsed a little at a time: what arrives is
// queued as text, and each `parse` hands the parser one piece that ends at most `tags` tags later,
// so whoever drives it decides how much happens between two looks at what came out. The caps in
// limits.ts are checked as it goes (the XML's total size, every buffer the parser keeps, how deep
// elements nest, how many attributes one has, and the DOCTYPE's entities; saxes-buffers.ts holds
// what the parser keeps between tags). Elements go to a
// visitor as they open and close. What arrives is decoded XML_PIECE bytes at a time, so every
// string the parser hands out is a slice of at most that many characters.
import { SaxesParser } from "saxes";
import type { SaxesTagPlain } from "saxes";

import {
  attributeTooLarge,
  entityDeclared,
  inflatedTooLarge,
  MAX_ATTRIBUTE,
  MAX_ATTRIBUTES,
  MAX_DEPTH,
  MAX_TEXT,
  textTooLarge,
  tooDeep,
  tooManyAttributes,
  XML_PIECE,
} from "./limits.ts";
import type { XmlBudget } from "./limits.ts";
import { checkBuffers } from "./saxes-buffers.ts";

export type Attributes = Readonly<Record<string, string>>;

/** What a document reports as it reads: the elements under its `HealthData` root. */
export interface Visitor {
  /** An element opened; `depth` 1 is a child of the root. */
  readonly open: (name: string, attrs: Attributes, depth: number) => void;
  /** The element opened last at `depth` closed. */
  readonly close: (name: string, depth: number) => void;
}

/** What a document counts as it reads, kept by whoever reads the export. */
export interface XmlCounts {
  xmlBytes: number;
  xmlErrors: number;
}

/** A DOCTYPE's internal subset declares an entity, outside its comments. */
const declaresEntity = (doctype: string) =>
  /<!ENTITY/iu.test(doctype.replaceAll(/<!--[\s\S]*?-->/gu, ""));

/**
 * Where a piece of `text` ends: after its `tags`-th `>` or at XML_PIECE characters, whichever
 * comes first. The parser reports an element only at a `>`, so a piece reports at most `tags`.
 */
const pieceEnd = (text: string, tags: number): number => {
  const limit = Math.min(text.length, XML_PIECE);
  let at = -1;
  for (let seen = 0; seen < tags; seen += 1) {
    const next = text.indexOf(">", at + 1);
    if (next === -1 || next >= limit) {
      return limit;
    }
    at = next;
  }
  return at + 1;
};

/**
 * One XML document fed in pieces; it stops listening when its root is not `HealthData`, or when
 * `claim` says another document of the zip already is the export.
 */
export class Document {
  private readonly decoder = new TextDecoder("utf-8");
  private readonly parser = new SaxesParser<{ position: false; xmlns: false }>({
    position: false,
    xmlns: false,
  });
  private readonly counts: XmlCounts;
  private readonly visitor: Visitor;
  private readonly budget: XmlBudget;
  private readonly claim: () => boolean;
  /** Text arrived and not yet parsed, oldest first, each at most XML_PIECE characters. */
  private readonly queue: string[] = [];
  private closing = false;
  private depth = 0;
  private ended = false;
  /** Characters handed to the parser, and where the last tag or DOCTYPE ended among them. */
  private written = 0;
  private markupEnd = 0;
  /** undefined until the root is seen. */
  isExport: boolean | undefined;

  constructor(
    counts: XmlCounts,
    visitor: Visitor,
    budget: XmlBudget,
    claim: () => boolean = () => true
  ) {
    this.counts = counts;
    this.visitor = visitor;
    this.budget = budget;
    this.claim = claim;
    this.parser.on("error", () => {
      // Lenient: iOS 16 wrote a broken DTD and repeated attributes. Counted, never fatal; an
      // unclosed root is counted too, and `cutShort` tells it apart.
      counts.xmlErrors += 1;
    });
    this.parser.on("doctype", (doctype) => {
      // saxes never expands an entity it was not born with; one declared here is refused.
      if (declaresEntity(doctype)) {
        throw entityDeclared();
      }
      this.markupEnd = this.parser.position;
    });
    // Exact checks as each tag starts and ends; checkBuffers bounds what is held in between.
    this.parser.on("opentagstart", (tag) => {
      this.checkText(this.parser.position - tag.name.length - 1);
    });
    this.parser.on("opentag", (tag) => {
      this.markupEnd = this.parser.position;
      const attributes = Object.entries(tag.attributes);
      if (attributes.length > MAX_ATTRIBUTES) {
        throw tooManyAttributes();
      }
      for (const [name, value] of attributes) {
        if (name.length > MAX_ATTRIBUTE || value.length > MAX_ATTRIBUTE) {
          throw attributeTooLarge();
        }
      }
      this.opened(tag);
    });
    this.parser.on("closetag", (tag) => {
      this.checkText(this.parser.position - tag.name.length - 3);
      this.markupEnd = this.parser.position;
      this.closed(tag.name);
    });
  }

  /** The text between the last tag's end and a tag that starts at `start`. */
  private checkText(start: number): void {
    if (start - this.markupEnd > MAX_TEXT) {
      throw textTooLarge();
    }
  }

  /** Bytes arrived: counted against the cap at once, parsed by `parse`. */
  enqueue(bytes: Uint8Array): void {
    this.counts.xmlBytes += bytes.byteLength;
    if (this.counts.xmlBytes > this.budget.bytes) {
      throw inflatedTooLarge(this.budget);
    }
    if (this.isExport === false) {
      return;
    }
    // One piece of the zip can inflate to megabytes: decoded a piece at a time, a string the
    // parser slices out of it keeps at most XML_PIECE characters alive, not the whole inflate.
    for (let at = 0; at < bytes.byteLength; at += XML_PIECE) {
      const text = this.decoder.decode(bytes.subarray(at, at + XML_PIECE), {
        stream: true,
      });
      if (text !== "") {
        this.queue.push(text);
      }
    }
  }

  /** No more bytes: the parser closes once the queue is parsed. */
  finish(): void {
    if (this.closing) {
      return;
    }
    this.closing = true;
    const rest = this.decoder.decode();
    if (rest !== "") {
      this.queue.push(rest);
    }
  }

  /** Whether the parser closed: every byte that arrived is parsed. */
  get done(): boolean {
    return this.ended;
  }

  /** Whether `parse` has work to do. */
  get waiting(): boolean {
    return !this.ended && (this.queue.length > 0 || this.closing);
  }

  /**
   * Parse one piece of what is queued, reporting at most `tags` elements' opens and closes (a
   * tag that opens and closes itself is one). Throws a LimitExceededError when a cap is hit; the
   * document is done with then.
   */
  parse(tags: number): void {
    if (this.isExport === false) {
      this.queue.length = 0;
    }
    const [head] = this.queue;
    if (head === undefined) {
      if (this.closing && !this.ended) {
        if (this.isExport !== false) {
          this.parser.close();
        }
        this.ended = true;
      }
      return;
    }
    const end = pieceEnd(head, Math.max(1, tags));
    if (end >= head.length) {
      this.queue.shift();
    } else {
      this.queue[0] = head.slice(end);
    }
    const piece = end >= head.length ? head : head.slice(0, end);
    this.parser.write(piece);
    this.written += piece.length;
    checkBuffers(this.parser, this.written - this.markupEnd);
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
    if (depth >= MAX_DEPTH) {
      throw tooDeep();
    }
    this.depth += 1;
    if (this.isExport === false) {
      return;
    }
    if (depth === 0) {
      this.isExport = tag.name === "HealthData" && this.claim();
      return;
    }
    this.visitor.open(tag.name, tag.attributes, depth);
  }

  private closed(name: string): void {
    this.depth -= 1;
    if (this.isExport === true && this.depth > 0) {
      this.visitor.close(name, this.depth);
    }
  }
}
