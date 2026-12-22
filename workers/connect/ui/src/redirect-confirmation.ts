import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";

import type { ProviderReview } from "./suites.ts";

export interface RedirectConfirmation {
  readonly key: string;
  readonly value: string;
}

// Keep the lookup synchronous so a remembered choice can open a tab in the click.
// Neither the client details nor the address go into the tab's storage verbatim.
const digest = (...parts: string[]) =>
  bytesToHex(sha256(JSON.stringify(parts)));

export const confirmationFor = (suite: string, review: ProviderReview) => {
  const app = review.registration;
  if (app === null) {
    return;
  }
  const client = digest(suite, review.address, app.ref, app.id);
  return {
    key: `iii.oauth.redirect.${client}`,
    value: digest(client, review.callback),
  };
};

export const remembered = ({ key, value }: RedirectConfirmation) => {
  try {
    return sessionStorage.getItem(key) === value;
  } catch {
    return false;
  }
};

export const forgetConfirmation = ({ key }: RedirectConfirmation) => {
  try {
    sessionStorage.removeItem(key);
    return true;
  } catch {
    return false;
  }
};

export const rememberConfirmation = ({ key, value }: RedirectConfirmation) => {
  try {
    sessionStorage.setItem(key, value);
  } catch {
    // A full or blocked store only means asking again next time.
  }
};
