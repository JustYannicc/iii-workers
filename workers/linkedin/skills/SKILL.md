---
name: linkedin
description: >-
  Reads and edits a person's own LinkedIn profile (headline, about, experience, education, skills, open to work, featured) through their own signed-in LinkedIn session. Use it when a person asks what their profile says or wants one thing on it changed.
---

# linkedin

This worker reads and changes one person's own LinkedIn profile. LinkedIn has no API that writes a member's profile, so it works the way the person would: in a private browser tab signed in as them, through `web-sessions`, on LinkedIn's own edit forms, at a person's pace. It never holds the session or the password, and neither does the agent.

Each change changes exactly one thing, in two calls with the same input. First its preview, `<change>::preview`: it opens LinkedIn's form, fills it in as asked, reads it right before Save and saves nothing, returning `status: "preview"`, the change in words as `change`, and what the form shows right before Save as `shown`. Show the person both. Then the change itself, with exactly the same input, is the save: approval-gate holds it for the person, who sees one line saying what it would do, and it runs only on their allow of exactly that call, used once, asking before it opens any page; LinkedIn's Save is pressed only if the form shows exactly what the input says. Make it only after the person has seen `change` and wants it saved. Reading the profile needs no approval. It needs `web-sessions` and a LinkedIn account signed in there by Connect; `account` names it when the person has more than one.

## When to Use

- A person asks what their LinkedIn profile says, or wants it compared with their CV: `linkedin::profile::get`.
- A person wants their headline or About text changed.
- A person wants a role or a school added, corrected or removed. Read the profile first: the edit and remove functions take the entry's `id` from it, and a removal its name too (a role's `title`, a `school`, a skill's `name`, a featured item's `title`).
- A person wants a skill added or removed.
- A person wants Open to work turned on (say who sees it: `recruiters_only` or `all_members`).
- A person wants a link or one of their own posts featured, or a featured item removed.

## Boundaries

- `NeedsPersonApproval` on the save: the person did not allow exactly that call (a rule, a grant, mode `full` or the preview alone are not an allow; an allow is used once), or the deployment cannot ask them. Its `reason` says which; treat every reason alike. Nothing was saved; never retry the same call. Tell the person the change is previewed and not saved, show them `change`, and ask them how to go on.
- For a long About text (over 256 characters), use Inbox to show the whole call for approval where signed receipts are configured. An excerpt alone gives `not_shown_in_full`.
- `audience` is required on the headline, About, edits, removals, skills and featured: always `"everyone who can see the LinkedIn profile"`, since LinkedIn's form does not show who sees it and the person approves it as an argument. An add takes `share_with_network` instead: `false` unless the person asks for their network to be told.
- A change and its preview refuse a call with a field they do not take ("it takes no field …"): nothing was opened or saved; correct the name and call again. "The person could not read all of what it does" means the call has too much for the one line they read: change fewer fields at a time.
- Change the input and the approval no longer holds: call the preview again and ask again.
- `NotAsAgreed`: the form does not show what the input says (`expected`, `found`). On a preview it is often LinkedIn's suggestion for a typeahead (location, school, skill) reading otherwise: call again with LinkedIn's words, which `found` shows. On a save the form changed since the preview, or the entry is named otherwise. Nothing was saved; preview again and ask again.
- `MaybeDone` on a save: Save was pressed and the run failed after it, so the change may be saved (where the worker could tell from the profile, it already answered `saved`). Read the profile back with `linkedin::profile::get`, tell the person it may be done, and never repeat the save blind.
- A role edit names at least one of title, company, description, location, start or an end date: employment type, location type and an end of `present` are not read back by LinkedIn's form, so they change only beside one of those.
- One change per call, and only on the person's own profile. Never loop over many changes without the person asking for each; LinkedIn restricts automated use of accounts.
- It does not read other people's profiles, send messages or invitations, post, comment, react, endorse, follow, read the feed, search or apply for jobs, change the photo, or change the account itself: each of those functions refuses with `NeedsAnotherRoute` (those that would reach someone are not open to agents without approval; do not call them, the reason is below), whose `route` names who does it (mostly the person, in LinkedIn's own app or site; for what is public about a member, `exa::web::search`, which reads the web, not their LinkedIn profile) and whose `reason` says why this worker does not. Tell the person; do not try another way around it. `NotPossible` would mean no route does it; nothing here is.
- `NeedsPerson` means the person must act: their `fix` says what. LinkedIn's security check ("let's do a quick security check"), a captcha or a signed-out session all land here. Nothing was changed, and calling again does not help before they have.
- `PageChanged` and `UnexpectedPage` mean LinkedIn's page did not look as expected: report it, do not retry, and say nothing of what the profile holds. Asking for something already so (featuring a post that is not the person's own or is already featured) ends this way too, so read the profile first.
- `TooFast` carries `retry_after_ms`; wait that long before the next call.
- An edit changes only the fields it names. A field cannot be emptied; set new text instead.
- Turning Open to work off refuses with `NeedsAnotherRoute`, opening no page and asking no approval: LinkedIn's form shows nothing to hold the save to. The person turns it off in LinkedIn's own app.
- `RouteUnavailable`: web-sessions cannot use the selected route. Nothing was sent. A save has already used the approval. Tell the person and do not retry.
- Typeahead fields (location, school, skill) take LinkedIn's first suggestion only when it reads exactly as given. Be specific. Open to work takes no `titles`: the person adds the roles in LinkedIn's app.
- Featuring an uploaded file is refused with `NeedsAnotherRoute`; feature a link to it instead.

## Functions

- `linkedin::profile::get` — the profile: name, headline, about, open to work, and the experience, education, skills and featured lists with the ids edits take. Each list is a page of its own at the person's pace: pass `sections` to read only the lists needed. The worker waits for each page, but lists in `possibly_more` can grow on scroll. What `not_read` names could not be read off the page: never say that the person has none. Never infer a removal from a missing entry.
- `linkedin::profile::set-headline::preview` — preview setting the headline under the name; saves nothing.
- `linkedin::profile::set-headline` — save it, with the same input, on the person's allow.
- `linkedin::profile::set-about::preview` — preview setting the About text.
- `linkedin::profile::set-about` — save it.
- `linkedin::profile::experience::add::preview` — preview adding a role, with `share_with_network`.
- `linkedin::profile::experience::add` — save it.
- `linkedin::profile::experience::edit::preview` — preview changing the named fields of one role.
- `linkedin::profile::experience::edit` — save it.
- `linkedin::profile::experience::remove::preview` — preview removing one role, by `id` and `title`.
- `linkedin::profile::experience::remove` — save it.
- `linkedin::profile::education::add::preview` — preview adding a school, with `share_with_network`.
- `linkedin::profile::education::add` — save it.
- `linkedin::profile::education::edit::preview` — preview changing the named fields of one school.
- `linkedin::profile::education::edit` — save it.
- `linkedin::profile::education::remove::preview` — preview removing one school.
- `linkedin::profile::education::remove` — save it.
- `linkedin::profile::skills::add::preview` — preview adding a skill.
- `linkedin::profile::skills::add` — save it.
- `linkedin::profile::skills::remove::preview` — preview removing one skill.
- `linkedin::profile::skills::remove` — save it.
- `linkedin::profile::open-to-work::set::preview` — preview turning Open to work on, with who sees it; roles (`titles`) and off refuse.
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
