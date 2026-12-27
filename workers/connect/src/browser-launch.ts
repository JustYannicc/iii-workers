// A key that licenses the program iii's browser worker launches (auth.checked_by: browser). No request
// of connect's can test it; the program does, at each launch, and ends the launch with an exit status
// of its own when it does not take the key. The browser keeps how the latest launch went.
import { Effect, Option } from "effect";
import { call } from "iii-effect";

import type { AccountRecord } from "./accounts.ts";
import { programVersion } from "./browser-program.ts";
import { browserChromium } from "./callees.ts";
import type { Service } from "./contracts.ts";
import { copies, grantOf } from "./declared-copy-records.ts";
import { deliveries } from "./delivery-records.ts";
import { fingerprintOf } from "./delivery-secrets.ts";
import { launchCheckOf } from "./proof.ts";
import { servedBy } from "./redirects.ts";
import { keyName, TokenStore } from "./token-store.ts";

/** The browser runs the program with --version for its answer, which takes a moment. */
const BROWSER_ANSWERS_WITHIN_MS = 8000;

/** Why a launch went without the program when its build was still being downloaded. */
const DOWNLOADING = "install_pending";

/** A fingerprint of the key the account has now, unless the store does not answer. */
const keyNow = Effect.fnUntraced(function* keyNow(record: AccountRecord) {
  const name = keyName(record.secret);
  return name === undefined
    ? Option.none<string>()
    : yield* (yield* TokenStore).read(name).pipe(
        Effect.flatMap(
          Option.match({
            onNone: () => Effect.succeedNone,
            onSome: (key) => Effect.asSome(fingerprintOf(key)),
          })
        ),
        Effect.orElseSucceed(() => Option.none<string>())
      );
});

/** The program's copy of a key as connect last wrote it for this very account, and when. */
const copyFor = Effect.fnUntraced(function* copyFor(
  service: Service,
  record: AccountRecord
) {
  const copy = Option.getOrUndefined(yield* copies.get(service.id));
  if (copy === undefined) {
    const delivery = Option.getOrUndefined(yield* deliveries.get(service.id));
    // An Allow that is still being carried out may not have reached the store.
    return delivery?.unfinished === true ? undefined : delivery;
  }
  return copy.writing === undefined &&
    copy.holder?.account_id === record.account_id &&
    copy.holder?.grant === grantOf(record)
    ? { written: copy.written, written_at: copy.at }
    : undefined;
});

/**
 * From when a launch is given the key the account has now: since the program's copy of it was
 * written, a declared one or one the person allowed. None while that copy is another key's, or may
 * be: Replace key writes it after the account has the new key, and a store that fails writes it
 * later. A launch before that says nothing of this key, whatever it came to.
 */
const givenSince = Effect.fnUntraced(function* givenSince(
  service: Service,
  record: AccountRecord
) {
  const copy = yield* copyFor(service, record);
  return copy?.written_at !== undefined &&
    Option.contains(yield* keyNow(record), copy.written)
    ? Date.parse(copy.written_at)
    : undefined;
});

/** How long finding out which version a build is may take in all: the check waits for it. */
const VERSION_WITHIN = "3 seconds";

/**
 * Which version of the program the browser last started, and the newer one that is out: said by the
 * provider's own worker, and by nobody else who serves a function of that name. Nothing when it does
 * not say, which is no word against the account.
 */
const versionOf = (provider: string, build: string) =>
  Effect.gen(function* versionSaid() {
    const asked = programVersion(provider);
    if (!Option.contains(yield* servedBy(asked.id, true), provider)) {
      return;
    }
    const { newer, version } = yield* call(asked, { build });
    if (version === undefined) {
      return;
    }
    return newer === undefined ? { version } : { newer, version };
  }).pipe(
    Effect.timeout(VERSION_WITHIN),
    Effect.tapError(({ _tag }) =>
      Effect.logInfo("a program's worker did not say which version it is", {
        failure: _tag,
      })
    ),
    // Swallowed on purpose: the row does without, and the launch says the same of the key.
    Effect.option,
    Effect.map(Option.getOrUndefined)
  );

/**
 * What the latest launch says of an account's key: when the program ran with it, that it refused it,
 * that it did not start for another reason, a build still being downloaded told apart, or nothing, as
 * when the browser has not started with this key yet or does not answer. Or that the browser does not
 * ask for this program at all now, so what was said of an earlier launch is over, or that it has not
 * asked for it since its worker began or the program was set, so which version started last is not known.
 */
export const latestLaunch = Effect.fn("connect.latestLaunch")(
  function* latestLaunch(service: Service, record: AccountRecord) {
    const check = launchCheckOf(service);
    if (check === undefined) {
      return;
    }
    const answer = yield* call(
      browserChromium,
      {},
      { timeout: BROWSER_ANSWERS_WITHIN_MS }
    ).pipe(
      Effect.tapError(({ _tag }) =>
        Effect.logInfo("the browser did not say how its last launch went", {
          failure: _tag,
        })
      ),
      Effect.option
    );
    if (Option.isNone(answer)) {
      return;
    }
    const { engine = "chromium", provider } = answer.value;
    const launch = provider ?? undefined;
    if (
      launch === undefined ||
      launch.worker !== check.provider ||
      engine !== "chromium"
    ) {
      return { said: "not_asked" as const };
    }
    if (launch.state === "unasked") {
      return { said: "unasked" as const };
    }
    const since = yield* givenSince(service, record);
    if (since === undefined || launch.timestamp < since) {
      return;
    }
    const at = new Date(launch.timestamp).toISOString();
    if (launch.state === "launched") {
      const build = launch.build ?? undefined;
      const program =
        build === undefined
          ? undefined
          : yield* versionOf(check.provider, build);
      return { at, program, said: "took" as const };
    }
    // Being asked for or installed now: this very launch says in a moment.
    if (launch.state !== "failed") {
      return;
    }
    // Nothing is wrong with it, and it does not run all the same, until a launch after that.
    if (launch.code === DOWNLOADING) {
      return { at, said: "downloading" as const };
    }
    const exit = launch.exit_code ?? undefined;
    return launch.code === "launch_failed" &&
      exit !== undefined &&
      check.refused_exits.includes(exit)
      ? { at, said: "refused" as const }
      : { at, said: "failed" as const };
  }
);
