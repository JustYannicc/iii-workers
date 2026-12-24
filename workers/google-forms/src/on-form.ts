// A change to a form's contents: on a draft it runs, and on a form the person read about it runs
// once they approved it. Either way the form is read first, what the change replaces is taken from
// it, and Google applies the change only to the revision that was read.
import { Effect } from "effect";

import { apply, asksOf, isPublished, kindOf, readNow } from "./api.ts";
import { ASKING, heldTo, leftTo, NotWhatWasApproved } from "./asks.ts";
import { asksOnAnyForm, canBeUndone, foundBy } from "./change.ts";
import type {
  NamedRequest,
  Request,
  SectionsNow,
} from "./contracts/requests.ts";
import { saidOtherwise } from "./gone.ts";
import type { GoogleForm, ItemNow } from "./google.ts";

interface OnForm {
  readonly account?: string | undefined;
  readonly id: string;
}

type Now = GoogleForm & { readonly revisionId: string };

/** The form, which is a draft: a published one is left to the function that asks. */
export const draftNow = Effect.fnUntraced(function* draftNow({
  account,
  id,
}: OnForm) {
  const form = yield* readNow(account, id);
  yield* leftTo(ASKING.change, "published", isPublished(form));
  return form;
});

/** Applies requests to a draft that was read, and answers what each replaced. */
export const changeDraft = Effect.fnUntraced(function* changeDraft(
  { account, id }: OnForm,
  form: Now,
  requests: readonly Request[],
  {
    includeForm,
    revision = form.revisionId,
  }: {
    readonly includeForm?: boolean | undefined;
    readonly revision?: string | undefined;
  } = {}
) {
  yield* asksOnAnyForm(requests);
  const found = yield* foundBy(form, requests);
  yield* canBeUndone(found);
  const answer = yield* apply({ account, id, includeForm, requests, revision });
  return { answer, before: found.map((each) => each.before) };
});

/** The form, when it is what the person read. */
export const formAsRead = Effect.fnUntraced(function* formAsRead({
  account,
  id,
  published_now,
  title_now,
}: OnForm & { readonly published_now: boolean; readonly title_now: string }) {
  const form = yield* readNow(account, id);
  yield* heldTo("other_title", (form.info.title ?? "") === title_now);
  yield* heldTo("published_or_not", isPublished(form) === published_now);
  return form;
});

/** Google's request alone, without what the person read beside it. */
const asGoogles = (request: NamedRequest): Request => {
  if ("moveItem" in request) {
    return { moveItem: request.moveItem };
  }
  return "updateItem" in request ? { updateItem: request.updateItem } : request;
};

/** Whether the item a request finds is the one the person read: by its id, kind and title. */
const isAsRead = (request: NamedRequest, item: ItemNow = {}) => {
  if (!("item_id" in request)) {
    return true;
  }
  return (
    item.itemId === request.item_id &&
    kindOf(item) === request.item_kind_now &&
    (item.title ?? null) === request.item_title_now &&
    (!("asks_now" in request) || asksOf(item) === request.asks_now)
  );
};

/** Fails unless every update takes away and brings what the person read, and nothing else. */
const isGoneAsRead = Effect.fnUntraced(function* isGoneAsRead(
  requests: readonly NamedRequest[],
  items: readonly (ItemNow | undefined)[]
) {
  for (const [at, request] of requests.entries()) {
    const said_otherwise =
      "updateItem" in request ? saidOtherwise(items[at] ?? {}, request) : [];
    if (said_otherwise.length > 0) {
      return yield* new NotWhatWasApproved({
        reason: "other_loss",
        request: at,
        said_otherwise,
      });
    }
  }
});

/**
 * Applies what the person approved, when every item and section it names is what they read, and
 * nothing goes that it does not name.
 */
export const changeAsRead = Effect.fnUntraced(function* changeAsRead(
  { account, id }: OnForm,
  form: Now,
  {
    requests,
    sections_now = [],
  }: {
    readonly requests: readonly NamedRequest[];
    readonly sections_now?: typeof SectionsNow.Type | undefined;
  }
) {
  const found = yield* foundBy(form, requests);
  yield* heldTo(
    "other_item",
    requests.every((request, at) => isAsRead(request, found[at]?.item)) &&
      sections_now.every((section) =>
        (form.items ?? []).some(
          (item) =>
            item.itemId === section.id &&
            kindOf(item) === "page_break" &&
            (item.title ?? null) === section.title
        )
      )
  );
  yield* isGoneAsRead(
    requests,
    found.map(({ item }) => item)
  );
  const answer = yield* apply({
    account,
    id,
    requests: requests.map(asGoogles),
    revision: form.revisionId,
  });
  return { answer, before: found.map((each) => each.before) };
});
