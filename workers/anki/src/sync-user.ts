// The sync server's one user, as Anki's server takes it with PASSWORDS_HASHED: `username:` and a
// PBKDF2-SHA256 hash in PHC format, so the password never reaches the server's environment, where
// any process of the same user could read it (/proc/<pid>/environ on Linux). The hash is made in
// the worker, from the account it read from the secrets worker, and goes nowhere but there.
//
// The salt is derived from the username, so the same account gives the same value at every start:
// Anki keys a device's session on the whole SYNC_USER1 value, and a new salt at each start would
// sign every device out whenever the worker restarted.
import { createHash, pbkdf2 } from "node:crypto";

import { Effect } from "effect";

/** PBKDF2 rounds: OWASP's figure for PBKDF2-HMAC-SHA256. Paid once per server start. */
export const SYNC_HASH_ROUNDS = 600_000;

const b64 = (bytes: Buffer) =>
  bytes.toString("base64url").replaceAll("-", "+").replaceAll("_", "/");

/** The salt for a username: 16 bytes, the same at every start. */
const saltOf = (username: string) =>
  createHash("sha256")
    .update(`anki-sync-user:${username}`)
    .digest()
    .subarray(0, 16);

/** `$pbkdf2-sha256$i=…,l=32$<salt>$<hash>`, the PHC string Anki's server verifies against. */
export const passwordHash = (username: string, password: string) =>
  Effect.callback<string>((resume) => {
    const salt = saltOf(username);
    pbkdf2(password, salt, SYNC_HASH_ROUNDS, 32, "sha256", (failure, key) => {
      resume(
        failure === null
          ? Effect.succeed(
              `$pbkdf2-sha256$i=${SYNC_HASH_ROUNDS},l=32$${b64(salt)}$${b64(key)}`
            )
          : Effect.die(failure)
      );
    });
  });

/** What the sync server's environment says about its user: a hash, never the password. */
export const syncUserEnvironment = (username: string, password: string) =>
  passwordHash(username, password).pipe(
    Effect.map((hash) => ({
      PASSWORDS_HASHED: "1",
      SYNC_USER1: `${username}:${hash}`,
    }))
  );
