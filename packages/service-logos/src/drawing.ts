/** Only path geometry and solid colours cross from the generator into React. */
export interface Ink {
  readonly path: string;
  readonly hex: string;
  readonly evenOdd?: boolean;
  readonly strokeWidth?: number;
}

export interface Drawing extends Ink {
  /** Simple Icons and the normalised gilbarbara paths use 0 0 24 24. */
  readonly viewBox?: string;
  readonly layers?: readonly Ink[];
}

export interface Icon extends Drawing {
  readonly title: string;
  readonly dark?: Drawing;
}
