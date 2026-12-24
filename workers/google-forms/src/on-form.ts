// A change to a form's contents: on a draft it runs, and on a form the person read about it runs
// once they approved it. Either way the form is read first, what the change replaces is taken from
// it, and Google applies the change only to the revision that was read.
import { Effect } from "effect";

import { apply, isPublished, readNow } from "./api.ts";
import { ASKING, heldTo, leftTo } from "./asks.ts";
import { asksOnAnyForm, foundBy } from "./change.ts";
import type { NamedRequest, Request } from "./contracts/requests.ts";
import type { FormNow } from "./google.ts";

interface OnForm {
  readonly account?: string | undefined;
  readonly id: string;
}

type Now = FormNow & { readonly revisionId: string };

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

/** Google's request alone, without the title the person read. */
const asGoogles = (request: NamedRequest): Request => {
  if ("item_title_now" in request) {
    const { item_title_now: _read, ...rest } = request;
    return rest;
  }
  return request;
};

/** Applies what the person approved, when every item it names is called what they read. */
export const changeAsRead = Effect.fnUntraced(function* changeAsRead(
  { account, id }: OnForm,
  form: Now,
  requests: readonly NamedRequest[]
) {
  const found = yield* foundBy(form, requests);
  yield* heldTo(
    "other_item",
    requests.every(
      (request, at) =>
        !("item_title_now" in request) ||
        (found[at]?.item?.title ?? null) === request.item_title_now
    )
  );
  const answer = yield* apply({
    account,
    id,
    requests: requests.map(asGoogles),
    revision: form.revisionId,
  });
  return { answer, before: found.map((each) => each.before) };
});
