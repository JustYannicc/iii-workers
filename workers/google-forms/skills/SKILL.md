---
name: google-forms
description: >-
  Reads, creates and changes a person's Google Forms, publishes or closes them, reads the answers people sent, and sets up Google's change notices to a Cloud Pub/Sub topic. Use it when a person asks whether a form is live, wants a form made, changed, opened or closed, wants to know what people answered, or an automation acts on new answers.
---

# google-forms

This worker reads and changes Google Forms and reads their answers. Each function acts in one Google account that a person connected by signing in through `connect`; the worker itself holds no token. A person can connect several Google accounts and give each a name, such as `personal` and `work`. Every function takes that name as `account`, and uses the default account when it is left out.

A form's id is the one in its edit link (`docs.google.com/forms/d/<id>/edit`), not the one in the link people answer it at. It needs `connect` running on the same engine and a Google account with Forms turned on.

## When to Use

- A person asks whether a form is live, or where people answer it: `google-forms::forms::get`.
- A person wants a form published, closed for answers but still visible (`published` true, `accepting_responses` false) or taken down (`published` false): `google-forms::forms::set-publish-settings`. It asks them. `may_answer_now` comes from `google-drive::permissions::list` with `published_view` true, ordinary sharing included.
- A person wants a new form: `google-forms::forms::create` with the title, then `google-forms::questions::create` for each question.
- A person wants questions added, moved or removed: `google-forms::questions::create`, `google-forms::items::move`, `google-forms::items::delete`; anything else, such as grids or branching, `google-forms::forms::batch-update` with Google's requests. Rewording a text that is there: `google-forms::forms::batch-update-any`, which asks.
- A person wants a quiz, or addresses collected: `google-forms::forms::set-settings`.
- A person asks what people answered, or how many: `google-forms::responses::list`; an automation that checks for new ones passes the latest `submitted_at` it has seen as `submitted_after`; Google promises no order.
- Google should notify a Cloud Pub/Sub topic of new answers or changes: `google-forms::watches::create`, and `google-forms::watches::renew` within seven days.
- A function fails with `AccountNotFound` or `SignInRequired`: give the person the `sign_in_url` it carries. If the reason says Forms is not turned on, or a scope is missing, the link fixes it.

## Boundaries

- What people who answer a form see waits for the person's approval, and so does what is lost for good. A form is made as a draft; on a draft, changes run and answer `before`: give it back to undo them, a batch from last to first, through `google-forms::forms::batch-update-any` where the same function refuses. What Google's API does not show cannot be handed back: a title or description that has text now, and a short answer, paragraph or checkboxes question given anew, wait for the person on a draft too, so get the words right when you add them. On a published form they fail with `AsksFirst`, whose `function_id` does it once the person approved exactly that call.
- A function that asks takes what the form says now (`title_now`, `published_now`; beside each request that names an item `item_id`, `item_kind_now`, `item_title_now` and, for `updateItem`, `asks_now`; `sections_now` for the sections choices lead to): read the form first. When it says otherwise by then, it fails with `NotWhatWasApproved`. The person reads every field in one line, so change little per call.
- Google replaces choices, a grading, a scale, a date and a video whole. Give all that should stay. `google-forms::forms::batch-update-any` always needs `gone` beside such an `updateItem`, and beside one that turns a question with choices into another kind, on a draft too: exactly what goes (`{}` for nothing), from `content` in `google-forms::forms::get`: `choices`, `leads`, `right_answers` (one whose choice goes too), `links`, `parts`. For choices too many for one line add `long_list`.
- Google takes only a title and a Drive name when a form is made; everything else comes with `google-forms::forms::batch-update`, whose requests are Google's own JSON. A batch is applied whole or not at all.
- A legacy form, made before Google added publishing, shows `publish_state` null and is refused by `google-forms::forms::set-publish-settings`; a person changes it in the form's editor.
- Answers name their question by question id: match it to an item's `question_ids` from `google-forms::forms::get`, never to the item's own id. Uploaded files are Drive ids: read them with `google-drive`.
- An answer that needs a scope the account lacks fails with `ServiceRefused` 403: the account was connected before the worker asked for it. Give the person the link from `connect::accounts::sign-in`.
- A watch delivers to a Cloud Pub/Sub topic in the OAuth app's Cloud project, never to the engine itself. Each account may have one per event type per form. Something must subscribe to that topic.
- It acts in one account at a time: a form id belongs to one account.
- A function fails with `NeedsAnotherRoute`: that cannot be done yet; its reason names the route planned for it. Tell the person, and that they can do it in Google Forms for now.

## Functions

- `google-forms::forms::get` — a form's title, description, publish state, responder link, and its questions, sections and other items with what is in them, right answers too.
- `google-forms::forms::create` — a new form with a title, as a draft only its owner can open; needs the `google-drive` worker. `NotCreated` names what it left behind: tell the person of a form that is not in the bin or is `still_in`, or that there may be one more (`maybe_another`), and give them its `sign_in_url` if it has one.
- `google-forms::forms::batch-update` — change a draft with Google's batchUpdate requests.
- `google-forms::forms::batch-update-any` — asks: change a published form, add an image, turn a quiz off, reword or remove a title or description that is there, give a short answer, paragraph or checkboxes anew, make a question one of another kind (multiple choice to checkboxes, short to long text), or move a section that choices lead to.
- `google-forms::forms::set-publish-settings` — asks: publish or unpublish a form, and open or close it for answers.
- `google-forms::forms::copy`, `google-forms::forms::rename`, `google-forms::forms::trash` — the form as a file in Drive, through the `google-drive` worker; the copy is a draft, and the bin takes the account's own drafts that nobody else has.
- `google-forms::forms::trash-any` — asks: a published or shared form, or one that is not the account's own, into the bin or out. Others can maybe open and answer it there until it is deleted after 30 days; to stop answers, unpublish it first.
- `google-forms::forms::share` — refuses, and names `google-drive::permissions::create`, which adds an editor and asks the person.
- `google-forms::forms::prefilled-link` — a link that opens the form with some answers filled in.
- `google-forms::forms::update`, `google-forms::forms::set-settings` — a draft's title and description; quiz and address collection.
- `google-forms::questions::create`, `google-forms::items::move` — add a question to a draft; move an item by its id.
- `google-forms::items::delete` — asks: delete an item for good, by its id.
- `google-forms::responses::list`, `google-forms::responses::get` — the answers people sent, all or after a time, or one by id.
- `google-forms::watches::create`, `google-forms::watches::list`, `google-forms::watches::renew`, `google-forms::watches::delete` — Google's change notices to a Pub/Sub topic: start, see, extend, stop.
- Waiting for another route, each failing with `NeedsAnotherRoute` until it is built: `google-forms::questions::create-file-upload`, `google-forms::questions::set-validation`, `google-forms::forms::set-theme`, `google-forms::forms::set-response-options`, `google-forms::forms::set-closed-message`, `google-forms::responses::delete`, `google-forms::responses::link-sheet`, `google-forms::notifications::set-email`, `google-forms::forms::short-link`, `google-forms::forms::send` (a browser on Google's own editor).
