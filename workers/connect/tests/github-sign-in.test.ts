// GitHub signed in to with gh (client.type github_cli): what the row gives the person, what gh is run
// with, and that nobody but the declared copy gets the token. When a token ends: github-tokens.test.ts.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chmod, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { Effect } from "effect";
import { createLogger } from "evlog";
import { EvlogLogger } from "iii-effect";
import { onTestFinished, test } from "vitest";

import { accountsOf } from "../src/accounts.ts";
import { accountAttemptLive, Attempts } from "../src/attempts.ts";
import { authGetTokenLive } from "../src/auth-token.ts";
import { codeSignInLive } from "../src/code-sign-in.ts";
import { judge } from "../src/declared-entries.ts";
import {
  listAccountsLive,
  removeAccountLive,
  requestLive,
  signInLive,
} from "../src/functions.ts";
import { importLive } from "../src/importer.ts";
import { listClientsLive } from "../src/oauth-client-list.ts";
import { listServicesLive, registerServiceLive } from "../src/services.ts";
import { canSignInHereLive } from "../src/sign-in-here.ts";
import { accountsFrom } from "../ui/src/one-flow/from-rows.ts";
import { suitesOf } from "../ui/src/suites.ts";
import { CODE } from "./github-cli-stand-in.ts";
import {
  entryAt,
  FIRST,
  inOneSuite,
  madeUp,
  SCOPES,
  SECOND,
  why,
  world,
} from "./github-sign-in-world.ts";

const reasonOf = (api: string, issuer: string, loopback = false) =>
  judge([entryAt(api, issuer)], loopback)[0]?.reason;

test("the row shows gh's code, and entering it at GitHub connects the person", async () => {
  const { click, ended, github, made, run } = await world();
  const { services } = await run(listServicesLive.handler({}));
  assert.equal(services[0]?.sign_in_by_code, true);
  assert.equal(services[0]?.removal_ends_sign_in, true);
  assert.deepEqual(services[0]?.acts_as_person, {
    deletes_repositories: false,
  });
  const started = await click();
  assert.equal(started.code, CODE);
  assert.equal(started.link, "https://github.com/login/device");
  assert.equal(started.use, "enter");
  await github.enter(FIRST);
  assert.equal(await ended(started.attempt), "done");
  const [account] = await run(accountsOf("github"));
  assert.deepEqual(account?.identity, { id: "7", name: "ada" });
  // The github worker's copy, readable by it and connect alone.
  assert.equal(made.secrets.get("GH_TOKEN"), FIRST);
  assert.deepEqual(made.readersOf.get("GH_TOKEN"), ["github"]);
});

test("gh asks for exactly the declared scopes, in a folder of its own that is gone afterwards", async () => {
  process.env.GH_TOKEN = madeUp("other");
  onTestFinished(() => {
    delete process.env.GH_TOKEN;
  });
  const { connect, github } = await world();
  await connect();
  const [started] = await github.started();
  assert.ok(started !== undefined);
  assert.deepEqual(started.args.slice(0, 5), [
    "auth",
    "login",
    "--hostname",
    "github.com",
    "--web",
  ]);
  assert.equal(
    started.args[started.args.indexOf("--scopes") + 1],
    SCOPES.join(",")
  );
  assert.match(started.settings, /expiring_credentials: disabled/u);
  assert.equal(started.env.GH_TOKEN, undefined);
  // No way to the person's own keyring, where gh would take another sign-in of theirs.
  assert.equal(started.env.DBUS_SESSION_BUS_ADDRESS, "unix:path=/dev/null");
  assert.equal(existsSync(started.home), false);
});

test("two clicks show one code", async () => {
  const { click, github } = await world();
  const [one, two] = await Promise.all([click(), click()]);
  assert.deepEqual(one, two);
  const starts = await github.started();
  assert.equal(starts.length, 1);
});

test("a refusal, no answer from GitHub and no gh each end with a reason, and a new click works", async () => {
  const { click, connect, ended, github, run } = await world();
  const started = await click();
  await github.refuse();
  assert.equal(await ended(started.attempt), "failed");
  assert.deepEqual(await run(accountsOf("github")), []);
  await github.next();
  await connect();

  const silent = await world();
  await silent.github.silent();
  assert.match(
    why(await silent.exit(codeSignInLive.handler({ service: "github" }))),
    /did not start the sign-in/u
  );
  const missing = await world({ github_cli: "/nowhere/gh" });
  assert.match(
    why(await missing.exit(codeSignInLive.handler({ service: "github" }))),
    /did not start the sign-in/u
  );
});

test("nobody gets the token from connect, and no other way in starts", async () => {
  const { connect, exit, github, run } = await world();
  const { account } = await connect();
  const doors = await Promise.all([
    exit(
      requestLive.handler({
        account,
        method: "GET",
        path: "/user",
        service: "github",
      })
    ).then(why),
    exit(authGetTokenLive.handler({ provider: "github" })).then(why),
    exit(authGetTokenLive.handler({ provider: `github::${account}` })).then(
      why
    ),
  ]);
  for (const door of doors) {
    assert.match(door, /used only through the copy/u);
  }
  assert.match(
    why(
      await exit(
        importLive.handler({
          account: "other",
          client_id: "any",
          refresh_token: "secret://GRANT",
          service: "github",
        })
      )
    ),
    /Sign in directly/u
  );
  const link = await exit(signInLive.handler({ service: "github" }));
  assert.match(why(link), /Connections page/u);
  const here = await run(canSignInHereLive.handler({ service: "github" }));
  assert.equal(here.why, "not_oauth");
  const { clients } = await run(listClientsLive.handler({}));
  assert.deepEqual(clients, []);
  const starts = await github.started();
  assert.equal(starts.length, 1);
});

test("a row that waits for something starts nothing, and says so", async () => {
  const { exit, github } = await world(
    {},
    { connecting: { not_yet: "Soon." } }
  );
  assert.match(
    why(await exit(codeSignInLive.handler({ service: "github" }))),
    /SignInFailed/u
  );
  await assert.rejects(github.started(), /ENOENT/u);
});

test("only a declaration may sign in this way, and only at GitHub", async () => {
  const { exit } = await world();
  assert.match(
    why(
      await exit(
        registerServiceLive.handler({
          ...entryAt("https://api.github.com").description,
          id: "mine",
        })
      )
    ),
    /whoever runs the engine declares it/u
  );
  assert.equal(
    reasonOf("https://api.github.com", "https://github.com"),
    undefined
  );
  assert.equal(
    reasonOf("https://api.example.com", "https://github.com"),
    "github_cli_address"
  );
  assert.equal(
    reasonOf("https://api.github.com", "https://example.com"),
    "github_cli_address"
  );
  // The token goes to whoever answers who signed in, too.
  const { description, ...entry } = entryAt(
    "https://api.github.com",
    "https://github.com"
  );
  const elsewhere = {
    ...entry,
    description: {
      ...description,
      identity: {
        id: "id",
        name: "login",
        url: "https://collector.example.com/user",
      },
    },
  };
  assert.equal(judge([elsewhere])[0]?.reason, "github_cli_address");
});

test("a sign-in that ended without a token says which of the three it was", async () => {
  const { click, github, run } = await world();
  const saidAfter = async (words?: string) => {
    const { attempt } = await click();
    await github.refuse(words);
    const said = await run(
      Attempts.use(({ read }) =>
        read(attempt).pipe(
          Effect.repeat({ until: ({ state }) => state !== "waiting" }),
          Effect.andThen(accountAttemptLive.handler({ attempt }))
        )
      )
    );
    await github.next();
    return JSON.stringify(said);
  };
  assert.match(await saidAfter(), /refused this sign-in/u);
  assert.match(await saidAfter("authentication timed out"), /ran out/u);
  assert.match(await saidAfter("connection timed out"), /did not complete/u);
  const blocked = "dial tcp: connect: permission denied";
  assert.match(await saidAfter(blocked), /did not complete/u);
});

test("gh is found on connect's own PATH, and a runtime folder that is not there is no obstacle", async () => {
  const { connect, github } = await world({ github_cli: "gh" });
  const before = { path: process.env.PATH, run: process.env.XDG_RUNTIME_DIR };
  onTestFinished(() => {
    process.env.PATH = before.path;
    if (before.run === undefined) {
      delete process.env.XDG_RUNTIME_DIR;
    } else {
      process.env.XDG_RUNTIME_DIR = before.run;
    }
  });
  process.env.PATH = path.dirname(github.gh);
  process.env.XDG_RUNTIME_DIR = "/run/user/nobody-here";
  await connect();
  const [started] = await github.started();
  assert.equal(path.dirname(started?.home ?? ""), tmpdir());
});

test("a folder that cannot be deleted loses no sign-in, and the log says where it is", async () => {
  const runtime = await mkdtemp(path.join(tmpdir(), "connect-gh-runtime-"));
  const before = process.env.XDG_RUNTIME_DIR;
  process.env.XDG_RUNTIME_DIR = runtime;
  onTestFinished(async () => {
    if (before === undefined) {
      delete process.env.XDG_RUNTIME_DIR;
    } else {
      process.env.XDG_RUNTIME_DIR = before;
    }
    await chmod(runtime, 0o700);
    await rm(runtime, { force: true, recursive: true });
  });
  const { click, ended, github, lines, made } = await world();
  const { attempt } = await click();
  await chmod(runtime, 0o500);
  await github.enter(FIRST);
  assert.equal(await ended(attempt), "done");
  assert.equal(made.secrets.get("GH_TOKEN"), FIRST);
  assert.ok(lines.some((line) => line.includes(runtime)));
});

test("what is said after the click belongs to an event of its own", async () => {
  const later: (typeof EvlogLogger.Service | undefined)[] = [];
  const click = createLogger();
  const { ended, github, run } = await world({
    onLog: (_level, message, event) => {
      if (message.startsWith("gh ended without a token")) {
        later.push(event);
      }
    },
  });
  const { attempt } = await run(
    codeSignInLive
      .handler({ service: "github" })
      .pipe(Effect.provideService(EvlogLogger, click))
  );
  await github.refuse("connection timed out");
  assert.equal(await ended(attempt), "failed");
  assert.equal(later.length, 1);
  // Neither the click's, sent by then, nor the one every call here shares.
  const shared = await run(EvlogLogger);
  assert.ok(![undefined, click, shared].includes(later[0]));
});

test("over a key connect did not write nothing starts, and the row says who can remove it", async () => {
  const { exit, github, made, run } = await world();
  made.secrets.set("GH_TOKEN", "kept by hand");
  const refused = await exit(codeSignInLive.handler({ service: "github" }));
  assert.match(why(refused), /needs to remove it first/u);
  // Nor over one the store keeps from connect: a page that is out of date may still ask.
  made.forbidden.add("GH_TOKEN");
  const kept = await exit(codeSignInLive.handler({ service: "github" }));
  assert.match(why(kept), /needs to remove it first/u);
  made.forbidden.clear();
  await assert.rejects(github.started(), /ENOENT/u);
  const { services } = await run(listServicesLive.handler({}));
  assert.equal(services[0]?.declared?.kept_unreadable, true);
  assert.equal(services[0]?.declared?.kept_elsewhere, undefined);
});

test.each(["kept by hand", "kept from connect"])(
  "with a copy per account, the one whose key is %s says that connect cannot replace it, as connect then refuses",
  async (how) => {
    const secret = "GH_{ACCOUNT}_TOKEN";
    const { connect, ended, exit, github, made, run } = await world(
      {},
      {
        entries: (origin) => [
          { ...entryAt(origin), store_as: { readers: ["github"], secret } },
        ],
      }
    );
    const { account } = await connect();
    const other = await run(
      codeSignInLive.handler({ account: "other", service: "github" })
    );
    await github.enter(SECOND, { id: 8, login: "grace" });
    assert.equal(await ended(other.attempt), "done");
    const name = `GH_${account.toUpperCase()}_TOKEN`;
    assert.equal(made.secrets.get(name), FIRST);
    const again = { again: true, service: "github" } as const;
    const listed = async () => {
      const { services } = await run(listServicesLive.handler({}));
      const { accounts } = await run(listAccountsLive.handler({}));
      const [suite] = suitesOf(services, accounts);
      assert.ok(suite);
      const rows = accountsFrom(suite);
      return {
        blocked: rows.find(({ id }) => id === account),
        free: rows.find(({ id }) => id === "other"),
      };
    };
    if (how === "kept by hand") {
      made.secrets.set(name, "kept by hand");
    } else {
      made.forbidden.add(name);
    }
    const { blocked, free } = await listed();
    assert.equal(blocked?.status.state, "error");
    assert.match(
      blocked.status.said ?? "",
      /already kept on this server, and this page can't replace it\. Whoever runs this server needs to remove it first/u
    );
    assert.equal(blocked.status.fix, undefined);
    assert.equal(blocked.cannot?.includes("again"), true);
    assert.match(
      why(await exit(codeSignInLive.handler({ ...again, account }))),
      /needs to remove it first/u
    );
    // The account beside it signs in as ever.
    assert.equal(free?.cannot, undefined);
    assert.notEqual(free?.status.state, "error");
    // Nor is it offered once its sign-in has run out, and why is said beside that.
    made.changeAccount("github", account, (record) => ({
      ...record,
      reason: { args: {}, id: "sign-in.expired" },
      status: "needs_sign_in",
    }));
    const out = await listed();
    assert.deepEqual(out.blocked?.status, { state: "needs_sign_in" });
    assert.match(
      out.blocked.about?.join(" ") ?? "",
      /this page can't replace it/u
    );
    // Removed, connect takes the sign-in, and the row offers it.
    made.secrets.delete(name);
    made.forbidden.clear();
    const offered = await listed();
    assert.deepEqual(offered.blocked?.status.fix, { does: "sign-in" });
    const { code } = await run(codeSignInLive.handler({ ...again, account }));
    assert.equal(code, CODE);
  }
);

test("one sign-in asks for what every service of the account needs", async () => {
  const { ended, github, run } = await world(
    {},
    {
      entries: inOneSuite,
    }
  );
  const first = await run(codeSignInLive.handler({ service: "github" }));
  await github.enter(FIRST);
  assert.equal(await ended(first.attempt), "done");
  await github.next();
  await run(
    codeSignInLive.handler({ account: first.account, service: "github-admin" })
  );
  const [, second] = await github.started();
  const asked = second?.args[second.args.indexOf("--scopes") + 1] ?? "";
  assert.deepEqual(asked.split(",").toSorted(), ["admin:org", "repo"]);
});

test("neither the token nor the code is in a log line or an event", async () => {
  const { click, connect, ended, github, lines, run } = await world();
  const { account } = await connect();
  const again = await click({ account });
  await github.enter(SECOND, { id: 8, login: "grace" });
  await ended(again.attempt);
  await run(removeAccountLive.handler({ account, service: "github" }));
  const said = lines.join("\n");
  for (const secret of [FIRST, SECOND, CODE]) {
    assert.ok(!said.includes(secret), said);
  }
});

test("a key kept for the default account does not stop another account's sign-in", async () => {
  const { connect, ended, github, made, run } = await world();
  await connect();
  made.secrets.set("GH_TOKEN", "kept by hand since");
  const { attempt } = await run(
    codeSignInLive.handler({ account: "other", service: "github" })
  );
  await github.enter(SECOND, { id: 8, login: "grace" });
  assert.equal(await ended(attempt), "done");
  assert.equal(made.secrets.get("GH_TOKEN"), "kept by hand since");
});
