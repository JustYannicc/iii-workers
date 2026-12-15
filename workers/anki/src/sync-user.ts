// The sync server's one user, as Anki's server takes it with PASSWORDS_HASHED: `username:` and a
// PBKDF2-SHA256 hash in PHC format. The hash is made in the worker, from the account it read from
// the secrets worker, and goes nowhere but the server's environment.
//
// What it protects: the password itself, which a person may use elsewhere, never sits in the
// server's environment, where any process of the same user can read it (/proc/<pid>/environ).
// What it does not: Anki keys a device's session on the whole SYNC_USER1 value, so a process that
// reads that environment can still sync as the account; keeping same-user processes off this
// machine is the machine's boundary, not this file's.
//
// The salt is random, made once per folder and kept in it (<ANKI_FOLDER>/server/sync-salt), so the
// value is the same at every start, and devices stay signed in across restarts, while two
// deployments with the same account give different values.
import { pbkdf2, randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { Effect } from "effect";

/** PBKDF2 rounds: OWASP's figure for PBKDF2-HMAC-SHA256. Paid once per server start. */
export const SYNC_HASH_ROUNDS = 600_000;

/** Standard base64 without padding, the alphabet PHC strings use. */
const b64 = (bytes: Buffer) =>
  bytes.toString("base64url").replaceAll("-", "+").replaceAll("_", "/");

const SALT = /^[A-Za-z0-9+/]{22}$/u;

/** This folder's salt: read from its file, or made and written there the first time. */
const saltOf = (folder: string) =>
  Effect.tryPromise(async () => {
    const file = path.join(folder, "server", "sync-salt");
    const read = await readFile(file, "utf-8").catch(() => "");
    const kept = read.trim();
    if (SALT.test(kept)) {
      return Buffer.from(kept, "base64");
    }
    const made = randomBytes(16);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, `${b64(made)}\n`, { mode: 0o600 });
    return made;
  }).pipe(Effect.orDie);

/** `$pbkdf2-sha256$i=…,l=32$<salt>$<hash>`, the PHC string Anki's server verifies against. */
const passwordHash = (password: string, salt: Buffer) =>
  Effect.callback<string>((resume) => {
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
export const syncUserEnvironment = (
  folder: string,
  username: string,
  password: string
) =>
  saltOf(folder).pipe(
    Effect.flatMap((salt) => passwordHash(password, salt)),
    Effect.map((hash) => ({
      PASSWORDS_HASHED: "1",
      SYNC_USER1: `${username}:${hash}`,
    }))
  );
