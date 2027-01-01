// GitLab expands the project's templates. Never reconstruct them from the title or description.
import { given, UnexpectedAnswer } from "connect/service";
import { Effect, Schema } from "effect";

import { removeAgentCredits } from "./agent-credits.ts";
import { maybe } from "./contracts.ts";
import type { Merges } from "./deploys.ts";
import { heldTo } from "./held.ts";
import { service } from "./service.ts";

const Defaults = Schema.Struct({
  data: Schema.Struct({
    project: Schema.Struct({
      mergeRequest: Schema.Struct({
        defaultMergeCommitMessage: maybe(Schema.String),
        defaultSquashCommitMessage: maybe(Schema.String),
        diffHeadSha: Schema.String,
      }),
    }),
  }),
});

interface Messages {
  readonly account: string | undefined;
  readonly iid: number;
  readonly merge: string | undefined;
  readonly project: typeof Merges.Type;
  readonly sha: string | undefined | null;
  readonly squash: boolean;
  readonly title: string;
}

const defaultsOf = ({ account, iid, project, sha }: Messages) =>
  Effect.gen(function* readDefaults() {
    const path = project.path_with_namespace;
    if (path === undefined || path === null || path === "") {
      return yield* new UnexpectedAnswer({
        reason: "the project has no path to read its commit messages",
        service: "GitLab",
      });
    }
    const answer = yield* service
      .sendWithHeaders({
        account,
        body: {
          query: `query($path: ID!, $iid: String!) {
          project(fullPath: $path) { mergeRequest(iid: $iid) {
            diffHeadSha defaultMergeCommitMessage defaultSquashCommitMessage
          } }
        }`,
          variables: { iid: String(iid), path },
        },
        method: "POST",
        path: "/api/graphql",
        reads: true,
      })
      .pipe(
        Effect.map(({ body }) => body),
        service.as(Defaults)
      );
    const mr = answer.data.project.mergeRequest;
    yield* heldTo("merge request", mr.diffHeadSha === sha);
    return mr;
  });

/** Send an override only where the text changes. A fast-forward has no merge commit. */
export const cleanMessages = (input: Messages) =>
  Effect.gen(function* clean() {
    const { merge, project, squash, title } = input;
    const hasMerge = project.merge_method !== "ff";
    const defaults =
      squash || (hasMerge && merge === undefined)
        ? yield* defaultsOf(input)
        : undefined;
    const original = merge ?? defaults?.defaultMergeCommitMessage;
    const squashed = defaults?.defaultSquashCommitMessage;
    if (
      (hasMerge && (original ?? "") === "") ||
      (squash && (squashed ?? "") === "")
    ) {
      return yield* new UnexpectedAnswer({
        reason: "GitLab did not give the default commit message to clean",
        service: "GitLab",
      });
    }
    const changed = (message: string | null | undefined) => {
      if (message === undefined || message === null || message === "") {
        return;
      }
      const cleanText = removeAgentCredits(message);
      return cleanText === message ? undefined : cleanText || title;
    };
    return given({
      merge_commit_message: hasMerge ? changed(original) : undefined,
      squash_commit_message: squash ? changed(squashed) : undefined,
    });
  });
