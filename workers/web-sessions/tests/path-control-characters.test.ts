// An id with a second line in it goes to no site: some read an id line by line. Refused wherever a
// caller's path is asked for, before anything is opened or sent.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { call } from "iii-effect";
import { afterAll, test } from "vitest";

import {
  download,
  handOverStart,
  json,
  register,
  run,
  signIn,
} from "../src/contracts.ts";
import { holdsControl, plainPath } from "../src/rules.ts";
import { harness } from "./harness.ts";
import {
  describeStandIn,
  PASSWORD,
  SEED,
  startStandIn,
  USER,
} from "./stand-in/site.ts";

const site = await startStandIn();
afterAll(async () => {
  await site.close();
});

/** Every character refused, as a caller may write it: C0, DEL, C1, U+2028 and U+2029. */
const CONTROLS = [
  ...Array.from({ length: 0x20 }, (_, code) => code),
  ...Array.from({ length: 0x21 }, (_, at) => 0x7f + at),
  0x20_28,
  0x20_29,
].map((code) => String.fromCodePoint(code));

test("a path with a control character is not plain, as it is or encoded once or twice", () => {
  for (const character of CONTROLS) {
    const once = encodeURIComponent(character);
    for (const written of [character, once, encodeURIComponent(once)]) {
      assert.equal(
        plainPath(`/orders/42${written}b`),
        false,
        JSON.stringify(written)
      );
      assert.ok(holdsControl(`/a%2Fb/42${written}`), JSON.stringify(written));
    }
  }
  // An encoded digit, which a second decoding puts together.
  assert.equal(plainPath("/orders/%25%30A"), false);
  assert.ok(holdsControl("/orders/%25%30A"));
  // Beside what cannot be decoded.
  assert.ok(holdsControl("/orders/%FF%250A"));
});

test("names in any script, emoji, spaces, an encoded % and patterns stay plain", () => {
  const names = [
    "Q3 plan (final).pdf",
    "\u00DCberblick \u00E9 \u00E0",
    "\u65E5\u672C\u8A9E",
    "\u{1F469}\u200D\u{1F467} family",
    "100% sure",
    "a&b=c;d",
    "90%80",
    "20%80 split",
    "80%20 rule",
  ];
  for (const name of names) {
    const path = `/orders/${encodeURIComponent(name)}`;
    assert.ok(plainPath(path) && !holdsControl(path), name);
  }
  assert.ok(plainPath("/orders/*"));
  assert.ok(plainPath("/orders/**"));
  // A query is no path: its values are the site's to read.
  assert.ok(plainPath("/search?q=a%0Ab"));
});

const BRIDGE = "https://bridge.example.com";
test("an ordinary name that reads as a control character is refused too: 90%10", () => {
  for (const name of ["90%10", "Rabatt 50%15", "100%00"]) {
    assert.equal(plainPath(`/orders/${encodeURIComponent(name)}`), false, name);
  }
});

test("a long path is looked at once, whatever its bytes are", () => {
  const long = `/orders/${"%FF".repeat(200_000)}`;
  assert.equal(holdsControl(long), false);
  assert.ok(holdsControl(`${long}%0A`));
});

const TWO_LINES = "T1%0AT2.pdf";
const as = { account: "personal", site: "stand-in" };
const vault = {
  BRIDGE_AUTH: "a bridge's bearer",
  SHOP_CODE: SEED,
  SHOP_PW: PASSWORD,
  SHOP_USER: USER,
};
const signedIn = Effect.gen(function* setUp() {
  yield* call(register, {
    ...describeStandIn(site.origin),
    pages: ["/", "/cart", "/account", "/orders/*"],
  });
  yield* call(signIn, {
    ...as,
    login: {
      one_time_code: "secret://SHOP_CODE",
      password: "secret://SHOP_PW",
      username: "secret://SHOP_USER",
    },
  });
});

const REFUSED = [
  [
    "json",
    Effect.asVoid(
      call(json, { ...as, method: "GET", path: `/api/tickets/${TWO_LINES}` })
    ),
  ],
  [
    "download",
    Effect.asVoid(call(download, { ...as, path: `/api/tickets/${TWO_LINES}` })),
  ],
  [
    "a page step",
    Effect.asVoid(
      call(run, {
        ...as,
        intent: "read",
        steps: [{ do: "go", path: `/orders/${TWO_LINES}` }],
      })
    ),
  ],
  [
    "a json step",
    Effect.asVoid(
      call(run, {
        ...as,
        intent: "read",
        steps: [
          { do: "go", path: "/cart" },
          {
            as: "ticket",
            do: "json",
            method: "GET",
            path: `/api/tickets/${TWO_LINES}`,
          },
        ],
      })
    ),
  ],
] as const;
for (const [what, called] of REFUSED) {
  test(`${what} refuses an id with a second line, and the site never sees it`, async () => {
    const h = harness({ vault });
    const result = await h.run(
      Effect.gen(function* flow() {
        yield* signedIn;
        const before = site.requests.length;
        const failure = yield* Effect.flip(called);
        return { failure, sent: site.requests.slice(before) };
      })
    );
    assert.ok(result._tag === "Success", JSON.stringify(result));
    const { failure, sent } = result.success;
    assert.equal(failure._tag, "NotAllowed", JSON.stringify(failure));
    assert.match(
      String(failure),
      /the path holds a control character .*use the item's id/u
    );
    assert.doesNotMatch(String(failure), /T1/u);
    assert.doesNotMatch(JSON.stringify(sent), /T1/u);
  });
}

const handing = {
  auth: "secret://BRIDGE_AUTH",
  fields: [{ from: "cookie" as const, key: "sid", name: "session" }],
  sign_in: { done: `${site.origin}/account`, url: `${site.origin}/login` },
  site: "stand-in",
  to: { origin: BRIDGE, path: "/login" },
};
const HANDED = [
  [
    "the bridge's path",
    /to\.path holds a control character/u,
    { ...handing, to: { origin: BRIDGE, path: `/login/${TWO_LINES}` } },
  ],
  [
    "the page that ends the sign-in",
    /sign_in\.done holds a control character/u,
    {
      ...handing,
      sign_in: {
        ...handing.sign_in,
        done: `${site.origin}/orders/${TWO_LINES}`,
      },
    },
  ],
  [
    "the page the sign-in starts on",
    /sign_in\.url holds a control character/u,
    {
      ...handing,
      sign_in: {
        ...handing.sign_in,
        url: `${site.origin}/login/${TWO_LINES}`,
      },
    },
  ],
] as const;
for (const [what, why, input] of HANDED) {
  test(`a hand-over refuses a second line in ${what}, and opens nothing`, async () => {
    const h = harness({ handOver: { "stand-in-shop": [BRIDGE] }, vault });
    const result = await h.run(
      Effect.gen(function* flow() {
        yield* call(register, describeStandIn(site.origin));
        return yield* Effect.flip(call(handOverStart, input));
      })
    );
    assert.ok(result._tag === "Success", JSON.stringify(result));
    assert.equal(result.success._tag, "NotAllowed");
    assert.match(String(result.success), why);
    assert.equal(h.browser.opened.count, 0);
  });
}
