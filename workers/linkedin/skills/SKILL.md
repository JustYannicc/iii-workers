---
name: linkedin
description: >-
  Reads and edits a person's own LinkedIn profile (headline, about, experience, education, skills, open to work, featured) through their own signed-in LinkedIn session. Use it when a person asks what their profile says or wants one thing on it changed.
---

# linkedin

This worker reads and changes one person's own LinkedIn profile. LinkedIn has no API that writes a member's profile, so it works the way the person would: in a private browser tab signed in as them, through `web-sessions`, on LinkedIn's own edit forms, at a person's pace. It never holds the session or the password, and neither does the agent.

Each change changes exactly one thing, in two calls. First its preview, `<change>::preview`: it opens LinkedIn's form, reads it before anything is typed and saves nothing, returning `status: "preview"`, the change in words as `change`, what the form showed as `shown`, and `previews`. Show the person `change`. Then the change itself, with the same input and `approved` set to those `previews`, is the save: approval-gate holds it for the person, who sees one line saying what it would do, and it runs only on their allow of exactly that call, used once, asking before it opens any page. Make it only after the person has seen `change` and wants it saved. Reading the profile needs no approval. It needs `web-sessions` and a LinkedIn account signed in there by Connect; `account` names it when the person has more than one.

## When to Use

- A person asks what their LinkedIn profile says, or wants it compared with their CV: `linkedin::profile::get`.
- A person wants their headline or About text changed.
- A person wants a role or a school corrected or removed. Read the profile first: the edit and remove functions take the entry's `id` from it.
- A person wants a skill added or removed.
- A person wants Open to work turned on (say who sees it: `recruiters_only` or `all_members`) or off.
- A person wants a link or one of their own posts featured, or a featured item removed.

## Boundaries

- `NeedsPersonApproval` on the save: the person did not allow exactly that call (a rule, a grant, mode `full` or the previews alone are not an allow; an allow is used once), or the deployment cannot ask them. Its `reason` says which; treat every reason alike. Nothing was saved; never retry the same call. Tell the person the change is previewed and not saved, show them `change`, and ask them how to go on.
- approval-gate shows the person strings up to 256 characters: a longer argument, such as a long About text, is refused (`not_shown_in_full`). Offer a shorter text.
- Never pass `approved` the person did not give for that exact change. Change the input and the approval no longer holds: call the preview again.
- `NotAsAgreed` on the save: the form no longer shows what was previewed, or the input is not the one approved. Nothing was saved; get a new preview and ask again.
- One change per call, and only on the person's own profile. Never loop over many changes without the person asking for each; LinkedIn restricts automated use of accounts.
- It does not read other people's profiles, send messages or invitations, post, comment, react, endorse, follow, read the feed, search or apply for jobs, change the photo, or change the account itself: each of those functions refuses with `NeedsAnotherRoute` (those that would reach someone are not open to agents without approval; do not call them, the reason is below), whose `route` names who does it (mostly the person, in LinkedIn's own app or site; for what is public about a member, `exa::web::search`, which reads the web, not their LinkedIn profile) and whose `reason` says why this worker does not. Tell the person; do not try another way around it. `NotPossible` would mean no route does it; nothing here is.
- `NeedsPerson` means the person must act: their `fix` says what. LinkedIn's security check ("let's do a quick security check"), a captcha or a signed-out session all land here. Nothing was changed, and calling again does not help before they have.
- `PageChanged` means LinkedIn's page did not look as expected: report it, do not retry. Asking for something already so (turning Open to work off when it is off, featuring a post that is not the person's own) ends this way too, so read the profile first.
- `TooFast` carries `retry_after_ms`; wait that long before the next call.
- An edit changes only the fields it names. A field cannot be emptied; set new text instead.
- Adding a role or a school refuses with `NeedsAnotherRoute`, opening no page and asking no approval: web-sessions cannot read the live state of LinkedIn's share switch, so whether the entry is shared with the person's network cannot be verified. The person adds it in LinkedIn's own app; then read the profile, and edit or remove it here by its `id`.
- `ExitNodeRequired`: the machine names no egress route for LinkedIn and does not allow the engine's own address. Nothing was sent (a save has spent the person's allow by then); whoever runs the machine sets it, so tell the person, do not retry.
- `RouteUnavailable`: the machine requires an egress route the account does not leave by. Nothing was sent; tell the person, do not retry.
- Typeahead fields (location, school, skill, open-to-work roles) take LinkedIn's first suggestion for what is given: be specific.
- Featuring an uploaded file is refused with `NeedsAnotherRoute`; feature a link to it instead.

## Functions

- `linkedin::profile::get` — the profile: name, headline, about, open to work, and the experience, education, skills and featured lists with the ids edits take. Each list is a page of its own at the person's pace: pass `sections` to read only the lists needed.
- `linkedin::profile::set-headline::preview` — preview setting the headline under the name; saves nothing.
- `linkedin::profile::set-headline` — save it, with `approved`, on the person's allow.
- `linkedin::profile::set-about::preview` — preview setting the About text.
- `linkedin::profile::set-about` — save it.
- `linkedin::profile::experience::add` — refuses: the person adds a role in LinkedIn's app, since whether it is shared with their network cannot be verified.
- `linkedin::profile::experience::edit::preview` — preview changing the named fields of one role.
- `linkedin::profile::experience::edit` — save it.
- `linkedin::profile::experience::remove::preview` — preview removing one role, named as its form shows it.
- `linkedin::profile::experience::remove` — save it.
- `linkedin::profile::education::add` — refuses: the person adds a school in LinkedIn's app, since whether it is shared with their network cannot be verified.
- `linkedin::profile::education::edit::preview` — preview changing the named fields of one school.
- `linkedin::profile::education::edit` — save it.
- `linkedin::profile::education::remove::preview` — preview removing one school.
- `linkedin::profile::education::remove` — save it.
- `linkedin::profile::skills::add::preview` — preview adding a skill.
- `linkedin::profile::skills::add` — save it.
- `linkedin::profile::skills::remove::preview` — preview removing one skill.
- `linkedin::profile::skills::remove` — save it.
- `linkedin::profile::open-to-work::set::preview` — preview turning Open to work on, with who sees it and roles to add, or off.
- `linkedin::profile::open-to-work::set` — save it.
- `linkedin::profile::featured::add::preview` — preview featuring a link or one of the person's own posts.
- `linkedin::profile::featured::add` — save it.
- `linkedin::profile::featured::remove::preview` — preview removing one featured item.
- `linkedin::profile::featured::remove` — save it.
- `linkedin::messages::send` — refuses: the person sends messages and InMail in LinkedIn's app (LinkedIn's terms).
- `linkedin::connections::invite` — refuses: the person sends connection requests in LinkedIn's app or site (LinkedIn's terms).
- `linkedin::posts::create` — refuses: the person posts in LinkedIn's app (LinkedIn's terms).
- `linkedin::comments::create` — refuses: the person comments in LinkedIn's app or site (LinkedIn's terms).
- `linkedin::reactions::add` — refuses: the person reacts in LinkedIn's app or site (LinkedIn's terms).
- `linkedin::endorsements::give` — refuses: the person endorses and recommends in LinkedIn's app or site (LinkedIn's terms).
- `linkedin::people::get` — refuses: for what is public about a member on the web, not their LinkedIn profile, use `exa::web::search` with category people.
- `linkedin::follows::add` — refuses: the person follows in LinkedIn's app or site (LinkedIn's terms).
- `linkedin::feed::list` — refuses: the person reads their feed in LinkedIn's app or site (LinkedIn's terms).
- `linkedin::jobs::search` — refuses: the person searches jobs in LinkedIn's app or site (LinkedIn's terms).
- `linkedin::jobs::apply` — refuses: the person applies in LinkedIn's app; web-sessions uploads no file.
- `linkedin::profile::photo::set` — refuses: the person changes photo and banner in LinkedIn's app; web-sessions uploads no file.
- `linkedin::account::change` — refuses: email, password and closing the account are the person's own, in LinkedIn's settings.
