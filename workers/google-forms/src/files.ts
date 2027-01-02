// The handlers of a form as a file in Drive: each checks the file is a Google Form, then calls
// the google-drive worker's function and answers in this worker's words.
import { Effect } from "effect";
import { copyFile, updateFile } from "google-drive/contracts";
import { implement } from "iii-effect";
import {
  implementDescription,
  refusing,
  requirePersonApproval,
} from "person-approval";

import { isPublished, readForm, stateOf } from "./api.ts";
import { ASKING, heldTo, leftTo } from "./asks.ts";
import {
  copyForm,
  CopyMayBePublished,
  describeTrashAny,
  NeedsAnotherRoute,
  renameForm,
  describeShareForm,
  shareForm,
  trashAny,
  trashForm,
} from "./contracts.ts";
import { drive, theForm } from "./drive.ts";
import { publish } from "./forms.ts";

const editLink = (id: string) =>
  `https://docs.google.com/forms/d/${encodeURIComponent(id)}/edit`;

/** Closes a form just made if need be; false when Google does not say that it takes no answers. */
export const closed = Effect.fnUntraced(function* closed(
  account: string,
  id: string
) {
  // Google does not say whether a copy of a published form is published.
  const state = stateOf((yield* readForm(account, id)).publishSettings);
  const now =
    state?.published === true
      ? yield* publish(account, id, false, false)
      : state;
  return now?.published === false;
});

/** The same of a copy the caller keeps; false too when Google could not be asked. */
const isClosed = (account: string, id: string) =>
  closed(account, id).pipe(
    Effect.tapError(({ _tag }) =>
      Effect.annotateCurrentSpan({ copy_not_closed: _tag })
    ),
    Effect.orElseSucceed(() => false)
  );

export const copyFormLive = implement(copyForm, (input) =>
  Effect.gen(function* copy() {
    const { file } = yield* theForm(input);
    const original = yield* readForm(file.account, file.id);
    yield* leftTo(
      ASKING.copy,
      "legacy",
      stateOf(original.publishSettings) === null
    );
    const made = yield* drive(copyFile, {
      ...file,
      ...(input.name === undefined ? {} : { name: input.name }),
      ...(input.folder_id === undefined ? {} : { parent_id: input.folder_id }),
    });
    if (!(yield* isClosed(file.account, made.id))) {
      // The copy is there whatever went wrong, and the caller has to know that.
      return yield* new CopyMayBePublished({ id: made.id });
    }
    return { edit_link: made.web_link ?? editLink(made.id), id: made.id };
  })
);

/** Whether the form is published; null when Forms does not show it, as may be in the bin. */
const publishedNow = (account: string, id: string) =>
  readForm(account, id).pipe(
    Effect.map((form): boolean | null => isPublished(form)),
    Effect.catchIf(
      (error) =>
        error._tag === "ServiceRefused" &&
        (error.status === 403 || error.status === 404),
      () => Effect.succeed(null)
    )
  );

const moveToBin = (
  file: { readonly account: string; readonly id: string },
  restore: boolean | undefined
) =>
  drive(updateFile, { ...file, trashed: restore !== true }).pipe(
    Effect.map(({ id, trashed }) => ({ id, trashed }))
  );

/** Taking a form out of the bin does not take it away from anyone. */
export const binChecks = (
  file: {
    readonly owned_by_me: boolean | null;
    readonly shared: boolean | null;
  },
  restore?: boolean
) => ({
  notOwn: file.owned_by_me !== true,
  mayTakeAway: file.shared !== false && restore !== true,
});

export const trashFormLive = implement(trashForm, (input) =>
  Effect.gen(function* trash() {
    const { details, file } = yield* theForm(input);
    const checks = binChecks(details, input.restore);
    yield* leftTo(ASKING.trash, "not_own", checks.notOwn);
    const published = yield* publishedNow(file.account, file.id);
    yield* leftTo(ASKING.trash, "published", published !== false);
    yield* leftTo(ASKING.trash, "shared", checks.mayTakeAway);
    return yield* moveToBin(file, input.restore);
  })
);

export const trashAnyLive = implement(trashAny, (input) =>
  Effect.gen(function* trash() {
    yield* requirePersonApproval(trashAny);
    const { details, file } = yield* theForm(input);
    yield* heldTo("other_name", details.name === input.name_now);
    const published = yield* publishedNow(file.account, file.id);
    yield* heldTo("published_or_not", published === input.published_now);
    return yield* moveToBin(file, input.restore);
  })
);

export const renameFormLive = implement(renameForm, (input) =>
  Effect.gen(function* rename() {
    const { details, file } = yield* theForm(input);
    const form = yield* readForm(file.account, file.id);
    yield* leftTo(
      ASKING.change,
      "untitled",
      (form.info.title ?? "") === "" && isPublished(form)
    );
    const changed = yield* drive(updateFile, { ...file, name: input.name });
    return {
      before: { name: details.name },
      id: changed.id,
      name: changed.name,
    };
  })
);

export const shareFormLive = implement(
  shareForm,
  refusing(
    shareForm,
    (input) =>
      new NeedsAnotherRoute(
        input.role === "responder"
          ? {
              capability: "letting people respond to a form",
              route:
                "google-drive::permissions::create, once it sets view: published, the permission Drive gives a form's responders",
            }
          : {
              capability: "sharing a form",
              route: "google-drive::permissions::create, which asks the person",
            }
      )
  )
);
export const describeShareFormLive = implementDescription(
  describeShareForm,
  describeShareForm.line
);

export const fileHandlers = [
  copyFormLive,
  trashFormLive,
  trashAnyLive,
  renameFormLive,
  shareFormLive,
  describeShareFormLive,
  implementDescription(describeTrashAny, describeTrashAny.line),
] as const;
