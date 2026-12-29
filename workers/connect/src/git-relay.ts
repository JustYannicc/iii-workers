// connect::git-relay::*: lets Git on this machine fetch one repository as an account, without Git, or
// the service's own worker, getting to know its token (git-relay/door.ts).
//
// The host is the account's own and the path is checked here again, so nothing a call says puts the
// account's token anywhere else. The name Git signs in with is the service's description's.
import { Effect, Option } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { accountIdOf, findAccount, suiteOf } from "./accounts.ts";
import { closeGitRelay, openGitRelay } from "./contracts.ts";
import { Credentials } from "./credentials.ts";
import { requestRefused } from "./failures.ts";
import { loginOf } from "./git-relay/login.ts";
import { GitRelays } from "./git-relay/relays.ts";
import { nameOf, say } from "./said.ts";
import type { Said } from "./said.ts";
import { serviceForRequest, whyNotSent } from "./service-for-request.ts";
import { atSite } from "./sites.ts";

const SEGMENT = /^[A-Za-z0-9_.][A-Za-z0-9_.-]{0,254}$/u;
const MOST_SEGMENTS = 32;

/** group/project, or deeper: names alone, none that leads up, and none with .git at its end. */
export const isRepositoryPath = (path: string) => {
  const names = path.split("/");
  return (
    names.length >= 2 &&
    names.length <= MOST_SEGMENTS &&
    names.every((name) => SEGMENT.test(name) && !/^\.+$/u.test(name)) &&
    !path.toLowerCase().endsWith(".git")
  );
};

const refuse = Effect.fnUntraced(function* refuse(why: string, reason: Said) {
  const log = yield* EvlogLogger;
  log.set({ connect: { refused: why } });
  return yield* requestRefused(reason);
});

export const openGitRelayLive = implement(openGitRelay, (input) =>
  Effect.gen(function* openGitRelayHandler() {
    const log = yield* EvlogLogger;
    log.set({ connect: { service: input.service } });
    const found = yield* serviceForRequest(input.service, false);
    const wrong = whyNotSent(found, {
      method: "GET",
      path: "/",
      service: found.id,
    });
    const user = found.git?.user;
    if (wrong !== undefined || user === undefined) {
      return yield* refuse(
        "not_git",
        wrong ?? say("git-relay.not-offered", { service: nameOf(found) })
      );
    }
    if (!isRepositoryPath(input.path)) {
      return yield* refuse("path", say("git-relay.path"));
    }
    const kept = yield* findAccount(
      suiteOf(found),
      input.account,
      found.id,
      found
    );
    const record = { ...kept, account_id: yield* accountIdOf(kept) };
    const service = atSite(found, record.site, record.region);
    const { host, protocol } = new URL(service.api.base_url);
    if (protocol !== "https:" || host !== input.host) {
      return yield* refuse("host", say("git-relay.other-host"));
    }
    // Asked for now, so the worker hears what is wrong with the account, and not Git.
    const credentials = yield* Credentials;
    const token = yield* credentials.token(service, record, undefined, true);
    if (Option.isNone(loginOf(user, token))) {
      return yield* refuse("token", say("git-relay.no-token"));
    }
    const relays = yield* GitRelays;
    const opened = yield* relays.open({
      hash: Buffer.from(input.secret_sha256, "hex"),
      record,
      repository: `https://${host}/${input.path}.git`,
      service,
      user,
    });
    log.set({ connect: { relay: opened.id } });
    return { account: record.account, ...opened };
  })
);

export const closeGitRelayLive = implement(closeGitRelay, (input) =>
  Effect.gen(function* closeGitRelayHandler() {
    const log = yield* EvlogLogger;
    log.set({ connect: { service: input.service } });
    const { id } = yield* serviceForRequest(input.service, false).pipe(
      // No request is made: nothing connect could refuse to send.
      Effect.catchTag("RequestRefused", Effect.die)
    );
    const relays = yield* GitRelays;
    const closed = yield* relays.close(id, input.id);
    log.set({ connect: { closed } });
    return { closed };
  })
);
