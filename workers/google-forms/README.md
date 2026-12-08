# google-forms

A person's Google Forms as functions on the engine: read, create and change forms, publish, unpublish, open or close them, read the answers people sent, and have Google tell a Cloud Pub/Sub topic when a form or its answers change, for any Google account connected through [`signalbox-connect`](../connect).

Forms is a service of the Google suite. One Google sign-in serves Forms, [Gmail](../gmail), [Drive](../drive) and any other Google service a person turns on; turning one on later asks Google only for what it adds. The worker holds no token and has no settings.

**iii's stock workers.** iii has no forms or surveys layer, so this worker has nothing to plug into: what it offers is its own.

## Connect an account

Whoever runs the engine sets up one Google OAuth app once (connect's README, "Setting up a suite that needs an OAuth app") and turns on the **Google Forms API** in its Cloud project. After that, a person opens `<public_url>/connect`, ticks Google Forms under **Google**, presses **Connect Google** and agrees at Google. An account that already has another Google service shows **Turn on Google Forms** instead.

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
| `google-forms::responses::list` | The answers people sent, every question's answer, a page at a time, optionally only those after a time |
| `google-forms::responses::get` | One person's answers |
| `google-forms::watches::create` | Has Google tell a Cloud Pub/Sub topic when the form, or its answers, change, for seven days |
| `google-forms::watches::list` | The form's watches |
| `google-forms::watches::renew` | Seven more days for a watch, active again |
| `google-forms::watches::delete` | Stops a watch |

```sh
pnpm --filter signalbox-connect dev
pnpm --filter google-forms dev
pnpm call google-forms::forms::get '{"id":"<id from the edit link>"}'
pnpm call google-forms::forms::set-publish-settings '{"id":"<id>","published":true,"accepting_responses":false}'
pnpm call google-forms::responses::list '{"form_id":"<id>","submitted_after":"2026-12-01T00:00:00Z"}'
```

- **Publishing.** `accepting_responses` is the same as `published` unless given. Google takes no answers on an unpublished form and refuses to be asked to, so with `published: false` the worker sends `false` for both whatever `accepting_responses` says.
- **Creating.** Google takes only a title and a Drive name when a form is made; questions come after, with `google-forms::forms::batch-update` and requests such as `{"createItem": {"item": {...}, "location": {"index": 0}}}` (Google's [request reference](https://developers.google.com/workspace/forms/api/reference/rest/v1/forms/request)). A batch is applied whole or not at all, and `required_revision_id` makes it apply only to the revision read.
- **Answers.** Each answer carries the id of its question, which is one of an item's `question_ids` in `google-forms::forms::get` (an item's own id is another one); the values given (several for checkboxes); uploaded files by their Drive id; and a quiz grade when there is one, `correct: false, score: 0` for a wrong one. Google promises no order: to check for new answers, pass the latest `submitted_at` seen as `submitted_after`, a UTC time such as `2026-12-01T09:00:00Z`.
- **Watches.** Google delivers to a Cloud Pub/Sub topic, not to the engine: the topic must exist in the Google Cloud project of the OAuth app the accounts sign in with, and allow `forms-notifications@system.gserviceaccount.com` to publish. A watch belongs to that project and to the account that made it; for one form and event type (`schema` or `responses`) each account may have one, the project 20, and the form 50 across every project. It ends after seven days unless renewed, and a `responses` watch needs the account to have `forms.responses.readonly`. Getting its messages into the engine needs a subscriber on that topic, which is not part of this worker. <!-- check-public: allow Google's documented Forms notification account -->

## Failures

| Failure | Means | What helps |
| --- | --- | --- |
| `AccountNotFound` | No Google account is connected, or none has that name | A person opens its `sign_in_url` |
| `SignInRequired` | The sign-in was revoked, or Forms is not turned on for the account | A person opens its `sign_in_url` |
| `ServiceUnavailable` | Google or connect could not be reached; the sign-in is kept | Try again later |
| `ServiceRefused` | Forms answered with an error: 404 for an unknown form, response or expired watch; 400 for a legacy form's publish settings, a batch request Google refuses or a stale revision; 403 for an account signed in before `forms.responses.readonly` was asked for (sign it in again); a refusal for a watch over the limits | Read its `reason` |
| `UnexpectedAnswer` | Forms answered with something this worker cannot read | For a change, look before sending it again: it may have happened |

A legacy form, made before Google added publishing, has `publish_state: null` and cannot be published or closed through the API; a person does it in the form's editor.

## Permissions

Every function needs approval. The reading ones show a person's forms and the answers people gave them, addresses included where the form collects them; the rest change forms or watches in the person's name.

## Files

| File | For |
| --- | --- |
| `src/service.ts` | Forms in the Google suite: its address and scopes |
| `src/contracts.ts`, `src/contracts/` | The functions' contracts: forms, answers, watches |
| `src/google.ts` | The parts of Google's answers the worker reads |
| `src/forms.ts`, `src/responses.ts`, `src/watches.ts` | The handlers |
| `tests/` | The handlers against a stand-in for connect and a fake of Forms |
| `live/` | The fake of Forms, for a proof on a local engine with `packages/google-suite/live/stand-in.ts` |
