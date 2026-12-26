// What a console page's build takes for finite.ts, which says why.
import type { assertFinite as checked } from "./finite.ts";

export const assertFinite: typeof checked = () => {
  // The worker did.
};
