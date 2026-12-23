const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

/**
 * The address to open, or why it cannot be: not an address, not https (plain http only on the
 * machine itself), or connect's own machine while this console runs on another (public_url not
 * set), where the person's browser would find nothing. Why is a fixed sentence: it never quotes
 * the link, its host or anything else connect answered.
 */
export const signInAddress = (
  url: string,
  consoleHost: string | undefined
): URL | { readonly why: string } => {
  if (!URL.canParse(url)) {
    return {
      why: "The sign-in link is broken, so it can't be opened. Try again; if it stays like this, the server's public address is wrong.",
    };
  }
  const parsed = new URL(url);
  const loopback = LOOPBACK.has(parsed.hostname);
  // Services accept a sign-in's return only over https, or on the machine itself.
  if (
    parsed.protocol !== "https:" &&
    !(parsed.protocol === "http:" && loopback)
  ) {
    return {
      why: "The sign-in can't open: services only accept one over https, and this server's public address isn't an https address.",
    };
  }
  if (loopback && consoleHost !== undefined && !LOOPBACK.has(consoleHost)) {
    return {
      why: "The sign-in can't open in this browser: its address only works on the server itself. The server needs a public address first.",
    };
  }
  return parsed;
};
