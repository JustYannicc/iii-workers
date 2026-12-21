// Whether a sign-in link connect gave can open in the person's browser: a page that links to a
// sign-in checks it here first, the Connections page and every service's page alike
// (`connect/sign-in-link`). Pure, so a page and its tests use it as it is.

import { signInAddress } from "./sign-in-address.ts";

export const whyNotOpen = (
  url: string,
  consoleHost: string
): { readonly href: string } | { readonly why: string } => {
  const parsed = signInAddress(url, consoleHost);
  if ("why" in parsed) {
    return parsed;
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
