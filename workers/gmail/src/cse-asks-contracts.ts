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

const keysSaid = (
  { primaryKeyPairId, signAndEncryptKeyPairs }: Pointed,
  pair: string
) =>
  signAndEncryptKeyPairs === undefined
    ? `sign and encrypt with ${pair} ${whole(primaryKeyPairId ?? "")}`
    : `sign with ${pair} ${whole(signAndEncryptKeyPairs.signingKeyPairId)} and encrypt with ${whole(signAndEncryptKeyPairs.encryptionKeyPairId)}`;

// Google "publishes the S/MIME certificate to a shared domain-wide directory so that people within a
// Google Workspace organization can encrypt and send mail to the identity", when one is made:
// https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.settings.cse.identities/create
export const identityLine = (input: Pointed): Line => ({
  account: input.account,
  refused:
    (input.primaryKeyPairId === undefined) ===
    (input.signAndEncryptKeyPairs === undefined)
      ? "give either primaryKeyPairId or signAndEncryptKeyPairs"
      : undefined,
  says: ({ isAmple }) => {
    const isNew = input.key_pairs_now === undefined;
    const instead = isNew ? "" : `, instead of ${several(input.key_pairs_now)}`;
    const reads = isAmple
      ? "Whoever holds the key can read that mail"
      : "Its holder reads that mail";
    const shown = isAmple
      ? ". Google shows its certificate to the whole organization"
      : "; colleagues see its certificate";
    return `Have ${addressed(input.emailAddress)} ${keysSaid(input, isAmple ? "the key pair" : "key pair")}, kept at ${several(input.kept_at)}${instead}. ${reads}${isNew ? shown : ""}`;
  },
});

const CREATE = { id: "gmail::cse::identities::create" };
const CreateInput = Schema.Struct(pointed);
export const createCseIdentity = defineFunction({
  title: "Let an address send encrypted mail",
  ...writes,
  ...CREATE,
  approvalDescribe: describeId(CREATE),
  description: `Lets the main address of a Workspace account send client-side encrypted mail with a key pair already uploaded. Google shows its certificate to the whole organization, so that they can encrypt mail to it. ${ASKS}`,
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
  title: "Change an address's encryption key",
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
