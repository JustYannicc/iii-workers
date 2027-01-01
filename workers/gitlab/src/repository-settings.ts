// Only the harness knows which project settings apply to this repository.
import { Effect, Schema } from "effect";
import { call, withoutCallsAgain } from "iii-effect";
import { defineFunction } from "iii-effect/contract";

export const repositorySettings = defineFunction({
  description: "The person's merge preferences for a repository.",
  id: "harness::repositories::settings",
  input: Schema.Struct({
    host: Schema.String,
    repository: Schema.String,
  }),
  output: Schema.Struct({
    merge_method: Schema.NullOr(Schema.String),
    project: Schema.optionalKey(Schema.Json),
    remove_agent_credits: Schema.Boolean,
  }),
  readOnly: true,
});

/** Older harnesses have no such function. Its absence never holds up a merge. */
export const removesCredits = (
  webUrl: string,
  repository: string | null | undefined
) => {
  // URL.host drops an explicit default port. Item hosts keep it.
  const url = URL.parse(webUrl);
  const port = /^https?:\/\/[^/?#]+:(?<port>\d+)(?:[/?#]|$)/iu.exec(webUrl)
    ?.groups?.port;
  const host =
    url !== null && port !== undefined ? `${url.hostname}:${port}` : url?.host;
  if (
    host === undefined ||
    host === "" ||
    repository === undefined ||
    repository === null ||
    repository === ""
  ) {
    return Effect.succeed(false);
  }
  const limit = "5 seconds";
  return call(
    repositorySettings,
    { host, repository },
    { timeout: limit }
  ).pipe(
    withoutCallsAgain,
    Effect.map((answer) => answer.remove_agent_credits),
    Effect.timeout(limit),
    Effect.orElseSucceed(() => false)
  );
};
