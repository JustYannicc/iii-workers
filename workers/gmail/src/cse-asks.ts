// Pointing an address at key pairs, once the person approved it and the keys are kept where they read.
import { Effect } from "effect";
import { implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import { heldTo } from "./asks.ts";
import {
  createCseIdentity,
  describeCreateCseIdentity,
  describeUpdateCseIdentity,
  identityLine,
  pairsOf,
  updateCseIdentity,
} from "./cse-asks-contracts.ts";
import { CseIdentity, CseKeyPair } from "./cse-shapes.ts";
import { AT_ONCE, ME } from "./google.ts";
import { service } from "./service.ts";
import { describing, takesAll } from "./takes.ts";

const IDENTITIES = `${ME}/settings/cse/identities`;

const sameOnes = (some: readonly string[], others: readonly string[]) =>
  new Set(some).size === new Set(others).size &&
  some.every((each) => others.includes(each));

/** Where a key pair's private keys are kept, as far as Google says. */
const keptAt = (account: string | undefined, keyPairId: string) =>
  service
    .send({
      account,
      method: "GET",
      params: { keyPairId },
      path: `${ME}/settings/cse/keypairs/{keyPairId}`,
    })
    .pipe(
      service.as(CseKeyPair),
      Effect.map(({ privateKeyMetadata = [] }) =>
        privateKeyMetadata.length === 0
          ? ["unknown"]
          : privateKeyMetadata.map(
              (each) =>
                each.kaclsKeyMetadata?.kaclsUri ??
                each.hardwareKeyMetadata?.description ??
                "unknown"
            )
      )
    );

const areKeptAt = Effect.fnUntraced(function* areKeptAt(
  account: string | undefined,
  pairs: readonly string[],
  approved: readonly string[]
) {
  const kept = yield* Effect.all(
    pairs.map((id) => keptAt(account, id)),
    { concurrency: AT_ONCE }
  );
  yield* heldTo("other_keys", sameOnes(kept.flat(), approved));
});

export const createCseIdentityLive = implement(createCseIdentity, (input) =>
  Effect.gen(function* create() {
    yield* requirePersonApproval(createCseIdentity);
    yield* takesAll(createCseIdentity, input);
    const { account, kept_at, ...body } = input;
    yield* areKeptAt(account, pairsOf(body), kept_at);
    return yield* service
      .send({ account, body, method: "POST", path: IDENTITIES })
      .pipe(service.as(CseIdentity));
  })
);

export const updateCseIdentityLive = implement(updateCseIdentity, (input) =>
  Effect.gen(function* update() {
    yield* requirePersonApproval(updateCseIdentity);
    yield* takesAll(updateCseIdentity, input);
    const { account, kept_at, key_pairs_now, ...body } = input;
    const { emailAddress } = body;
    yield* areKeptAt(account, pairsOf(body), kept_at);
    const before = yield* service
      .send({
        account,
        method: "GET",
        params: { emailAddress },
        path: `${IDENTITIES}/{emailAddress}`,
      })
      .pipe(service.as(CseIdentity));
    yield* heldTo("other_keys", sameOnes(pairsOf(before), key_pairs_now));
    const changed = yield* service
      .send({
        account,
        body,
        method: "PATCH",
        params: { emailAddress },
        path: `${IDENTITIES}/{emailAddress}`,
      })
      .pipe(service.as(CseIdentity));
    return { ...changed, before };
  })
);

export const cseAskingFunctions = [
  createCseIdentityLive,
  describing(describeCreateCseIdentity, identityLine),
  updateCseIdentityLive,
  describing(describeUpdateCseIdentity, identityLine),
] as const;
