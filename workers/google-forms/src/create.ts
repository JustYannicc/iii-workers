// Making a form that nobody but its owner can open. An organisation can have new files start open
// to everyone in it, and Google's Forms API has no way round that. So an empty form is made first,
// and who can open it is looked at: the title goes only into one that is its owner's alone. Where a
// call ends without a form, its title comes out again before what it made goes to the bin, since
// "Anyone you shared your file with can continue to access it until the file is permanently
// deleted", and the failure names each form with what became of it.
// https://knowledge.workspace.google.com/admin/drive/set-general-access-sharing-options-for-your-organization
// https://developers.google.com/workspace/forms/api/reference/rest/v1/forms/create
// https://support.google.com/drive/answer/2375102
import { wasNotSent } from "connect/service";
import { Cause, Data, Effect } from "effect";
import { copyFile, updateFile } from "google-drive/contracts";
import { EvlogLogger, implement } from "iii-effect";

import { apply, formOf, readForm } from "./api.ts";
import { ASKING, leftTo } from "./asks.ts";
import type { FormMade } from "./asks.ts";
import { createForm, NotCreated } from "./contracts.ts";
import { accountForChange, checkFile, drive, permissionsOf } from "./drive.ts";
import { closed } from "./files.ts";
import { GoogleForm } from "./google.ts";
import { service } from "./service.ts";

interface File {
  readonly account: string;
  readonly id: string;
}

/** A form this call made. */
interface Made extends File {
  /** Set before the title or the name in Drive is sent: an answer to that can be lost. */
  mayHaveTitle: boolean;
}

type Input = typeof createForm.input.Type;

/** What an empty form is called, and one whose title was taken out. */
const UNTITLED = "Untitled form";

/** Why no form came of a call that nothing refused. */
class Stopped extends Data.TaggedError("Stopped")<{
  readonly because?: string;
  readonly reason: Exclude<NotCreated["reason"], "stopped">;
}> {}

/**
 * Whether a request ended without an answer that settles it. One that makes a file may have made it
 * all the same, with nobody told its id: after a redirect or from 500 on nobody can tell, and only a
 * 4xx says that it was not. ServiceUnavailable is among them: connect says it of an
 * answer that did not come in time too.
 */
const isUnsettled = ({
  _tag,
  status = 0,
}: {
  readonly _tag: string;
  readonly status?: number;
}) =>
  _tag === "ServiceUnavailable" ||
  _tag === "UnexpectedAnswer" ||
  _tag === "AnswerTooLarge" ||
  (_tag === "ServiceRefused" && (status < 400 || status >= 500));

/** A look that got no answer, as its own reason; any other failure, such as a sign-in, as it is. */
const orStopped =
  (reason: Stopped["reason"]) =>
  <E extends Parameters<typeof isUnsettled>[0] & { readonly message: string }>(
    error: E
  ) =>
    isUnsettled(error)
      ? new Stopped({ because: error.message, reason })
      : error;

/**
 * Whether only its owner can open a draft: "Drive controls access by evaluating the item's ACL", the
 * list of all its permissions, an organisation's among them. Who may answer the form is in the list
 * too, and cannot open it while it is not published. A list without an end, or without an owner,
 * says it of nobody.
 * https://developers.google.com/workspace/drive/api/guides/manage-sharing
 * https://support.google.com/docs/answer/2839588
 */
const isPrivate = (file: File) =>
  permissionsOf(file).pipe(
    Effect.map((all) => {
      const open = all?.filter(({ view }) => view !== "published") ?? [];
      return open.length > 0 && open.every(({ role }) => role === "owner");
    }),
    Effect.mapError(orStopped("drive_silent"))
  );

const titled = (file: File, title: string, includeForm = false) =>
  apply({
    account: file.account,
    id: file.id,
    includeForm,
    requests: [{ updateFormInfo: { info: { title }, updateMask: "title" } }],
  });
const nameIn = (file: File, name: string) =>
  drive(updateFile, { account: file.account, id: file.id, name });

/** Gives a private form its name in Drive and its title. */
const named = Effect.fnUntraced(function* named(
  file: Made,
  { document_title, title }: Input
) {
  file.mayHaveTitle = true;
  const name = document_title ?? title;
  if (name !== "") {
    yield* nameIn(file, name);
  }
  const answer = yield* titled(file, title, true);
  return answer.form ?? (yield* readForm(file.account, file.id));
});

/** The form with its title, once only its owner can open it; null when others can. */
const filled = Effect.fnUntraced(function* filled(file: Made, input: Input) {
  const isDraft = yield* closed(file.account, file.id).pipe(
    Effect.mapError(orStopped("not_closed"))
  );
  if (!isDraft) {
    return yield* new Stopped({ reason: "not_closed" });
  }
  if (!(yield* isPrivate(file))) {
    return null;
  }
  const form = yield* named(file, input);
  // No page says that an organisation's default is in the list from the first moment.
  return (yield* isPrivate(file))
    ? form
    : yield* new Stopped({ reason: "others_can_open" });
});

/** Takes the title and the name in Drive out again; true once both are read to be gone. */
const emptied = (file: File) =>
  Effect.gen(function* takeOut() {
    // Whether these two went through is read below, whatever they answered.
    yield* Effect.ignore(titled(file, UNTITLED));
    yield* Effect.ignore(nameIn(file, UNTITLED));
    const { info } = yield* readForm(file.account, file.id);
    const { name } = yield* checkFile({
      account: file.account,
      id: file.id,
    });
    return info.title === UNTITLED && name === UNTITLED;
  }).pipe(Effect.orElseSucceed(() => false));

/** Moves a form to the bin; false unless Drive says that it is there. */
const intoBin = (file: File) =>
  drive(updateFile, {
    account: file.account,
    id: file.id,
    trashed: true,
  }).pipe(
    Effect.map(({ trashed }) => trashed),
    Effect.tapError(({ _tag }) =>
      Effect.annotateCurrentSpan({ form_not_in_bin: _tag })
    ),
    Effect.orElseSucceed(() => false)
  );

/** Empties each form and moves it to the bin, the last one first, and says what became of it. */
const tidied = Effect.fnUntraced(function* tidied(made: readonly Made[]) {
  const forms: FormMade[] = [];
  for (const file of made.toReversed()) {
    const isEmpty = file.mayHaveTitle ? yield* emptied(file) : true;
    const taken = isEmpty ? ("taken_out" as const) : ("still_in" as const);
    forms.push({
      id: file.id,
      in_bin: yield* intoBin(file),
      title: file.mayHaveTitle ? taken : "never_in",
    });
  }
  return forms;
});

export const createFormLive = implement(createForm, (input) =>
  Effect.gen(function* createFormHandler() {
    yield* leftTo(ASKING.publish, "publishes", input.published === true);
    const log = yield* EvlogLogger;
    const account = yield* accountForChange(input);
    // Without Drive nothing could say who can open the form, nor take it back: nothing is made then.
    yield* checkFile({ account, id: "root" });
    const made: Made[] = [];
    let maybe_another = false;
    const noted = (error: Parameters<typeof isUnsettled>[0]) =>
      Effect.sync(() => {
        maybe_another = isUnsettled(error);
      });
    const known = (id: string) => {
      const file: Made = { account, id, mayHaveTitle: false };
      made.push(file);
      return file;
    };
    return yield* Effect.gen(function* make() {
      // Google's pages do not agree on whether a new form is published, so it is asked not to be.
      // https://developers.google.com/workspace/forms/api/guides/api-changes-to-google-forms
      const { formId } = yield* service
        .send({
          account,
          body: { info: { title: UNTITLED } },
          method: "POST",
          path: "/v1/forms",
          query: { unpublished: true },
        })
        .pipe(
          service.as(GoogleForm),
          // One that certainly was not sent made nothing.
          Effect.tapError((error) =>
            wasNotSent(error) ? Effect.void : noted(error)
          )
        );
      const first = known(formId);
      const form = yield* filled(first, input);
      log.set({ "google-forms": { made_through_copy: form === null } });
      if (form !== null) {
        return { ...formOf(form), empty_form_left: null };
      }
      // google-drive asks Drive to leave the organisation's default off a copy.
      // https://developers.google.com/workspace/forms/api/guides/create-form-quiz
      const { id } = yield* drive(copyFile, {
        account,
        id: first.id,
        name: UNTITLED,
      }).pipe(Effect.tapError(noted));
      const copied = yield* filled(known(id), input);
      if (copied === null) {
        return yield* new Stopped({ reason: "others_can_open" });
      }
      const isBinned = yield* intoBin(first);
      return {
        ...formOf(copied),
        empty_form_left: isBinned ? null : first.id,
      };
    }).pipe(
      Effect.tap(({ id }) =>
        Effect.sync(() => {
          log.set({ "google-forms": { created: id } });
        })
      ),
      Effect.catch((error) =>
        Effect.gen(function* tellWhatIsLeft() {
          const forms = yield* tidied(made);
          if (error._tag === "Stopped") {
            const { because, reason } = error;
            return yield* new NotCreated({
              forms,
              maybe_another,
              reason,
              ...(because !== undefined && { because }),
            });
          }
          const isClean = forms.every(
            ({ in_bin, title }) => in_bin && title !== "still_in"
          );
          // Whatever refused says more than this worker could, when there is nothing to tell.
          return yield* isClean && !maybe_another
            ? Effect.fail(error)
            : new NotCreated({
                because: error.message,
                forms,
                maybe_another,
                reason: "stopped",
                ...("sign_in_url" in error && {
                  sign_in_url: error.sign_in_url,
                }),
              });
        })
      ),
      // A call that is given up on tells nobody, and is tidied up after all the same.
      Effect.onError((cause) =>
        Cause.hasFails(cause) ? Effect.void : Effect.asVoid(tidied(made))
      )
    );
  })
);
