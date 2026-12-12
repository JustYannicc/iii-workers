// A string the parser handed out is a slice of the piece of XML it was read from, and V8 keeps
// that whole piece alive for as long as the slice is kept. A string kept past its element (a
// source's name, a unit, a zone, a count's name, a page's attributes) is detached first, so it
// holds only its own characters. tests/memory.test.ts measures it.

/**
 * `text` as a string of its own. Joining a character and slicing it off again makes V8 copy the
 * characters into a new string, a few nanoseconds for the short strings this is used on.
 */
export const detached = (text: string): string => `${text} `.slice(0, -1);
