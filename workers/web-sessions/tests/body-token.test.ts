// A token the site's pages put into the body of their calls, to an API on a host of its own, from
// an endpoint that answers 204 when nobody is signed in.
import assert from "node:assert/strict";

import type { Schema } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";
import { defineSite } from "web-sessions/site";
import { withWebSessions } from "web-sessions/testing";
import type { Answer, Pages } from "web-sessions/testing";

import {
  CONTRACT,
  listAccounts,
  register,
  SiteUnavailable,
} from "../src/contracts.ts";
import { leastContract } from "../src/site-shape.ts";
import type { Auth, Site } from "../src/site-shape.ts";
import { harness } from "./harness.ts";

const rail = "https://www.rail.example.com";
const login = "https://login.rail.example.com";
const api = "https://api.rail.example.com";
const token = "a-token-of-the-rail-1";
const field = "variables.accessToken";
type TokenAuth = Extract<Auth, { readonly token: unknown }>;
const inBody = {
  in_body: field,
  token: {
    field: "accessToken",
    method: "GET",
    origin: login,
    path: "/access-token?silent=true",
    signed_out_status: 204,
  },
} as const satisfies TokenAuth;

/** The site with its API on `at`, called through `transport`, its token as `auth` says. */
const railAt = (
  at: string,
  transport: "http" | "page",
  auth: readonly Auth[] = [inBody]
): Site => ({
  apis: [
    { auth, origin: at },
    ...[login, api].flatMap((origin) => (origin === at ? [] : [{ origin }])),
  ],
  endpoints: [
    { method: "GET", origin: login, path: "/access-token" },
    { method: "POST", origin: at, path: "/graph" },
  ],
  id: "rail",
  name: "Rail",
  origins: [rail],
  pages: ["/", "/en"],
  signed_in: { css: "[data-user]", path: "/en", signed_out: ".login" },
  transport,
});

const page = ({ account }: { readonly account: string | undefined }) =>
  account === undefined ? '<a class="login">Log in</a>' : "<b data-user>A</b>";
/** The API says back whatever it was sent, the token as well. */
const echo = ({ json }: { readonly json?: unknown }): Answer => ({
  json: { sent: json, words: `it was ${token}` },
});

const railWith = async (site: Site, pages: Pages = {}) => {
  const kit = defineSite(site);
  const h = await withWebSessions(kit, {
    "/": page,
    "/en": page,
    "POST /graph": echo,
    [`POST ${api}/graph`]: echo,
    [`${login}/access-token`]: ({ account }): Answer =>
      account === undefined
        ? { status: 204 }
        : { json: { accessToken: token } },
    ...pages,
  });
  return {
    ...h,
    asked: (path: string) => h.seen.filter((one) => one.path === path),
    ask: async (body?: Schema.Json) => {
      const asked = {
        account: "personal",
        method: "POST",
        origin: site.endpoints[1]?.origin ?? rail,
        path: "/graph",
      } as const;
      return await h.run(
        kit.json(body === undefined ? asked : { ...asked, body })
      );
    },
    kit,
  };
};

const query = { query: "query A { a }", variables: { language: "EN" } };
const withToken = {
  ...query,
  variables: { accessToken: token, language: "EN" },
};

for (const [where, at, transport] of [
  ["from the page, to an API host", api, "page"],
  ["from the page, to its own origin", rail, "page"],
  ["over HTTP", api, "http"],
] as const) {
  test(`${where}, the token goes into the body and never comes back`, async ({
    onTestFinished,
  }) => {
    const h = await railWith(railAt(at, transport));
    onTestFinished(h.close);
    const first = await h.ask(query);
    const second = await h.ask(query);
    assert.ok(first._tag === "Success", JSON.stringify(first));
    assert.ok(second._tag === "Success", JSON.stringify(second));
    assert.deepEqual(
      h.asked("/graph").map(({ json }) => json),
      [withToken, withToken]
    );
    assert.deepEqual(first.success.body, {
      sent: {
        ...query,
        variables: { accessToken: "[withheld]", language: "EN" },
      },
      words: "[withheld]",
    });
    // Fetched once and kept, and nowhere but in the body of the calls.
    assert.equal(h.asked("/access-token").length, 1);
    const elsewhere = [
      first,
      second,
      h.events,
      h.savedOf("personal"),
      h.seen.map(({ headers, query: asked }) => [headers, asked]),
    ];
    assert.ok(!JSON.stringify(elsewhere).includes(token));
  });
}

test("an API host is called from the page that shows who is signed in", async ({
  onTestFinished,
}) => {
  const h = await railWith(railAt(api, "page"));
  onTestFinished(h.close);
  const answer = await h.ask(query);
  assert.equal(answer._tag, "Success");
  assert.deepEqual(
    h.tabRequests.map(({ origin, pathname }) => `${origin}${pathname}`),
    [`${rail}/en`, `${login}/access-token`, `${api}/graph`]
  );
});

test("a json step sends the token in the body as well, and its result has none", async ({
  onTestFinished,
}) => {
  const h = await railWith(railAt(rail, "page"));
  onTestFinished(h.close);
  const run = async (body: Schema.Json) =>
    await h.run(
      h.kit.run({
        account: "personal",
        intent: { write: "Ask the API" },
        steps: [
          { do: "go", path: "/en" },
          {
            as: "answer",
            body,
            do: "json",
            method: "POST",
            path: "/graph",
            prepares: true,
          },
          // The run ends here, without the person's approval.
          {
            as: "who",
            do: "preview",
            fields: { name: { css: "[data-user]" } },
          },
          { commits: true, do: "click", target: { css: "[data-user]" } },
        ],
      })
    );
  const asked = await run(query);
  assert.ok(asked._tag === "Success", JSON.stringify(asked));
  assert.deepEqual(
    h.asked("/graph").map(({ json }) => json),
    [withToken]
  );
  assert.ok(!JSON.stringify([asked, h.events]).includes(token));
  assert.match(JSON.stringify(asked.success.results), /\[withheld\]/u);
  const own = await run({ variables: { accessToken: "mine" } });
  assert.ok(own._tag === "Failure");
  assert.equal(own.failure._tag, "NotAllowed");
  assert.equal(h.asked("/graph").length, 1);
});

for (const [what, body, reason] of [
  ["no body", undefined, /the body must be an object/u],
  ["a list", ["query"], /the body must be an object/u],
  ["text", "query A { a }", /the body must be an object/u],
  [
    "variables that are text",
    { variables: "a" },
    /variables must be an object/u,
  ],
  [
    "a token of the caller's own",
    { variables: { accessToken: "mine" } },
    /variables\.accessToken: set by the site's description/u,
  ],
] as const) {
  test(`a call with ${what} is refused with nothing sent`, async ({
    onTestFinished,
  }) => {
    const h = await railWith(railAt(api, "page"));
    onTestFinished(h.close);
    const result = await h.ask(body);
    assert.ok(result._tag === "Failure");
    assert.equal(result.failure._tag, "NotAllowed");
    assert.match(result.failure.message, reason);
    assert.deepEqual(h.seen, []);
  });
}

test("the status that says nobody is signed in means the person has to sign in", async ({
  onTestFinished,
}) => {
  for (const transport of ["page", "http"] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one site after another
    const h = await railWith(railAt(api, transport));
    onTestFinished(h.close);
    h.signOut("personal");
    // oxlint-disable-next-line no-await-in-loop -- one site after another
    const result = await h.ask(query);
    assert.ok(result._tag === "Failure");
    assert.ok(result.failure._tag === "NeedsPerson", String(result.failure));
    assert.equal(result.failure.why, "signed_out");
    assert.equal(h.asked("/graph").length, 0);
  }
});

const stranger = { "set-cookie": "session=a-visitor; Path=/" };
/** Two refusals that bring a visitor's session, as a site's does that turned somebody away. */
const refusals = [
  ["a 401", { headers: stranger, json: {}, status: 401 }],
  ["a redirect", { headers: stranger, redirect: `${rail}/later` }],
] as const satisfies readonly (readonly [string, Answer])[];
type Rail = Awaited<ReturnType<typeof railWith>>;

/** It is the site's trouble, and neither the account nor its saved session is touched. */
const isTrouble = async (
  h: Rail,
  result: { readonly _tag: string; readonly failure?: unknown },
  before: ReturnType<Rail["savedOf"]>
) => {
  assert.ok(result.failure instanceof SiteUnavailable, JSON.stringify(result));
  const kept = await h.run(call(listAccounts, { site: "rail" }));
  assert.ok(kept._tag === "Success");
  assert.equal(kept.success.accounts[0]?.state, "connected");
  assert.ok(before !== undefined);
  assert.deepEqual(h.savedOf("personal")?.cookies, before.cookies);
};

/** The same call as a step of a write, which stops at its preview. */
const asStep = (kit: Rail["kit"]) =>
  kit.run({
    account: "personal",
    intent: { write: "Ask the API" },
    steps: [
      { do: "go", path: "/en" },
      {
        as: "answer",
        body: query,
        do: "json",
        method: "POST",
        path: "/graph",
        prepares: true,
      },
      { as: "who", do: "preview", fields: { name: { css: "[data-user]" } } },
      { commits: true, do: "click", target: { css: "[data-user]" } },
    ],
  });

for (const [how, answer] of refusals) {
  for (const [what, place] of [
    ["the API", `POST ${api}/graph`],
    ["the token endpoint", `${login}/access-token`],
  ] as const) {
    test(`${how} from ${what} says nothing of who is signed in, and its session is not kept`, async ({
      onTestFinished,
    }) => {
      const h = await railWith(railAt(api, "page"), { [place]: answer });
      onTestFinished(h.close);
      const before = h.savedOf("personal");
      await isTrouble(h, await h.ask(query), before);
    });
  }

  test(`${how} drops the token the API was sent`, async ({
    onTestFinished,
  }) => {
    let refusing = true;
    const h = await railWith(railAt(api, "page"), {
      [`POST ${api}/graph`]: () => (refusing ? answer : { json: {} }),
    });
    onTestFinished(h.close);
    await h.ask(query);
    refusing = false;
    const after = await h.ask(query);
    assert.equal(after._tag, "Success");
    assert.equal(h.asked("/access-token").length, 2);
  });

  test(`${how} in a json step says nothing of who is signed in either`, async ({
    onTestFinished,
  }) => {
    const h = await railWith(railAt(rail, "page"), { "POST /graph": answer });
    onTestFinished(h.close);
    const before = h.savedOf("personal");
    const result = await h.run(asStep(h.kit));
    await isTrouble(h, result, before);
  });
}

test("a refusal the page may not read leaves the session from before it", async ({
  onTestFinished,
}) => {
  const h = await railWith(railAt(api, "page"), {
    "/en": (asked) => ({
      headers: { "set-cookie": "turn=2; Path=/" },
      html: page(asked),
    }),
    [`POST ${api}/graph`]: {
      headers: stranger,
      json: {},
      status: 401,
      unreadable: true,
    },
  });
  onTestFinished(h.close);
  const result = await h.ask(query);
  assert.ok(result._tag === "Failure");
  assert.equal(result.failure._tag, "SiteUnavailable");
  const saved = new Map(
    h.savedOf("personal")?.cookies.map(({ name, value }) => [name, value])
  );
  assert.equal(saved.get("session"), "personal");
  // What the page itself had turned over by then is the person's own, and is kept.
  assert.equal(saved.get("turn"), "2");
  // It may have been the token that was refused: the next call asks for a new one.
  await h.ask(query);
  assert.equal(h.asked("/access-token").length, 2);
});

for (const [where, ask] of [
  ["a call", async (h: Rail) => await h.ask(query)],
  ["a json step", async (h: Rail) => await h.run(asStep(h.kit))],
] as const) {
  test(`a cookie the page's own host turns over in ${where} is kept though its answer was cut off`, async ({
    onTestFinished,
  }) => {
    const h = await railWith(railAt(rail, "page"), {
      "POST /graph": { cut: true, headers: { "set-cookie": "turn=3; Path=/" } },
    });
    onTestFinished(h.close);
    const result = await ask(h);
    assert.ok(result._tag === "Failure");
    assert.equal(result.failure._tag, "SiteUnavailable");
    const turned = h
      .savedOf("personal")
      ?.cookies.find(({ name }) => name === "turn");
    assert.equal(turned?.value, "3");
  });
}

for (const [how, answer, turn] of [
  [
    "redirected",
    { headers: { "set-cookie": "turn=3; Path=/" }, redirect: `${rail}/en` },
    undefined,
  ],
  [
    "given",
    {
      headers: {
        "content-type": "application/pdf",
        "set-cookie": "turn=3; Path=/",
      },
      html: "a file",
    },
    "3",
  ],
] as const) {
  test(`what an API host sets with a file that is ${how} is ${turn === undefined ? "not " : ""}saved`, async ({
    onTestFinished,
  }) => {
    const site = railAt(api, "page", [
      { header: "authorization", token: inBody.token },
    ]);
    const h = await railWith(
      {
        ...site,
        endpoints: [
          ...site.endpoints,
          { method: "GET", origin: api, path: "/file" },
        ],
      },
      { [`GET ${api}/file`]: answer }
    );
    onTestFinished(h.close);
    const result = await h.run(
      h.kit.download({ account: "personal", origin: api, path: "/file" })
    );
    assert.equal(result._tag, how === "given" ? "Success" : "Failure");
    const saved = h
      .savedOf("personal")
      ?.cookies.find(({ name }) => name === "turn");
    assert.equal(saved?.value, turn);
  });
}

test("a refused call that is not a GET says that it may have acted", async ({
  onTestFinished,
}) => {
  const h = await railWith(railAt(api, "page"), {
    [`POST ${api}/graph`]: { json: {}, status: 401 },
  });
  onTestFinished(h.close);
  const result = await h.ask(query);
  assert.ok(result._tag === "Failure");
  assert.match(result.failure.message, /may have done what it asked/u);
});

test("a cookie the API turns over with an answer that was read is kept", async ({
  onTestFinished,
}) => {
  const h = await railWith(railAt(api, "page"), {
    [`POST ${api}/graph`]: {
      headers: { "set-cookie": "turn=3; Path=/" },
      json: {},
    },
  });
  onTestFinished(h.close);
  const result = await h.ask(query);
  assert.equal(result._tag, "Success");
  const turned = h
    .savedOf("personal")
    ?.cookies.find(({ name }) => name === "turn");
  assert.equal(turned?.value, "3");
});

test("over HTTP a 401 from the API is the site's trouble as well", async ({
  onTestFinished,
}) => {
  const [[, answer]] = refusals;
  const h = await railWith(railAt(api, "http"), {
    [`POST ${api}/graph`]: answer,
  });
  onTestFinished(h.close);
  const before = h.savedOf("personal");
  await isTrouble(h, await h.ask(query), before);
});

test("a status that a visitor's token alone names says nothing of an account", async ({
  onTestFinished,
}) => {
  const [[, answer]] = refusals;
  const h = await railWith(
    railAt(api, "page", [{ ...inBody, only: "visitor" }]),
    { [`POST ${api}/graph`]: answer }
  );
  onTestFinished(h.close);
  const result = await h.ask(query);
  assert.ok(result._tag === "Failure");
  assert.equal(result.failure._tag, "NeedsPerson");
});

test("a visitor's call goes out without a token", async ({
  onTestFinished,
}) => {
  const h = await railWith(railAt(api, "page"));
  onTestFinished(h.close);
  const result = await h.run(
    h.kit.json({
      body: query,
      guest: true,
      method: "POST",
      origin: api,
      path: "/graph",
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(
    h.asked("/graph").map(({ json }) => json),
    [query]
  );
});

const { signed_out_status: _said, ...unsaid } = inBody.token;
for (const [what, auth, answer] of [
  ["which the description does not name", unsaid, { status: 204 }],
  ["another than the one it names", inBody.token, { json: {}, status: 200 }],
] as const) {
  test(`a token answer without a token and a status ${what} is the site's trouble`, async ({
    onTestFinished,
  }) => {
    const h = await railWith(
      railAt(api, "page", [{ in_body: field, token: auth }]),
      { [`${login}/access-token`]: answer }
    );
    onTestFinished(h.close);
    const result = await h.ask(query);
    assert.ok(result._tag === "Failure");
    assert.equal(result.failure._tag, "SiteUnavailable");
    const kept = await h.run(call(listAccounts, { site: "rail" }));
    assert.ok(kept._tag === "Success");
    assert.equal(kept.success.accounts[0]?.state, "connected");
  });
}

test("a token that comes with that status is a token", async ({
  onTestFinished,
}) => {
  const said = { ...inBody.token, signed_out_status: 200 };
  const h = await railWith(
    railAt(api, "page", [{ in_body: field, token: said }])
  );
  onTestFinished(h.close);
  const answer = await h.ask(query);
  assert.equal(answer._tag, "Success");
});

test("a token of a header and one of the body are kept apart", async ({
  onTestFinished,
}) => {
  let made = 0;
  const h = await railWith(
    railAt(api, "page", [
      { header: "token", token: unsaid },
      { in_body: "token", token: unsaid },
    ]),
    {
      [`${login}/access-token`]: () => {
        made += 1;
        return { json: { accessToken: `rail-token-${made}` } };
      },
    }
  );
  onTestFinished(h.close);
  const answer = await h.ask({});
  assert.equal(answer._tag, "Success");
  const [sent] = h.asked("/graph");
  assert.equal(sent?.headers.token, "rail-token-1");
  assert.deepEqual(sent.json, { token: "rail-token-2" });
});

test("a description that uses either field needs contract 6", async () => {
  const site = railAt(api, "page");
  assert.equal(leastContract(site), 6);
  assert.equal(
    leastContract(
      railAt(api, "page", [{ header: "authorization", token: inBody.token }])
    ),
    6
  );
  assert.equal(
    leastContract(railAt(api, "page", [{ in_body: field, token: unsaid }])),
    6
  );
  // The worker the harness calls as is this site's own: only the version is wrong.
  const own = { ...site, id: "stand-in" };
  const old = await harness().run(call(register, { ...own, contract: 5 }));
  assert.ok(old._tag === "Failure" && old.failure._tag === "NotAllowed");
  assert.match(old.failure.message, /written for web-sessions contract 5/u);
  const now = await harness().run(
    call(register, { ...own, contract: CONTRACT })
  );
  assert.ok(now._tag === "Success", JSON.stringify(now));
});

for (const [first, second, fits] of [
  [{}, {}, false],
  [{}, { in_body: "variables" }, false],
  [{ in_body: "variables" }, {}, false],
  [{ in_body: "variables.access" }, {}, true],
  [{ only: "account" }, { only: "visitor" }, true],
  [{ only: "account" }, {}, false],
] as const) {
  test(`two tokens at ${JSON.stringify([first, second])} ${fits ? "fit" : "do not fit"} into one body`, async () => {
    const site = railAt(api, "page", [
      { ...inBody, ...first },
      { ...inBody, ...second },
    ]);
    const result = await harness().run(
      call(register, { ...site, contract: CONTRACT, id: "stand-in" })
    );
    assert.equal(result._tag, fits ? "Success" : "Failure");
    if (result._tag === "Failure") {
      assert.match(String(result.failure), /the same field of its body/u);
    }
  });
}

for (const [what, auth, reason] of [
  [
    "both a header and a field",
    { ...inBody, header: "authorization" },
    /exactly one of header and in_body/u,
  ],
  [
    "neither a header nor a field",
    { token: inBody.token },
    /exactly one of header and in_body/u,
  ],
  [
    "a signed-out status beside a sign-in host that says so",
    {
      in_body: field,
      token: {
        code_from: {
          back: "/back",
          field: "url",
          path: "/access-token",
          provider: login,
        },
        method: "GET",
        path: "/access-token",
        signed_out_status: 204,
      },
    },
    /signed_out_status is for a token without code_from/u,
  ],
] as const satisfies readonly (readonly [string, Auth, RegExp])[]) {
  test(`registration refuses a token with ${what}`, async () => {
    const site = railAt(rail, "page", [auth]);
    await assert.rejects(
      withWebSessions(
        {
          site: {
            ...site,
            endpoints: [
              ...site.endpoints,
              { method: "GET", path: "/access-token" },
            ],
          },
        },
        {}
      ),
      reason
    );
  });
}
