// A site that no longer takes an account for signed in answers with a visitor's cookies, or takes
// the session cookie back. Whatever answered, and however web-sessions asked, that never replaces
// the account's saved session. Every site a worker describes is asked here, a new one too.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { Predicate } from "effect";
import type { Types } from "effect";
import { onTestFinished, test } from "vitest";

import { call } from "../packages/iii-effect/src/index.ts";
import { networkOf } from "../workers/messages-bridges/src/networks/index.ts";
import { siteFor } from "../workers/messages-bridges/src/sites.ts";
import { check, json, run } from "../workers/web-sessions/src/contracts.ts";
import type { Site } from "../workers/web-sessions/src/contracts.ts";
import { withWebSessions } from "../workers/web-sessions/src/testing.ts";
import type {
  Answer,
  Pages,
  SiteRequest,
} from "../workers/web-sessions/src/testing.ts";
import { tsFiles } from "./contract-imports.ts";
import { callsIn } from "./source-tree.ts";
import { isRecord } from "./worker-shape.ts";

const root = path.join(import.meta.dirname, "../workers");

const isKit = (value: unknown): value is { readonly site: Site } =>
  Predicate.hasProperty(value, "site") &&
  Predicate.hasProperty(value.site, "signed_in");

const kitsMade = (file: string) =>
  callsIn(readFileSync(file, "utf-8"), file).filter(
    ({ callee }) => callee === "defineSite"
  ).length;

/** The files in which a worker describes a site, but for web-sessions' own test kit. */
const describing = readdirSync(root)
  .filter((name) => name !== "web-sessions")
  .map((name) => path.join(root, name, "src"))
  .filter((dir) => existsSync(dir))
  .flatMap(tsFiles)
  .filter((file) => {
    const text = readFileSync(file, "utf-8");
    return text.includes("defineSite(") && kitsMade(file) > 0;
  });

/** The kits a worker makes in a function, which its module exports none of. */
const madeBy = (worker: string) =>
  worker === "messages-bridges"
    ? readdirSync(path.join(root, worker, "src/networks")).flatMap((file) => {
        const { browserSignIn, label } = networkOf(path.basename(file, ".ts"));
        return browserSignIn === undefined
          ? []
          : [siteFor(label, browserSignIn)];
      })
    : [];

const sites = await Promise.all(
  describing.map(async (file) => {
    const worker = path.relative(root, file).split(path.sep)[0] ?? "";
    const loaded: unknown = await import(pathToFileURL(file).href);
    const kits = [
      ...(isRecord(loaded) ? Object.values(loaded).filter(isKit) : []),
      ...madeBy(worker),
    ];
    assert.ok(
      kits.length >= kitsMade(file),
      `${file} describes a site this test cannot see: export its kit`
    );
    return kits.map(({ site }) => ({ site, worker }));
  })
).then((found) => found.flat());

/** What a site sets when it answers a visitor: the session taken back for a visitor's own. */
const VISITOR = { "set-cookie": "session=visitor; Path=/" };
const refused: Answer = { headers: VISITOR, json: {}, status: 401 };

/** The site's page for a visitor: sent to its sign-in form where it names one, as its own does. */
const pageOf =
  ({ sign_in }: Site) =>
  (request: SiteRequest): Answer => {
    const id = sign_in?.password.replace(/^#/u, "") ?? "password";
    return sign_in === undefined || request.path === sign_in.path
      ? {
          headers: VISITOR,
          // ASVZ's signed-out element beside it: its check waits for the app to say something.
          html: `<form><input id="${id}" type="password"></form><app-login-provider-selector><app-switch-edu-button><button>Sign in</button></app-switch-edu-button></app-login-provider-selector>`,
        }
      : { headers: VISITOR, redirect: sign_in.path };
  };

/** A path without its query, as a request has it. */
const bare = (at: string) => at.split("?")[0] ?? at;

const isPage = (request: SiteRequest) =>
  !(request.headers.accept ?? "").includes("json");

type Kit = Awaited<ReturnType<typeof withWebSessions>>;

/** The site asked by `ask`, its pages a visitor's and its calls answered by `answer`. */
const asked = async (
  site: Site,
  ask: (kit: Kit) => Promise<object>,
  answer: (request: SiteRequest) => Answer = () => refused,
  /** A page that is no visitor's, such as the sign-in host's while a code is traded for a token. */
  other: (request: SiteRequest) => Answer | undefined = () => {}
) => {
  const page = pageOf(site);
  const pages: Pages = new Proxy(
    {},
    {
      get: () => (request: SiteRequest) =>
        isPage(request) ? (other(request) ?? page(request)) : answer(request),
    }
  );
  const worker = sites.find((one) => one.site === site)?.worker ?? site.id;
  // A site of another name than its worker's is pinned to it by whoever runs the engine.
  const owners = worker === site.id ? {} : { [site.id]: worker };
  const kit = await withWebSessions({ owners, site }, pages);
  onTestFinished(async () => {
    await kit.close();
  });
  const before = kit.savedOf("personal");
  assert.ok(before !== undefined);
  const result = await ask(kit);
  assert.deepEqual(kit.savedOf("personal"), before, JSON.stringify(result));
  return kit.seen;
};

for (const { site, worker } of sites) {
  const page =
    "css" in site.signed_in
      ? site.signed_in.path
      : (site.pages.find((p) => !p.includes("*")) ?? "/");
  const withTokens = (site.apis ?? []).flatMap(({ auth = [], origin }) =>
    auth.flatMap((one) =>
      "token" in one
        ? [{ ...one.token, inBody: one.in_body !== undefined, on: origin }]
        : []
    )
  );
  const codes = withTokens.flatMap(({ code_from: code }) =>
    code === undefined ? [] : [code]
  );
  // What web-sessions calls itself for a token: its endpoint, and where its one-use code comes from.
  const tokenPaths = new Set(
    [...withTokens, ...codes].map((one) => bare(one.path))
  );
  const isToken = (asks: string) => tokenPaths.has(asks);
  /** The sign-in host sends the frame back with a code, to a page of the site's that waits for it. */
  const trading = ({ origin, path: at }: SiteRequest): Answer | undefined => {
    const from = codes.find(({ provider }) => provider === origin);
    if (from !== undefined && at === "/code") {
      return { redirect: `${site.origins[0]}${from.back}?code=1&state=1` };
    }
    return codes.some(({ back }) => back === at) ? "" : undefined;
  };

  test(`${worker}, ${site.id}: a page that asks to sign in replaces nothing`, async () => {
    const seen = await asked(
      site,
      async (kit) =>
        await kit.run(
          call(run, {
            account: "personal",
            intent: "read",
            site: site.id,
            steps: [{ do: "go", path: page }],
          })
        )
    );
    assert.ok(seen.some((request) => request.path === page));
  });

  if ("css" in site.signed_in) {
    test(`${worker}, ${site.id}: the page that shows who is signed in, with no form and no one on it, replaces nothing`, async () => {
      const plain = { headers: VISITOR, html: "<h1>Welcome</h1>" };
      const kit = await withWebSessions({ site }, { [page]: plain });
      onTestFinished(async () => {
        await kit.close();
      });
      const before = kit.savedOf("personal");
      const result = await kit.run(
        call(run, {
          account: "personal",
          intent: "read",
          site: site.id,
          steps: [{ do: "go", path: page }],
        })
      );
      assert.ok(result._tag === "Success", JSON.stringify(result));
      assert.deepEqual(kit.savedOf("personal"), before);
    });
  }

  test(`${worker}, ${site.id}: a check that finds it signed out replaces nothing`, async () => {
    const seen = await asked(
      site,
      async (kit) =>
        await kit.run(call(check, { account: "personal", site: site.id }))
    );
    assert.ok(seen.length > 0);
  });

  /** What a call to an API needs whose token goes into the body: a body to go into. */
  const bodyFor = (origin = site.origins[0]) =>
    withTokens.some((token) => token.on === origin && token.inBody)
      ? { body: {} }
      : {};

  // One that reads and one that writes on each of its hosts: they all go the same way.
  const kinds = new Map(
    site.endpoints
      .filter((endpoint) => !isToken(endpoint.path))
      .toReversed()
      .map((e) => [`${e.origin} ${e.method === "GET"}`, e] as const)
  );
  for (const endpoint of kinds.values()) {
    const input: Types.Mutable<typeof json.input.Type> = {
      account: "personal",
      method: endpoint.method,
      path: endpoint.path.replaceAll("*", "1"),
      site: site.id,
      ...bodyFor(endpoint.origin),
    };
    if (endpoint.origin !== undefined) {
      input.origin = endpoint.origin;
    }

    test(`${worker}, ${site.id}: ${endpoint.method} ${endpoint.path} answering 401 replaces nothing`, async () => {
      const seen = await asked(
        site,
        async (kit) => await kit.run(call(json, input)),
        (request) =>
          isToken(request.path)
            ? {
                headers: Object.fromEntries(
                  withTokens.map((token) => [
                    token.from_header ?? "x-token",
                    "token-1",
                  ])
                ),
                json: Object.fromEntries([
                  ...withTokens.map(({ field = "access_token" }) => [
                    field,
                    "token-1",
                  ]),
                  ...codes.map(({ field, provider }) => [
                    field,
                    `${provider}/code`,
                  ]),
                ]),
              }
            : refused,
        trading
      );
      assert.ok(
        seen.some((request) => !isPage(request) && request.path === input.path),
        "the call reached the site"
      );
    });
  }

  const needsToken = site.endpoints.find(
    (e) =>
      !isToken(e.path) &&
      withTokens.some((token) => token.on === (e.origin ?? site.origins[0]))
  );
  if (needsToken !== undefined) {
    test(`${worker}, ${site.id}: a refused token replaces nothing`, async () => {
      const seen = await asked(
        site,
        async (kit) =>
          await kit.run(
            call(json, {
              account: "personal",
              method: needsToken.method,
              path: needsToken.path.replaceAll("*", "1"),
              site: site.id,
              ...bodyFor(needsToken.origin),
            })
          )
      );
      assert.ok(seen.some((request) => isToken(request.path)));
    });
  }
}
