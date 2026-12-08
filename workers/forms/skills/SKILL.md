---
name: forms
description: >-
  Reads a person's Google Forms and publishes, unpublishes, opens or closes them for answers. Use it when a person asks whether a form is live or taking answers, wants a form opened or closed, or an automation closes a form at a deadline.
---

# forms

This worker reads Google Forms and sets whether they are published and taking answers. Each function acts in one Google account that a person connected by signing in through `signalbox-connect`; the worker itself holds no token. A person can connect several Google accounts and give each a name, such as `personal` and `work`. Every function takes that name as `account`, and uses the default account when it is left out.

A form's id is the one in its edit link (`docs.google.com/forms/d/<id>/edit`), not the one in the link people answer it at. It needs `signalbox-connect` running on the same engine and a Google account with Forms turned on.

## When to Use

- A person asks whether a form is live, or where people answer it: `forms::forms::get`.
- A person wants a form closed for answers but still visible: `forms::forms::set-publish-settings` with `published` true and `accepting_responses` false.
- A person wants a form taken down: `forms::forms::set-publish-settings` with `published` false.
- A function fails with `AccountNotFound` or `SignInRequired`: give the person the `sign_in_url` it carries. If the reason says Forms is not turned on, the link turns it on.

## Boundaries

- It does not read answers, create forms or change their questions. Those were not carried over; a person does them in Google Forms.
- A legacy form, made before Google added publishing, shows `publish_state` null and is refused by `forms::forms::set-publish-settings`; a person changes it in the form's editor.
- An unpublished form takes no answers: with `published` false, `accepting_responses` is ignored.
- It acts in one account at a time: a form id belongs to one account.

## Functions

- `forms::forms::get` — a form's title, description, publish state, responder link, and its questions and sections by title.
- `forms::forms::set-publish-settings` — publish or unpublish a form, and open or close it for answers.
