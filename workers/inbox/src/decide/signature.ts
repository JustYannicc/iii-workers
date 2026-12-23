// An OpenSSH signature (PROTOCOL.sshsig), as `ssh-keygen -Y sign -n approval` makes it.
import { createHash, createPublicKey, sign } from "node:crypto";
import type { KeyObject } from "node:crypto";

import { Schema } from "effect";

const NAMESPACE = "approval";
const HASH = "sha512";
const KEY_TYPE = "ssh-ed25519";
const PEM_LINE = 70;

const field = (value: Buffer | string) => {
  const bytes = Buffer.from(value);
  const size = Buffer.alloc(4);
  size.writeUInt32BE(bytes.length);
  return Buffer.concat([size, bytes]);
};

const Jwk = Schema.Struct({ x: Schema.String });

/** The public key in OpenSSH's own encoding. */
const publicBlob = (key: KeyObject) => {
  const { x } = Schema.decodeUnknownSync(Jwk)(
    createPublicKey(key).export({ format: "jwk" })
  );
  return Buffer.concat([field(KEY_TYPE), field(Buffer.from(x, "base64url"))]);
};

/** The public key as one OpenSSH line, what the gate is started with. */
export const publicLine = (key: KeyObject) =>
  `${KEY_TYPE} ${publicBlob(key).toString("base64")}`;

export const sshSignature = (key: KeyObject, message: string) => {
  const digest = createHash(HASH).update(message, "utf-8").digest();
  const signed = Buffer.concat([
    Buffer.from("SSHSIG"),
    field(NAMESPACE),
    field(""),
    field(HASH),
    field(digest),
  ]);
  const signature = Buffer.concat([
    field(KEY_TYPE),
    field(sign(null, signed, key)),
  ]);
  const version = Buffer.alloc(4);
  version.writeUInt32BE(1);
  const blob = Buffer.concat([
    Buffer.from("SSHSIG"),
    version,
    field(publicBlob(key)),
    field(NAMESPACE),
    field(""),
    field(HASH),
    field(signature),
  ]).toString("base64");
  const lines = blob.match(new RegExp(`.{1,${PEM_LINE}}`, "gu")) ?? [];
  return [
    // check-public: allow-next-line the fixed first line of an OpenSSH signature, not a host
    "-----BEGIN SSH SIGNATURE-----",
    ...lines,
    // check-public: allow-next-line the fixed last line of an OpenSSH signature, not a host
    "-----END SSH SIGNATURE-----",
    "",
  ].join("\n");
};
