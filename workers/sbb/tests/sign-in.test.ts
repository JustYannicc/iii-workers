import assert from "node:assert/strict";

import { call } from "iii-effect";
import { test } from "vitest";
import { canSignIn, check } from "web-sessions/contracts";
import { withWebSessions } from "web-sessions/testing";

import manifest from "../package.json" with { type: "json" };
import { site, web } from "../src/service.ts";

test("SBB offers the registered site to Connect without a route or app", () => {
  assert.deepEqual(manifest.connections.needs, ["account", "sign_in_by_hand"]);
  assert.equal(web.service.id, manifest.name);
  assert.deepEqual(web.service.auth, {
    site: site.site.id,
    type: "web_session",
  });
  assert.equal(site.site.id, manifest.name);
  assert.equal(site.site.origins[0], "https://www.sbb.ch");
  assert.equal(site.site.require_egress, undefined);
  // The token's address, and the one address of SBB's API: nothing else can be called.
  assert.deepEqual(
    site.site.endpoints.map(
      ({ method, origin, path }) => `${method} ${origin}${path}`
    ),
    [
      "GET https://login.sbb.ch/access-token",
      "POST https://graphql.www.sbb.ch/",
    ]
  );
});

test("who brings the sign-in of their own browser is told the line that holds it, not the page's", async () => {
  const h = await withWebSessions(site, { "/": "", "/en": "" });
  try {
    const result = await h.run(call(canSignIn, { site: "sbb" }));
    assert.equal(result._tag, "Success");
    // The stand-in serves every host of the site on this machine.
    assert.deepEqual(result.success.brings_line, {
      host: "127.0.0.1",
      name: "access-token",
    });
  } finally {
    await h.close();
  }
});

// The site's own header: a visitor's sign-in button and a signed-in person's account menu.
test.each([
  [
    "connected",
    '<sbb-header-button id="user-menu-trigger" data-testid="user-menu-trigger">Member</sbb-header-button>',
  ],
  [
    "needs_person",
    '<sbb-header-button icon-name="user-small" data-testid="login">Sign in</sbb-header-button>',
  ],
])(
  "the SBB header tells web-sessions the account is %s",
  async (state, header) => {
    const h = await withWebSessions(site, {
      "/": "",
      "/en": `<sbb-header>${header}</sbb-header>`,
    });
    try {
      const result = await h.run(
        call(check, { site: "sbb", account: "personal" })
      );
      assert.equal(result._tag, "Success");
      assert.equal(result.success.state, state);
    } finally {
      await h.close();
    }
  }
);
