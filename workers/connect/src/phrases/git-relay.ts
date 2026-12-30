// What git-relay.ts says, by phrase id: connect's own words, rendered by said.ts.
import type { Phrases } from "../said-spec.ts";

export const gitRelayPhrases = {
  "git-relay.not-offered":
    "{{service}} is not described as a service whose repositories Git can fetch",
  "git-relay.other-host": "that is not the host this account is connected at",
  "git-relay.path":
    "a repository is named by its path, such as group/project, with letters, digits, ., _ and - alone",
  "git-relay.no-token": "what is kept for this account cannot be used for Git",
  "git-relay.too-many": "too many repositories are fetched at once; try again",
  "git-relay.no-port": "no port could be opened on this machine",
} as const satisfies Phrases<"git-relay">;
