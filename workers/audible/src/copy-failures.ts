// What a failed copy says: one fixed sentence per case, written here. A copy meets addresses
// (a licence's signed download address), servers' answers, Audible's own words in a refusal and
// bytes of the file itself; none of them goes into a failure, since callers keep and show it (a
// feed stores it on the book). What helps someone find out more, and holds none of that, goes on
// the copy's wide event through `note`.
import { Schema } from "effect";

import { DownloadFailed, LicenceDenial } from "./contracts.ts";

/** Every case a copy can fail with, its reason and its sentence. */
export const SAID = {
  addressUnreadable: [
    "failed",
    "the licence's download address could not be read",
  ],
  brokeOff: ["failed", "the book's download broke off"],
  coverNotStored: ["unavailable", "storage did not take the book's cover"],
  denied: ["not_licensed", "Audible did not grant a download of this book"],
  descriptionNotStored: [
    "unavailable",
    "storage did not take the copy's description",
  ],
  deviceNotGiven: [
    "no_device",
    "connect did not give the account's device registration",
  ],
  deviceUnanswered: [
    "no_device",
    "connect did not answer with the account's device registration",
  ],
  noAccountId: [
    "failed",
    "connect gave no id for the account, so its copies cannot be kept apart from another's",
  ],
  noAddress: ["not_licensed", "the licence carries no download address"],
  noAnswer: ["failed", "the book's download server did not answer"],
  noVoucher: ["not_licensed", "the licence carries no voucher"],
  notAaxc: ["unreadable", "the downloaded file could not be decrypted as AAXC"],
  notHttps: ["failed", "the book's download address is not HTTPS"],
  notOwned: [
    "not_owned",
    "the book is not in this account's library in that marketplace",
  ],
  notPublic: ["failed", "the book's download address is not a public address"],
  notStored: ["unavailable", "storage did not take the book"],
  redirects: [
    "failed",
    "the book's download address redirected more than five times",
  ],
  refused: ["failed", "the book's download server refused the download"],
  tooLarge: ["too_large", "the book is larger than maxDownloadMb allows"],
  unopenableFormat: [
    "not_licensed",
    "Audible offers this book only in a format this worker cannot open (Widevine-only titles need an Android registration)",
  ],
  voucherUnreadable: ["unreadable", "the licence's voucher could not be read"],
  wrongDevice: [
    "unreadable",
    "the licence's voucher did not open with this account's device registration",
  ],
} as const satisfies Record<
  string,
  readonly [DownloadFailed["reason"], string]
>;

export type Said = keyof typeof SAID;

/** The failure of one case, in its own words only. */
export const failed = (
  asin: string,
  said: Said,
  denied?: readonly LicenceDenial[]
) => {
  const [reason, message] = SAID[said];
  return new DownloadFailed(
    denied === undefined
      ? { asin, message, reason }
      : { asin, denied, message, reason }
  );
};

const isDenial = Schema.is(LicenceDenial);

/** Audible's reasons for a refused licence, each one known here or `other`, once each. */
export const denialsOf = (
  reasons: readonly { readonly rejectionReason?: string | null }[]
): LicenceDenial[] => [
  ...new Set(
    reasons.map(({ rejectionReason }) =>
      isDenial(rejectionReason) ? rejectionReason : "other"
    )
  ),
];

/** A licence's DRM as it may go on the wide event: one this worker knows of, or `other`. */
export const drmNoted = (drm: string) =>
  ["Adrm", "Mpeg", "Widevine", "PlayReady", "FairPlay"].includes(drm)
    ? drm
    : "other";
