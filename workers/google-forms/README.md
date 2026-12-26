# google-forms

A person's Google Forms as functions on the engine: read, create and change forms, publish, unpublish, open or close them, read the answers people sent, and have Google tell a Cloud Pub/Sub topic when a form or its answers change, for any Google account connected through [`connect`](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect).

Forms is a service of the Google suite. One Google sign-in serves Forms, [Gmail](https://github.com/JustYannicc/iii-workers/tree/main/workers/gmail), [Drive](https://github.com/JustYannicc/iii-workers/tree/main/workers/google-drive) and any other Google service a person turns on; turning one on later asks Google only for what it adds. The worker holds no token and has no settings.

**iii's stock workers.** iii has no forms or surveys layer, so this worker has nothing to plug into: what it offers is its own.

## Install

```sh
iii call compose::add worker=google-forms worker=connect worker=google-drive
```

`google-drive` does what Drive keeps for a form: copying, renaming, the bin and sharing, keeping a new one private, and who can answer it. Without it `google-forms::forms::create` and those functions fail with `ServiceUnavailable`, and nothing is made or changed. What asks the person ([below](#what-asks-the-person)) also needs iii's `approval-gate`, one that keeps receipts.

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
| `google-forms::forms::get` | Title, description, whether it is published and takes answers, its responder link, and its questions, sections and other items, each with what is in it (`content`): choices, points and right answers too |
| `google-forms::forms::create` | A new form with a title and nothing else, as a draft |
| `google-forms::forms::batch-update` | Google's own batchUpdate requests on a draft: add, change or move items, change the title, description or settings |
| `google-forms::forms::batch-update-any` | **Asks.** The same on a published form, and what a draft's needs approval for |
| `google-forms::forms::set-publish-settings` | **Asks.** Publishes or unpublishes a form, and opens or closes it for answers |
| `google-forms::forms::copy` | Copies the form, without its responses, as a draft (through `google-drive`) |
| `google-forms::forms::rename` | Its name in Drive (through `google-drive`) |
| `google-forms::forms::trash` | Moves a form of the account's own that is neither published nor shared to the bin, or out (through `google-drive`) |
| `google-forms::forms::trash-any` | **Asks.** The same for a published or shared form, or one that is not the account's own |
| `google-forms::forms::share` | Refuses with `NeedsAnotherRoute`: `google-drive::permissions::create` adds an editor, and asks the person; letting people respond waits until it can set `view: published` |
| `google-forms::forms::prefilled-link` | A link that opens the form with some answers filled in |
| `google-forms::forms::update` | Changes the title or description people see, on a draft |
| `google-forms::forms::set-settings` | Makes a draft a quiz; sets whether it collects addresses |
| `google-forms::questions::create` | Adds a short answer, paragraph, multiple choice, checkboxes, dropdown, linear scale, rating, date or time question to a draft |
| `google-forms::items::move` | Moves a question or other item of a draft, by its id |
| `google-forms::items::delete` | **Asks.** Deletes a question or other item for good, by its id |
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
pnpm call google-forms::forms::update '{"id":"<id of a draft without a description>","description":"Two minutes"}'
pnpm call google-forms::responses::list '{"form_id":"<id>","submitted_after":"2026-12-01T00:00:00Z"}'
```

- **Publishing.** `accepting_responses` is the same as `published` unless given; Google takes no answers on an unpublished form, so `true` beside `published: false` is refused. `may_answer_now` says who can answer, which Google keeps in Drive, in `google-drive::permissions::list` with `published_view`: the permissions whose `view` is `published`, and the ordinary ones too, since somebody taken off as a responder can still view and submit a form when they "[have access through other means like domain sharing or shared drive access](https://developers.google.com/workspace/forms/api/guides/publish-form)". So a domain or anyone with the link counts in either, and a person or group with the role `reader` or `commenter`; editors are not counted. When a form's results summary is on, whoever can answer it sees [everybody's answers](https://support.google.com/docs/answer/2839588); Google's API does not show that setting, so the line says it of every form that takes answers.
- **Creating.** Google's pages do not agree on whether a new form is published, so the worker always asks for one that is not. It makes an empty form, sees to it that it is not published, and looks in Drive at who can open it: the form gets its title only when that is its owner alone. Where somebody else can, as when an organisation opens new files to everyone in it, or Drive's list names no owner or does not end, the worker goes on with a private copy, looked at in the same way, and moves the empty form to the bin; `empty_form_left` gives its id when that did not work. Each is looked at again once its title is in. A call that ends without a form fails with `NotCreated`, unless Google's or connect's own failure says it all because nothing with a title is left and everything is in the bin. A title that went in is taken out before the bin, since whoever can open a file [can still open it there](https://support.google.com/drive/answer/2375102). `NotCreated` names each form the call made in `forms`, with whether Drive said that it is in the bin (`in_bin`) and whether its title or name is in it: `never_in`, `taken_out` (read to be gone), or `still_in`. `maybe_another` says that Google may have made one whose id never came back, as when its answer did not come in time. When Drive does not answer who can open the form, the `reason` is `drive_silent`: try again. An account that needs a person to sign in again fails with that (`SignInRequired`) when nothing is left behind; else its link is in `sign_in_url` of `NotCreated`. A call that is given up on is tidied up in the same way, and tells nobody. Google takes only a title and a Drive name when a form is made; questions come after, with `google-forms::questions::create`, or `google-forms::forms::batch-update` and requests such as `{"createItem": {"item": {...}, "location": {"index": 0}}}` (Google's [request reference](https://developers.google.com/workspace/forms/api/reference/rest/v1/forms/batchUpdate#request)). A batch is applied whole or not at all, and only to the revision the worker read, or to `required_revision_id`. The worker knows every field it sends: one it does not know is refused by its name. An update keeps an item's ids, by which answers go, and refuses to replace choices that have images, or a question that takes files, since nothing could put those back.
- **Going back.** Google Forms keeps no older version of a form. A change that runs answers `before`: what each request replaced, in the shape the same kind of request takes, with the zeros and empty lists Google leaves out. Give that back to undo it, a batch from the last request to the first, each item at the place it has then; through `google-forms::forms::batch-update-any` where the same function refuses, as it does for a text that would be replaced again and for turning a quiz off. What Google's API does not show could not be handed back, so it asks: the [formatting and links](https://support.google.com/docs/answer/12262228) of a title or description, and the [rule a question's answers must meet](https://support.google.com/docs/answer/3378864). An answer that is lost loses `before` too, so read the form first when it matters.
- **Drive.** Copying, renaming, the bin and sharing are Drive's, not the Forms API's, and `google-forms::forms::create` needs Drive to keep a new form private. The functions for a form that is there check the file is a Google Form with `google-drive::files::get`, then call `google-drive::files::copy` or `::files::update`. `google-forms::forms::create` calls `google-drive::files::get` for the account's root folder before it makes anything, then `::permissions::list`, `::files::update` and, for a private copy, `::files::copy`. A file in the bin [can still be opened by others](https://support.google.com/drive/answer/2375102) until it is deleted for good, and Google does not say whether people can still open and answer a published form there: unpublish it first with `google-forms::forms::set-publish-settings`. They need the `google-drive` worker running (else `ServiceUnavailable`) and Google Drive turned on for the account (else `SignInRequired`, whose link turns it on). A change whose call to `google-drive` ended without an answer is `UnexpectedAnswer`: it may have reached Google, so look before sending it again.
- **Pre-filled links.** The link is the responder link with `usp=pp_url` and one `entry.<n>` per value, `<n>` being the question id read as a hexadecimal number, as the form editor's own pre-filled links are. Google does not document that numbering; a question id that is not hexadecimal gets `NeedsAnotherRoute`.
- **Answers.** Each answer carries the id of its question, which is one of an item's `question_ids` in `google-forms::forms::get` (an item's own id is another one); the values given (several for checkboxes); uploaded files by their Drive id; and a quiz grade when there is one, `correct: false, score: 0` for a wrong one. Google promises no order: to check for new answers, pass the latest `submitted_at` seen as `submitted_after`, a UTC time such as `2026-12-01T09:00:00Z`.
- **Watches.** Google delivers to a Cloud Pub/Sub topic, not to the engine: the topic must exist in the Google Cloud project of the OAuth app the accounts sign in with, and allow `forms-notifications@system.gserviceaccount.com` to publish. A watch belongs to that project and to the account that made it; for one form and event type (`schema` or `responses`) each account may have one, the project 20, and the form 50 across every project. It ends after seven days unless renewed, and a `responses` watch needs the account to have `forms.responses.readonly`. Getting its messages into the engine needs a subscriber on that topic, which is not part of this worker. <!-- check-public: allow Google's documented Forms notification account -->

### What asks the person

Whatever people who answer a form see, whoever loses it, and whatever is lost for good runs only once the person approved exactly that call ([`person-approval`](https://github.com/JustYannicc/iii-workers/tree/main/packages/person-approval)). The rest runs. A function that runs leaves such a call to the one that asks: it fails with `AsksFirst`, which names it, and changes nothing.

| Runs | Asks | When it asks |
| --- | --- | --- |
| `forms::update`, `::set-settings`, `::batch-update`, `questions::create`, `items::move` | `forms::batch-update-any` | The form is published, or is a legacy one, of which Google does not say |
| `forms::batch-update` | `forms::batch-update-any` | It adds an image: Google fetches it from the address given, whose owner is told |
| `forms::set-settings`, `::batch-update` | `forms::batch-update-any` | It turns a quiz off, which deletes all points, right answers and feedback, and takes [grades given by hand](https://support.google.com/a/users/answer/13344425) off the form |
| `forms::batch-update` | `forms::batch-update-any` | A question would be of another kind, such as checkboxes instead of multiple choice, a long text instead of a short one or a duration instead of a time: its points, right answers, feedback and the rule its answers must meet may be lost, and answers already given may no longer fit |
| `forms::update`, `::batch-update` | `forms::batch-update-any` | A title or description that has text now would be replaced or removed: it may have formatting and links, which Google's API does not show. One that is empty is filled without asking, and one the same batch wrote can be written again |
| `forms::batch-update` | `forms::batch-update-any` | A short answer, a paragraph or checkboxes would be given anew (`textQuestion`, or new choices): the question may have an answer rule, which Google's API does not show either. A new title, points or `required` leave the rule alone, and multiple choice, dropdowns, scales, dates, times and ratings have none |
| `items::move`, `forms::batch-update` | `forms::batch-update-any` | It moves a section that choices lead to: Google does not say whether they still do |
| `forms::set-settings`, `::batch-update` | `forms::batch-update-any` | Google has something there that `before` could not put back, such as a video at an address the worker does not send, or does not say what a setting is |
| `forms::batch-update` | `items::delete` | It deletes an item |
| `forms::create` | `forms::set-publish-settings` | The form should be published |
| `forms::trash` | `forms::trash-any` | The form is published, cannot be read, is not the account's own, or goes to the bin while others have it |
| `forms::rename` | `forms::batch-update-any` | A published form has no title: people may see its name in Drive, so it gets a title first |
| `forms::copy` | `google-drive::files::copy-any` | A legacy form: its copy could take answers, and nothing here could stop it |

- **What the person reads.** Every field of the call, with its value, in 256 characters. A long text is cut where it can be seen, with its length; addresses, links, account names and a file's name in Drive never are. A call that does not fit is refused: change less at once, such as a question's kind first, and its grading or the rest of its choices after; until then people see the question as the first call left it. The person may still be shown such a call; its line then says that it will be refused, and a yes changes nothing.
- **What they read is held to.** The call carries the form's title or name, whether it is published, an item's id, kind and title, a question's own kind (`asks`), and the title of each section its choices lead to (`sections_now`), as they are now. The worker reads them again after the approval, and fails with `NotWhatWasApproved`, changing nothing, when one is otherwise.
- **What an update leaves out goes.** Google replaces choices, a grading, a scale, a date and a video whole. So an `updateItem` whose mask names one, a grading that is taken off too, and one that makes another kind of question of one with choices, says in `gone` exactly what of it goes, `{}` when nothing does: `choices` left out; `leads`, the choices that stay and no longer lead anywhere; `right_answers`, also one that is a choice now and no longer when only the choices change, since Google does not say what becomes of it; `links` in feedback; and `parts`, such as `automatic_scoring` when no right answer is left, `other_choice`, `shuffle`, `feedback_when_wrong`, `high_label` or `video_width`. A label or a feedback given empty goes too. `content` in `google-forms::forms::get` shows what is there. The person reads what goes before what comes in its place, and when anything else would go by then, nothing changes and `NotWhatWasApproved` says which `request` and which lists say otherwise. For example, `{"gone": {"choices": ["Zug"]}, "updateItem": {…}}` beside the item's id, kind and title. What goes because a question becomes one of another field, such as a text instead of choices, is not listed: the line says from which kind to which. Only when its choices lead somewhere does `gone` say so, as `choice_leads`. `google-forms::forms::batch-update` needs no `gone`; `google-forms::forms::batch-update-any` always does, on a draft too. `before` hands back what this worker has fields for, and giving that back through `batch-update-any` needs a `gone` of its own.
- **Long lists of choices.** When the whole list does not fit, `long_list` beside `gone` says which places in `options` are new or lead elsewhere (`new`, from 0), and whether the others change places (`reordered`). The person then reads those with their places, what goes, and "9 stay, in their order" or "9 stay, IN ANOTHER ORDER"; the worker holds the call to it.
- **Sharing** gives rights, so `google-forms::forms::share` refuses and names `google-drive::permissions::create`, which asks the person.
- **Whose form it is** is not looked at when its contents change: an editor changes a draft of somebody else's without asking, and gets back what was replaced.
- **What no page of Google's confirms.** That an organisation's default for new files is in Drive's list of permissions from the moment a form is made. Google says only that the list decides who can open a file. So `google-forms::forms::create` looks a second time once the title is in, at the form and at a copy alike. If others are in the list by then, it takes the title and the name out, reads that they are gone, moves the form to the bin and fails with `NotCreated`; they may have seen the title for a moment. An entry that came later still would not be noticed.
- **What is left open.** A form published by someone else between the worker's look and its change is changed without asking: Google's revision says when a form's contents changed, not when it was published.

### What Google's API does not offer

Everything a person can do in Google Forms has a function here. Where Google's Forms API has no way to do it, the function stands under the name it will keep, with the input and output it will have once its route is built, and until then fails with `NeedsAnotherRoute`, naming what is missing and the route planned for it, so an agent sees the gap instead of a silence. Those that would show people something or take something from them say that they will ask.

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
| `NotCreated` | No form came of `google-forms::forms::create`; `forms` names each one it made, whether it is in the bin and what is in it | By its `reason`: `drive_silent`, `not_closed` and `stopped`, look at `forms` and `maybe_another`, have a person open `sign_in_url` when there is one, and try again; `others_can_open`, a person makes the form in Google Forms |
| `ServiceRefused` | Forms or Drive answered with an error: a file that is not a Google Form; 404 for an unknown form, response or expired watch; 400 for a legacy form's publish settings, a batch request Google refuses or a stale revision; 403 for an account signed in before `forms.responses.readonly` was asked for (sign it in again); a refusal for a watch over the limits | Read its `reason` |
| `UnexpectedAnswer` | Forms answered with something this worker cannot read | For a change, look before sending it again: it may have happened |
| `AsksFirst` | The call needs the person's approval; nothing was changed | Call the function it names |
| `NeedsPersonApproval` | The person has not approved exactly this call | An agent's call waits for them in `approval-gate` |
| `NotWhatWasApproved` | The form or item is otherwise than the call says; nothing was changed | Read it again, and ask with what it says now |
| `CannotChange` | A request names no item, or would replace what nothing could put back; nothing was changed | Read its `reason` |
| `CopyMayBePublished` | The copy exists, and Google did not say that it takes no answers | Do not copy again: read it, and close it |
| A call refused as invalid input: `it takes no field …` | It names a field the function does not take, by its path; nothing was changed | Leave it out, or use the function that takes it |
| `ItemNotFound` | `google-forms::items::move` or `::delete` named an item the form does not have | Read the form for its item ids |
| `QuestionNotFound` | `google-forms::forms::prefilled-link` named a question the form does not have | Read the form for its `question_ids` |
| `NeedsAnotherRoute` | Google's API does not offer this yet; the reason names the planned route | Tell the person; do it in Google Forms meanwhile |

A legacy form, made before Google added publishing, has `publish_state: null` and cannot be published or closed through the API; a person does it in the form's editor.

## Permissions

The reading functions show a person's forms and the answers people gave them, addresses included where the form collects them, so they need approval until a rule says what an agent may read. What the writes do is above, under [What asks the person](#what-asks-the-person).

## Files

| File | For |
| --- | --- |
| `src/service.ts` | Forms in the Google suite: its address and scopes |
| `src/contracts.ts`, `src/contracts/` | The functions' contracts: forms, answers, watches |
| `src/google.ts` | The parts of Google's answers the worker reads |
| `src/create.ts` | A new form that only its owner can open, and what becomes of one that is not |
| `src/drive.ts`, `src/files.ts` | The form as a Drive file: calls to the `google-drive` worker |
| `src/asks.ts` | What a change refuses, and to which function it leaves it |
| `src/on-form.ts`, `src/change.ts` | A change to a form's contents: read first, held to what was read, what it replaces |
| `src/form-lines.ts`, `src/request-lines.ts` | The lines a person approves |
| `src/api.ts` | The requests to Forms: reading a form, one batchUpdate, a form shaped for the answer |
| `src/forms.ts`, `src/items.ts`, `src/responses.ts`, `src/watches.ts`, `src/routes.ts` | The handlers |
| `tests/` | The handlers against stand-ins for connect, `google-drive` and `approval-gate`, and a fake of Forms |
| `live/` | The fake of Forms, for a proof on a local engine with `packages/google-suite/live/stand-in.ts` |
