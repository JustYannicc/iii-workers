// Whom a mention, a share, a mail or an approval is for, and where a suggested link leads: each address
// says in the line what is odd about it. Comments have theirs in asks.test.ts.
import assert from "node:assert/strict";

import type { FunctionSpec } from "iii-effect/contract";
import { unmarkedAddresses } from "person-approval/testing";
import { test } from "vitest";

import * as contracts from "../src/contracts.ts";

/** Which addresses of these calls the line does not say to be odd when a letter of them is. */
const unmarked = async <I extends object, O, E>(
  contract: FunctionSpec<I, O, E>,
  describe: { readonly line: (input: I) => string },
  calls: readonly NoInfer<I>[],
  hosts: readonly string[] = []
) =>
  await unmarkedAddresses<I, O, E>({
    calls,
    contract,
    hosts,
    lineOf: async (input) => await Promise.resolve(describe.line(input)),
  });

const BO = "bo@example.com";
const CY = "cy@example.com";
const doc = { document_id: "doc1" };
const titled = { ...doc, document_title: "Garden plans" };

test("each address a line names is said with what is odd about it", async () => {
  assert.deepEqual(
    [
      ...(await unmarked(
        contracts.insertPerson,
        contracts.describeInsertPerson,
        [{ ...titled, email: BO, index: 1 }]
      )),
      ...(await unmarked(
        contracts.shareDocument,
        contracts.describeShareDocument,
        [
          { ...doc, email: BO, role: "writer", type: "user" },
          { ...doc, domain: "example.com", role: "reader", type: "domain" },
        ],
        ["domain"]
      )),
      ...(await unmarked(
        contracts.requestApproval,
        contracts.describeRequestApproval,
        [{ ...doc, reviewers: [BO, CY] }]
      )),
      ...(await unmarked(
        contracts.emailDocument,
        contracts.describeEmailDocument,
        [{ ...titled, to: [BO, CY] }]
      )),
    ],
    []
  );
});

const linked = (...urls: readonly string[]) => ({
  ...titled,
  requests: urls.map((url) => ({
    updateTextStyle: { fields: "link", textStyle: { link: { url } } },
  })),
});

test("where a suggested link leads is said with what is odd about it, in the totals too", () => {
  // Another alphabet's letter in the host, in the form browsers send too.
  const odd = "https://ex\u0430mple.com/a";
  const { line } = contracts.describeSuggestion;
  assert.match(
    line(linked(odd)),
    /\. With the address "https:\/\/ex\u0430mple\.com\/a" \(CYRILLIC \u0430\)\. As /u
  );
  const many = linked(...Array.from({ length: 30 }, () => odd));
  assert.match(line(many), /^30 edits\. .* \(CYRILLIC \u0430\)\. More: /u);
});

test("a link with no host in it is only said whole", () => {
  const { line } = contracts.describeSuggestion;
  for (const url of [
    "#heading=h.1",
    "tel:+41441234567",
    "skype:bo?chat",
    "mailto:bo@example.com",
    "mailto:bo@example.com?subject=Hello",
  ]) {
    assert.ok(
      line(linked(url)).includes(`. With the address "${url}". As `),
      line(linked(url))
    );
  }
  assert.match(line(linked("https:example.com")), /CAN BE READ IN TWO WAYS/u);
  // A mail link is judged by its address, and what stands behind that is said too.
  assert.match(
    line(linked("mailto:bo@ex\u0430mple.com?subject=Hello")),
    /"mailto:bo@ex\u0430mple\.com" \(CYRILLIC \u0430\) with "\?subject=Hello"\. As /u
  );
});

test("a web address behind another scheme is judged, and so is what no keyboard has", () => {
  const { line } = contracts.describeSuggestion;
  for (const url of [
    "microsoft-edge:https://ex\u0430mple.com/login",
    "feed:https://ex\u0430mple.com",
    "webcal:ex\u0430mple.com/a",
    "skype:b\u043E?chat",
  ]) {
    assert.match(line(linked(url)), /" \((?:LEADS NOWHERE|CYRILLIC )/u, url);
  }
  assert.match(
    line(linked("microsoft-edge:https://example.com/login")),
    /login" \([A-Z ]+\)\. As /u
  );
  assert.match(
    line(linked("example.com:80@example.org")),
    /"example\.com:80@example\.org"/u
  );
});
