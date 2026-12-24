# google-forms

A person's Google Forms as functions on the engine: read, create and change forms, publish, unpublish, open or close them, read the answers people sent, and have Google tell a Cloud Pub/Sub topic when a form or its answers change, for any Google account connected through [`connect`](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect).

Forms is a service of the Google suite. One Google sign-in serves Forms, [Gmail](https://github.com/JustYannicc/iii-workers/tree/main/workers/gmail), [Drive](https://github.com/JustYannicc/iii-workers/tree/main/workers/google-drive) and any other Google service a person turns on; turning one on later asks Google only for what it adds. The worker holds no token and has no settings.

**iii's stock workers.** iii has no forms or surveys layer, so this worker has nothing to plug into: what it offers is its own.

## Install

```sh
iii call compose::add worker=google-forms worker=connect worker=google-drive
```

`google-drive` does what Drive keeps for a form: copying, renaming, the bin and sharing; without it those functions fail with `ServiceUnavailable`.

## Quickstart

With a Google account connected and Google Forms turned on for it (see Configuration):

```sh
iii call google-forms::forms::get id=<id from the edit link>
# { "id": "…", "title": "Feedback", "description": null, "document_title": "Feedback",
#   "edit_link": "https://docs.google.com/forms/d/…/edit", "responder_link": "https://docs.google.com/forms/d/e/…/viewform",
#   "publish_state": { "published": true, "accepting_responses": true }, "is_quiz": false,
#   "items": [ { "id": "…", "kind": "question", "title": "How was it?", "question_ids": ["…"] } ], … }

iii call google-forms::responses::list form_id=<id> submitted_after=2026-12-01T00:00:00Z
# { "responses": [ { "id": "…", "created_at": "…", "submitted_at": "2026-12-02T09:14:00Z", "respondent_email": null,
#   "answers": [ { "question_id": "…", "text": ["Great"], "files": [], "correct": null, "score": null } ],
#   "total_score": null } ], "next_page_token": null }
```

## Configuration

No settings.

### Connect an account

Whoever runs the engine sets up one Google OAuth app once ([connect's README, "Setting up a suite that needs an OAuth app"](https://github.com/JustYannicc/iii-workers/blob/main/workers/connect/README.md#setting-up-a-suite-that-needs-an-oauth-app)) and turns on the **Google Forms API** in its Cloud project. Open **Connections** in iii's console. If the account is new, choose **Connect Google** and sign in. The list that opens has the services to ask for ticked. If Google Forms is off for an account, choose **Choose services** in the account's menu, tick it and approve access at Google.

```sh
pnpm call connect::accounts::sign-in '{"service":"google-forms","account":"work"}'   # the link to open
```

The worker asks for two scopes besides who signed in, each the narrowest Google lists for the methods that need it:

| Scope | For |
| --- | --- |
| `https://www.googleapis.com/auth/forms.body` | Reading, creating and changing forms, publish settings, watches |
| `https://www.googleapis.com/auth/forms.responses.readonly` | Reading the answers |

`forms.body.readonly` would cover reading only; a Drive scope would reach every file. Connect decides at sign-in whether an account has the service on, and does not look at its scopes again: an account that turned Google Forms on before `forms.responses.readonly` was asked for keeps it on without that scope, and Google refuses its answers and response watches with `ServiceRefused` 403 (insufficient scopes). Sign it in again: `pnpm call connect::accounts::sign-in '{"service":"google-forms","account":"work"}'` gives the link.

## Functions

Every function takes `account`, the name of a connected Google account, and uses the default account without it. A form's id is the one in its edit link, `docs.google.com/forms/d/<id>/edit`, not the one in a link people answer it at.

| Function | Does |
| --- | --- |
| `google-forms::forms::get` | Title, description, whether it is published and takes answers, its responder link, and its questions and sections by title |
| `google-forms::forms::create` | A new form with a title and nothing else; published unless `published` is false |
| `google-forms::forms::batch-update` | Google's own batchUpdate requests: add, change, move or delete items, change the title, description or settings |
| `google-forms::forms::set-publish-settings` | Publishes or unpublishes a form, and opens or closes it for answers |
| `google-forms::forms::copy` | Copies the form, without its responses (through `google-drive`) |
| `google-forms::forms::rename` | Its name in Drive (through `google-drive`) |
| `google-forms::forms::trash` | Moves it to the bin, or out (through `google-drive`) |
| `google-forms::forms::share` | Refuses with `NeedsAnotherRoute`: `google-drive::permissions::create` adds an editor, and asks the person; letting people respond waits until it can set `view: published` |
| `google-forms::forms::prefilled-link` | A link that opens the form with some answers filled in |
| `google-forms::forms::update` | Changes the title or description people see |
| `google-forms::forms::set-settings` | Makes it a quiz or not; sets whether it collects addresses |
| `google-forms::questions::create` | Adds a short answer, paragraph, multiple choice, checkboxes, dropdown, linear scale, rating, date or time question |
| `google-forms::items::move` | Moves a question or other item, by its id |
| `google-forms::items::delete` | Deletes a question or other item, by its id |
| `google-forms::responses::list` | The answers people sent, every question's answer, a page at a time, optionally only those after a time |
| `google-forms::responses::get` | One person's answers |
| `google-forms::watches::create` | Has Google tell a Cloud Pub/Sub topic when the form, or its answers, change, for seven days |
| `google-forms::watches::list` | The form's watches |
| `google-forms::watches::renew` | Seven more days for a watch, active again |
| `google-forms::watches::delete` | Stops a watch |

```sh
pnpm --filter connect dev
pnpm --filter google-forms dev
pnpm call google-forms::forms::get '{"id":"<id from the edit link>"}'
pnpm call google-forms::forms::set-publish-settings '{"id":"<id>","published":true,"accepting_responses":false}'
pnpm call google-forms::responses::list '{"form_id":"<id>","submitted_after":"2026-12-01T00:00:00Z"}'
```

- **Publishing.** `accepting_responses` is the same as `published` unless given. Google takes no answers on an unpublished form and refuses to be asked to, so with `published: false` the worker sends `false` for both whatever `accepting_responses` says.
- **Creating.** Google takes only a title and a Drive name when a form is made; questions come after, with `google-forms::forms::batch-update` and requests such as `{"createItem": {"item": {...}, "location": {"index": 0}}}` (Google's [request reference](https://developers.google.com/workspace/forms/api/reference/rest/v1/forms/request)). A batch is applied whole or not at all, and `required_revision_id` makes it apply only to the revision read.
- **Drive.** Copying, renaming, the bin and sharing are Drive's, not the Forms API's: these functions check the file is a Google Form with `google-drive::files::get`, then call `google-drive::files::copy`, `::files::update` and `::permissions::create`. They need the `google-drive` worker running (else `ServiceUnavailable`) and Google Drive turned on for the account (else `SignInRequired`, whose link turns it on). A change whose call to `google-drive` ended without an answer is `UnexpectedAnswer`: it may have reached Google, so look before sending it again.
- **Pre-filled links.** The link is the responder link with `usp=pp_url` and one `entry.<n>` per value, `<n>` being the question id read as a hexadecimal number, as the form editor's own pre-filled links are. Google does not document that numbering; a question id that is not hexadecimal gets `NeedsAnotherRoute`.
- **Answers.** Each answer carries the id of its question, which is one of an item's `question_ids` in `google-forms::forms::get` (an item's own id is another one); the values given (several for checkboxes); uploaded files by their Drive id; and a quiz grade when there is one, `correct: false, score: 0` for a wrong one. Google promises no order: to check for new answers, pass the latest `submitted_at` seen as `submitted_after`, a UTC time such as `2026-12-01T09:00:00Z`.
- **Watches.** Google delivers to a Cloud Pub/Sub topic, not to the engine: the topic must exist in the Google Cloud project of the OAuth app the accounts sign in with, and allow `forms-notifications@system.gserviceaccount.com` to publish. A watch belongs to that project and to the account that made it; for one form and event type (`schema` or `responses`) each account may have one, the project 20, and the form 50 across every project. It ends after seven days unless renewed, and a `responses` watch needs the account to have `forms.responses.readonly`. Getting its messages into the engine needs a subscriber on that topic, which is not part of this worker. <!-- check-public: allow Google's documented Forms notification account -->

### What Google's API does not offer

Everything a person can do in Google Forms has a function here. Where Google's Forms API has no way to do it, the function stands under the name it will keep, with the input and output it will have once its route is built, and until then fails with `NeedsAnotherRoute`, naming what is missing and the route planned for it, so an agent sees the gap instead of a silence.

| Function | Does | Planned route |
| --- | --- | --- |
| `google-forms::questions::create-file-upload` | A question that takes files | Browser |
| `google-forms::questions::set-validation` | Response validation on a question | Browser |
| `google-forms::forms::set-theme` | Colours, header image, fonts | Browser |
| `google-forms::forms::set-response-options` | One response each, editing after submitting, seeing results, confirmation message, progress bar, shuffled questions | Browser |
| `google-forms::forms::set-closed-message` | What people see once it takes no more answers | Browser |
| `google-forms::responses::delete` | Deleting one response, or all | Browser |
| `google-forms::responses::link-sheet` | The spreadsheet responses go to | Browser |
| `google-forms::notifications::set-email` | The owner's email about each new response | Browser |
| `google-forms::forms::short-link` | The short `forms.gle` link | Browser |
| `google-forms::forms::send` | Emailing the form from the account, as the editor's Send does | Browser |

- **Browser:** iii's `browser` worker driving Google's own form editor, behind the same function, so a caller cannot tell the difference. It needs the Google account signed in in the browser worker's profile, which a person does once on the machine the browser worker runs on; nothing here signs in. Planned, not built.

Printing a form is the only thing left out: it sends the page to a person's own printer.

## Failures

| Failure | Means | What helps |
| --- | --- | --- |
| `AccountNotFound` | No Google account is connected, or none has that name | A person opens its `sign_in_url` |
| `SignInRequired` | The sign-in was revoked, or Forms is not turned on for the account | A person opens its `sign_in_url` |
| `ServiceUnavailable` | Google or connect could not be reached; the sign-in is kept | Try again later |
| `ServiceRefused` | Forms or Drive answered with an error: a file that is not a Google Form; 404 for an unknown form, response or expired watch; 400 for a legacy form's publish settings, a batch request Google refuses or a stale revision; 403 for an account signed in before `forms.responses.readonly` was asked for (sign it in again); a refusal for a watch over the limits | Read its `reason` |
| `UnexpectedAnswer` | Forms answered with something this worker cannot read | For a change, look before sending it again: it may have happened |
| `ItemNotFound` | `google-forms::items::move` or `::delete` named an item the form does not have | Read the form for its item ids |
| `QuestionNotFound` | `google-forms::forms::prefilled-link` named a question the form does not have | Read the form for its `question_ids` |
| `NeedsAnotherRoute` | Google's API does not offer this yet; the reason names the planned route | Tell the person; do it in Google Forms meanwhile |

A legacy form, made before Google added publishing, has `publish_state: null` and cannot be published or closed through the API; a person does it in the form's editor.

## Permissions

Every function needs approval. The reading ones show a person's forms and the answers people gave them, addresses included where the form collects them; the rest change forms or watches in the person's name.

## Files

| File | For |
| --- | --- |
| `src/service.ts` | Forms in the Google suite: its address and scopes |
| `src/contracts.ts`, `src/contracts/` | The functions' contracts: forms, answers, watches |
| `src/google.ts` | The parts of Google's answers the worker reads |
| `src/drive.ts`, `src/files.ts` | The form as a Drive file: calls to the `google-drive` worker |
| `src/api.ts` | The requests to Forms: reading a form, one batchUpdate, a form shaped for the answer |
| `src/forms.ts`, `src/items.ts`, `src/responses.ts`, `src/watches.ts`, `src/routes.ts` | The handlers |
| `tests/` | The handlers against a stand-in for connect and a fake of Forms |
| `live/` | The fake of Forms, for a proof on a local engine with `packages/google-suite/live/stand-in.ts` |
