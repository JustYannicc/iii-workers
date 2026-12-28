// Reading what a person hands over of the sign-in in their own browser. The text is another
// program's: only the service's cookies come out of it, and nothing of it is ever repeated.
import assert from "node:assert/strict";

import { test } from "vitest";

import { readOwnSignIn } from "../ui/src/own-sign-in-text.ts";

const HOSTS = ["www.example.com", "login.example.com"];

const pairs = (text: string) => {
  const read = readOwnSignIn(text, HOSTS);
  assert.ok(read.kind === "read", read.kind);
  return read.cookies.map(({ name, value }) => `${name}=${value}`);
};

test("a command copied for a Unix shell gives its cookies, whichever way they stand in it", () => {
  const forms = [
    `curl 'https://www.example.com/account' \\\n  -H 'accept: */*' \\\n  -b 'sid=a=b; theme=dark' \\\n  -H 'authorization: Bearer never' --compressed`,
    `curl 'https://www.example.com/' -H 'Cookie: sid=a=b; theme=dark' --data-raw 'x=1'`,
    // A field of one line drops the ends of the lines.
    String.raw`curl 'https://www.example.com/' \  -H 'accept: */*' \  -b 'sid=a=b; theme=dark'`,
    `curl --url "https://www.example.com/" --cookie "sid=a=b; theme=dark"`,
  ];
  for (const text of forms) {
    assert.deepEqual(pairs(text), ["sid=a=b", "theme=dark"], text);
  }
});

test("quotes, escapes and Windows' carets are read as the shell would", () => {
  assert.deepEqual(
    pairs(
      String.raw`curl 'https://www.example.com/' -b $'a=\u0021x\'y; b=\x41'`
    ),
    ["a=!x'y", "b=A"]
  );
  assert.deepEqual(
    pairs(
      String.raw`curl ^"https://www.example.com/^" ^  -b ^"a=1^%^202; b=\^"q\^"^" ^  -H ^"accept: x^"`
    ),
    ["a=1%202", 'b="q"']
  );
});

test("a cookie of a command belongs to its address alone", () => {
  const read = readOwnSignIn(
    "curl 'https://www.example.com/' -b 'sid=1'",
    HOSTS
  );
  assert.deepEqual(read, {
    cookies: [
      {
        domain: "www.example.com",
        host_only: true,
        name: "sid",
        path: "/",
        secure: true,
        value: "1",
      },
    ],
    kind: "read",
    others: 0,
  });
});

test("a command for another address gives nothing, however it is written", () => {
  for (const address of [
    "https://example.org/",
    "https://www.example.com.example.org/",
    `https://${HOSTS[0]}@example.org/`,
    "https://example.com/",
  ]) {
    assert.deepEqual(
      readOwnSignIn(`curl '${address}' -b 'sid=1'`, HOSTS),
      { kind: "elsewhere" },
      address
    );
  }
  // The first address counts, as for curl's own first request.
  assert.deepEqual(
    readOwnSignIn(
      "curl 'https://example.org/' 'https://www.example.com/' -b 'sid=1'",
      HOSTS
    ),
    { kind: "elsewhere" }
  );
});

test("nothing in the text is run, and nothing is there to run", () => {
  assert.deepEqual(
    pairs("curl 'https://www.example.com/' -b 'sid=$(whoami)`id`'"),
    ["sid=$(whoami)`id`"]
  );
  for (const text of [
    "",
    "curl",
    "curl -b",
    "curl 'not an address'",
    "hello",
  ]) {
    assert.equal(readOwnSignIn(text, HOSTS).kind, "nothing", text);
  }
  assert.equal(
    readOwnSignIn("curl 'https://www.example.com/' -H 'accept: x'", HOSTS).kind,
    "nothing"
  );
});

test("a cookies.txt gives the service's cookies and counts the others", () => {
  const read = readOwnSignIn(
    [
      "# Netscape HTTP Cookie File",
      "#HttpOnly_.example.com\tTRUE\t/\tTRUE\t1900000000\tsid\tone",
      "www.example.com\tFALSE\t/a\tFALSE\t0\tplain\t",
      "example.net\tFALSE\t/\tTRUE\t0\tsecret\tnever",
      ".com\tTRUE\t/\tTRUE\t0\tsuffix\tnever",
      "",
    ].join("\r\n"),
    HOSTS
  );
  assert.deepEqual(read, {
    cookies: [
      {
        domain: "example.com",
        expires: 1_900_000_000,
        host_only: false,
        http_only: true,
        name: "sid",
        path: "/",
        secure: true,
        value: "one",
      },
      {
        domain: "www.example.com",
        host_only: true,
        http_only: false,
        name: "plain",
        path: "/a",
        secure: false,
        value: "",
      },
    ],
    kind: "read",
    others: 2,
  });
});

test("a JSON file is read as exporters and browsers write it", () => {
  const list = [
    {
      domain: ".example.com",
      expirationDate: 1_900_000_000_000,
      hostOnly: false,
      httpOnly: true,
      name: "sid",
      path: "/",
      sameSite: "no_restriction",
      secure: true,
      value: "one",
    },
    { domain: "login.example.com", expires: -1, name: "cdp", value: "two" },
    { domain: "example.com", name: "parent alone", value: "never" },
    "not a cookie",
  ];
  const expected = readOwnSignIn(JSON.stringify(list), HOSTS);
  assert.ok(expected.kind === "read");
  assert.equal(expected.others, 1);
  assert.deepEqual(expected.cookies[0], {
    domain: "example.com",
    expires: 1_900_000_000,
    host_only: false,
    http_only: true,
    name: "sid",
    path: "/",
    same_site: "None",
    secure: true,
    value: "one",
  });
  assert.deepEqual(expected.cookies[1], {
    domain: "login.example.com",
    host_only: true,
    name: "cdp",
    path: "/",
    value: "two",
  });
  assert.deepEqual(
    readOwnSignIn(JSON.stringify({ cookies: list }), HOSTS),
    expected
  );
  assert.equal(readOwnSignIn("[broken", HOSTS).kind, "nothing");
});
