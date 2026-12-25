// Deleting for good, once the person approved it and it is still what they read.
import { ServiceRefused } from "connect/service";
import { Effect, Equal } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import { heldTo } from "./asks.ts";
import { CseKeyPair } from "./cse-shapes.ts";
import {
  blockSender,
  deleteDraft,
  deleteLabel,
  deleteSmime,
  describeBlockSender,
  describeDeleteDraft,
  describeDeleteLabel,
  describeDeleteSmime,
  describeObliterateCseKeyPair,
  obliterateCseKeyPair,
} from "./delete-contracts.ts";
import {
  blockLine,
  certificateLine,
  draftLine,
  keyPairLine,
  labelLine,
} from "./delete-lines.ts";
import { GmailFilter } from "./filters.ts";
import { Draft, Label, ME } from "./google.ts";
import { summaryOf } from "./messages.ts";
import { alone, gone } from "./send-approved.ts";
import { SmimeInfo } from "./send-as-contracts.ts";
import { service } from "./service.ts";
import { describing, takesAll } from "./takes.ts";

const deleteDraftLive = implement(deleteDraft, (input) =>
  Effect.gen(function* remove() {
    yield* requirePersonApproval(deleteDraft);
    yield* takesAll(deleteDraft, input);
    const { account, id, message_id, snippet, subject, to } = input;
    const one = { account, params: { id }, path: `${ME}/drafts/{id}` };
    yield* Effect.gen(function* removeIt() {
      const { message } = yield* service
        .send({ ...one, method: "GET", query: { format: "metadata" } })
        .pipe(service.as(Draft));
      const now = summaryOf(message);
      yield* heldTo(
        "other_draft",
        now.id === message_id &&
          now.snippet === snippet &&
          now.subject === subject &&
          now.to === to
      );
      yield* service.send({ ...one, method: "DELETE" });
    }).pipe(alone, Effect.mapError(gone(id)));
    const log = yield* EvlogLogger;
    log.set({ gmail: { draft_id: id } });
    return { id };
  })
);

const deleteLabelLive = implement(deleteLabel, (input) =>
  Effect.gen(function* remove() {
    yield* requirePersonApproval(deleteLabel);
    yield* takesAll(deleteLabel, input);
    const { account, id, name } = input;
    const one = { account, params: { id }, path: `${ME}/labels/{id}` };
    const now = yield* service
      .send({ ...one, method: "GET" })
      .pipe(service.as(Label));
    yield* heldTo("other_label", now.name === name);
    yield* service.send({ ...one, method: "DELETE" });
    return { id };
  })
);

const createBlock = (
  account: string | undefined,
  address: string,
  to: string
) =>
  service
    .send({
      account,
      body: {
        action: { addLabelIds: [to], removeLabelIds: ["INBOX"] },
        criteria: { from: address },
      },
      method: "POST",
      path: `${ME}/settings/filters`,
    })
    .pipe(service.as(GmailFilter));

// A block is a filter on one address whose action sends mail to Spam (or, where Gmail refuses
// SPAM in a filter, to the trash, as its "Delete it").
const blockSenderLive = implement(blockSender, (input) =>
  Effect.gen(function* block() {
    yield* requirePersonApproval(blockSender);
    yield* takesAll(blockSender, input);
    const { account, address } = input;
    return yield* createBlock(account, address, "SPAM").pipe(
      Effect.map((filter) => ({ filter, to: "spam" as const })),
      Effect.catchIf(
        (failure) =>
          failure instanceof ServiceRefused && failure.status === 400,
        () =>
          createBlock(account, address, "TRASH").pipe(
            Effect.map((filter) => ({ filter, to: "trash" as const }))
          )
      ),
      Effect.map(({ filter, to }) => ({ address, filter_id: filter.id, to }))
    );
  })
);

const deleteSmimeLive = implement(deleteSmime, (input) =>
  Effect.gen(function* remove() {
    yield* requirePersonApproval(deleteSmime);
    yield* takesAll(deleteSmime, input);
    const { account, id, sendAsEmail, ...read } = input;
    const one = {
      account,
      params: { id, sendAsEmail },
      path: `${ME}/settings/sendAs/{sendAsEmail}/smimeInfo/{id}`,
    };
    const now = yield* service
      .send({ ...one, method: "GET" })
      .pipe(service.as(SmimeInfo));
    yield* heldTo(
      "other_certificate",
      Equal.equals(read, {
        expiration: now.expiration ?? null,
        isDefault: now.isDefault ?? false,
        issuerCn: now.issuerCn ?? null,
      })
    );
    yield* service.send({ ...one, method: "DELETE" });
    return { id };
  })
);

const KEYPAIR = `${ME}/settings/cse/keypairs/{keyPairId}`;

const obliterateCseKeyPairLive = implement(obliterateCseKeyPair, (input) =>
  Effect.gen(function* obliterate() {
    yield* requirePersonApproval(obliterateCseKeyPair);
    yield* takesAll(obliterateCseKeyPair, input);
    const { account, keyPairId, subjectEmailAddresses } = input;
    const one = { account, params: { keyPairId } };
    const now = yield* service
      .send({ ...one, method: "GET", path: KEYPAIR })
      .pipe(service.as(CseKeyPair));
    yield* heldTo(
      "other_key_pair",
      Equal.equals(now.subjectEmailAddresses ?? [], subjectEmailAddresses)
    );
    yield* service.send({
      ...one,
      method: "POST",
      path: `${KEYPAIR}:obliterate`,
    });
    return { keyPairId };
  })
);

export const deleteFunctions = [
  deleteDraftLive,
  describing(describeDeleteDraft, draftLine),
  deleteLabelLive,
  describing(describeDeleteLabel, labelLine),
  blockSenderLive,
  describing(describeBlockSender, blockLine),
  deleteSmimeLive,
  describing(describeDeleteSmime, certificateLine),
  obliterateCseKeyPairLive,
  describing(describeObliterateCseKeyPair, keyPairLine),
] as const;
