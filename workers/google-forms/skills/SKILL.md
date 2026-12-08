---
name: google-forms
description: >-
  Reads, creates and changes a person's Google Forms, publishes or closes them, reads the answers people sent, and sets up Google's change notices to a Cloud Pub/Sub topic. Use it when a person asks whether a form is live, wants a form made, changed, opened or closed, wants to know what people answered, or an automation acts on new answers.
---

# google-forms

This worker reads and changes Google Forms and reads their answers. Each function acts in one Google account that a person connected by signing in through `signalbox-connect`; the worker itself holds no token. A person can connect several Google accounts and give each a name, such as `personal` and `work`. Every function takes that name as `account`, and uses the default account when it is left out.

A form's id is the one in its edit link (`docs.google.com/forms/d/<id>/edit`), not the one in the link people answer it at. It needs `signalbox-connect` running on the same engine and a Google account with Forms turned on.

## When to Use

- A person asks whether a form is live, or where people answer it: `google-forms::google-forms::get`.
- A person wants a form closed for answers but still visible: `google-forms::google-forms::set-publish-settings` with `published` true and `accepting_responses` false; taken down: `published` false.
- A person wants a new form: `google-forms::google-forms::create` with the title, then `google-forms::google-forms::batch-update` with `createItem` requests for the questions.
- A person wants questions added, reworded, moved or removed: `google-forms::google-forms::get` for the items, then `google-forms::google-forms::batch-update` with Google's requests.
- A person asks what people answered, or how many: `google-forms::responses::list`; an automation that checks for new ones passes the last `submitted_at` as `submitted_after`.
- Google should notify a Cloud Pub/Sub topic of new answers or changes: `google-forms::watches::create`, and `google-forms::watches::renew` within seven days.
- A function fails with `AccountNotFound` or `SignInRequired`: give the person the `sign_in_url` it carries. If the reason says Forms is not turned on, or a scope is missing, the link fixes it.

## Boundaries

- Google takes only a title and a Drive name when a form is made; everything else comes with `google-forms::google-forms::batch-update`, whose requests are Google's own JSON. A batch is applied whole or not at all.
- A legacy form, made before Google added publishing, shows `publish_state` null and is refused by `google-forms::google-forms::set-publish-settings`; a person changes it in the form's editor.
- Answers name questions by question id; match them to the questions with `google-forms::google-forms::batch-update` replies or Google's form JSON. Uploaded files are Drive ids: read them with the Drive worker.
- A watch delivers to a Cloud Pub/Sub topic in the OAuth app's Cloud project, never to the engine itself, and only one per event type per form. Something must subscribe to that topic.
- It acts in one account at a time: a form id belongs to one account.

## Functions

- `google-forms::google-forms::get` — a form's title, description, publish state, responder link, and its questions and sections by title.
- `google-forms::google-forms::create` — a new form with a title, published or as a draft.
- `google-forms::google-forms::batch-update` — change a form with Google's batchUpdate requests.
- `google-forms::google-forms::set-publish-settings` — publish or unpublish a form, and open or close it for answers.
- `google-forms::responses::list`, `google-forms::responses::get` — the answers people sent, all or after a time, or one by id.
- `google-forms::watches::create`, `google-forms::watches::list`, `google-forms::watches::renew`, `google-forms::watches::delete` — Google's change notices to a Pub/Sub topic: start, see, extend, stop.
