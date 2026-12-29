// The way for Git on this machine to fetch a project as the connected account. This worker says which
// project it is and who asks; the account's token stays in Connect, which opens the port.
import { closeGitRelay, openGitRelay } from "connect/contracts";
import { Effect, Schema } from "effect";
import { call, failureName, implement, settledCaller } from "iii-effect";

import {
  closeRelay,
  NotForThisCaller,
  openRelay,
  Project,
  User,
} from "./contracts.ts";
import type { RelayRefused } from "./contracts/relay.ts";
import { IDE } from "./contracts/relay.ts";
import { fixedAt, get, projectAt } from "./requests.ts";
import { API, note, service } from "./service.ts";

/** By the engine's own word for who calls. What a call says of itself is not looked at. */
const onlyIde = settledCaller.pipe(
  Effect.filterOrFail(
    ({ name, recognition }) => recognition === "recognised" && name === IDE,
    () => new NotForThisCaller({ only: IDE })
  ),
  Effect.asVoid
);

type Refused = typeof RelayRefused.Type;

const isVisibility = Schema.is(
  Schema.Literals(["public", "internal", "private"])
);

/** What GitLab's refusal means for whoever wants to clone. */
const ofStatus = (status: number): Refused => {
  switch (status) {
    case 401: {
      return "bad_token";
    }
    case 403: {
      return "forbidden";
    }
    case 404: {
      return "not_found";
    }
    case 429: {
      return "rate_limited";
    }
    default: {
      return "failed";
    }
  }
};

/** Why it was not opened, as the one word the ide worker knows. Its sentence stays on the wide event. */
const whyNot = (failure: {
  readonly _tag: string;
  readonly status?: number;
}): Refused => {
  switch (failure._tag) {
    case "AccountNotFound": {
      return "no_account";
    }
    case "SignInRequired": {
      return "bad_token";
    }
    case "ServiceUnavailable": {
      return "offline";
    }
    case "ServiceRefused": {
      return ofStatus(failure.status ?? 0);
    }
    default: {
      return "failed";
    }
  }
};

/**
 * The account to fetch with: the one named, else the default, else one connected at the host the
 * project is on. A person with an account at gitlab.com and one at their company's names neither.
 */
const accountFor = Effect.fnUntraced(function* accountFor(
  account: string | undefined,
  host: string | undefined
) {
  const row = yield* service.find(account);
  if (
    account !== undefined ||
    host === undefined ||
    row.site === undefined ||
    row.site === host
  ) {
    return row;
  }
  for (const name of yield* service.connected) {
    const other = yield* service.find(name);
    if (other.site === host) {
      return other;
    }
  }
  return row;
});

export const openRelayLive = implement(
  openRelay,
  ({ account, host, repository, secret_sha256 }) =>
    Effect.gen(function* opening() {
      yield* onlyIde;
      return yield* Effect.gen(function* opened() {
        const { account: name, site } = yield* accountFor(account, host);
        if (site === undefined || (host !== undefined && host !== site)) {
          return { refused: "other_host" as const };
        }
        // As the account itself: what it can't see is not found, and its name is GitLab's word.
        const [project, user] = yield* Effect.all(
          [
            get(name, projectAt(repository), Project),
            get(name, fixedAt(`${API}/user`), User),
          ],
          { concurrency: 2 }
        );
        yield* note({ project_id: project.id });
        const { id, port } = yield* call(openGitRelay, {
          account: name,
          host: site,
          // As GitLab has it now: under a name it had before, Git would be sent elsewhere.
          path: project.path_with_namespace,
          secret_sha256,
          service: service.service.id,
        });
        const { visibility } = project;
        const known = {
          full_name: project.path_with_namespace,
          id: project.id,
        };
        return {
          account: name,
          host: site,
          id,
          login: user.username,
          port,
          repository: isVisibility(visibility)
            ? { ...known, visibility }
            : known,
        };
      }).pipe(
        Effect.catch((error) => {
          const refused = whyNot(error);
          return note({ failed: failureName(error), refused }).pipe(
            Effect.as({ refused })
          );
        })
      );
    })
);

export const closeRelayLive = implement(closeRelay, ({ id }) =>
  Effect.gen(function* closing() {
    yield* onlyIde;
    return yield* call(closeGitRelay, {
      id,
      service: service.service.id,
    }).pipe(
      // One that could not be asked to close does so by itself, after two minutes of silence.
      Effect.catch((error) =>
        note({ failed: failureName(error) }).pipe(Effect.as({ closed: false }))
      )
    );
  })
);
