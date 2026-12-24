// The handlers of a form as a file in Drive: each checks the file is a Google Form, then calls
// the google-drive worker's function and answers in this worker's words.
import { Effect } from "effect";
import { copyFile, createPermission, updateFile } from "google-drive/contracts";
import { implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import { isPublished, readForm, stateOf } from "./api.ts";
import { ASKING, heldTo, leftTo } from "./asks.ts";
import {
  copyForm,
  CopyMayBePublished,
  describeShare,
  describeTrashAny,
  NeedsAnotherRoute,
  renameForm,
  shareForm,
  trashAny,
  trashForm,
} from "./contracts.ts";
import { drive, theForm } from "./drive.ts";
import { shareLine, trashLine } from "./form-lines.ts";
import { publish } from "./forms.ts";
import { describing, takesAll } from "./takes.ts";

const editLink = (id: string) =>
  `https://docs.google.com/forms/d/${encodeURIComponent(id)}/edit`;

/** Makes sure a copy takes no answers: Google does not say whether one of a published form does. */
const unpublished = (account: string, id: string) =>
  Effect.gen(function* close() {
    const state = stateOf((yield* readForm(account, id)).publishSettings);
    const now =
      state?.published === true
        ? yield* publish(account, id, false, false)
        : state;
    return now?.published === false;
  }).pipe(
    // Whatever went wrong, the copy is there, and the caller has to know that.
    Effect.tapError(({ _tag }) =>
      Effect.annotateCurrentSpan({ copy_not_closed: _tag })
    ),
    Effect.orElseSucceed(() => false),
    Effect.flatMap((closed) =>
      closed ? Effect.void : Effect.fail(new CopyMayBePublished({ id }))
    )
  );

export const copyFormLive = implement(copyForm, (input) =>
  Effect.gen(function* copy() {
    yield* takesAll(copyForm, input);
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
    yield* unpublished(file.account, made.id);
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

export const trashFormLive = implement(trashForm, (input) =>
  Effect.gen(function* trash() {
    yield* takesAll(trashForm, input);
    const { details, file } = yield* theForm(input);
    yield* leftTo(ASKING.trash, "not_own", !details.owned_by_me);
    const published = yield* publishedNow(file.account, file.id);
    yield* leftTo(ASKING.trash, "published", published !== false);
    return yield* moveToBin(file, input.restore);
  })
);

export const trashAnyLive = implement(trashAny, (input) =>
  Effect.gen(function* trash() {
    yield* requirePersonApproval(trashAny);
    yield* takesAll(trashAny, input);
    const { details, file } = yield* theForm(input);
    yield* heldTo("other_name", details.name === input.name_now);
    const published = yield* publishedNow(file.account, file.id);
    yield* heldTo("published_or_not", published === input.published_now);
    return yield* moveToBin(file, input.restore);
  })
);

export const renameFormLive = implement(renameForm, (input) =>
  Effect.gen(function* rename() {
    yield* takesAll(renameForm, input);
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

export const shareFormLive = implement(shareForm, (input) =>
  Effect.gen(function* share() {
    yield* requirePersonApproval(shareForm);
    yield* takesAll(shareForm, input);
    if (input.role === "responder") {
      return yield* new NeedsAnotherRoute({
        capability: "letting people respond to a form",
        route:
          "google-drive::permissions::create, once it sets view: published, the permission Drive gives a form's responders",
      });
    }
    const { details, file } = yield* theForm(input);
    yield* heldTo("other_name", details.name === input.name_now);
    const permission = yield* drive(createPermission, {
      account: file.account,
      file_id: file.id,
      role: "writer",
      type: input.type,
      ...(input.email === undefined ? {} : { email: input.email }),
      ...(input.domain === undefined ? {} : { domain: input.domain }),
      ...(input.message === undefined ? {} : { message: input.message }),
      ...(input.notify === undefined ? {} : { notify: input.notify }),
    });
    return { permission_id: permission.id };
  })
);

export const fileHandlers = [
  copyFormLive,
  trashFormLive,
  trashAnyLive,
  renameFormLive,
  shareFormLive,
  describing(describeTrashAny, trashLine),
  describing(describeShare, shareLine),
] as const;
