// Telling an address from a podcast's name, for the worker and its page: a paid show's address is
// the listener's key, and the words of a search leave for Apple's directory.

const SCHEME = String.raw`:\/\/|:\\\\`;
/** As podcast apps write one, with nothing between: "Podcast: The Ride" is a name. */
const APP = String.raw`^\s*(?:www\.|(?:feed|itpc|pcast|podcast):(?=\S))`;
const QUERY = String.raw`[?&][\w.-]+=`;
/** A user name and password before a site, and a site as an address of the newer kind. */
const SIGN_IN = String.raw`:[^\s:@]+@\S`;
const LONG_NUMBER = String.raw`\[[\da-f:.]+\](?::\d|\/)`;
/** A path or a query under a site's name, of any script, under localhost or under a number. */
const PATH = String.raw`(?:[\p{L}\p{M}\p{N}-]\.\p{L}[\p{L}\p{M}\p{N}-]+|\blocalhost|\b\d{1,3}(?:\.\d{1,3}){3})(?::\d+)?(?:\/|\?(?=\S))`;
const PORT = String.raw`(?:\blocalhost|\b\d{1,3}(?:\.\d{1,3}){3}):\d+`;
const ADDRESS = new RegExp(
  [SCHEME, APP, QUERY, SIGN_IN, LONG_NUMBER, PATH, PORT].join("|"),
  "iu"
);

/** An address copied out of another one is escaped, and escaped again in the next. */
const ESCAPES = 3;
const unescaped = (words: string) => {
  let plain = words;
  for (let round = 0; round < ESCAPES; round += 1) {
    plain = plain.replaceAll(/%[2-7][\da-f]/giu, (escape) =>
      String.fromCodePoint(Number.parseInt(escape.slice(1), 16))
    );
  }
  return plain;
};

export const looksLikeAddress = (words: string) =>
  // As written too: an escaped space, once it is one, parts what stood together.
  ADDRESS.test(words) || ADDRESS.test(unescaped(words));
