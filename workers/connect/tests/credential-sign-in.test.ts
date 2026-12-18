// What of a service's sign-in decides its accounts' credential: every field of every kind of
// sign-in is sorted into the credential's side or the other, and only a change on the credential's
// side asks a suite's accounts to sign in again when the service is registered again.
import assert from "node:assert/strict";

import { Equal } from "effect";
import { test } from "vitest";

import { Service } from "../src/contracts.ts";
import type { Service as ServiceType } from "../src/contracts.ts";
import {
  credentialDigestOf,
  credentialSignInOf,
  sameCredential,
  SIGN_IN_FIELDS,
  signsInAlike,
  SITE_FIELDS,
} from "../src/suite-replaced.ts";

type Kind = keyof typeof SIGN_IN_FIELDS;

/** Whether a name is a kind of sign-in SIGN_IN_FIELDS sorts. */
const isKind = (name: string): name is Kind =>
  Object.hasOwn(SIGN_IN_FIELDS, name);

const kinds = Object.keys(SIGN_IN_FIELDS).filter(isKind).toSorted();

test("every field of every kind of sign-in is on exactly one side", () => {
  const described = new Map(
    Service.fields.auth.members.map((member) => [
      member.fields.type.literal,
      Object.keys(member.fields).toSorted(),
    ])
  );
  assert.deepEqual([...described.keys()].toSorted(), kinds);
  for (const [kind, fields] of described) {
    assert.ok(isKind(kind), `${kind} is sorted`);
    const { credential, other } = SIGN_IN_FIELDS[kind];
    const sorted: readonly string[] = [...credential, ...other];
    assert.deepEqual(
      sorted.toSorted(),
      fields,
      `${kind}: each field is the credential's or the other side's, once`
    );
  }
});

/** Whether two sign-ins decide the same credential, compared by value as connect compares them. */
const alike = (
  a: Parameters<typeof credentialSignInOf>[0],
  b: Parameters<typeof credentialSignInOf>[0]
) => Equal.equals(credentialSignInOf(a), credentialSignInOf(b));

/** A sign-in of `kind` with each of its fields set, the way a description would. */
const sampleOf = (kind: Kind, changed?: string) => {
  const { credential, other } = SIGN_IN_FIELDS[kind];
  const fields: readonly string[] = [...credential, ...other];
  return {
    auth: {
      ...Object.fromEntries(
        fields.map((field) => [
          field,
          field === changed ? "changed" : "as it was",
        ])
      ),
      type: kind,
    },
    site: { example: "team.example.com", kind: "host" as const, name: "site" },
  };
};

for (const kind of kinds) {
  const { credential, other } = SIGN_IN_FIELDS[kind];
  for (const field of credential) {
    if (field === "type") {
      continue;
    }
    test(`${kind}: a change of ${field} changes the credential`, () => {
      assert.ok(!alike(sampleOf(kind, field), sampleOf(kind)));
    });
  }
  for (const field of other) {
    test(`${kind}: a change of ${field} leaves the credential as it was`, () => {
      assert.ok(alike(sampleOf(kind, field), sampleOf(kind)));
    });
  }
}

test("another kind of sign-in, or another way an account gives its site, changes the credential", () => {
  const oauth = sampleOf("oauth2");
  assert.ok(!alike({ ...oauth, auth: { ...oauth.auth, type: "pin" } }, oauth));
  assert.ok(
    !alike({ ...oauth, site: { ...oauth.site, kind: "label" } }, oauth)
  );
});

test("a description read back with its keys in another order signs in alike, and sends the same credential", () => {
  const registered: ServiceType = {
    api: { base_url: "https://{site}" },
    auth: { in: "header", name: "X-Plex-Token", type: "api_key" },
    id: "plex",
    name: "Plex",
    site: { example: "plex.example.com", kind: "host", name: "Server address" },
  };
  const readBack: ServiceType = {
    api: { base_url: "https://{site}" },
    auth: { name: "X-Plex-Token", type: "api_key", in: "header" },
    id: "plex",
    name: "Plex",
    site: { name: "Server address", example: "plex.example.com", kind: "host" },
  };
  assert.ok(signsInAlike(registered, readBack));
  assert.ok(sameCredential(registered, readBack));
  assert.equal(credentialDigestOf(registered), credentialDigestOf(readBack));
});

test("a site's wording, a key field's label, and the order of stores leave the credential as it was", () => {
  const plex: ServiceType = {
    api: { base_url: "https://{site}" },
    auth: {
      fields: [
        { label: "Your email", name: "user" },
        { label: "Team", name: "team" },
      ],
      in: "basic",
      type: "api_key",
    },
    id: "plex",
    name: "Plex",
    site: { example: "plex.example.com", kind: "host", name: "Server address" },
  };
  assert.ok(
    sameCredential(plex, {
      ...plex,
      auth: {
        fields: [
          { label: "Team name", name: "team" },
          { default: "me", label: "Email", name: "user" },
        ],
        in: "basic",
        type: "api_key",
      },
      site: { example: "my.example.com", kind: "host", name: "Your server" },
    })
  );
  assert.ok(
    !sameCredential(plex, {
      ...plex,
      auth: {
        fields: [{ label: "Your email", name: "user" }],
        in: "basic",
        type: "api_key",
      },
    }),
    "a field fewer is another key"
  );
});

test("a field given no value is the same as one left out", () => {
  const given = { in: "header", prefix: undefined, type: "api_key" as const };
  const left = { in: "header", type: "api_key" as const };
  assert.ok(alike({ auth: given }, { auth: left }));
});

test("every field of a site's description is on exactly one side, and only its kind moves the credential", () => {
  const sorted: readonly string[] = [
    ...SITE_FIELDS.credential,
    ...SITE_FIELDS.other,
  ];
  assert.deepEqual(
    sorted.toSorted(),
    Object.keys(Service.fields.site.schema.fields).toSorted()
  );
  const at = { auth: { type: "api_key" as const } };
  const site = {
    example: "a.example.com",
    kind: "host" as const,
    name: "Address",
  };
  for (const field of SITE_FIELDS.other) {
    assert.ok(
      alike({ ...at, site }, { ...at, site: { ...site, [field]: "changed" } }),
      `${field} is wording`
    );
  }
  assert.ok(
    !alike({ ...at, site }, { ...at, site: { ...site, kind: "label" } })
  );
});

test("the credential side is kept in the order of its names' code units, whatever the locale", () => {
  const [fields] = credentialSignInOf(sampleOf("oauth2"));
  assert.deepEqual(Object.keys(fields), [
    "authorization_endpoint",
    "client",
    "issuer",
    "registration_endpoint",
    "token_endpoint",
    "token_path",
    "type",
  ]);
});
