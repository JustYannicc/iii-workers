// Where the site web-sessions drives lives: luma.com, or for a proof a stand-in on this machine,
// never another public host.
import assert from "node:assert/strict";

import { call } from "iii-effect";
import { test } from "vitest";
import { check } from "web-sessions/contracts";
import { withWebSessions } from "web-sessions/testing";

import { invitations, UnexpectedPage } from "../src/contracts.ts";
import { feed, service, web } from "../src/service.ts";
import { luma, originFrom } from "../src/site.ts";
import { MEMBER, onLuma } from "./luma-site.ts";

test("LUMA_SITE_ORIGIN moves the site only to a loopback stand-in", () => {
  assert.deepEqual(originFrom(undefined), {
    ignored: undefined,
    origin: "https://luma.com",
  });
  assert.deepEqual(originFrom("http://127.0.0.1:4719"), {
    ignored: undefined,
    origin: "http://127.0.0.1:4719",
  });
  assert.deepEqual(originFrom("http://localhost:8080"), {
    ignored: undefined,
    origin: "http://localhost:8080",
  });
  for (const elsewhere of [
    "https://luma.example.com",
    "http://127.0.0.1.example.com:80",
    "http://0.0.0.0:80",
    "https://127.0.0.1:443",
    "http://localhost:80/path",
  ]) {
    assert.deepEqual(originFrom(elsewhere), {
      ignored: elsewhere,
      origin: "https://luma.com",
    });
  }
});

test("Luma leads with the guest sign-in and gives the two keys their own instructions", () => {
  assert.equal(web.service.auth.type, "web_session");
  for (const way of [service, feed]) {
    assert.equal(way.service.connecting?.part_of, web.service.id);
    assert.notEqual(way.service.connecting?.key_from?.how, undefined);
  }
});

// Seen on luma.com signed out: /home sends a visitor to /signin, whose header links there too.
test("a visitor's page says nobody is signed in, and a sign-in starts on the form's own page", async () => {
  assert.deepEqual(luma.site.sign_in_start, { path: "/signin" });
  const h = await withWebSessions(luma, {
    "/home": { redirect: "/signin?next=%2Fhome" },
    "/signin": '<a href="/signin">Sign In</a><form><input type="email"></form>',
  });
  try {
    const result = await h.run(
      call(check, { account: "personal", site: "luma" })
    );
    assert.ok(result._tag === "Success");
    assert.equal(result.success.state, "needs_person");
  } finally {
    await h.close();
  }
});

// The headers of luma.com/home, from its public page and scripts on 27 December 2026.
test.each([
  ["connected", "a member's, the account menu closed", MEMBER],
  [
    "needs_person",
    "a visitor's",
    '<nav><a href="/signin?next=%2Fhome">Sign In</a></nav>',
  ],
  [
    "needs_person",
    "one that links to somebody's profile and shows their picture",
    '<a href="/user/usr-1"><div class="avatar-wrapper flex"></div></a>',
  ],
])("the account is %s where the header is %s", async (state, _what, header) => {
  const h = await withWebSessions(luma, { "/home": header });
  try {
    const result = await h.run(
      call(check, { account: "personal", site: "luma" })
    );
    assert.ok(result._tag === "Success");
    assert.equal(result.success.state, state);
  } finally {
    await h.close();
  }
});

test("only a recognized empty invitation list means no invitations", async ({
  onTestFinished,
}) => {
  let list = "";
  const h = await onLuma({ "/home": () => MEMBER + list });
  onTestFinished(h.close);
  const read = call(invitations, {});
  const unread = async (section: string) => {
    list = section;
    const result = await h.run(read);
    assert.ok(
      result._tag === "Failure" && result.failure instanceof UnexpectedPage
    );
  };
  await unread("");
  await unread('<div class="invites"><div>Something new</div></div>');
  list =
    '<section class="Invites-box"><div class="invites_a1b2"></div></section>';
  const empty = await h.run(read);
  assert.ok(empty._tag === "Success");
  assert.deepEqual(empty.success.invitations, []);
  list =
    '<section class="Invites-box"><div class="invites_a1b2"><div class="invite"><a href="/talk">Talk</a></div></div></section>';
  const one = await h.run(read);
  assert.ok(one._tag === "Success");
  assert.deepEqual(one.success.invitations, [
    { name: "Talk", url: "https://luma.com/talk" },
  ]);
});
