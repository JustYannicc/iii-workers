// The one way to connect an account: every kind of service goes through the same steps, menu and
// states, and none of the parts that draw it names a service.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { parse } from "@babel/parser";
import { SERVICES } from "service-logos/services";
import { describe, test } from "vitest";

import { VAULT_APP } from "../src/vault-app.ts";
import {
  addressToCheck,
  appFor,
  asksBesidesApp,
  menuOf,
  nextFlow,
  opened,
} from "../ui/src/one-flow/flow.ts";
import type { Flow, Happened } from "../ui/src/one-flow/flow.ts";
import { AUTOMATIC, ITS_OWN } from "../ui/src/one-flow/service.ts";
import type { App, Kind, Service } from "../ui/src/one-flow/service.ts";
import { workedWords } from "../ui/src/one-flow/status.ts";

const KINDS: readonly Kind[] = ["code", "key", "mcp", "oauth", "website"];
const serviceOf = (kind: Kind, more: Partial<Service> = {}): Service => ({
  id: "some-service",
  kind,
  name: "Some service",
  ...more,
});
const app = (ref: string, more: Partial<App> = {}): App => ({
  accounts: [],
  clientId: `client-${ref}`,
  name: ref,
  redirect: "https://engine.example.com/connect/callback",
  ref,
  service: "some-service",
  ...more,
});
const after = (flow: Flow, ...happened: readonly Happened[]) => {
  let now = flow;
  for (const each of happened) {
    now = nextFlow(now, each);
  }
  return now;
};

describe("connecting an account", () => {
  test.for(KINDS)("%s ends connected by the same steps", (kind) => {
    const flow = after(
      opened(serviceOf(kind), [app("one")]),
      { type: "started" },
      { type: "checking" },
      { account: "sam@example.com", type: "connected" }
    );
    assert.deepEqual(flow.step, { account: "sam@example.com", at: "done" });
  });

  test("the address to check is said only for an app somebody surely registered", () => {
    const redirect = "https://engine.example.com/connect/callback";
    const own = serviceOf("oauth", { redirect });
    const either = serviceOf("oauth", { automatic: true, redirect });
    // Which of its apps an account has can be unknown, but each of them is somebody's.
    assert.equal(addressToCheck(own, ITS_OWN, false), redirect);
    assert.equal(addressToCheck(own, undefined, true), redirect);
    assert.equal(addressToCheck(either, "one", false), redirect);
    assert.equal(addressToCheck(either, AUTOMATIC, false), undefined);
    assert.equal(addressToCheck(either, ITS_OWN, false), undefined);
    // On the row the page does not know which one it went through.
    assert.equal(addressToCheck(either, "one", true), undefined);
  });

  test("a service with no OAuth app opens on the app's form, and goes on with the saved one", () => {
    const flow = opened(serviceOf("oauth"), []);
    assert.deepEqual(flow.step, { at: "app" });
    const saved = after(flow, { app: "new", type: "saved-app" });
    assert.equal(saved.app, "new");
    assert.deepEqual(saved.step, { at: "ask" });
  });

  test("the app is the account's own, else automatic, else the default, else the first", () => {
    const apps = [app("one"), app("two", { isDefault: true })];
    const oauth = serviceOf("oauth");
    assert.equal(appFor(oauth, apps, "one"), "one");
    assert.equal(appFor(oauth, apps, "gone"), "two");
    assert.equal(appFor(oauth, [app("one")]), "one");
    assert.equal(
      appFor(serviceOf("mcp", { automatic: true }), apps),
      AUTOMATIC
    );
    assert.equal(appFor(serviceOf("key"), apps), undefined);
  });

  test("where each account needs its own app, a new one takes a free app or adds one", () => {
    const own = serviceOf("oauth", { appPerAccount: true });
    const taken = app("one", {
      accounts: [{ details: [], id: "first", tag: "First workspace" }],
      inUse: true,
      isDefault: true,
    });
    assert.equal(appFor(own, [taken, app("two")]), "two");
    assert.deepEqual(opened(own, [taken]).step, { at: "app" });
    // One the person picks themselves is theirs to pick.
    assert.equal(appFor(own, [taken], "one"), "one");
  });

  test("a website with nothing to ask opens at once", () => {
    assert.deepEqual(opened(serviceOf("website"), []).step, { at: "waiting" });
  });

  test("a saved app starts the sign-in at once unless something else is asked", () => {
    assert.equal(asksBesidesApp(serviceOf("oauth")), false);
    assert.equal(
      asksBesidesApp(
        serviceOf("oauth", { asks: [{ label: "Address", name: "site" }] })
      ),
      true
    );
  });

  test("a refused key stays in its form, and a refused app in its own", () => {
    const refused: Happened = { said: "Not accepted.", type: "refused" };
    assert.deepEqual(
      after(opened(serviceOf("key"), []), { type: "checking" }, refused).step,
      { at: "ask", said: "Not accepted." }
    );
    assert.deepEqual(after(opened(serviceOf("oauth"), []), refused).step, {
      at: "app",
      said: "Not accepted.",
    });
  });
});

describe("an account's menu", () => {
  test.for(KINDS)("%s has the same entries in the same order", (kind) => {
    const withApp = kind === "oauth" || kind === "mcp";
    assert.deepEqual(menuOf(serviceOf(kind)), [
      "rename",
      "again",
      ...(withApp ? ["app"] : []),
      "uses",
      "limits",
      "remove",
    ]);
  });
});

describe("an account's state", () => {
  test("its details say when it last worked", () => {
    const at = Date.UTC(2026, 0, 2);
    const worked = (workedAt: number) =>
      workedWords({ state: "connected", workedAt }, at);
    assert.equal(worked(at + 5), "Checked just now");
    assert.equal(worked(at - 60_000), "Checked 1 minute ago");
    assert.equal(worked(at - 7_200_000), "Checked 2 hours ago");
    assert.equal(worked(at - 172_800_000), "Checked 2 days ago");
    assert.equal(workedWords({ state: "error" }, at), undefined);
    assert.equal(
      workedWords({ state: "connected", unanswered: true, workedAt: at }, at),
      "Couldn't check just now. We'll try again."
    );
  });
});

/** A file's code in lowercase words, its comments left out: `openThing` and `open-thing` are two. */
const wordsOfCode = (file: string): string => {
  let code = readFileSync(file, "utf-8");
  const { comments } = parse(code, {
    plugins: file.endsWith("x") ? ["typescript", "jsx"] : ["typescript"],
    sourceType: "module",
  });
  for (const { end, start } of (comments ?? []).toReversed()) {
    code = `${code.slice(0, start ?? 0)} ${code.slice(end ?? 0)}`;
  }
  const words = code
    .replaceAll(/(?<=[a-z0-9])(?=[A-Z])/gu, " ")
    .toLowerCase()
    .match(/[a-z0-9]+/gu);
  return ` ${(words ?? []).join(" ")} `;
};

/** The protocol and iii's worker for it, which are a kind of sign-in here, not a service. */
const ORDINARY: ReadonlySet<string> = new Set(["mcp", "mcp client"]);

const press = (trying: string) => ({ trying, type: "bring" }) as const;

describe("a sign-in from the person's own browser", () => {
  const website = serviceOf("website", { ownBrowser: ["www.example.com"] });
  const whose = {
    account: "personal",
    before: "new",
    name: "Ada",
    signIn: "sign-in-1",
  } as const;
  const said = "The site says that this sign-in is over.";
  const brought = (of: string) => ({ of, type: "brought", whose }) as const;
  const notBrought = (of: string) =>
    ({ of, said, type: "not-brought" }) as const;
  const ASKED = [{ type: "bring" }, press("a"), brought("a")] as const;
  const stepAfter = (...happened: readonly Happened[]) => {
    let flow = opened(website, []);
    for (const each of happened) {
      flow = nextFlow(flow, each);
    }
    return flow.step;
  };

  test("adding an account still opens the site at once", () => {
    assert.deepEqual(stepAfter(), { at: "waiting" });
  });

  test("an account is connected only by the yes to exactly the sign-in on screen", () => {
    const connected = { account: "personal", type: "connected" } as const;
    assert.deepEqual(stepAfter(...ASKED), { ...whose, at: "whose" });
    assert.deepEqual(
      stepAfter(...ASKED, { ...connected, signIn: whose.signIn }),
      { account: "personal", at: "done" }
    );
    for (const other of [connected, { ...connected, signIn: "sign-in-0" }]) {
      assert.deepEqual(stepAfter(...ASKED, other), { ...whose, at: "whose" });
      assert.deepEqual(stepAfter(press("a"), other), {
        at: "bring",
        trying: "a",
      });
    }
    // A yes that is answered after the person went back to the normal sign-in is not that one's.
    assert.deepEqual(
      stepAfter(
        ...ASKED,
        { type: "started" },
        { ...connected, signIn: whose.signIn }
      ),
      { at: "waiting" }
    );
  });

  test("what the site refused, or a yes that came too late, is handed over again", () => {
    const again = { at: "bring", said };
    assert.deepEqual(stepAfter(press("a"), notBrought("a")), again);
    assert.deepEqual(stepAfter(...ASKED, notBrought(whose.signIn)), again);
  });

  test("a no is no error", () => {
    assert.deepEqual(stepAfter(...ASKED, { type: "bring" }), { at: "bring" });
  });

  test("an answer to another press, or to none, changes nothing", () => {
    for (const answer of [brought("a"), notBrought("a")]) {
      assert.deepEqual(stepAfter({ type: "bring" }, answer), { at: "bring" });
      assert.deepEqual(
        stepAfter(press("a"), { type: "bring" }, press("b"), answer),
        { at: "bring", trying: "b" }
      );
      assert.deepEqual(stepAfter(press("a"), { type: "started" }, answer), {
        at: "waiting",
      });
      assert.deepEqual(stepAfter(...ASKED, answer), { ...whose, at: "whose" });
    }
  });

  test("what comes of a sign-in started before leaves the brought one on screen", () => {
    const others = [
      { type: "checking" },
      { type: "kept" },
      { said, type: "refused" },
      { said, type: "stopped" },
    ] as const;
    for (const other of others) {
      assert.deepEqual(stepAfter(press("a"), other), {
        at: "bring",
        trying: "a",
      });
      assert.deepEqual(stepAfter(...ASKED, other), { ...whose, at: "whose" });
    }
  });
});

/** Every service's id and name, and those only connect knows by a name of its own. */
const SERVICE_NAMES = new Set(
  [
    ...Object.entries(SERVICES).flatMap(([id, { title }]) => [id, title]),
    "home-exit-node",
    VAULT_APP.worker,
  ].flatMap((given) => {
    const name = (given.toLowerCase().match(/[a-z0-9]+/gu) ?? []).join(" ");
    // One letter is no name to look for.
    return name.length > 2 && !ORDINARY.has(name) ? [name] : [];
  })
);

/**
 * Where a name may stand, each with why. It is no place for a new one: what is special about a
 * service is data connect gives.
 */
const MAY_NAME: ReadonlyMap<string, readonly string[]> = new Map([
  // The page's words for connect's own phrases about exactly these: a sign-in AWS refused to start
  // (device-sign-in.request-refused), and an exit route that is not up (web-sign-in.route.*).
  ["failure-words.ts", ["aws", "tailscale"]],
  // The Coding agents page says which tools connect's key page has a line for. None is a service
  // here; service-logos knows the names for the pages that show models.
  ["agents.ts", ["claude", "codex"]],
]);

test("nothing in the page's code names a service", () => {
  assert.ok(SERVICE_NAMES.size > 60);
  const folder = path.join(import.meta.dirname, "../ui/src");
  const named = readdirSync(folder, { recursive: true, encoding: "utf-8" })
    .filter((file) => /\.tsx?$/u.test(file))
    .flatMap((file) => {
      const words = wordsOfCode(path.join(folder, file));
      const found = [...SERVICE_NAMES].filter((name) =>
        words.includes(` ${name} `)
      );
      return found.length === 0 ? [] : [[file, found.toSorted()] as const];
    });
  assert.deepEqual(new Map(named), MAY_NAME);
});
