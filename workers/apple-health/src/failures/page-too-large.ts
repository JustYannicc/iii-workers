import { MAX_PAGE_CHARACTERS } from "../limits.ts";

/** One element a read collects holds more characters than a page answers (MAX_PAGE_CHARACTERS). */
export class PageTooLargeError extends Error {
  override readonly name = "PageTooLargeError";
  constructor() {
    super(
      `One element of the export holds more than ${MAX_PAGE_CHARACTERS} characters of attributes, more than a page answers; Apple's largest hold tens of thousands. This is not an Apple Health export, or it is damaged.`
    );
  }
}
