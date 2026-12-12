// Small helpers for shaping what leaves the worker.

/** Only the fields that are there: an optional key is never set to undefined. */
export const present = <T extends Record<string, unknown>>(fields: T) =>
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the filter drops exactly the undefined values the type removes.
  Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== undefined)
  ) as { [K in keyof T]?: Exclude<T[K], undefined> };

const EMAIL = /[^\s@"'<>(),;:]+@[^\s@"'<>(),;:]+\.[a-z]{2,}/giu;

export const withoutEmails = (text: string) =>
  text.replaceAll(EMAIL, "[email]");

/**
 * An error text as a person reads it: `{"error":{"type","message"}}` as `type: message`,
 * `{"error":"…"}` as its string, anything else as it is; email addresses replaced, at most 300
 * characters. Undefined for no text.
 */
export const readError = (text: string | undefined): string | undefined => {
  if (text === undefined || text.trim() === "") {
    return undefined;
  }
  let readable = text;
  try {
    const parsed: unknown = JSON.parse(text);
    const error =
      typeof parsed === "object" && parsed !== null && "error" in parsed
        ? parsed.error
        : undefined;
    if (typeof error === "object" && error !== null) {
      const type = "type" in error ? String(error.type) : "error";
      const message = "message" in error ? String(error.message) : "";
      readable = message === "" ? type : `${type}: ${message}`;
    } else if (typeof error === "string") {
      readable = error;
    }
  } catch {
    // Plain text.
  }
  return withoutEmails(readable).slice(0, 300);
};
