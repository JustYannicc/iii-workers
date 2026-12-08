# forms

A person's Google Forms as functions on the engine: read a form and whether it takes answers, and publish, unpublish, open or close it, for any Google account connected through [`signalbox-connect`](../connect).

Forms is a service of the Google suite. One Google sign-in serves Forms, [Gmail](../gmail), [Drive](../drive) and any other Google service a person turns on; turning one on later asks Google only for what it adds. The worker holds no token and has no settings.

**iii's stock workers.** iii has no forms or surveys layer, so this worker has nothing to plug into: what it offers is its own.

## Connect an account

Whoever runs the engine sets up one Google OAuth app once (connect's README, "Setting up a suite that needs an OAuth app") and turns on the **Google Forms API** in its Cloud project. After that, a person opens `<public_url>/connect`, ticks Google Forms under **Google**, presses **Connect Google** and agrees at Google. An account that already has another Google service shows **Turn on Google Forms** instead.

```sh
pnpm call connect::accounts::sign-in '{"service":"forms","account":"work"}'   # the link to open
```

The worker asks for one scope besides who signed in: `https://www.googleapis.com/auth/forms.body`, to see and edit the person's forms. Reading alone would do with `forms.body.readonly`, but `setPublishSettings` takes `forms.body` (or a Drive scope, which reaches far more), and it covers reading too. Answers need `forms.responses.readonly`, which this worker does not ask for.

## Functions

Every function takes `account`, the name of a connected Google account, and uses the default account without it. A form's `id` is the one in its edit link, `docs.google.com/forms/d/<id>/edit`, not the one in a link people answer it at.

| Function | Does |
| --- | --- |
| `forms::forms::get` | Title, description, whether it is published and takes answers, its responder link, and its questions and sections by title |
| `forms::forms::set-publish-settings` | Publishes or unpublishes a form, and opens or closes it for answers |

```sh
pnpm --filter signalbox-connect dev
pnpm --filter forms dev
pnpm call forms::forms::get '{"id":"<id from the edit link>"}'
pnpm call forms::forms::set-publish-settings '{"id":"<id>","published":true,"accepting_responses":false}'
```

`accepting_responses` is the same as `published` unless given. Google takes no answers on an unpublished form and refuses to be asked to, so with `published: false` the worker sends `false` for both whatever `accepting_responses` says.

## Failures

| Failure | Means | What helps |
| --- | --- | --- |
| `AccountNotFound` | No Google account is connected, or none has that name | A person opens its `sign_in_url` |
| `SignInRequired` | The sign-in was revoked, or Forms is not turned on for the account | A person opens its `sign_in_url` |
| `ServiceUnavailable` | Google or connect could not be reached; the sign-in is kept | Try again later |
| `ServiceRefused` | Forms answered with an error: 404 for an unknown form, 400 for a legacy form, which has no publish settings | Read its `reason` |
| `UnexpectedAnswer` | Forms answered with something this worker cannot read | For a change, look before sending it again: it may have happened |

A legacy form, made before Google added publishing, has `publish_state: null` and cannot be published or closed through the API; a person does it in the form's editor.

## Not here, and why

Creating forms, changing their questions (`batchUpdate`), reading answers and watching for new ones are not here. Signalbox offered them as generated tools that were never called; they are not carried over, as no generated-tool importer is planned. Add them by hand when they are wanted: answers need the `forms.responses.readonly` scope, and watches need a Cloud Pub/Sub topic.

## Permissions

`forms::forms::get` changes nothing but shows a person's form, so like every function here it needs approval until a rule decides what an agent may read unattended. `forms::forms::set-publish-settings` changes who can answer a form, in the person's name.

## Files

| File | For |
| --- | --- |
| `src/service.ts` | Forms in the Google suite: its address and scope |
| `src/contracts.ts` | The functions' contracts and the shape of a form |
| `src/forms.ts` | The handlers |
| `tests/` | The handlers against a stand-in for connect and a fake of Forms |
| `live/` | The fake of Forms, for a proof on a local engine with `packages/google-suite/live/stand-in.ts` |
