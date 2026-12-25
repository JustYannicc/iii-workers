// What file-answers.ts takes in a description, in connect's own words, rendered by said.ts.
import type { Phrases } from "../said-spec.ts";

export const fileAnswersPhrases = {
  "file-answers.paths":
    "api.files takes at most 64 GET paths under base_url, each a template such as /files/{name}: it starts with a fixed part, holds no .., //, %, ? or {+name}, and {name*} once at most; slashes names placeholders {name} of that path",
  "file-answers.kept-back":
    "api.files names a path whose answers connect has to read: one under withhold, secret_answers or captures, or any of a service that lists its own addresses",
} as const satisfies Phrases<"file-answers">;
