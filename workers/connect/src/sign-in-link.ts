// Whether a sign-in link connect gave can open in the person's browser: a page that links to a
// sign-in checks it here first, the Connections page and every service's page alike
// (`connect/sign-in-link`). Pure, so a page and its tests use it as it is.

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

/**
 * The address to open, or why it cannot be: not an address, not https (plain http only on the
 * machine itself), or connect's own machine while this console runs on another (public_url not
 * set), where the person's browser would find nothing. Why is a fixed sentence: it never quotes
 * the link, its host or anything else connect answered.
 */
export const whyNotOpen = (
  url: string,
  consoleHost: string
): { readonly href: string } | { readonly why: string } => {
  if (!URL.canParse(url)) {
    return {
      why: "connect gave a sign-in link that is not an address. Check public_url in connect's settings.",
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
      why: "connect gave a sign-in link that is not https. Set public_url in connect's settings to the https address a browser reaches the engine's http worker at.",
    };
  }
  if (loopback && !LOOPBACK.has(consoleHost)) {
    return {
      why: "connect's sign-in links point at the engine's own machine, which this browser cannot reach. Set public_url in connect's settings to the address a browser reaches the engine's http worker at.",
    };
  }
  // A saved overview link from an older Connect no longer starts a sign-in.
  // Keep any path prefix on public_url and allow console-issued attempts.
  if (
    !parsed.pathname.endsWith("/connect/start") ||
    (
      parsed.searchParams.get("attempt") ??
      parsed.searchParams.get("service") ??
      ""
    ).trim() === ""
  ) {
    return {
      why: "That link cannot start a sign-in. Open the Connections page in iii's console.",
    };
  }
  return { href: parsed.href };
};
