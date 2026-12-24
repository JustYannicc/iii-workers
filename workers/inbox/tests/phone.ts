// A device that makes and uses a passkey as a phone does, with a key of its own and real signatures,
// so that the page's checks are the ones that decide.
import {
  createHash,
  generateKeyPairSync,
  randomBytes,
  sign as signBytes,
} from "node:crypto";

import { Schema } from "effect";

const Asked = Schema.fromJsonString(
  Schema.Struct({
    create: Schema.optionalKey(Schema.Struct({ challenge: Schema.String })),
    get: Schema.optionalKey(Schema.Struct({ challenge: Schema.String })),
  })
);

/** The challenge a button's `data-passkey` asks the device to sign; undefined without one. */
export const askedBy = (html: string, value: string) => {
  const found = new RegExp(
    `value="${value}" data-passkey="(?<asked>[^"]+)"`,
    "u"
  ).exec(html)?.groups?.asked;
  if (found === undefined) {
    return;
  }
  const { create, get } = Schema.decodeUnknownSync(Asked)(
    found.replaceAll("&quot;", '"').replaceAll("&amp;", "&")
  );
  return (create ?? get)?.challenge;
};

const sha256 = (value: Buffer | string) =>
  createHash("sha256").update(value).digest();
const base64url = (value: Buffer | string) =>
  Buffer.from(value).toString("base64url");
/** A CBOR byte string of 24 bytes or more, with the shortest head its length allows. */
const byteString = (value: Buffer) => {
  const isShort = value.length <= 0xff;
  const head = Buffer.alloc(isShort ? 2 : 3);
  head.writeUInt8(isShort ? 0x58 : 0x59);
  head.writeUIntBE(value.length, 1, isShort ? 1 : 2);
  return Buffer.concat([head, value]);
};
const cborText = (value: string) =>
  Buffer.concat([Buffer.from([0x60 + value.length]), Buffer.from(value)]);

const PRESENT = 0x01;
const VERIFIED = 0x04;
const MAY_SYNC = 0x08;
const HAS_KEY = 0x40;

const Jwk = Schema.Struct({ x: Schema.String, y: Schema.String });

/** What a test may have the device say instead of the truth. */
export interface Lies {
  readonly format?: string;
  readonly origin?: string;
  readonly rpId?: string;
  readonly type?: string;
  /** The person was not asked for a fingerprint or PIN. */
  readonly unverified?: boolean;
  /** How often it says it was used. */
  readonly used?: number;
}

export const phone = (
  origin: string,
  { counts = false, syncs = false } = {}
) => {
  const id = randomBytes(16);
  const { privateKey, publicKey } = generateKeyPairSync("ec", {
    namedCurve: "P-256",
  });
  let used = 0;
  const clientData = (type: string, challenge: string, lies: Lies) =>
    Buffer.from(
      JSON.stringify({
        challenge,
        crossOrigin: false,
        origin: lies.origin ?? origin,
        type: lies.type ?? type,
      })
    );
  const authData = (more: number, lies: Lies, rest = Buffer.alloc(0)) => {
    const head = Buffer.alloc(5);
    head.writeUInt8(
      PRESENT +
        (lies.unverified === true ? 0 : VERIFIED) +
        (syncs ? MAY_SYNC : 0) +
        more
    );
    used += counts ? 1 : 0;
    head.writeUInt32BE(lies.used ?? used, 1);
    return Buffer.concat([
      sha256(lies.rpId ?? new URL(origin).hostname),
      head,
      rest,
    ]);
  };
  const named = {
    clientExtensionResults: {},
    id: base64url(id),
    rawId: base64url(id),
    type: "public-key",
  };
  return {
    /** What the browser hands back once the device made its passkey. */
    make: (challenge: string, lies: Lies = {}) => {
      const { x, y } = Schema.decodeUnknownSync(Jwk)(
        publicKey.export({ format: "jwk" })
      );
      // {1: 2, 3: -7, -1: 1, -2: x, -3: y}: an ES256 key on P-256.
      const cose = Buffer.concat([
        Buffer.from([0xa5, 0x01, 0x02, 0x03, 0x26, 0x20, 0x01, 0x21]),
        byteString(Buffer.from(x, "base64url")),
        Buffer.from([0x22]),
        byteString(Buffer.from(y, "base64url")),
      ]);
      const attested = Buffer.concat([
        Buffer.alloc(16),
        Buffer.from([0, id.length]),
        id,
        cose,
      ]);
      const data = authData(HAS_KEY, lies, attested);
      const client = clientData("webauthn.create", challenge, lies);
      // {} for "none"; {alg: -7, sig} for one the key itself vouches for, which is valid.
      const statement =
        lies.format === undefined
          ? Buffer.from([0xa0])
          : Buffer.concat([
              Buffer.from([0xa2]),
              cborText("alg"),
              Buffer.from([0x26]),
              cborText("sig"),
              byteString(
                signBytes(
                  "sha256",
                  Buffer.concat([data, sha256(client)]),
                  privateKey
                )
              ),
            ]);
      const attestation = Buffer.concat([
        Buffer.from([0xa3]),
        cborText("fmt"),
        cborText(lies.format ?? "none"),
        cborText("attStmt"),
        statement,
        cborText("authData"),
        byteString(data),
      ]);
      return JSON.stringify({
        ...named,
        response: {
          attestationObject: base64url(attestation),
          clientDataJSON: base64url(client),
        },
      });
    },
    /** What the browser hands back once the person touched the sensor. */
    sign: (challenge: string, lies: Lies = {}) => {
      const client = clientData("webauthn.get", challenge, lies);
      const data = authData(0, lies);
      return JSON.stringify({
        ...named,
        response: {
          authenticatorData: base64url(data),
          clientDataJSON: base64url(client),
          signature: base64url(
            signBytes(
              "sha256",
              Buffer.concat([data, sha256(client)]),
              privateKey
            )
          ),
        },
      });
    },
  };
};
export type Phone = ReturnType<typeof phone>;
