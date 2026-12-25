// Which key pair an address signs and encrypts with, on the person's approval of exactly that
// (`onBehalf: "sends"`): whoever holds the private key can read the mail encrypted with it.
import { Schema } from "effect";
import { writes } from "google-suite";
import { defineFunction } from "iii-effect/contract";
import { describeContract, describeId } from "person-approval/contract";

import { ASKS, SendFailure, showsWhole } from "./asks.ts";
import { CseIdentity, KeyPairs } from "./cse-shapes.ts";
import { service } from "./service.ts";
import { AddressInPath } from "./thin.ts";
import { addressed, whole } from "./words.ts";
import type { Line } from "./words.ts";

const pointed = {
  ...KeyPairs,
  account: service.account,
  emailAddress: AddressInPath,
  kept_at: Schema.Array(Schema.String).annotate({
    description:
      "Where the private keys of the key pairs named are kept, each once: every kaclsUri in their privateKeyMetadata (gmail::cse::keypairs::get), or the hardware key's description, or unknown where there is neither. The person reads it when approving, and nothing changes when it is otherwise.",
  }),
};

interface Pointed {
  readonly account?: string | undefined;
  readonly emailAddress: string;
  readonly kept_at: readonly string[];
  readonly key_pairs_now?: readonly string[];
  readonly primaryKeyPairId?: string;
  readonly signAndEncryptKeyPairs?: {
    readonly encryptionKeyPairId: string;
    readonly signingKeyPairId: string;
  };
}

/** Every key pair a call or an identity names, each once. */
export const pairsOf = ({
  primaryKeyPairId,
  signAndEncryptKeyPairs,
}: Pick<Pointed, "primaryKeyPairId" | "signAndEncryptKeyPairs">) => [
  ...new Set(
    [
      primaryKeyPairId,
      signAndEncryptKeyPairs?.signingKeyPairId,
      signAndEncryptKeyPairs?.encryptionKeyPairId,
    ].filter((each) => each !== undefined)
  ),
];

const several = (all: readonly string[]) => all.map(whole).join(" and ");

const keysSaid = ({ primaryKeyPairId, signAndEncryptKeyPairs }: Pointed) =>
  signAndEncryptKeyPairs === undefined
    ? `sign and encrypt with the key pair ${whole(primaryKeyPairId ?? "")}`
    : `sign with the key pair ${whole(signAndEncryptKeyPairs.signingKeyPairId)} and encrypt with ${whole(signAndEncryptKeyPairs.encryptionKeyPairId)}`;

export const identityLine = (input: Pointed): Line => ({
  account: input.account,
  refused:
    (input.primaryKeyPairId === undefined) ===
    (input.signAndEncryptKeyPairs === undefined)
      ? "give either primaryKeyPairId or signAndEncryptKeyPairs"
      : undefined,
  says: () =>
    `Have ${addressed(input.emailAddress)} ${keysSaid(input)}, kept at ${several(input.kept_at)}${input.key_pairs_now === undefined ? "" : `, instead of ${several(input.key_pairs_now)}`}. Whoever holds the key can read that mail`,
});

const CREATE = { id: "gmail::cse::identities::create" };
const CreateInput = Schema.Struct(pointed);
export const createCseIdentity = defineFunction({
  ...writes,
  ...CREATE,
  approvalDescribe: describeId(CREATE),
  description: `Lets an address of a Gmail account send client-side encrypted mail with a key pair already uploaded. ${ASKS}`,
  error: SendFailure,
  input: CreateInput.check(showsWhole(identityLine)),
  onBehalf: "sends",
  output: CseIdentity,
});
export const describeCreateCseIdentity = describeContract({
  ...createCseIdentity,
  input: CreateInput,
});

const UPDATE = { id: "gmail::cse::identities::update" };
const UpdateInput = Schema.Struct({
  ...pointed,
  key_pairs_now: Schema.Array(Schema.String).annotate({
    description:
      "The key pairs it uses now (gmail::cse::identities::get), each once: the primary one, or the one to sign with and then the one to encrypt with.",
  }),
});
export const updateCseIdentity = defineFunction({
  ...writes,
  ...UPDATE,
  approvalDescribe: describeId(UPDATE),
  description: `Points a client-side encryption identity at other key pairs; what it was comes back as before. ${ASKS}`,
  error: SendFailure,
  input: UpdateInput.check(showsWhole(identityLine)),
  onBehalf: "sends",
  output: Schema.Struct({ ...CseIdentity.fields, before: CseIdentity }),
});
export const describeUpdateCseIdentity = describeContract({
  ...updateCseIdentity,
  input: UpdateInput,
});
