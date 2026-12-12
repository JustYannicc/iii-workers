// Visitors that collect elements of export.xml for the reads (reads.ts): a page of top-level
// elements of some names, each with its attributes and, as a flat list in order, the elements
// inside it that the read asks for. They say when the page is full, so the read stops there. A
// page holds at most MAX_PAGE_CHARACTERS: one that would hold more ends early, and an element
// larger than that alone fails. What is kept is detached from the XML; an element passed over
// (before the offset, or past the page) is only counted.
import { detached } from "./detached.ts";
import type { Attributes, Visitor } from "./document.ts";
import { PageTooLargeError } from "./failures/page-too-large.ts";
import {
  MAX_CHILDREN,
  TooManyChildrenError,
} from "./failures/too-many-children.ts";
import { MAX_PAGE_CHARACTERS } from "./limits.ts";

export interface Child {
  readonly attributes: Record<string, string>;
  readonly path: string;
}

export interface Collected {
  readonly name: string;
  readonly attributes: Record<string, string>;
  readonly children: Child[];
}

export interface CollectSpec {
  /** Top-level elements to look at. */
  readonly names: ReadonlySet<string>;
  /** Whether one of them, by its attributes, is wanted. */
  readonly wanted: (name: string, attrs: Attributes) => boolean;
  /** Elements directly inside to keep, with everything inside them; every one when absent. */
  readonly inside?: (name: string, attrs: Attributes) => boolean;
  /** Keep an element only when something inside it was kept. */
  readonly needsInside: boolean;
  readonly offset: number;
  readonly limit: number;
}

/** What an element or attribute costs a page beyond its characters. */
const ELEMENT_COST = 16;
const ATTRIBUTE_COST = 8;

/** A copy whose names are its own properties, whatever they are called, detached from the XML. */
const own = (attrs: Attributes): Record<string, string> =>
  Object.fromEntries(
    Object.entries(attrs).map(([name, value]) => [
      detached(name),
      detached(value),
    ])
  );

/** What attributes cost a page. */
const cost = (attrs: Attributes): number => {
  let characters = ELEMENT_COST;
  for (const [name, value] of Object.entries(attrs)) {
    characters += name.length + value.length + ATTRIBUTE_COST;
  }
  return characters;
};

interface Current extends Collected {
  /** Passed over: before the offset, or past a full page. Only whether it matches counts. */
  readonly passing: boolean;
  /** Elements kept inside it, those passed over included. */
  inside: number;
}

export class Collector implements Visitor {
  readonly items: Collected[] = [];
  /** More match past the page. */
  more = false;
  stop = false;
  private matched = 0;
  private current: Current | undefined;
  /** Characters of the page so far, the element being read included. */
  private characters = 0;
  /** Names from depth 2 down to where the reader is, and from where on they are kept. */
  private readonly path: string[] = [];
  private keptFrom: number | undefined;
  private readonly spec: CollectSpec;

  constructor(spec: CollectSpec) {
    this.spec = spec;
  }

  /** `characters` more on the page: past the budget, the page ends, or the element alone fails. */
  private spend(characters: number): void {
    this.characters += characters;
    if (this.characters <= MAX_PAGE_CHARACTERS) {
      return;
    }
    if (this.items.length === 0) {
      throw new PageTooLargeError();
    }
    // The element being read starts the next page.
    this.current = undefined;
    this.more = true;
    this.stop = true;
  }

  readonly open = (name: string, attrs: Attributes, depth: number): void => {
    if (this.stop) {
      return;
    }
    if (depth === 1) {
      this.path.length = 0;
      this.keptFrom = undefined;
      this.current = undefined;
      if (!(this.spec.names.has(name) && this.spec.wanted(name, attrs))) {
        return;
      }
      const passing =
        this.matched < this.spec.offset || this.items.length >= this.spec.limit;
      this.current = {
        attributes: passing ? {} : own(attrs),
        children: [],
        inside: 0,
        name,
        passing,
      };
      if (!passing) {
        this.spend(cost(attrs));
      }
      return;
    }
    const { current } = this;
    if (current === undefined) {
      return;
    }
    this.path.length = depth - 2;
    this.path.push(name);
    if (
      depth === 2 &&
      (this.spec.inside === undefined || this.spec.inside(name, attrs))
    ) {
      this.keptFrom = 2;
    }
    if (this.keptFrom === undefined) {
      return;
    }
    current.inside += 1;
    if (current.inside > MAX_CHILDREN) {
      throw new TooManyChildrenError();
    }
    if (current.passing) {
      return;
    }
    const path = detached(this.path.join("/"));
    current.children.push({ attributes: own(attrs), path });
    this.spend(cost(attrs) + path.length);
  };

  readonly close = (_name: string, depth: number): void => {
    if (depth === 2) {
      this.keptFrom = undefined;
    }
    const { current } = this;
    if (depth !== 1 || current === undefined) {
      return;
    }
    this.current = undefined;
    if (this.spec.needsInside && current.inside === 0) {
      return;
    }
    this.matched += 1;
    if (this.matched <= this.spec.offset) {
      return;
    }
    if (!current.passing) {
      this.items.push({
        attributes: current.attributes,
        children: current.children,
        name: current.name,
      });
      return;
    }
    this.more = true;
    this.stop = true;
  };
}

/** What a read of Me holds: Me's attributes once seen. */
export interface MeRead extends Visitor {
  readonly attributes: () => Record<string, string> | undefined;
  readonly stop: boolean;
}

/** The Me element, near the start of the file: done at Me, or at the first record (Me comes before them). */
export const readMe = (): MeRead => {
  let attributes: Record<string, string> | undefined;
  let stop = false;
  return {
    attributes: () => attributes,
    close: (name, depth) => {
      stop ||= depth === 1 && name === "Me";
    },
    open: (name, attrs, depth) => {
      if (depth !== 1) {
        return;
      }
      if (name === "Me") {
        attributes = own(attrs);
      } else if (name !== "ExportDate") {
        stop = true;
      }
    },
    get stop() {
      return stop;
    },
  };
};
