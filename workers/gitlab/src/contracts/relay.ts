// gitlab::relay::*: the way for Git on this machine to fetch one project as the connected account.
// The same contract as iii's github worker has for github::relay::open, with what a GitLab of one's own
// adds: the host, and who sees the project.
//
// For the ide worker alone, once the person asked for that project to be cloned. The handler looks at the
// engine's own word for who calls (../relay.ts); an agent asks for a clone in its chat.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import { account, optional, ProjectId } from "./shapes.ts";

/** The one worker that may ask. */
export const IDE = "ide";

export class NotForThisCaller extends Schema.TaggedError<NotForThisCaller>()(
  "NotForThisCaller",
  {
    /** The worker that may. */
    only: Schema.String,
  }
) {
  override get message() {
    return `Only the ${this.only} worker may ask for this.`;
  }
}

/**
 * Why no relay is open, as one word: the words iii's github worker fails with where it has one, since
 * the ide worker says each of them to the person in its own.
 */
export const RelayRefused = Schema.Literals([
  "bad_token",
  "failed",
  "forbidden",
  "no_account",
  "not_found",
  "offline",
  "other_host",
  "rate_limited",
]);

export const openRelay = defineFunction({
  title: "Open a way for Git to fetch",
  callerBound: true,
  description:
    "For the ide worker alone: opens a port on 127.0.0.1 through which Git fetches one GitLab project as the connected account, without getting to know its token. It closes with gitlab::relay::close, after two minutes of silence, and once the account is not connected any more. When none could be opened the answer is { refused } with why: no_account, bad_token, forbidden, not_found, other_host, offline, rate_limited or failed. Not for agents.",
  error: NotForThisCaller,
  id: "gitlab::relay::open",
  input: Schema.Struct({
    account,
    host: optional(
      Schema.String,
      "The host the project's address names. Without a named account, one connected there is taken; a named one that is connected at another is refused (other_host)."
    ),
    repository: ProjectId,
    secret_sha256: Schema.String.check(
      Schema.isPattern(/^[0-9a-f]{64}$/u)
    ).annotate({
      description:
        "The SHA-256 of the secret Git sends with each request, as 64 hexadecimal digits. The secret itself is not sent.",
    }),
  }),
  // Which project a person clones is for the worker that asked.
  observable: false,
  onBehalf: "nobody_else",
  output: Schema.Union([
    Schema.Struct({ refused: RelayRefused }),
    Schema.Struct({
      account: Schema.String.annotate({
        description: "The account as Connections names it.",
      }),
      host: Schema.String.annotate({
        description: "The GitLab the account is connected at.",
      }),
      id: Schema.String.annotate({ description: "For gitlab::relay::close." }),
      login: Schema.String.annotate({
        description: "The account's username at GitLab.",
      }),
      port: Schema.Int.annotate({
        description: "On 127.0.0.1 of the machine Connect runs on.",
      }),
      repository: Schema.Struct({
        full_name: Schema.String.annotate({
          description: "Its full path as it is now, such as group/project.",
        }),
        id: Schema.Int.annotate({
          description:
            "GitLab's number for it, which stays when it gets another name.",
        }),
        visibility: Schema.optionalKey(
          Schema.Literals(["public", "internal", "private"]).annotate({
            description:
              "Who sees it. Left out when GitLab says something else, or nothing.",
          })
        ),
      }),
    }),
  ]),
});

export const closeRelay = defineFunction({
  title: "Close a way for Git to fetch",
  callerBound: true,
  description:
    "For the ide worker alone: closes a relay of gitlab::relay::open. Once it answers, nothing listens any more. closed: false when it was closed before. Not for agents.",
  error: NotForThisCaller,
  id: "gitlab::relay::close",
  input: Schema.Struct({ id: Schema.String }),
  observable: false,
  onBehalf: "nobody_else",
  output: Schema.Struct({ closed: Schema.Boolean }),
});
