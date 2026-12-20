/** Only validated geometry, colours and drawing-local references reach React. */
export interface Gradient {
  readonly id: string;
  readonly kind: "linearGradient" | "radialGradient";
  readonly parent?: string;
  readonly coordinates: Partial<
    Record<
      "x1" | "x2" | "y1" | "y2" | "cx" | "cy" | "r" | "fx" | "fy" | "fr",
      string
    >
  >;
  readonly gradientTransform?: string;
  readonly gradientUnits?: "userSpaceOnUse" | "objectBoundingBox";
  readonly spreadMethod?: "pad" | "reflect" | "repeat";
  readonly stops: readonly {
    readonly offset: string;
    readonly hex: string;
    readonly opacity: string;
  }[];
}

export interface Ink {
  readonly path: string;
  /** Solid colour or a representative colour for callers of logoOf. */
  readonly hex: string;
  readonly gradient?: string;
  readonly evenOdd?: boolean;
  readonly strokeWidth?: number;
  readonly transform?: string;
  readonly opacity?: number;
  readonly blur?: number;
}

export interface Drawing extends Ink {
  /** Simple Icons and the normalised gilbarbara paths use 0 0 24 24. */
  readonly viewBox?: string;
  /** Explicit clipping at the viewport, independent of any internal clip path. */
  readonly overflow?: "hidden";
  readonly layers?: readonly Ink[];
  readonly gradients?: readonly Gradient[];
  /** One silhouette clips a consecutive group of paths, after any blur. */
  readonly clip?: {
    readonly path: string;
    readonly start: number;
    readonly count: number;
    readonly transform?: string;
    readonly blur?: number;
  };
}

export interface Icon extends Drawing {
  readonly title: string;
  readonly dark?: Drawing;
}
