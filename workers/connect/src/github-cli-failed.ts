import { Schema } from "effect";

/**
 * gh did not sign the person in. missing: it could not be started; no_folder: there is nowhere to
 * keep its files; no_code: it showed none; expired: nobody entered the code in time; refused: the
 * person declined at GitHub; broken: it ended without a token for any other reason.
 */
export class GitHubCliFailed extends Schema.TaggedError<GitHubCliFailed>()(
  "GitHubCliFailed",
  {
    why: Schema.Literals([
      "missing",
      "no_folder",
      "no_code",
      "expired",
      "refused",
      "broken",
    ]),
  }
) {}
