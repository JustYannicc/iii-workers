import { Effect, Schema } from "effect";

import {
  NoticeError,
  exchange,
  issue,
  malformed,
  routeUnavailable,
  success,
} from "./access.ts";
import type { Login, Runtime } from "./access.ts";

const Models = Schema.Struct({
  data: Schema.Array(
    Schema.Struct({ id: Schema.String, owned_by: Schema.String })
  ),
});
const Answer = Schema.Struct({ choices: Schema.NonEmptyArray(Schema.Unknown) });
const checkRoute = (status: number) => {
  if (status === 401) {
    throw new NoticeError(
      "Inference key rejected (HTTP 401). A managed pool requires a member key from Access. Check the gateway origin and sign in again."
    );
  }
  if (status === 404) {
    throw routeUnavailable();
  }
};

export const doctor = async (rt: Runtime, identity: Login) => {
  const { key } = await issue(rt, identity, "short");
  const discovery = await exchange(
    rt,
    identity.origin,
    "/v1/models",
    undefined,
    key
  );
  checkRoute(discovery.status);
  const catalog = success(discovery);
  if (!Schema.is(Models)(catalog)) {
    throw malformed();
  }
  const labs = new Map<string, string>();
  for (const model of catalog.data) {
    if (!model.id || !/^[\w.-]{1,64}$/u.test(model.owned_by)) {
      throw malformed();
    }
    if (!labs.has(model.owned_by)) {
      labs.set(model.owned_by, model.id);
    }
  }
  if (labs.size === 0 || labs.size > 32) {
    throw new NoticeError(
      "No usable provider list. Check model access and gateway policy."
    );
  }
  const checks = await Effect.runPromise(
    Effect.forEach(
      [...labs],
      ([lab, model]) =>
        Effect.tryPromise({
          try: async () => {
            const reply = await exchange(
              rt,
              identity.origin,
              "/v1/chat/completions",
              {
                model,
                messages: [{ role: "user", content: "Reply OK" }],
                max_completion_tokens: 8,
                stream: false,
              },
              key,
              30_000
            ).catch(() => null);
            if (!reply) {
              rt.tell(`${lab} failed (connection or response)`);
              return false;
            }
            checkRoute(reply.status);
            const ok = reply.status === 200 && Schema.is(Answer)(reply.data);
            rt.tell(ok ? `${lab} OK` : `${lab} failed (HTTP ${reply.status})`);
            return ok;
          },
          catch: (error) =>
            error instanceof NoticeError ? error : malformed(),
        }),
      { concurrency: 1 }
    )
  );
  if (checks.includes(false)) {
    throw new NoticeError(
      "Check model availability, permissions and remaining quota."
    );
  }
};
