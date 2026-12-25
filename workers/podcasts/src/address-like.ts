// Telling an address from a podcast's name, for the worker and its page: a paid show's address is
// the listener's key, and the words of a search leave for Apple's directory.

/** A scheme, a www., a query, or a path under a site's name. */
const ADDRESS =
  /:\/\/|^\s*(?:www\.|(?:feed|itpc|pcast|podcast):)|[?&][\w.-]+=|[\w-]\.[a-z]{2,}(?::\d+)?\//iu;

export const looksLikeAddress = (words: string) => ADDRESS.test(words);
