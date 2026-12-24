// The services of a suite one sign-in asks for are the person's choice: all of them at once, what
// they left out kept on the account, and what the provider did not grant said and kept apart.
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";

import { Deferred, Effect, Exit, Redacted, Schema } from "effect";
import { call } from "iii-effect";
import { stateGet, stateSwap } from "iii-effect/state";
import { afterEach, onTestFinished, test } from "vitest";

import {
  findAccount,
  needsSignIn,
  onOf,
  publicAccount,
  services,
  updateAccount,
} from "../src/accounts.ts";
import type { AccountRecord } from "../src/accounts.ts";
import type { OAuthService } from "../src/contracts.ts";
import { Credentials } from "../src/credentials.ts";
import { listAccountsLive, removeAccountLive } from "../src/functions.ts";
import { importLive } from "../src/importer.ts";
import { leaveOutServicesLive } from "../src/leave-out.ts";
import { addClientLive } from "../src/oauth-client-functions.ts";
import { say } from "../src/said.ts";
import { choiceAfter, sendsTo as sentTo } from "../src/service-choice.ts";
import { listServicesLive, registerServiceLive } from "../src/services.ts";
import { signInTabLive } from "../src/sign-in-tab.ts";
import { SignIns } from "../src/sign-in.ts";
import { tokenName } from "../src/token-store.ts";
import { AccountRecord as OldAccountRecord } from "./fixtures/stored-333cef97.ts";
import { inScope, makeWorld, open } from "./harness.ts";
import type { Intercept } from "./harness.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();
afterEach(() => {
  provider.withhold = [];
});

const member = (
  id: string,
  name: string,
  more: Partial<OAuthService> = {}
): OAuthService => ({
  ...provider.service,
  auth: {
    ...provider.service.auth,
    client: { type: "operator" },
    scopes: [`${id}.read`],
  },
  id,
  name,
  suite: { id: "office", name: "Office" },
  ...more,
});
const mail = member("mail", "Mail", { about: "Read and send mail" });
const files = member("files", "Files", { known_limit: "It may be refused" });
const photos = member("photos", "Photos", {
  unticked_because: "It changes the account",
});
const admin = member("admin", "Admin", {
  limited_to: "Only for administrators",
});
const ALL = [mail, files, photos, admin];
const ids = ALL.map(({ id }) => id);

const world = (intercept?: Intercept, made = makeWorld({}, intercept)) => {
  const { close, run } = open(made);
  onTestFinished(close);
  return async <A, E>(
    what: Effect.Effect<
      A,
      E,
      Parameters<typeof run>[0] extends Effect.Effect<unknown, unknown, infer R>
        ? R
        : never
    >
  ) => {
    const exit = await run(
      Effect.gen(function* ready() {
        for (const service of ALL) {
          yield* services.set(service.id, service);
        }
        yield* addClientLive.handler({
          client_id: "office",
          name: "Office",
          suite: "office",
        });
        return yield* what;
      })
    );
    assert.ok(Exit.isSuccess(exit), String(exit));
    return exit.value;
  };
};

/** Where a service of a shared suite would send the token, outside the provider. */
const sendsTo = (service: OAuthService, shared = true) =>
  sentTo(service, shared);

/** What the checklist does: asks where it would go, confirms that, and the person consents. */
const signIn = (input: Parameters<typeof signInTabLive.handler>[0]) =>
  Effect.gen(function* signedIn() {
    const review = yield* signInTabLive.handler(input);
    assert.ok("confirm" in review);
    const started = yield* signInTabLive.handler({
      ...input,
      confirm: review.confirm,
    });
    assert.ok("url" in started);
    const asked = new URL(started.url).searchParams.get("scope")?.split(" ");
    const done = yield* (yield* SignIns).finish(provider.consent(started.url));
    return { ...done, asked, review };
  });

/** The access token a request for Mail goes out with. */
const tokenOf = (record: AccountRecord) =>
  Effect.gen(function* read() {
    const credentials = yield* Credentials;
    return Redacted.value(yield* credentials.token(mail, record));
  });

/** The access token a request of a service goes out with now, for the first account. */
const tokenFor = (service: OAuthService) =>
  Effect.gen(function* read() {
    const credentials = yield* Credentials;
    return yield* credentials.token(
      service,
      yield* findAccount("office", "main")
    );
  });

const account = (name = "main") =>
  findAccount("office", name).pipe(Effect.flatMap(publicAccount));

test("one sign-in asks for everything ticked, and what was left out stays the person's choice", async () => {
  await world()(
    Effect.gen(function* chosen() {
      const { asked, record, review, withheld } = yield* signIn({
        left_out: ["admin"],
        service: "mail",
        services: ["mail", "files", "photos"],
      });
      assert.deepEqual(asked, ["mail.read", "files.read", "photos.read"]);
      assert.deepEqual(review.services, ["Mail", "Files", "Photos"]);
      assert.deepEqual(Object.keys(onOf(record)), ["mail", "files", "photos"]);
      assert.deepEqual(withheld, []);
      const shown = yield* account();
      assert.deepEqual(shown.left_out, ["admin"]);
      assert.equal(shown.withheld, undefined);
      // The page reads the same from the list.
      const { accounts } = yield* listAccountsLive.handler({});
      assert.deepEqual(accounts[0]?.left_out, ["admin"]);
    })
  );
});

test("a confirmation is for the services it named: one more ticked needs a new one", async () => {
  await world()(
    Effect.gen(function* bound() {
      const review = yield* signInTabLive.handler({
        service: "mail",
        services: ["mail", "files"],
      });
      assert.ok("confirm" in review);
      const refused = yield* signInTabLive
        .handler({
          confirm: review.confirm,
          service: "mail",
          services: ["mail", "files", "admin"],
        })
        .pipe(Effect.flip);
      assert.equal(refused._tag, "SignInFailed");
    })
  );
});

test("a service the provider does not grant stays off and is said, and the rest connects", async () => {
  await world()(
    Effect.gen(function* partly() {
      provider.withhold = ["admin.read", "photos.read"];
      const { record } = yield* signIn({
        left_out: [],
        service: "mail",
        services: ids,
      });
      assert.deepEqual(Object.keys(onOf(record)), ["mail", "files"]);
      const partial = yield* account();
      assert.equal(partial.status, "connected");
      assert.deepEqual(partial.withheld, ["admin", "photos"]);
      assert.equal(partial.left_out, undefined);

      // Photos is granted the second time; Admin is taken out, which settles it.
      provider.withhold = [];
      const { asked } = yield* signIn({
        account: "main",
        left_out: ["admin"],
        service: "photos",
        services: ["photos"],
      });
      assert.deepEqual(asked?.toSorted(), [
        "files.read",
        "mail.read",
        "photos.read",
      ]);
      const after = yield* account();
      assert.deepEqual(after.services, ["files", "mail", "photos"]);
      assert.deepEqual(after.left_out, ["admin"]);
      assert.equal(after.withheld, undefined);
    })
  );
});

test("adding services never takes away one that is on: a smaller grant saves nothing", async () => {
  await world()(
    Effect.gen(function* kept() {
      yield* signIn({
        left_out: ["admin", "photos"],
        service: "mail",
        services: ["mail"],
      });
      const before = yield* findAccount("office", "main");
      const token = yield* tokenOf(before);

      // Files is granted, and Mail, which was on, no longer is.
      provider.withhold = ["mail.read"];
      const adding = {
        account: "main",
        left_out: ["admin", "photos"],
        service: "files",
        services: ["files"],
      };
      const refused = yield* signIn(adding).pipe(Effect.flip);
      assert.ok(refused._tag === "SignInFailed");
      assert.equal(refused.said?.id, "sign-in.would-turn-off");
      assert.match(refused.reason, /\bMail\b/u);
      assert.doesNotMatch(refused.reason, /Files/u);
      assert.deepEqual(yield* findAccount("office", "main"), before);
      assert.equal(
        yield* tokenOf(before),
        token,
        "its old sign-in still works"
      );

      // With everything granted, the same press adds it.
      provider.withhold = [];
      yield* signIn(adding);
      assert.deepEqual((yield* account()).services, ["files", "mail"]);

      // A new service that is not granted stays off alone, as before.
      provider.withhold = ["photos.read"];
      yield* signIn({
        account: "main",
        left_out: ["admin"],
        service: "photos",
        services: ["photos"],
      });
      const after = yield* account();
      assert.deepEqual(after.services, ["files", "mail"]);
      assert.deepEqual(after.withheld, ["photos"]);
    })
  );
});

test("an account that has to be signed in again takes what is granted: its old sign-in is gone", async () => {
  await world()(
    Effect.gen(function* dead() {
      yield* signIn({ service: "mail", services: ["mail"] });
      const record = yield* findAccount("office", "main");
      yield* needsSignIn(record, "Office", say("credentials.removed"));
      provider.withhold = ["mail.read"];
      yield* signIn({ account: "main", service: "files", services: ["files"] });
      const after = yield* account();
      assert.equal(after.status, "connected");
      assert.deepEqual(after.services, ["files"]);
      assert.deepEqual(after.withheld, ["mail"]);
    })
  );
});

interface Pressed {
  /** The OAuth app it signs in through, by its ref; the suite's default if none is said. */
  readonly app?: string;
  readonly leftOut?: readonly string[];
  readonly turnsOn: readonly OAuthService[];
}

const begun = ({ app, leftOut, turnsOn }: Pressed) =>
  Effect.gen(function* begins() {
    const [first = mail] = turnsOn;
    const { url } = yield* (yield* SignIns).start(
      first,
      "main",
      turnsOn.map(({ id }) => id),
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      app,
      undefined,
      leftOut
    );
    return url;
  });

/** Finishes two sign-ins of one new account that were both begun before: what the later comes to. */
const oneAfterTheOther = (
  early: string,
  late: string,
  /** Between the two. */
  meanwhile: () => void = () => {}
) =>
  Effect.gen(function* finishedBoth() {
    const signIns = yield* SignIns;
    yield* signIns.finish(provider.consent(early));
    const before = yield* findAccount("office", "main");
    meanwhile();
    const later = yield* Effect.result(signIns.finish(provider.consent(late)));
    return { after: yield* findAccount("office", "main"), before, later };
  });

type Both = Effect.Success<ReturnType<typeof oneAfterTheOther>>;

/** The later one says connected, with the account the first made. */
const bothConnected = ({ after, later }: Both) => {
  assert.ok(later._tag === "Success", String(later));
  assert.equal(later.success.overtaken, true);
  assert.deepEqual(later.success.record, after);
  return later.success;
};

const laterFailed = ({ after, before, later }: Both) => {
  assert.ok(later._tag === "Failure" && later.failure._tag === "SignInFailed");
  assert.equal(later.failure.said?.id, "sign-in.account-changed");
  assert.deepEqual(after, before);
};

test("of two sign-ins of one person for a new account, the later is connected too and changes nothing", async () => {
  await world()(
    Effect.gen(function* same() {
      const both = { turnsOn: [mail, files] };
      const ended = yield* oneAfterTheOther(
        yield* begun(both),
        yield* begun({ turnsOn: [mail] })
      );
      assert.deepEqual(bothConnected(ended).withheld, []);
      assert.deepEqual(ended.after, ended.before);
    })
  );
});

test("the later of two sign-ins is connected too when the provider gives both the same part of what they asked", async () => {
  await world()(
    Effect.gen(function* partly() {
      provider.withhold = ["photos.read"];
      const both = { turnsOn: [mail, photos] };
      const ended = yield* oneAfterTheOther(
        yield* begun(both),
        yield* begun(both)
      );
      assert.deepEqual(bothConnected(ended).withheld, ["Photos"]);
      assert.deepEqual(ended.after, ended.before);
    })
  );
});

test("the later of two sign-ins is connected too when both asked for a service the account cannot use", async () => {
  await world()(
    Effect.gen(function* notTheirs() {
      const staff = { ...admin, not_for: ["example.com"] };
      yield* services.set(staff.id, staff);
      const both = { turnsOn: [mail, staff] };
      const ended = yield* oneAfterTheOther(
        yield* begun(both),
        yield* begun(both)
      );
      bothConnected(ended);
      assert.deepEqual(ended.after.not_for_account, ["admin"]);
      assert.deepEqual(ended.after, ended.before);
    })
  );
});

test("the later of two sign-ins is connected too when the provider gives it less than the first, and says nothing is missing", async () => {
  await world()(
    Effect.gen(function* less() {
      const both = { turnsOn: [mail, photos] };
      const ended = yield* oneAfterTheOther(
        yield* begun(both),
        yield* begun(both),
        () => {
          provider.withhold = ["photos.read"];
        }
      );
      assert.deepEqual(bothConnected(ended).withheld, []);
      assert.deepEqual(ended.after, ended.before);
    })
  );
});

test("the later of two sign-ins is connected too when it was granted more for a service the account cannot use", async () => {
  await world()(
    Effect.gen(function* notTurnedOn() {
      const staff = { ...admin, not_for: ["example.com"] };
      yield* services.set(staff.id, staff);
      const ended = yield* oneAfterTheOther(
        yield* begun({ turnsOn: [mail] }),
        yield* begun({ turnsOn: [mail, staff] })
      );
      bothConnected(ended);
      assert.deepEqual(ended.after.not_for_account, ["admin"]);
    })
  );
});

for (const [what, change] of [
  ["someone else's by now", { account_id: "another", left_out: ["photos"] }],
  ["in need of a sign-in by now", { status: "needs_sign_in" }],
] as const) {
  test(`the later of two sign-ins says nothing untrue when the account is ${what}, as its choice is written`, async () => {
    let armed = false;
    const made = makeWorld({}, (asked, proceed) => {
      if (
        armed &&
        asked.functionId === stateSwap.id &&
        JSON.stringify(asked.payload).includes('"scope":"connect.accounts"')
      ) {
        armed = false;
        made.changeAccount("office", "main", (record) => ({
          ...record,
          ...change,
        }));
      }
      return proceed;
    });
    await world(
      undefined,
      made
    )(
      Effect.gen(function* changedAsWritten() {
        const ended = yield* oneAfterTheOther(
          yield* begun({ turnsOn: [mail] }),
          yield* begun({ leftOut: ["files"], turnsOn: [mail] }),
          () => {
            armed = true;
          }
        );
        assert.equal(armed, false);
        assert.ok(ended.later._tag === "Failure");
        if ("account_id" in change) {
          assert.deepEqual(ended.after.left_out, change.left_out);
        }
      })
    );
  });
}

test("what the person left out in the later of two sign-ins is kept, and fails it when the account has it on", async () => {
  await world()(
    Effect.gen(function* leftOut() {
      const ended = yield* oneAfterTheOther(
        yield* begun({ turnsOn: [mail] }),
        yield* begun({ leftOut: ["files"], turnsOn: [mail] })
      );
      bothConnected(ended);
      assert.equal(ended.before.left_out, undefined);
      assert.deepEqual(ended.after.left_out, ["files"]);
    })
  );
  await world()(
    Effect.gen(function* on() {
      laterFailed(
        yield* oneAfterTheOther(
          yield* begun({ turnsOn: [mail, files] }),
          yield* begun({ leftOut: ["files"], turnsOn: [mail] })
        )
      );
    })
  );
});

test("the later of two sign-ins fails for someone else, another service or another OAuth app", async () => {
  const { person } = provider;
  onTestFinished(() => {
    provider.person = person;
  });
  const onlyMail = { turnsOn: [mail] };
  await world()(
    Effect.gen(function* anotherService() {
      laterFailed(
        yield* oneAfterTheOther(
          yield* begun(onlyMail),
          yield* begun({ turnsOn: [files] })
        )
      );
      // One that needs no permission of its own counts too.
      const plain = { ...photos, auth: { ...photos.auth, scopes: [] } };
      yield* services.set(plain.id, plain);
      yield* removeAccountLive.handler({ account: "main", service: "mail" });
      laterFailed(
        yield* oneAfterTheOther(
          yield* begun(onlyMail),
          yield* begun({ turnsOn: [mail, plain] })
        )
      );
    })
  );
  await world()(
    Effect.gen(function* anotherApp() {
      const early = yield* begun(onlyMail);
      const { client_ref: app } = yield* addClientLive.handler({
        client_id: "office-2",
        name: "Office 2",
        suite: "office",
      });
      laterFailed(
        yield* oneAfterTheOther(early, yield* begun({ ...onlyMail, app }))
      );
    })
  );
  await world()(
    Effect.gen(function* someoneElse() {
      laterFailed(
        yield* oneAfterTheOther(
          yield* begun(onlyMail),
          yield* begun(onlyMail),
          () => {
            provider.person = {
              email: "other@example.com",
              id: "someone-else",
            };
          }
        )
      );
    })
  );
});

for (const [what, changed] of [
  [
    "sends its token somewhere else",
    {
      ...mail,
      api: {
        ...mail.api,
        media_origins: [`${provider.service.api.base_url}0`],
      },
    },
  ],
  [
    "asks who is signed in somewhere else",
    {
      ...mail,
      identity: {
        id: "id",
        name: "email",
        url: `${provider.service.api.base_url.replace("127.0.0.1", "localhost")}/api/me`,
      },
    },
  ],
  [
    "needs more",
    { ...mail, auth: { ...mail.auth, scopes: ["mail.read", "mail.send"] } },
  ],
] as const) {
  test(`the later of two sign-ins fails when its service ${what} since the first`, async () => {
    await world()(
      Effect.gen(function* anew() {
        const early = yield* begun({ turnsOn: [mail] });
        yield* services.set(mail.id, changed);
        laterFailed(
          yield* oneAfterTheOther(early, yield* begun({ turnsOn: [changed] }))
        );
      })
    );
  });
}

for (const [what, change] of [
  ["needs a sign-in", { status: "needs_sign_in" }],
  ["is at another address", { site: "elsewhere.example" }],
] as const) {
  test(`the later of two sign-ins fails when the first's account ${what} by then`, async () => {
    const made = makeWorld();
    await world(
      undefined,
      made
    )(
      Effect.gen(function* changedSince() {
        const both = { turnsOn: [mail] };
        const ended = yield* oneAfterTheOther(
          yield* begun(both),
          yield* begun(both),
          () => {
            made.changeAccount("office", "main", (record) => ({
              ...record,
              ...change,
            }));
          }
        );
        laterFailed({ ...ended, before: { ...ended.before, ...change } });
      })
    );
  });
}

test("of two sign-ins that each add a service, the one finished last does not undo the other", async () => {
  await world()(
    Effect.gen(function* both() {
      yield* signIn({ service: "mail", services: ["mail"] });
      const signIns = yield* SignIns;
      const late = yield* signIns.begin(files, "main", []);
      yield* signIn({
        account: "main",
        service: "photos",
        services: ["photos"],
      });
      const before = yield* findAccount("office", "main");
      const refused = yield* signIns
        .finish(provider.consent(late))
        .pipe(Effect.flip);
      assert.ok(refused._tag === "SignInFailed");
      assert.equal(refused.said?.id, "sign-in.account-changed");
      assert.deepEqual(yield* findAccount("office", "main"), before);
    })
  );
});

test("two sign-ins that finish at once are saved one after the other, and neither undoes the other", async () => {
  const second = Deferred.makeUnsafe<null>();
  let armed = false;
  // As the first is about to write the account, the second finishes: it gets as far as it can.
  const intercept: Intercept = (asked, proceed) => {
    if (
      !armed ||
      asked.functionId !== stateSwap.id ||
      !JSON.stringify(asked.payload).includes('"scope":"connect.accounts"')
    ) {
      return proceed;
    }
    armed = false;
    const calls = provider.apiCalls.length;
    return Effect.gen(function* overlap() {
      yield* Deferred.succeed(second, null);
      let turns = 0;
      while (provider.apiCalls.length === calls || turns < 50) {
        yield* Effect.promise(async () => {
          await setImmediate();
        });
        turns = provider.apiCalls.length === calls ? 0 : turns + 1;
      }
      return yield* proceed;
    });
  };
  await world(intercept)(
    Effect.gen(function* overlapping() {
      yield* signIn({ service: "mail", services: ["mail"] });
      const signIns = yield* SignIns;
      const addFiles = yield* signIns.begin(files, "main", []);
      const addPhotos = yield* signIns.begin(photos, "main", []);
      armed = true;
      const [first, last] = yield* Effect.all(
        [
          signIns.finish(provider.consent(addFiles)),
          Deferred.await(second).pipe(
            Effect.andThen(
              Effect.suspend(() => signIns.finish(provider.consent(addPhotos)))
            )
          ),
        ].map((finish) => Effect.result(finish)),
        { concurrency: "unbounded" }
      );
      assert.equal(first?._tag, "Success");
      assert.ok(
        last?._tag === "Failure" && last.failure._tag === "SignInFailed"
      );
      assert.equal(last.failure.said?.id, "sign-in.account-changed");
      const after = yield* account();
      assert.deepEqual(after.services, ["files", "mail"]);
      assert.equal(after.status, "connected");
    })
  );
});

test("a service that needs more by now is not lost by adding another, and Reconnect settles it", async () => {
  await world()(
    Effect.gen(function* grown() {
      const adding = {
        account: "main",
        service: "photos",
        services: ["photos"],
      };
      yield* signIn({ service: "mail", services: ["mail", "files"] });
      const before = yield* findAccount("office", "main");
      yield* services.set("mail", {
        ...mail,
        auth: { ...mail.auth, scopes: ["mail.read", "mail.more"] },
      });
      provider.withhold = ["mail.more"];
      const refused = yield* signIn(adding).pipe(Effect.flip);
      assert.ok(refused._tag === "SignInFailed");
      assert.equal(refused.said?.id, "sign-in.would-turn-off");
      assert.match(refused.reason, /everything Mail needs/u);
      assert.deepEqual(yield* findAccount("office", "main"), before);

      yield* signIn({ account: "main", again: true, service: "files" });
      yield* signIn(adding);
      assert.deepEqual((yield* account()).services, ["files", "photos"]);
    })
  );
});

test("nothing granted connects nothing, and leaves an account as it was", async () => {
  await world()(
    Effect.gen(function* none() {
      yield* signIn({ service: "mail", services: ["mail"] });
      const before = yield* account();
      provider.withhold = ids.map((id) => `${id}.read`);
      const refused = yield* signIn({
        account: "main",
        service: "files",
        services: ["files", "photos"],
      }).pipe(Effect.flip);
      assert.equal(refused._tag, "SignInFailed");
      assert.deepEqual(yield* account(), before);
    })
  );
});

test("Reconnect asks for what is on alone and keeps what was left out", async () => {
  await world()(
    Effect.gen(function* renewed() {
      yield* signIn({
        left_out: ["admin", "photos"],
        service: "mail",
        services: ["mail", "files"],
      });
      const again = { account: "main", again: true, service: "mail" };
      const { asked } = yield* signIn(again);
      assert.deepEqual(asked?.toSorted(), ["files.read", "mail.read"]);
      assert.deepEqual((yield* account()).left_out, ["admin", "photos"]);

      // One taken away at the provider goes off, and the row can say so.
      provider.withhold = ["files.read"];
      yield* signIn(again);
      const less = yield* account();
      assert.deepEqual(less.services, ["mail"]);
      assert.deepEqual(less.withheld, ["files"]);
      assert.deepEqual(less.left_out, ["admin", "photos"]);

      // A renewal can still not be made to ask for more.
      const wider = yield* signInTabLive
        .handler({ ...again, services: ["mail", "photos"] })
        .pipe(Effect.flip);
      assert.equal(wider._tag, "SignInFailed");
    })
  );
});

test("a second account has a choice of its own", async () => {
  await world()(
    Effect.gen(function* two() {
      yield* signIn({ left_out: [], service: "mail", services: ids });
      provider.person = { email: "work@example.com", id: "u-2" };
      yield* signIn({
        account: "work",
        left_out: ["admin", "photos"],
        service: "mail",
        services: ["mail", "files"],
      });
      assert.equal((yield* account()).left_out, undefined);
      assert.deepEqual((yield* account("work")).left_out, ["admin", "photos"]);
    })
  );
});

test("what is left out can change without a sign-in, and turns nothing on", async () => {
  await world()(
    Effect.gen(function* leaving() {
      yield* signIn({ service: "mail", services: ["mail"] });
      const kept = yield* leaveOutServicesLive.handler({
        account: "main",
        // One this suite has never had among them.
        left_out: ["admin", "photos", "elsewhere"],
        service: "office",
      });
      assert.deepEqual(kept.services, ["mail"]);
      assert.deepEqual(kept.left_out, ["admin", "photos"]);
      const fewer = yield* leaveOutServicesLive.handler({
        account: "main",
        left_out: ["admin"],
        service: "office",
      });
      assert.deepEqual(fewer.left_out, ["admin"]);
    })
  );
});

test("what is left out goes off where it is on, and its next request is refused", async () => {
  await world()(
    Effect.gen(function* off() {
      yield* signIn({ service: "mail", services: ["mail", "files"] });
      yield* tokenFor(files);
      const kept = yield* leaveOutServicesLive.handler({
        account: "main",
        left_out: ["files"],
        service: "office",
      });
      assert.deepEqual(kept.services, ["mail"]);
      assert.deepEqual(kept.left_out, ["files"]);
      const refused = yield* tokenFor(files).pipe(Effect.flip);
      assert.equal(refused._tag, "SignInRequired");
      // The rest goes on with the same sign-in, and signing in again brings nothing back.
      yield* tokenFor(mail);
      const { asked } = yield* signIn({
        account: "main",
        again: true,
        service: "mail",
      });
      assert.deepEqual(asked, ["mail.read"]);
      assert.deepEqual((yield* account()).services, ["mail"]);
      // The last one stays: an account with nothing on is one to remove.
      const last = yield* leaveOutServicesLive
        .handler({ account: "main", left_out: ["mail"], service: "office" })
        .pipe(Effect.flip);
      assert.equal(last._tag, "SignInFailed");
      assert.deepEqual((yield* account()).services, ["mail"]);
    })
  );
});

test("a sign-in still open brings back nothing the person took out meanwhile: it is not kept, and says why", async () => {
  await world()(
    Effect.gen(function* takenOut() {
      yield* signIn({ service: "mail", services: ["mail", "files"] });
      const signIns = yield* SignIns;
      const late = yield* signIns.begin(photos, "main", []);
      yield* leaveOutServicesLive.handler({
        account: "main",
        left_out: ["files"],
        service: "office",
      });
      const before = yield* findAccount("office", "main");
      const refused = yield* signIns
        .finish(provider.consent(late))
        .pipe(Effect.flip);
      assert.ok(refused._tag === "SignInFailed");
      assert.equal(refused.said?.id, "sign-in.account-changed");
      assert.deepEqual(yield* findAccount("office", "main"), before);
    })
  );
});

test("a service that was off, asked for and taken out before the tab is finished is not turned on", async () => {
  await world()(
    Effect.gen(function* tickedThenOut() {
      yield* signIn({ service: "mail", services: ["mail"] });
      const signIns = yield* SignIns;
      const late = yield* signIns.begin(photos, "main", ["files"]);
      yield* leaveOutServicesLive.handler({
        account: "main",
        left_out: ["files"],
        service: "office",
      });
      const refused = yield* signIns
        .finish(provider.consent(late))
        .pipe(Effect.flip);
      assert.ok(refused._tag === "SignInFailed");
      assert.equal(refused.said?.id, "sign-in.account-changed");
      const kept = yield* account();
      assert.deepEqual(kept.services, ["mail"]);
      assert.deepEqual(kept.left_out, ["files"]);
      assert.equal(kept.withheld, undefined);
    })
  );
});

test("a service the provider withheld from one sign-in is turned on by the next one that gets it, though both were open", async () => {
  await world()(
    Effect.gen(function* twoTabs() {
      yield* signIn({ service: "mail", services: ["mail", "files"] });
      yield* needsSignIn(
        yield* findAccount("office", "main"),
        "Office",
        say("sign-in.unavailable")
      );
      const signIns = yield* SignIns;
      const one = yield* signIns.begin(mail, "main", ["files"]);
      const two = yield* signIns.begin(mail, "main", ["files"]);
      provider.withhold = ["files.read"];
      yield* signIns.finish(provider.consent(one));
      assert.deepEqual((yield* account()).services, ["mail"]);
      provider.withhold = [];
      yield* signIns.finish(provider.consent(two));
      const kept = yield* account();
      assert.deepEqual(kept.services.toSorted(), ["files", "mail"]);
      assert.equal(kept.withheld, undefined);
    })
  );
});

test("a service left out before the sign-in began is turned on by it", async () => {
  await world()(
    Effect.gen(function* changedTheirMind() {
      yield* signIn({ service: "mail", services: ["mail"] });
      yield* leaveOutServicesLive.handler({
        account: "main",
        left_out: ["files"],
        service: "office",
      });
      yield* signIn({ account: "main", service: "files", services: ["files"] });
      const kept = yield* account();
      assert.deepEqual(kept.services.toSorted(), ["files", "mail"]);
      assert.equal(kept.left_out, undefined);
    })
  );
});

test("a service left out, turned on and left out again stays off, whatever older sign-in is still open", async () => {
  await world()(
    Effect.gen(function* outOnceMore() {
      yield* signIn({ service: "mail", services: ["mail"] });
      yield* leaves("files");
      const signIns = yield* SignIns;
      const late = yield* signIns.begin(files, "main", []);
      yield* signIn({ account: "main", service: "files", services: ["files"] });
      yield* leaves("files");
      const refused = yield* signIns
        .finish(provider.consent(late))
        .pipe(Effect.flip);
      assert.ok(refused._tag === "SignInFailed");
      assert.equal(refused.said?.id, "sign-in.account-changed");
      const kept = yield* account();
      assert.deepEqual(kept.services, ["mail"]);
      assert.deepEqual(kept.left_out, ["files"]);
    })
  );
});

test("what a connect from before marks wrote back is still turned on by the sign-in that asks for it", async () => {
  await world()(
    Effect.gen(function* writtenBack() {
      yield* signIn({ service: "mail", services: ["mail"] });
      yield* leaves("files");
      const signIns = yield* SignIns;
      const late = yield* signIns.begin(files, "main", []);
      const before = yield* findAccount("office", "main");
      assert.deepEqual(Object.keys(before.left_out_marks ?? {}), ["files"]);
      // It keeps what is left out, and drops the marks it does not know.
      yield* updateAccount(
        before,
        ({ left_out_marks: _marks, ...rest }) => rest
      );
      yield* signIns.finish(provider.consent(late));
      const kept = yield* findAccount("office", "main");
      assert.deepEqual(Object.keys(onOf(kept)).toSorted(), ["files", "mail"]);
      assert.equal(kept.left_out, undefined);
      assert.equal(kept.left_out_marks, undefined);
    })
  );
});

test("a service taken out while a sign-in that asks for it is starting is not turned on by it", async () => {
  let takesOut: Effect.Effect<unknown> | undefined;
  await world(({ functionId, payload }, proceed) => {
    // The sign-in is being kept: its page has not opened yet.
    if (
      takesOut === undefined ||
      functionId !== "state::set" ||
      !inScope("connect.sign-ins")(payload)
    ) {
      return proceed;
    }
    const meanwhile = takesOut;
    takesOut = undefined;
    return Effect.andThen(meanwhile, proceed);
  })(
    Effect.gen(function* whileStarting() {
      yield* signIn({ service: "mail", services: ["mail", "files"] });
      const leaving = leaves("files");
      const context = yield* Effect.context<Effect.Services<typeof leaving>>();
      takesOut = leaving.pipe(Effect.provide(context));
      const signIns = yield* SignIns;
      const late = yield* signIns.begin(photos, "main", []);
      assert.equal(takesOut, undefined);
      const refused = yield* signIns
        .finish(provider.consent(late))
        .pipe(Effect.flip);
      assert.ok(refused._tag === "SignInFailed");
      assert.equal(refused.said?.id, "sign-in.account-changed");
      assert.deepEqual((yield* account()).services, ["mail"]);
    })
  );
});

test("a choice about one service says nothing new of another that was left out before", async () => {
  await world()(
    Effect.gen(function* besides() {
      yield* signIn({ service: "mail", services: ["mail"] });
      yield* leaves("files");
      const signIns = yield* SignIns;
      const late = yield* signIns.begin(files, "main", []);
      // The page sends the whole list each time, with what was left out before.
      yield* leaveOutServicesLive.handler({
        account: "main",
        left_out: ["files", "photos"],
        service: "office",
      });
      yield* signIns.finish(provider.consent(late));
      const kept = yield* account();
      assert.deepEqual(kept.services.toSorted(), ["files", "mail"]);
      assert.deepEqual(kept.left_out, ["photos"]);
    })
  );
});

test("a sign-in still open turns on again what an import with less access dropped, which is called withheld", async () => {
  const made = makeWorld();
  await world(
    undefined,
    made
  )(
    Effect.gen(function* importedLess() {
      yield* signIn({ service: "mail", services: ["mail"] });
      const { refresh_token: less } = Schema.decodeUnknownSync(
        Schema.fromJsonString(Schema.Struct({ refresh_token: Schema.String }))
      )(made.secrets.get(tokenName("office", "main")));
      yield* signIn({ account: "main", service: "files", services: ["files"] });
      const signIns = yield* SignIns;
      const late = yield* signIns.begin(photos, "main", []);
      made.secrets.set("IMPORT_OFFICE", less);
      yield* importLive.handler({
        account: "main",
        client_id: "office",
        refresh_token: "secret://IMPORT_OFFICE",
        service: "mail",
      });
      const imported = yield* account();
      assert.deepEqual(imported.services, ["mail"]);
      assert.deepEqual(imported.withheld, ["files"]);
      yield* signIns.finish(provider.consent(late));
      const kept = yield* account();
      assert.deepEqual(kept.services.toSorted(), ["files", "mail", "photos"]);
      assert.equal(kept.withheld, undefined);
    })
  );
});

test("an import says nothing was withheld of a service that is not registered now", async () => {
  const made = makeWorld();
  await world(
    undefined,
    made
  )(
    Effect.gen(function* notRegistered() {
      yield* signIn({ service: "mail", services: ["mail", "files"] });
      const { refresh_token: token } = Schema.decodeUnknownSync(
        Schema.fromJsonString(Schema.Struct({ refresh_token: Schema.String }))
      )(made.secrets.get(tokenName("office", "main")));
      made.secrets.set("IMPORT_OFFICE", token);
      yield* services.remove("files");
      yield* importLive.handler({
        account: "main",
        client_id: "office",
        refresh_token: "secret://IMPORT_OFFICE",
        service: "mail",
      });
      yield* services.set("files", files);
      const back = yield* account();
      assert.deepEqual(back.services, ["mail"]);
      assert.equal(back.withheld, undefined);
    })
  );
});

test("a service taken out as a sign-in is being saved is off after both", async () => {
  await world()(
    Effect.gen(function* atOnce() {
      yield* signIn({ service: "mail", services: ["mail", "files"] });
      const signIns = yield* SignIns;
      const late = yield* signIns.begin(photos, "main", []);
      yield* Effect.all(
        [
          signIns.finish(provider.consent(late)).pipe(Effect.result),
          leaves("files"),
        ],
        { concurrency: "unbounded" }
      );
      const kept = yield* account();
      assert.equal(kept.services.includes("files"), false);
      assert.deepEqual(kept.left_out, ["files"]);
    })
  );
});

const leaves = (id: string) =>
  leaveOutServicesLive
    .handler({ account: "main", left_out: [id], service: "office" })
    .pipe(Effect.result);

test("two windows that each take out the other's service leave one on, never none", async () => {
  await world()(
    Effect.gen(function* two() {
      yield* signIn({ service: "mail", services: ["mail", "files"] });
      const ended = yield* Effect.all([leaves("mail"), leaves("files")], {
        concurrency: "unbounded",
      });
      assert.deepEqual(ended.map(({ _tag }) => _tag).toSorted(), [
        "Failure",
        "Success",
      ]);
      assert.equal((yield* account()).services.length, 1);
    })
  );
});

test("a service nobody registers any more is neither left out nor withheld", async () => {
  await world()(
    Effect.gen(function* gone() {
      provider.withhold = ["admin.read"];
      yield* signIn({
        left_out: ["photos"],
        service: "mail",
        services: ["mail", "admin"],
      });
      yield* services.remove("admin");
      yield* services.remove("photos");
      const shown = yield* account();
      assert.equal(shown.left_out, undefined);
      assert.equal(shown.withheld, undefined);

      // Choosing among what is there now does not undo a choice about what is not.
      yield* leaveOutServicesLive.handler({
        account: "main",
        left_out: ["files"],
        service: "office",
      });
      yield* signIn({
        account: "main",
        left_out: [],
        service: "files",
        services: ["files"],
      });
      yield* services.set("photos", photos);
      assert.deepEqual((yield* account()).left_out, ["photos"]);
    })
  );
});

test("the connect it may roll back to reads an account with everything on, and drops nothing it knows", async () => {
  await world()(
    Effect.gen(function* rolledBack() {
      provider.withhold = ["photos.read"];
      yield* signIn({
        left_out: ["admin"],
        service: "mail",
        services: ["mail", "files", "photos"],
      });
      const stored = yield* call(stateGet, {
        key: "office:main",
        scope: "connect.accounts",
      });
      const old = Schema.decodeUnknownSync(OldAccountRecord)(stored);
      assert.deepEqual(Object.keys(old.on ?? {}), ["mail", "files"]);
      assert.equal(old.status, "connected");
      assert.deepEqual(old.scopes.toSorted(), ["files.read", "mail.read"]);
    })
  );
});

test("the page is told what each service is for, who can use it, and where a token would leave the provider", async () => {
  await world()(
    Effect.gen(function* listed() {
      yield* services.set(
        "stray",
        member("stray", "Stray", { api: { base_url: "https://example.org" } })
      );
      const { services: all } = yield* listServicesLive.handler({});
      const row = (id: string) => all.find((each) => each.id === id);
      assert.equal(row("mail")?.about, "Read and send mail");
      assert.equal(row("admin")?.limited_to, "Only for administrators");
      assert.equal(row("files")?.known_limit, "It may be refused");
      assert.equal(row("photos")?.unticked_because, "It changes the account");
      assert.equal(row("mail")?.sends_to, undefined);
      assert.equal(row("stray")?.sends_to, "example.org");

      // Named like the suite and naming none itself, it is one of them all the same.
      const { suite: _suite, ...office } = member("office", "Office", {
        api: { base_url: "https://office.example.org" },
      });
      yield* services.set("office", office);
      const again = yield* listServicesLive.handler({});
      assert.equal(
        again.services.find(({ id }) => id === "office")?.sends_to,
        "office.example.org"
      );
    })
  );
});

test("a description's words are plain: no address and no markup", async () => {
  await world()(
    Effect.gen(function* words() {
      for (const about of [
        "See https://example.org",
        "Open example.org/login",
        "Sign in at evil.example",
        "<b>Mail</b>",
        "",
      ]) {
        const refused = yield* registerServiceLive
          .handler({ ...mail, about })
          .pipe(Effect.flip);
        assert.ok(refused._tag === "ServiceRejected");
        assert.equal(refused.said?.id, "services.words", about);
      }
    })
  );
});

/** A service of Google's, with its own addresses. */
const google = (more: Partial<OAuthService["api"]>): OAuthService => ({
  ...mail,
  api: { base_url: "https://gmail.googleapis.com", ...more },
  auth: {
    ...mail.auth,
    authorization_endpoint: "https://accounts.google.com/o/oauth2/v2/auth",
    issuer: "https://accounts.google.com",
    token_endpoint: "https://oauth2.googleapis.com/token",
  },
  identity: {
    id: "sub",
    name: "email",
    url: "https://openidconnect.googleapis.com/v1/userinfo",
  },
});

test("a token stays with the provider on its own domains only", () => {
  assert.equal(sendsTo(google({})), undefined);
  assert.equal(
    sendsTo(google({ media_origins: ["https://lh3.googleusercontent.com"] })),
    undefined
  );
  // Others can have names under the same domain, so only that exact host is Google's.
  assert.equal(
    sendsTo(google({ media_origins: ["https://x.googleusercontent.com"] })),
    "x.googleusercontent.com"
  );
  assert.equal(
    sendsTo(google({ base_url: "https://googleapis.com.example.org" })),
    "googleapis.com.example.org"
  );
  // A public suffix of two labels is nobody's domain.
  const cn = google({ base_url: "https://people.other.com.cn" });
  assert.equal(
    sendsTo({
      ...cn,
      auth: {
        ...cn.auth,
        authorization_endpoint: "https://accounts.zoho.com.cn/auth",
        issuer: "https://accounts.zoho.com.cn",
        token_endpoint: "https://accounts.zoho.com.cn/token",
      },
    }),
    "people.other.com.cn"
  );
});

test("the choice after a sign-in: on is in neither list, and asked for but off is withheld", () => {
  assert.deepEqual(
    choiceAfter(
      { left_out: ["a", "b"], withheld: ["c", "d"] },
      { asked: ["a", "c", "e"], on: ["a", "c"] }
    ),
    { left_out: ["b"], withheld: ["d", "e"] }
  );
  assert.deepEqual(
    choiceAfter({ withheld: ["c"] }, { asked: [], leftOut: ["c"], on: [] }),
    { left_out: ["c"] }
  );
});

test("Reconnect says nothing was withheld of a service it could not ask for", async () => {
  await world()(
    Effect.gen(function* unregistered() {
      yield* signIn({ service: "mail", services: ["mail", "files"] });
      yield* services.remove("files");
      const { asked } = yield* signIn({
        account: "main",
        again: true,
        service: "mail",
      });
      assert.deepEqual(asked, ["mail.read"]);
      yield* services.set("files", files);
      const back = yield* account();
      assert.deepEqual(back.services, ["mail"]);
      assert.equal(back.withheld, undefined);
    })
  );
});

test("the address that says who signed in counts as a place the token goes", () => {
  const at = "https://who.example.org/me";
  const identity = { id: "id", name: "email" };
  assert.equal(
    sendsTo({ ...mail, identity: { ...identity, url: at } }),
    "who.example.org"
  );
  assert.equal(
    sendsTo({
      ...mail,
      identity: {
        ...identity,
        confirm_url: at,
        from: "id_token",
        issuer: "example.org",
      },
    }),
    "who.example.org"
  );
  // On its own a service is nobody else's sign-in, so there is no provider to leave.
  const { suite: _suite, ...alone } = mail;
  assert.equal(sendsTo({ ...alone, api: { base_url: at } }, false), undefined);
  // One that others joined by its id is part of a suite all the same.
  assert.equal(
    sendsTo({ ...alone, api: { base_url: at } }, true),
    "who.example.org"
  );
  // Where each account has an address of its own, the example is what is judged.
  const sited: OAuthService = {
    ...mail,
    api: { base_url: "https://people.{site}" },
    auth: {
      ...mail.auth,
      authorization_endpoint: "https://accounts.{site}/auth",
      issuer: "https://accounts.{site}",
      token_endpoint: "https://accounts.{site}/token",
    },
    identity: { ...identity, url: "https://accounts.{site}/me" },
    site: { example: "zoho.eu", kind: "host", name: "Your data centre" },
  };
  assert.equal(sendsTo(sited), undefined);
});
