// The secrets worker as the writer asks it: the same record for every account, readable by the
// pool. Records are found by the name every release so far has written them under.
import { Effect, Option, Schema } from "effect";
import { CallFailed } from "iii-effect";

import type { Release } from "./release.ts";

export const vaultBackend = "store";
const asked = Schema.decodeUnknownOption(
  Schema.Union([
    Schema.Struct({ name: Schema.String }),
    Schema.Struct({ ref: Schema.String }),
  ])
);
const nameOf = (request: ReturnType<typeof asked>) => {
  if (Option.isNone(request)) {
    return "";
  }
  return "name" in request.value
    ? request.value.name
    : request.value.ref.replace("secret://", "");
};

export const secrets = (release: Release, value: string) =>
  release.iii.testLayer({
    name: "pools",
    intercept: ({ functionId, payload }) => {
      const name = nameOf(asked(payload));
      const answers = new Map<string, Schema.Json>([
        ["secrets::status", { key: { ok: true } }],
        ["secrets::resolve", { name, value }],
        [
          "secrets::get",
          {
            name,
            ref: `secret://${name}`,
            store: "vault",
            backend: vaultBackend,
            consumers: ["pools"],
          },
        ],
      ]);
      const known =
        functionId === "secrets::status" || /^pool\.[a-z-]+$/u.test(name);
      const answer = known ? answers.get(functionId) : undefined;
      return answer === undefined
        ? Effect.fail(
            new CallFailed({
              functionId,
              code: "missing",
              message: "synthetic",
            })
          )
        : Effect.succeed(answer);
    },
  });
