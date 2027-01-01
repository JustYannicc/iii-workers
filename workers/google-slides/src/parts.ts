// A presentation in parts small enough for one answer: whole slides, in order, and where to read on.

import { bytesOf, MOST_BYTES } from "google-suite/answer-size";

// Allow for the title and layouts as well as the larger of null and the longest slide number.
export const roomForSlides = (
  details: { readonly slide_count: number },
  flag: "slides_truncated" | "truncated"
) => {
  const next_slide = details.slide_count > 9999 ? details.slide_count : null;
  const around = { ...details, slides: [], next_slide, [flag]: false };
  return MOST_BYTES - 1 - bytesOf(JSON.stringify(around));
};

/**
 * The slides from number `from` on (counted from 1) as `take` gives them, at most `most`, and the number
 * of the one the rest starts at. `take` answers nothing for a slide that does not fit any more; the first
 * one always has to be given, so that every part gets further.
 */
export const slidesFrom = <S, A>(
  slides: readonly S[],
  from: number,
  most: number,
  take: (slide: S, isFirst: boolean) => A | undefined
) => {
  const taken: A[] = [];
  for (const [index, slide] of slides.slice(from - 1).entries()) {
    const one = index < most ? take(slide, index === 0) : undefined;
    if (one === undefined) {
      return { next: from + index, taken };
    }
    taken.push(one);
  }
  return { next: null, taken };
};
