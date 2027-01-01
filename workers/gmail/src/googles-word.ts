// The labels Gmail gives a message by itself for what it says: that it is important, and which
// category it belongs to. On an account whose agents use Google's own tools an event leaves them out,
// since they are Google's judgement of what somebody wrote. The person's own labels, and where a
// message is, stay. Whoever waits for one of the two would wait for ever, so the person is told.
import { Effect } from "effect";
import { call, observerFilters, saidOnce } from "iii-effect";
import { notify } from "notify/contracts";

import type { MessageChanged, MessageReceived } from "./event-contracts.ts";

const isGooglesWord = (label: string) =>
  label === "IMPORTANT" || label.startsWith("CATEGORY_");
const ownLabels = (labels: readonly string[]) =>
  labels.filter((label) => !isGooglesWord(label));

/** An arrival without what Google thinks of the message. */
export const arrivalWithout = (
  arrived: MessageReceived
): readonly MessageReceived[] => [
  { ...arrived, label_ids: ownLabels(arrived.label_ids) },
];

/** A change without it: none where nothing else was relabelled. */
export const changeWithout = (
  changed: MessageChanged
): readonly MessageChanged[] => {
  const labels_added = ownLabels(changed.labels_added);
  const labels_removed = ownLabels(changed.labels_removed);
  return changed.kind === "relabelled" &&
    labels_added.length + labels_removed.length === 0
    ? []
    : [{ ...changed, labels_added, labels_removed }];
};

/** The accounts and events told of since the start; notify keeps to one for each beyond that. */
const told = new Set<string>();

/** Tells the person once that something waits for a label this account's events no longer have. */
export const tellOfLostLabels = Effect.fnUntraced(function* tellOfLostLabels(
  event: string,
  {
    account,
    account_id = account,
  }: {
    readonly account: string;
    readonly account_id?: string | undefined;
  }
) {
  const deliveryId = `labels-left-out/${account_id}/${event}`;
  if (told.has(deliveryId)) {
    return;
  }
  const filters = JSON.stringify(yield* observerFilters(event));
  if (!/IMPORTANT|CATEGORY_/u.test(filters)) {
    return;
  }
  yield* call(notify, {
    body: "An automation in iii waits for mail that Gmail calls important or puts in a category, and one account no longer says that. Open Inbox in iii to see which.",
    deliveryId,
    details: `Agents use Google's own tools for the account ${JSON.stringify(account)}, so its mail events leave out the label IMPORTANT and the categories. Let the automation go by a label of your own, or by where the mail is, such as the inbox.`,
    title: "An automation no longer hears of some mail",
  }).pipe(
    // Swallowed on purpose: notify has the notice then, and says itself how it went.
    Effect.catchTag(
      ["DeliveryPending", "DeliveryExpired", "DeliveryUnknown"],
      () => Effect.void
    ),
    Effect.andThen(Effect.sync(() => told.add(deliveryId))),
    saidOnce("telling the person of labels an automation waits for")
  );
});
