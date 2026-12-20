// What an account's credential is made from, beside the token store: the grant a sign-in wrote, the
// key it names by reference, and the user a key goes with (basic auth, a client's own id). The key
// a credential is built from (credentials.ts) and the credential a person's allow covers
// (declared-copy-records.ts, grantOf) both read it from here, so neither can miss what the other
// uses.

/** The parts of an account record its credential is built from. */
export interface CredentialParts {
  readonly grant_generation?: string | undefined;
  readonly secret?: string | undefined;
  readonly user?: string | undefined;
}

/** The record's credential parts, and nothing else of it. */
export const credentialParts = (record: CredentialParts): CredentialParts => ({
  grant_generation: record.grant_generation,
  secret: record.secret,
  user: record.user,
});

/**
 * Which credential an account holds now, as one string: a sign-in from anywhere, a key linked
 * again to another reference or with another user changes it; a token renewed from the same grant,
 * or a key rotated where it is kept, does not. An account with no user reads as it did before the
 * user was part of it.
 */
export const credentialOf = (record: CredentialParts): string => {
  const { grant_generation: grant, secret, user } = credentialParts(record);
  const base = `${grant ?? ""}|${secret ?? ""}`;
  return user === undefined ? base : `${base}|user:${user}`;
};
