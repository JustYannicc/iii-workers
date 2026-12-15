// What the feed keeps on a book whose copy failed: a sentence of its own per kind of failure,
// never the failure's text. A copy's failure can carry Audible's words, a server's answer or an
// address from the audible worker or connect, and a book's record outlives the call, so only the
// failure's codes cross into it: its tag, the audible worker's `reason` and the licence's
// `denied` codes, its status for a refusal.
import type {
  DownloadFailed,
  Failure as AudibleFailure,
} from "audible/contracts";
import type { CallFailed } from "iii-effect/contract";

const DOWNLOAD: Readonly<Record<DownloadFailed["reason"], string>> = {
  failed: "the audible worker could not fetch the book",
  no_device: "connect did not give the account's device registration",
  not_licensed: "Audible did not grant a download of this book",
  not_owned: "the book is not in this account's library in that marketplace",
  too_large:
    "the book is larger than the audible worker's maxDownloadMb allows",
  unavailable: "storage did not take the copy",
  unreadable: "the book's download could not be decrypted",
};

/** The sentence the feed keeps for a copy's failure. */
export const saidOf = (
  error: DownloadFailed | typeof AudibleFailure.Type | CallFailed
): string => {
  switch (error._tag) {
    case "DownloadFailed": {
      const denied =
        error.denied === undefined || error.denied.length === 0
          ? ""
          : ` (${error.denied.join(", ")})`;
      return `${DOWNLOAD[error.reason]}${denied}`;
    }
    case "AccountNotFound": {
      return "no Audible account by that name is connected";
    }
    case "SignInRequired": {
      return "the Audible account needs its person to sign in again in Connect";
    }
    case "ServiceUnavailable": {
      return "Audible could not be reached";
    }
    case "ServiceRefused": {
      return `Audible refused the request (HTTP ${error.status})`;
    }
    case "UnexpectedAnswer": {
      return "Audible's answer could not be read";
    }
    case "AnswerTooLarge": {
      return "Audible's answer was larger than connect hands on";
    }
    case "CallFailed": {
      return "the audible worker did not answer";
    }
    default: {
      return "the copy failed";
    }
  }
};
