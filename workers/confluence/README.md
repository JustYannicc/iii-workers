# confluence

Confluence Cloud as functions on the engine, for any Atlassian account connected through [`connect`](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect): what a person does in Confluence's web app, an agent can do and see the same. Every operation Atlassian documents for Confluence's REST APIs, v2 and v1, is a typed function generated from Atlassian's own OpenAPI documents (378 of them); hand-written functions sit beside them where the raw API is hard for a person or an agent to use (pages, blog posts and comments as plain text instead of storage format, space keys instead of ids, an inline comment put on a passage by its words); and what Atlassian's OAuth API does not offer has a function too, which fails with `NotOffered` naming the route that will carry it.

## Install

```sh
iii call compose::add worker=connect worker=confluence
```

It needs [connect](https://github.com/JustYannicc/iii-workers/tree/main/workers/connect) on the same engine, which holds the Atlassian accounts and adds their credentials to each request.

## Quickstart

```sh
iii call confluence::content::search --json '{"cql":"text ~ \"release plan\" AND type = page ORDER BY lastmodified DESC"}'
# { "results": [ { "id": "1001", "title": "Release plan", "space": "Engineering", "excerpt": "…", "url": "…" } ], "next_cursor": null }

iii call confluence::pages::get --json '{"id":"1001"}'
# { "id": "1001", "title": "Release plan", "version": 4, "text": "…", "storage": "<p>…</p>", … }
```

## Configuration

Entry `default-confluence` in the default Compose namespace (`confluence` when started directly); a change applies to the next call, without a restart. An account is connected through connect (see Connect an account, below).

| Setting | Default | What it changes |
| --- | --- | --- |
| `default_site` | empty | The site a call uses when it names none and the account reaches several, or always for an API token account (by name or address, not cloud id) |
| `page_size` | `25` | How many a hand-written list answers when the call does not say (1 to 100) |
| `poll_seconds` | `60` | Seconds between two looks at an account while something observes one of its [events](#events) (30 to 3600) |
| `event_accounts` | empty | The accounts that are looked at, by their names on the Connections page; empty for every connected Confluence account |
| `due_limit` | `1000` | Changes that may wait to go out before a look is held |
| `event_attempts` | `5` | Tries at a change whose delivery may have landed, before it is passed over |

`pnpm call configuration::set '{"id":"default-confluence","value":{"default_site":"example","page_size":25}}'`

## How it works

Confluence is a service of the Atlassian suite, beside [Jira](https://github.com/JustYannicc/iii-workers/tree/main/workers/jira). One Atlassian sign-in serves Jira, Confluence and Jira Service Management, each turned on by itself; turning Confluence on for an account that has Jira asks Atlassian only for what Confluence adds. The worker holds no token. It sends every request through `connect::request`, which adds the account's token and renews it. Confluence's v1 API answers a page's body with a `mediaToken` that reads the page's files without the sign-in; the service withholds `mediaToken`, so connect answers `[withheld]` in its place, no function or agent sees it, and the generated functions let that field take any JSON so their answers still read.

## Sites

One Atlassian account can reach several sites. Every Confluence address is `https://api.atlassian.com/ex/confluence/<cloud id>/wiki/…`, so every function takes `site`, a site's name, address or cloud id, and without it uses the `default_site` setting when the account reaches that site, else the account's only site, else fails with `SiteNotFound` listing the sites. `confluence::sites::list` answers them.

## Connect an account

The Atlassian OAuth app is the suite's, set up once as [Jira's README](https://github.com/JustYannicc/iii-workers/blob/main/workers/jira/README.md#connect-an-account) describes. For Confluence, add the **Confluence API** to that app with the scopes [below](#scopes). Open **Connections** in iii's console. For a new account, choose **Connect Atlassian** and sign in. The list that opens has the services to ask for ticked. If Confluence is off for an account, choose **Choose services** in the account's menu, tick it and approve access at Atlassian. Older accounts may need to grant the additional permissions here too.

```sh
pnpm call connect::accounts::sign-in '{"service":"confluence","account":"work"}'   # the link to open
```

### Scopes

What a person consents to, `src/service.ts`: 46 with `read:me`, `offline_access` and the two [asked for later](#later-rights). Confluence's v2 API takes granular scopes only; v1 takes the classic ones it names, and granular ones where it names no classic scope.

| Scope | Lets the worker |
| --- | --- |
| `read:`/`write:`/`delete:page:confluence` | Read, write and trash pages and blog posts, their versions, labels, likes, properties, restrictions and permissions |
| `read:`/`write:space:confluence`, `read:`/`write:space.permission:confluence` | Read and create spaces, their properties and classification; read and assign space permissions and roles |
| `read:`/`write:`/`delete:comment:confluence` | Footer and inline comments: read, add, reply, edit, resolve, delete |
| `read:`/`delete:attachment:confluence` | Read attachments' details and versions; delete one |
| `read:content.metadata:confluence`, `read:hierarchical-content:confluence` | The page tree: ancestors, children, descendants |
| `read:`/`write:task:confluence` | Tasks on pages: list, complete |
| `read:`/`write:`/`delete:whiteboard:confluence`, `…database…`, `…folder…`, `…embed…` | Whiteboards, databases, folders and smart links in the page tree |
| `read:label:confluence` | Labels across the site |
| `read:configuration:confluence` | Classification levels to pick from; whether someone has access, and inviting them by email |
| `search:confluence` | CQL search |
| `read:confluence-content.summary`, `read:confluence-content.all`, `write:confluence-content` | v1's content: move, copy, archive, labels, restrictions, page status, versions to restore, watches, templates, relations (starring), macros, analytics |
| `write:confluence-file`, `write:confluence-props`, `readonly:content.attachment:confluence` | Upload attachments and new versions, rename one, read its bytes |
| `read:confluence-space.summary`, `write:confluence-space` | v1's spaces: settings, theme, labels, archive, delete, permissions |
| `read:confluence-user`, `read:confluence-groups`, `read:content-details:confluence` | People and groups to share with, restrict to and mention |

Not asked for, so Confluence's own list stays under the 50 Atlassian recommends for an app, with room for what a route needs later (with Jira and Service Management the one app has 114): what apps keep (custom content, app data on people and files), site administration (audit log, changing groups, look and feel, space roles and permission migrations), and four lookups (v2's user lookup, which v1's answers; who watches a space; a permission check; a person's own page statuses). Most v1 operations take a classic scope or a granular one, and either suffices. The 50 generated functions that need a scope left out fail with `NotOffered` before sending, naming it: Atlassian answers a token without the scope with 401, which connect would take for a revoked sign-in and ask the person to sign in again.

### Later rights

Asked for since a later version, in `MORE_SCOPES` of `src/service.ts`: `read:slide:confluence` ("View slides") and `write:slide:confluence` ("Create and update slides"), for who can see or edit a slide deck. **Whoever runs the engine ticks them in the Atlassian app first,** at [developer.atlassian.com](https://developer.atlassian.com/console/myapps/) under **Permissions**, Confluence API, granular scopes, before this version runs: [by Atlassian's guide](https://developer.atlassian.com/cloud/oauth/getting-started/implementing-oauth-3lo/) a sign-in may only ask for scopes its app has. While one is not ticked, signing in with Confluence on fails, and since an Atlassian account has one sign-in for the suite, so does signing in for Jira or Service Management beside it. Atlassian's [page of scopes](https://developer.atlassian.com/cloud/confluence/scopes-for-oauth-2-3LO-and-forge-apps/) lists both for sign-ins like this one.

**An account connected before goes on working as it is.** It lacks these until its person signs in again: **Connections**, the account's menu, **Sign in again**. Until then the six functions for slides fail with `SignInRequired`, which carries the link, before anything is sent. The four that change something need both rights, since they read what is there first.

### An API token instead of a sign-in

Every function works the same with an account that is a scoped Atlassian API token rather than a sign-in: its calls name the site by name or address, or the `default_site` setting does. A token also reaches what Atlassian refuses OAuth apps: email addresses and the admin key. Connect sends a token as Atlassian's basic email-and-token header already, but the Atlassian suite signs in with OAuth and a suite has one sign-in kind, so a token cannot be an account of it yet ([Needs from Connect](#needs-from-connect)).

## Functions

Every function takes `account`, the name of a connected Atlassian account (the default without it), and `site` (above). Functions that change nothing are marked `readOnly`.

### What asks, what runs, what refuses

`src/marks.ts` says for each of the 163 generated writes what it does in the person's name, and why; those written by hand say it in their contracts. What the marks mean is in [person-approval](https://github.com/JustYannicc/iii-workers/tree/main/packages/person-approval).

|  | Generated | By hand | Which |
| --- | --- | --- | --- |
| Runs | 2 | 7 | Starring, the account itself watching, a draft nobody else sees |
| Asks | 115 | 10 | Pages, posts and how they look, blacking out passages, comments, tasks, files, labels, whiteboards, databases and their rows, folders, smart links, who can see or edit something, classification, making somebody watch, one space and its templates, inviting people |
| Refuses | 46 | 10 | See below |

Confluence is a team's tool: an edit mails whoever watches the page or its space, and [automation](https://support.atlassian.com/cloud-automation/docs/triggers-in-confluence-automation/) can start from most changes. Atlassian's API has no way to edit a page quietly; only an upload can go without a mail (`minorEdit`), and others still see the file. So nearly every write asks.

**A call that asks carries names.** An id tells the person nothing, so the call says what each thing it names is called now, under `names`, and what is replaced, lost or taken along. Where Confluence answers ids only, as its lists of who can see something do, a person's name is the `displayName` of `confluence::api-v1::get-user`, and a group's the `name` of `confluence::api-v1::get-group-by-group-id`. Read them first; each function's contract lists the ones it wants:

```sh
pnpm call confluence::api-v1::add-labels-to-content '{"id":"1001","body":[{"prefix":"global","name":"release"}],"names":{"space":"Engineering","title":"Release plan"}}'
```

Once the person approved, the worker reads each name from Confluence again. If one is called otherwise by then, or Confluence does not say, the call fails with `NotWhatWasApproved` and nothing is changed.

- A field a function does not take is refused by its name, never dropped.
- A line holds 256 characters. People, groups, spaces, files, addresses and accounts stand whole, or are [counted](#what-asks-what-runs-what-refuses) where the person is shown the whole call; titles and texts may be cut, visibly, with their length, never inside an address: where one would be cut, the text ends before it. Behind a text the line says how many links follow in what is not shown: `(166 characters, a link follows)`. What does not fit is refused: send less at once.
- approval-gate's card shows a text of a call up to 256 characters. A call with a longer one (most page bodies) needs the gate's receipt key ([signed receipts](https://github.com/JustYannicc/iii-workers/tree/main/packages/person-approval#signed-receipts)): without it, it fails as `NeedsPersonApproval` even after the person said yes.
- **An address with letters of another alphabet, or a host that reads otherwise than it is written, says so in words** ([addresses](https://github.com/JustYannicc/iii-workers/tree/main/packages/person-approval#addresses)): who is invited by mail, and where a smart link leads. An address inside a text is not looked at.
- `<function>::describe` answers the line a call would show, without calling anything.
- **A text** is taken as `{ representation, value }`, in `storage` or `atlas_doc_format`. The line says its words, where its links lead, whom it mentions and how many pictures it has. `src/storage-known.ts` lists the elements, attributes and macros whose whole effect it can say (`anchor`, `code`, `expand`, `info`, `jira`, `noformat`, `note`, `panel`, `status`, `tip`, `toc`, `warning`). Anything else is named after the words and never cut away: `HOLDS MACROS this line can't show: include, excerpt (2)`. When the names do not fit, their number stands there, and that the page has to be opened first. Words kept from readers (a comment, a placeholder, a style that hides, a colour nobody can tell from what is behind it) are said as `HIDES FROM ITS READERS`.
- **A change of a page's text** names only what it adds, changes or takes out (`REMOVES THE MACROS: excerpt`). For that the call hands back what the page holds now: `holds` of `confluence::pages::get` or `confluence::blogposts::get`, as `names.holds`.
- **What a new text loses** is said too: how many of each kind the new one has fewer, and by name each picture, attached file and inline comment that is not in it. A table that takes the place of another is not said. `confluence::pages::get`, `confluence::blogposts::get` and the lists of comments answer `formatting`: what the text has beside plain paragraphs, such as `2 tables`, `4 mentions`, `picture plan.png`, `file notes.pdf` and `comment 1f2e on the old beam`, an inline comment's own number and the words it is on, since its place stands in the text. A call with a new text of a page, a post or a comment hands it back as `names.formatting`, `[]` for nothing, and the line says `LOSING 1 table, picture "plan.png", the place of the comment on "the old beam"`. `atlas_doc_format` gives a file no name: there as many pictures and files as the new text has count as the same. Plain `text` can hold none of it, so over such a page it is refused, and nothing changes, naming how many of each kind would go; change the `storage` and send that. A new text that drops more kinds than fit can go in two steps, as the refusal says.
- **What a call replaces without naming it** is asked for. A template needs `description` and `labels`, a space's settings both of theirs, an inline comment its text, and a draft made from a blueprint the space it goes to: Atlassian does not say what becomes of one left out. Nor does it say so of `confluence::api-v1::update-space`, `confluence::api::update-page` and `confluence::api::update-blog-post`; there `before` has what each field was.
- **A list of who can see or edit something** that is replaced names who falls off it (`names.loses`, `[]` for nobody) and what everyone on the new one could do before; so does adding to a list. Whoever could edit and is put on it for viewing `LOSES editing` where no other entry lets them edit. Where one may, or the page is open, it is `LOSES editing by name`, with what: `may keep it by "the group editors"`, `by another entry` or `while it is open`; where that has no room, `by name` says it alone. Whether they are in such a group, the line cannot say. When a person loses it on a list that is added to, the call carries every group on it that can edit as `names.keeps`, `[]` for none; when a person or a group does, `names.opens` as `["nobody left who may edit by name"]` when nobody else on it can, `[]` otherwise. What Confluence makes of a list without an editor, Atlassian does not say. A call that leaves nobody on a list, or takes the last one off, has to carry `names.opens` as `["may open it to the space"]`, and one that takes the last editor off while others stay as `["nobody left who may edit by name"]`; the line says it. A first entry on a smart link's list shuts out everyone else: giving one person or group a right carries `names.shuts` as `["shuts out everyone else"]` then, `[]` otherwise, and the line says it. A change of who can open something hands back its list beside the state, since Atlassian does not say whether opening it keeps the list. A list with more than 250 entries is not changed. Such a list holds somebody once, as `can view` or `can edit`, which lets them view too: whoever could edit and is taken off can no longer view what only its list may see, unless a group on it lets them; the line says only that they go off the list. Only a smart link's old lists have both rights apart.
- **Two people can share a name.** Whoever a call gives something to or takes something from stands in the line with the end of their account id: `"Ada Example" (id …7d4ef5)`. Whom a text mentions stands there by name. On a list (`names.loses`, `names.listed`) somebody has an id only where their name reads the same as that of another on it or in the call, capitals, spaces and invisible signs aside, or where it reads like something else: empty, like a group, like `ANYONE ON THE INTERNET`, like a name with an id, like an account id that is not theirs, or with Greek or Cyrillic letters among Latin ones. The call writes it whole, `Ada Example (id 712020:5b10) can edit`, the line shows its end, and after the approval the worker compares the whole id. With `principal-id` their own entry has the name alone. Whoever loses a right in a space (`names.right`) always has it: `Ada Example (id 712020:5b10): delete page`. An entry that does not say who is meant is refused, and nothing changes. Other letters that look alike, such as `ı` and `i`, are not told apart. An id on a list stands whole where another in the same line ends alike.
- **Whoever has no name** at Confluence, or is no longer there, is told by their account id, on a list and in `names.people`: `712020:5b10 can view`. So is a group on a list, `the group 5b10 can view`; a group the call itself names needs its name. That is for whoever is on a list, loses something or keeps what they have. **A call that gives them something is refused,** and nothing changes: seeing or editing, a right or a role in a space, a page to own, mails about it. Nobody can tell by an id whom that lets in; a person who knows them does it in Confluence. Whom a text mentions can be told so.
- **Where the names do not fit, the line counts,** and asks for the whole call: `12 on its list: 9 people, 3 groups. More: open the whole call`. On a smart link, where whoever may edit stands on the list for viewing too, it counts for each right: `5 people can view, 5 people can edit`. `ANYONE ON THE INTERNET` is never counted: it is told by its account, whatever name Confluence gives it. Since such a line can leave names out, every call of these functions runs only when the person was shown the whole call, one that fits too, on a page such as Inbox's [decision page](https://github.com/JustYannicc/iii-workers/tree/main/workers/inbox#deciding-a-held-call), and only with the gate's receipt key; without one they refuse every call with `not_shown_in_full`:

  | Needs the whole call | Why |
  | --- | --- |
  | `confluence::pages::create`, `confluence::pages::update`, `confluence::blogposts::create`, `confluence::blogposts::update`, `confluence::api::create-page`, `confluence::api::update-page`, `confluence::api::create-blog-post`, `confluence::api::update-blog-post` | A text can mention many people, and most are longer than the gate's card shows |
  | `confluence::api-v1::publish-legacy-draft`, `confluence::api-v1::publish-shared-draft` | The draft's text can mention many |
  | The six `confluence::api::set-…-restriction-state` | Everyone on the list is concerned, and a state cannot be changed in parts |
  | The six `confluence::api::set-…-permissions` | The new list replaces the whole old one; adding and taking off one at a time needs no whole call |
  | `confluence::api-v1::add-restrictions`, `confluence::api-v1::update-restrictions`, `confluence::api-v1::delete-restrictions` | They change whole lists of a smart link; the four for one person or group need no whole call |

  A new title alone needs none of that: `confluence::api::update-page-title` for a page, `confluence::blogposts::rename` for a post.

- **A mention** is found wherever it stands, inside a macro too, and said by the person's name. A text that mentions somebody without an account id, or a team, or that is not XML, is refused.
- **A draft and the trash.** A page or post is read the same way everywhere: what is published, else the draft, else what is archived or in the trash. `confluence::pages::update` and `confluence::blogposts::update` change what is published only, and refuse anything else, naming what changes it: `confluence::api::update-page` and `confluence::api::update-blog-post` publish a draft, change it or bring something back from the trash, with its whole text and title; an archived page a person restores. When a call publishes a draft without a text of its own, or brings something back from the trash (always with its old text), the person reads that text and everyone it mentions: the call carries it as `names.stored` (`storage` of `confluence::pages::get`). Everyone in it stands in `names.people`, as in any text a call sends; `names.mentioned` has them where the call does not send it, for a draft made from a blueprint. A call that gives a draft another text carries the one it replaces as `names.stored` too, since a draft has no versions. A draft written anew meanwhile stops either call. What is in the trash comes back with its old text and title: with another title, text, owner or parent, or as a draft, the call is refused. [By hand](https://support.atlassian.com/confluence-cloud/docs/delete-restore-or-purge-a-page/) Atlassian puts a page at the top of its space, without the restrictions it had from its old place; of its API it does not say, so the line says that more people may see it.
- **How a page looks** (title emoji, header image, width) is kept as properties. Those ask: `emoji-title-published`, `cover-picture-id-published`, `content-appearance-published`, and the same with `draft` for the open draft. Atlassian documents neither keys nor values; the worker takes what Confluence's editor writes. A header image is a file on the page or a picture from `images.unsplash.com`. Any other key is refused by its name.
- **Rows of a database** (`confluence::api::create-database-entries`, `confluence::api::update-database-entries`): the line says each field by name, what it was and what it gets; where more than three cells do not fit, how many there are and in which fields; where three or fewer do not fit, the call is refused. A field left out of a new row gets the default the database has for it, which Atlassian fills in and the line cannot name; write null to leave it empty. A new row can only be taken away by hand, since Atlassian has no function for it; what a cell held is in the database's [version history](https://support.atlassian.com/confluence-cloud/docs/database-version-history/) for 30 days, which gives it back as a new database. An update answers what the cells held as `before`; plain text written over a formatted one takes the formatting away, and `names.was` says so. Atlassian takes rows only on sites it enrolled and answers 403 on any other. A call whose answer got lost may have been saved: read the database before calling again, or rows stand there twice.
- **A slide deck** (`confluence::api::…-slide-…`) is named as the search finds it: Atlassian has no function that reads its title, and does not say that the search finds slides. Read both names with `confluence::content::search` and the cql `id = <its id>`; what it does not find is not changed.
- **Archiving** mails who made the pages, unless `suppressNotifications` is true; the line says which.
- **Blacking out** (`confluence::api::post-redact-page`, `confluence::api::post-redact-blog`; the site needs Atlassian Guard Premium) says how many passages and how long each is, never their words. With `cleanHistory` Confluence deletes every old version that holds them, for good, with who wrote it.
- The seven old functions for restrictions (`confluence::api-v1::…-restriction…`) are for smart links only, for which Atlassian made no newer ones; it marks the old ones as deprecated: `names.kind` says `smart link`, and Confluence has to agree. Atlassian's staff [wrote in October 2026](https://community.developer.atlassian.com/t/new-confluence-v2-content-permissions-rest-apis/103298) that smart links do not support content permissions, so they may do nothing. For everything else there are `confluence::api::add-page-permissions`, `confluence::api::set-page-permissions`, `confluence::api::delete-page-permissions` and `confluence::api::set-page-restriction-state`, and the same for blog posts, whiteboards, databases, folders and slide decks.
- A change that puts a new value in place of an old one answers `{ answer, before }`; `confluence::pages::update`, `confluence::blogposts::update` and `confluence::blogposts::rename` put `before` beside their usual answer. An old text is not in it: the history keeps that, and `confluence::api-v1::restore-content-version` brings it back. `before` is null where Confluence had nothing. `add-…-permissions` and `delete-…-permissions` answer it too: the old list, as Confluence lists it. There is none for anything else that is added, taken away or deleted (the call and its line name it), nor for blacking out, ticking a task, resolving a comment by `confluence::inline-comments::resolve`, a new version of a file or restoring a version. Of a space's roles it holds the first 250.
- **Copying and moving can mail.** A copy mails [whoever it mentions](https://jira.atlassian.com/browse/CONFCLOUD-59506); a copy or a move into another space can also mail [watchers and people with tasks](https://jira.atlassian.com/browse/CONFCLOUD-73099) again. The lines say so, whatever room there is: with two very long space names a copy is refused instead. Whether going back to an old version tells whoever that text mentions, Atlassian does not say: the line says that it may.
- **Who can see it changes with its place.** What is moved takes on the restrictions of its new place; what is archived, or stands under something deleted, loses those it had from above. The line says so, and how many things that concerns. The right to view reaches what is under a page, the right to edit does not.
- Purging, discarding a draft, deleting a comment, an old version or a template, and `confluence::api-v1::delete-space` have no way back; the line says FOR GOOD. A space deleted by hand in Confluence goes to the trash for 60 days instead.
- `allow-self-lockout` is not taken: the person cannot shut themselves out.

**What always refuses**, unsent, with `NotOffered` naming another way:

| Refuses | How many | Instead |
| --- | --- | --- |
| Data hidden on spaces, files, comments, users and the like (`…-property`): any app can change it, and apps decide by it what is shown | 27 | The app that keeps it |
| Space roles, permissions of many spaces, user groups, the audit log, the look of the whole site | 14 | A Confluence admin. No agent is ever offered these; agent-guard denies them |
| An app's own content and its rights | 4 | The app |
| `confluence::api-v1::update-look-and-feel` | 1 | A space admin, in the space's settings |

### Hand-written

A body is written as plain text (blank lines part paragraphs) or as Confluence's storage format (XHTML with `ac:` macros) for formatting, never both; a page or blog post reads back both ways, so an agent can change the storage and keep its formatting. An update with a new body needs the `version` it was made from, and one changed since is refused with 409; a new title alone does without. Plain text does not replace a body that has more than paragraphs. A space is named by its key (`ENG`) or id.

| Function | Does | Writes |
| --- | --- | --- |
| `confluence::sites::list` | The Confluence sites the account reaches |  |
| `confluence::content::search` | Pages, blog posts and more by CQL, with an excerpt |  |
| `confluence::spaces::list` | Spaces, or those with given keys or ids |  |
| `confluence::pages::list` | A space's current pages, or the one with a title |  |
| `confluence::pages::get` | One page, its body as text and in storage format; a draft, or one in the trash, by its `status` |  |
| `confluence::pages::create` | Create a page in a space, under a parent or at the top of its page tree | asks |
| `confluence::pages::update` | Replace the title or body of a published page, as its next version | asks |
| `confluence::pages::delete` | Move a page to the space's trash | asks |
| `confluence::blogposts::list` | A space's current blog posts, newest first |  |
| `confluence::blogposts::get` | One blog post, its body as text and in storage format; a draft, or one in the trash, by its `status` |  |
| `confluence::blogposts::create` | Publish a blog post in a space | asks |
| `confluence::blogposts::rename` | Give a published blog post another title, keeping its text; refuses the title it already has | asks |
| `confluence::blogposts::update` | Replace the title or body of a published blog post, as its next version | asks |
| `confluence::comments::list` | A page's footer comments, as text |  |
| `confluence::comments::create` | Add a footer comment | asks |
| `confluence::inline-comments::list` | A page's inline comments, with the passage each is on and whether it is resolved |  |
| `confluence::inline-comments::create` | Comment on a passage, named by its words and which occurrence, counted in the page's text as Confluence matches it: a no-break space is not a space, and code and placeholders are not text | asks |
| `confluence::inline-comments::resolve` | Resolve an inline comment, or reopen it | asks |
| `confluence::attachments::upload` | Attach a file to a page or blog post, or a new version of one of the same name; watchers are not told unless `minor_edit` is false | asks |
| `confluence::pages::watch`, `confluence::pages::unwatch` | The account itself watches a page, blog post or other item, or stops | runs |
| `confluence::spaces::watch`, `confluence::spaces::unwatch` | The same for a whole space | runs |
| `confluence::labels::watch`, `confluence::labels::unwatch` | The same for a label | runs |
| `confluence::drafts::create` | An unpublished draft of a page or blog post, which only the person can find; changing or publishing it asks | runs |
| `confluence::attachments::download` | A file attached to a page or blog post, at a version, as base64 with that version's name, type and size |  |

```sh
pnpm call confluence::content::search '{"cql":"text ~ \"release plan\" AND type = page ORDER BY lastmodified DESC"}'
pnpm call confluence::pages::get '{"id":"<id from the search>"}'
```

The answer of a function that downloads a file says `blanked: true` when something in the file was changed on the way, so it is not byte for byte what Confluence sent.

### Generated: every documented operation

`confluence::api::<operation>` for each of the 253 operations of the [Confluence REST API v2](https://developer.atlassian.com/cloud/confluence/rest/v2/) (150 reads), and `confluence::api-v1::<operation>` for each of the 125 of [v1](https://developer.atlassian.com/cloud/confluence/rest/v1/) (65 reads). `<operation>` is Atlassian's operationId in kebab case: `getPageById` is `confluence::api::get-page-by-id`, `movePage` is `confluence::api-v1::move-page`. The input of a read is the operation's documented path and query parameters by their documented names; a write takes those of them its contract lists, with `body` for a JSON body, `files: [{ base64, content_type, name }]` for an upload; the answer is Confluence's JSON as it comes. Reads, and the POSTs that only read, are `readOnly`. 15 v2 and 3 v1 operations are experimental at Atlassian and may change under the worker.

Another worker calls one with its contract from `confluence/contracts`, named for its id: `confluence::api::get-page-by-id` is `apiGetPageById`, `confluence::api-v1::move-page` is `apiV1MovePage`. Find one with `engine::functions::list` and filter by prefix, or read Atlassian's reference for the operation's name:

```sh
pnpm call engine::functions::list '{}' | grep 'confluence::api.*label'
pnpm call confluence::api::get-page-labels '{"id":<page id>}'
pnpm call confluence::api::get-page-by-id '{"id":<page id>,"version":3,"body-format":"storage"}'
```

309 can be sent. 69 always fail with `NotOffered` before sending: 19 of the writes that refuse [above](#what-asks-what-runs-what-refuses), and 50 that need a scope left out, which they name ([Scopes](#scopes)): custom content an app keeps (18), space roles and permission migrations (6), attachment properties (3) and v2's user lookup in v2; the audit log (6), user properties (5), changing groups (4), look and feel (4), and who watches a space, a permission check and a person's own page statuses (1 each) in v1. Uploads (`confluence::api-v1::create-attachment`, `confluence::api-v1::create-or-update-attachments`, `confluence::api-v1::update-attachment-data`) go as multipart bytes; an answer that is a file (`confluence::api-v1::download-attatchment`, Atlassian's spelling, `confluence::api::get-attachment-thumbnail-by-id`) comes back through connect's download as `{ base64, content_type }`.

### Not offered yet: their routes

What a person can do in Confluence and Atlassian's OAuth API cannot is a function all the same, under the name it keeps once a route is built. Today each fails with `NotOffered` (`capability`, `reason`, `route`) and sends nothing to Confluence.

| Function | Writes | Route |
| --- | --- | --- |
| `confluence::pages::export` |  | iii's browser worker on the page: ••• > Export > PDF or Word. The API's HTML export view works now: `confluence::api::get-page-by-id` with `body-format: export_view` |
| `confluence::spaces::export` |  | Browser worker: Space settings > Export space |
| `confluence::pages::unarchive` | yes | Browser worker: Space > Archived pages > Restore. Archiving works now: `confluence::api-v1::archive-pages` |
| `confluence::pages::share` | yes | Browser worker: the Share button. A mention tells a person now: a storage-format comment through `confluence::api::create-footer-comment` |
| `confluence::public-links::set` | yes | Browser worker: Share > Public link |
| `confluence::reactions::set` | yes | Browser worker: like or react. Who liked it reads now through the `…-like-users` functions |
| `confluence::notifications::list` |  | Browser worker: the bell. Atlassian's notification inbox has no public API |
| `confluence::content::recent` |  | Browser worker: Home > Recent. CQL `contributor = currentUser()` and `favourite = currentUser()` come close now |
| `confluence::whiteboards::edit` | yes | Browser worker: the whiteboard's canvas. The API makes, reads and deletes whiteboards, not what is on them |
| `confluence::database-entries::set` | yes | Browser worker: the database's table. Atlassian's API writes them only on sites it enrolled: there `confluence::api::create-database-entries` and `confluence::api::update-database-entries` do it |
| `confluence::folders::update` | yes | Browser worker: rename or move a folder in the page tree. The API makes, reads and deletes folders |
| `confluence::analytics::space` |  | Browser worker: Space > Analytics. One page's views and viewers read now: `confluence::api-v1::get-views`, `confluence::api-v1::get-viewers` |
| `confluence::settings::set` | yes | Browser worker: Profile > Settings |
| `confluence::users::emails` |  | An API token account: `GET /wiki/rest/api/user/email`, Atlassian's for basic authentication only |
| `confluence::admin-key::get`, `confluence::admin-key::set` | set | An API token account: `/wiki/api/v2/admin-key`, basic authentication only |

A browser route needs the account signed in to Atlassian in the browser worker's profile, once, by a person; nothing here signs in.

### Not possible: a function that says why

What no route can do for an agent still has its function, which fails with `NotPossible` (`capability`, `reason`), saying why and what to do instead, without sending anything.

| Function | Why, and what instead |
| --- | --- |
| `confluence::account-security::update` | A password, two-step verification or an API token: Atlassian asks for the person's own password or second factor at each change, which no worker holds and an agent should not; the person changes them on their Atlassian account's security page |

## Events

| Event | Reports |
| --- | --- |
| `confluence::on-page-changed` | A page or live doc the account can see that was published or got a new version, on any of its sites |
| `confluence::on-blogpost-changed` | The same of a blog post |

`kind` is `created` (published since the last look, also when it was changed again meanwhile) or `changed` (any other new version). Both carry `account`, `site` (the cloud id), `page_id` or `blogpost_id`, `space_id`, `version`, `at` (Confluence's time of that version, in UTC) and `event_id`. `by_account` says whether the account itself wrote that version, and is left out where Confluence does not say who did. No event carries a title, a text, an address, a space's name or a person: `confluence::pages::get` and `confluence::blogposts::get` take the id as their `id`, with `site` and `account`.

```ts
worker.registerFunction("handbook::on-page", async ({ input }) => {
  await reindex(input.account, input.site, input.page_id);
  return null;
});
worker.observe(
  {
    function_id: "confluence::on-page-changed",
    filters: {
      "input.space_id": { $eq: "65538" },
      "input.by_account": { $eq: false },
    },
    capture: ["input"],
  },
  "handbook::on-page"
);
```

Confluence tells changes to apps installed on a site, not to a person's sign-in, so the worker asks every `poll_seconds`, for each event only while something observes it. `confluence::on-page-changed::poll` and `confluence::on-blogpost-changed::poll` are those looks; call one to look now, and again while it answers `more`: a look asks Confluence and keeps what it found, and the next, a second later, sends it. A look reads the site's list of [pages](https://developer.atlassian.com/cloud/confluence/rest/v2/api-group-page/#api-pages-get) or [blog posts](https://developer.atlassian.com/cloud/confluence/rest/v2/api-group-blog-post/#api-blogposts-get), newest version first, down to where the last one began. CQL's `lastmodified` is not used: it takes a time [to the minute, in a time zone set in Confluence](https://developer.atlassian.com/cloud/confluence/cql-fields/), and searches an index.

| One site, for one event, at 60 seconds | Requests a minute | [Points](https://developer.atlassian.com/cloud/confluence/rate-limiting/) an hour |
| --- | --- | --- |
| Quiet: up to about seven new versions in five minutes | 1, for the ten newest | 660 |
| 8 new versions a minute | 2, for fifty each | 6,120 |
| 20 a minute | 3 | 9,180 |
| 60 a minute | 8 | 24,480 |

A request costs a point, and each page it lists another. Every look reads the last five minutes again, so a new version is read about five times: a site where people never stop writing takes a good part of the 65,000 points an hour Atlassian gives an app for all its accounts and sites together. A longer `poll_seconds` lowers all of it. Beside that, the list of the account's sites is asked for about once a minute. After an absence the looks follow each other a second apart, one that asks and one that sends in turn, so about 30 requests a minute for each event and account, until everything is read (up to 60 for a short while when what is left is looked for from the top of the list again, which finds nothing to send on its way down): about a point for each page that changed, so an absence with some 60,000 of them takes the hour's points.

What a subscriber may rely on:

- **At least once.** What a look found is kept in `state` until it was sent, and nothing more is asked of any of the account's sites before: act once per `event_id`. It is the account, the site, the page or blog post and Confluence's own time of the version, the same in every copy of the worker. It is not the version's number, since Confluence [numbers the others anew](https://support.atlassian.com/confluence-cloud/docs/create-edit-and-publish-a-page/) when somebody deletes a version, and gives a number a second time.
- **One event for what happened between two looks.** Several versions within the minute come once, with the newest one's time, number and `by_account`: `by_account` true does not say that nobody else changed it too. `confluence::api::get-page-versions` lists them all. A page published and changed again before the look is `created`; a draft begun earlier, published and changed again within the minute can come as `changed`, and so can one published during an absence and changed while that is read.
- **The newest first after an absence.** The changes of one look come oldest first, but an absence is read from its end to its beginning. What changes meanwhile is told once that is done: about eight minutes later where 10,000 pages changed.
- **A live doc has fewer versions than edits.** Confluence stores one [when editing begins and finalizes it 10 to 15 minutes after the last edit](https://support.atlassian.com/confluence-cloud/docs/create-and-collaborate-in-real-time-with-live-docs/). The event says that a round of editing began; whether finalizing moves the version's time, and so is another event, is not documented.
- **What is not reported.** Only a new version is. Comments never are: Confluence lists them apart, footer and inline, which would double what a look costs; `confluence::comments::list` and `confluence::inline-comments::list` read a page's. Labels, restrictions, likes, a move, archiving and restoring are reported only where Confluence makes a new version of them, which Atlassian does not document. What was trashed, deleted or taken out of the account's sight leaves the list without a word; drafts are never in it. Pages that arrive with old times, as an imported space can, are not seen as new.
- **It can be late.** Every look reads the last five minutes again, by Confluence's clock, for a version that shows late. One that takes longer to show is missed until the next version.
- **While nothing observes, nothing is lost:** the first subscriber back gets each page's newest version since. While others observe, one that is away misses what they got. A first look starts from now, and so does a site the account comes to reach.
- **One site holds up no other.** One that fails is asked again at the next look and goes on from where it stood (`site_failed` on the look's wide event). One that answers 429 is left alone for as long as its `Retry-After` asks, a minute at least and an hour at most (`site_limited`); after two such answers a look asks no other site. When the account's only site, or its list of sites, answers 429, the account waits as long as that asks, an hour at most; it waits longer after each refusal in a row too, up to 30 minutes. While one site is read on after an absence, the others are asked every `poll_seconds` as always.
- **An absence that cannot be read to its end holds up nothing newer.** An answer of it that fails is asked for again at the next look (`rest_failed`). When that fails too, the newest changes are asked for at every `poll_seconds` all the same, and the rest is tried once beside them, now and then from the top of the list with another cursor (`rest_begun_again`). Nothing told is told twice by that. The rest is given up when nothing more of it could be read in about an hour of failures at 60 seconds, six refused cursors, or ten answers in a row that show nothing readable: **its changes are not reported.** The look says so with `rest_given_up`, and names the site and the times under `unreadable`.
- **One such rest a site.** While one cannot be read, a look takes up to 250 of the newest versions without a cursor. Should more than that come between two looks, about 40 a minute, there is a second rest: the older one is given up then, and named the same way.
- **A site that goes and comes back** goes on from where it stood within a day; after that it starts from now.
- **An account is a person at Atlassian.** When its name is given to another, the events start from now there (`account_changed`). Renamed, they start from now under its new name. One that needs a person to sign in is left out until they did, then goes on from where it stood. An API token account is looked at on the `default_site` alone.
- **Gone with the account.** The places and what is due behind them are deleted from `state` when the person removes the account on Connections, through [`removed-accounts`](https://github.com/JustYannicc/iii-workers/tree/main/packages/removed-accounts). They hold ids, times, version numbers and whether the account made the change.
- **Bounded.** A change the engine refused stays due until it goes out; one that may have been sent is tried `event_attempts` times, then passed over with `gave_up`. While `due_limit` changes wait, the look is held and says `due_full`; a look sends 50 at most and the others wait with the place, so only a `due_limit` below that holds one. A record that cannot be read is named under `unreadable` and passed over. Where the 50 newest are all like that, nothing below them is looked for until one can be read. An answer that does not say when it was given (its `Date` header) fails the look, since what is new is decided by Confluence's clock alone. One dated ahead costs that look's five minutes of reading again, and no change. An account on so many sites, or with so much changed on them, that one look does not do for all has the rest looked at next time (`sites_left`).

`live/events.ts` proves it on a scratch engine against Confluence sites in memory: changes in two accounts and at three sites, and around a restart of the worker, each once, with no word of theirs in an event, the engine's logs or what is kept. How Confluence behaves is from Atlassian's documentation; no connected account was used. Not documented, and so to be seen there first: that the lists are ordered by the very time their versions carry, and how soon a new version shows in them.

## Confluence Cloud, measured

What a person does in Confluence Cloud's web app, feature by feature, and how this worker does it: **through the API** (the functions named), **through another route** (the route named, with a function where a person would ask for it), or **not possible** (why). 92 features: 74 through the API, 17 through another route, 1 not possible.

### Spaces

| Feature | Through the API | Another route | Not possible |
| --- | --- | --- | --- |
| Find spaces, see one | `confluence::spaces::list`, `confluence::api::get-spaces`, `confluence::api::get-space-by-id` |  |  |
| Create a space, a personal space | `confluence::api::create-space`, `confluence::api-v1::create-space`, `confluence::api-v1::create-private-space` |  |  |
| Space details: name, description, homepage | `confluence::api-v1::update-space` |  |  |
| Space logo |  | Browser worker: Space settings > Space details > Change logo. The API takes no image |  |
| Space look: theme, colours | `confluence::api-v1::get-space-theme`, `confluence::api-v1::set-space-theme`, `confluence::api-v1::reset-space-theme`, `confluence::api-v1::update-space-settings` |  |  |
| Space permissions: see, grant, revoke | `confluence::api::get-space-permissions-assignments`, `confluence::api::get-space-role-assignments`, `confluence::api::set-space-role-assignments`, `confluence::api-v1::add-permission-to-space`, `confluence::api-v1::remove-permission` |  |  |
| Space labels and categories | `confluence::api::get-space-labels`, `confluence::api-v1::add-labels-to-space`, `confluence::api-v1::delete-label-from-space` |  |  |
| Default classification of a space | `confluence::api::put-space-default-classification-level`, `confluence::api::delete-space-default-classification-level` |  |  |
| Page statuses a space offers | `confluence::api-v1::get-space-content-states`, `confluence::api-v1::get-content-state-settings` |  |  |
| Archive a space, bring it back | `confluence::api-v1::update-space` (`status: archived` or `current`) |  |  |
| Delete a space | `confluence::api-v1::delete-space`, `confluence::api-v1::get-task` |  |  |
| Watch a space, or have somebody watch it | `confluence::spaces::watch`, `confluence::spaces::unwatch`, `confluence::api-v1::add-space-watcher`, `confluence::api-v1::remove-space-watch`, `confluence::api-v1::is-watching-space` |  |  |
| Export a space |  | `confluence::spaces::export`, browser worker |  |
| Space analytics |  | `confluence::analytics::space`, browser worker |  |

### The page tree

| Feature | Through the API | Another route | Not possible |
| --- | --- | --- | --- |
| Create a page, under a parent or at the top | `confluence::pages::create`, `confluence::api::create-page` |  |  |
| Create a live doc | `confluence::api::create-page` (`subtype: live`) |  |  |
| Create from a template | `confluence::api-v1::get-content-templates`, `confluence::api-v1::get-blueprint-templates`, `confluence::api-v1::get-content-template`, then `confluence::pages::create` with its storage |  |  |
| View a page: as text, as storage, as rendered HTML | `confluence::pages::get`, `confluence::api::get-page-by-id` (`body-format: view`, `export_view` or `atlas_doc_format`) |  |  |
| Edit a page: title, body, formatting, tables, macros, mentions | `confluence::pages::update` (`storage`), `confluence::api::update-page`, `confluence::api::update-page-title` |  |  |
| Drafts: save one, see mine, publish | `confluence::drafts::create`, `confluence::api::update-page` publishes it (`status: current`) or changes it as a draft (`status: draft`, version 1), `confluence::api::get-pages` (`status: draft`), `confluence::api-v1::publish-shared-draft` for one made from a blueprint |  |  |
| Browse the tree: children, ancestors, descendants | `confluence::api::get-page-direct-children`, `confluence::api::get-page-ancestors`, `confluence::api::get-page-descendants` |  |  |
| Move a page, to another parent or space, or reorder | `confluence::api-v1::move-page` (`append`, `before`, `after`), `confluence::api::update-page` (`parentId`) |  |  |
| Copy a page, with its children | `confluence::api-v1::copy-page`, `confluence::api-v1::copy-page-hierarchy`, `confluence::api-v1::get-task` |  |  |
| Archive pages | `confluence::api-v1::archive-pages` |  |  |
| Restore an archived page |  | `confluence::pages::unarchive`, browser worker |  |
| Delete a page, or a page and its children | `confluence::pages::delete`, `confluence::api::delete-page`, `confluence::api-v1::delete-page-tree` |  |  |
| Restore from the trash | `confluence::api::get-pages` (`status: trashed`), `confluence::api::update-page` (`status: current`) |  |  |
| Purge from the trash | `confluence::api::delete-page` (`purge: true`) |  |  |
| Page status: rough draft, in progress, ready for review | `confluence::api-v1::set-content-state`, `confluence::api-v1::get-content-state`, `confluence::api-v1::remove-content-state`, `confluence::api-v1::get-available-content-states` |  |  |
| Give a page another owner | `confluence::api::update-page` (`ownerId`) |  |  |
| Width, title emoji, header image | `confluence::api::create-page-property`, `confluence::api::update-page-property-by-id`, `confluence::api::delete-page-property-by-id` (`content-appearance-published`, `emoji-title-published`, `cover-picture-id-published`) |  |  |
| Classification | `confluence::api::get-classification-levels`, `confluence::api::put-page-classification-level`, `confluence::api::post-page-classification-level` |  |  |
| Redact a passage (Atlassian Guard Premium) | `confluence::api::post-redact-page` |  |  |
| Macros: read a macro's body, convert a body between formats | `confluence::api-v1::get-macro-body-by-macro-id`, `confluence::api-v1::async-convert-content-body-request`, `confluence::api-v1::async-convert-content-body-response` |  |  |
| Folders: create, see, delete | `confluence::api::create-folder`, `confluence::api::get-folder-by-id`, `confluence::api::get-folder-direct-children`, `confluence::api::delete-folder` |  |  |
| Rename or move a folder |  | `confluence::folders::update`, browser worker |  |
| Smart links in the tree: add, see, delete | `confluence::api::create-smart-link`, `confluence::api::get-smart-link-by-id`, `confluence::api::delete-smart-link` |  |  |
| Smart links in a page | `confluence::pages::update` with an `<a data-card-appearance="inline">` in storage |  |  |
| Whiteboards: create, see, delete, place in the tree | `confluence::api::create-whiteboard`, `confluence::api::get-whiteboard-by-id`, `confluence::api::delete-whiteboard`, `confluence::api::get-whiteboard-ancestors` |  |  |
| Draw on a whiteboard |  | `confluence::whiteboards::edit`, browser worker |  |
| Databases: create, see fields, views and entries, delete | `confluence::api::create-database`, `confluence::api::get-database-fields`, `confluence::api::get-database-views`, `confluence::api::get-database-entries`, `confluence::api::delete-database` |  |  |
| Add or change a database's entries | On sites Atlassian enrolled: `confluence::api::create-database-entries`, `confluence::api::update-database-entries` | Elsewhere `confluence::database-entries::set`, browser worker |  |
| Tasks: my tasks, complete one | `confluence::api::get-tasks`, `confluence::api::update-task` |  |  |

### Blog posts

| Feature | Through the API | Another route | Not possible |
| --- | --- | --- | --- |
| Write and publish a blog post | `confluence::blogposts::create`, `confluence::api::create-blog-post` |  |  |
| Read a space's blog | `confluence::blogposts::list`, `confluence::blogposts::get`, `confluence::api::get-blog-posts-in-space` |  |  |
| Edit, rename, delete a blog post | `confluence::blogposts::update`, `confluence::blogposts::rename`, `confluence::api::update-blog-post`, `confluence::api::delete-blog-post` |  |  |
| Draft, or date it back | `confluence::drafts::create` (`kind: blogpost`), `confluence::api::create-blog-post` (`createdAt`) |  |  |

### Comments

| Feature | Through the API | Another route | Not possible |
| --- | --- | --- | --- |
| Footer comments: read, add | `confluence::comments::list`, `confluence::comments::create`, `confluence::api::get-page-footer-comments`, `confluence::api::create-footer-comment` |  |  |
| Reply, edit, delete a comment | `confluence::api::create-footer-comment` (`parentCommentId`), `confluence::api::update-footer-comment`, `confluence::api::delete-footer-comment`, `confluence::api::get-footer-comment-children` |  |  |
| Inline comments: on a passage, read | `confluence::inline-comments::create`, `confluence::inline-comments::list`, `confluence::api::create-inline-comment` |  |  |
| Reply to, edit, delete an inline comment | `confluence::api::create-inline-comment` (`parentCommentId`), `confluence::api::update-inline-comment`, `confluence::api::delete-inline-comment` |  |  |
| Resolve, reopen | `confluence::inline-comments::resolve`, `confluence::api::update-inline-comment` (`resolved`) |  |  |
| Comments on blog posts and attachments | `confluence::api::get-blog-post-footer-comments`, `confluence::api::get-blog-post-inline-comments`, `confluence::api::get-attachment-comments` |  |  |
| Mention someone | An `<ac:link><ri:user ri:account-id="…"/></ac:link>` in a storage body: `confluence::pages::create` or `confluence::pages::update` (`storage`), `confluence::api::create-footer-comment`, `confluence::api::create-inline-comment`. The hand-written comment functions take plain text, so they cannot mention |  |  |
| Who liked it | `confluence::api::get-page-like-users`, `confluence::api::get-footer-like-users`, `confluence::api::get-inline-like-users` |  |  |
| Like, react with an emoji |  | `confluence::reactions::set`, browser worker |  |

### Attachments and labels

| Feature | Through the API | Another route | Not possible |
| --- | --- | --- | --- |
| See a page's files, their details and versions | `confluence::api::get-page-attachments`, `confluence::api::get-attachment-by-id`, `confluence::api::get-attachment-versions` |  |  |
| Upload a file, or a new version of one | `confluence::attachments::upload`, `confluence::api-v1::create-attachment`, `confluence::api-v1::create-or-update-attachments`, `confluence::api-v1::update-attachment-data` |  |  |
| Download or preview a file | `confluence::attachments::download`, `confluence::api-v1::download-attatchment`, `confluence::api::get-attachment-thumbnail-by-id` |  |  |
| Rename a file, change its comment | `confluence::api-v1::update-attachment-properties` |  |  |
| Delete a file | `confluence::api::delete-attachment` |  |  |
| Add, remove a label | `confluence::api-v1::add-labels-to-content`, `confluence::api-v1::remove-label-from-content` |  |  |
| Browse by label, popular labels | `confluence::api::get-labels`, `confluence::api::get-label-pages`, `confluence::api-v1::get-all-label-content`, CQL `label = release` |  |  |
| Watch a label, or have somebody watch it | `confluence::labels::watch`, `confluence::labels::unwatch`, `confluence::api-v1::add-label-watcher`, `confluence::api-v1::remove-label-watcher` |  |  |

### History and versions

| Feature | Through the API | Another route | Not possible |
| --- | --- | --- | --- |
| Page history | `confluence::api::get-page-versions`, `confluence::api::get-page-version-details` |  |  |
| View an earlier version | `confluence::api::get-page-by-id` (`version`) |  |  |
| Compare two versions | `confluence::api::get-page-by-id` at each version; the caller compares the two bodies, as the history page's highlighting does |  |  |
| Restore a version | `confluence::api-v1::restore-content-version` |  |  |
| Delete a version | `confluence::api-v1::delete-content-version` |  |  |
| Blog post and comment history | `confluence::api::get-blog-post-versions`, `confluence::api::get-footer-comment-versions` |  |  |

### Watching, sharing and restrictions

| Feature | Through the API | Another route | Not possible |
| --- | --- | --- | --- |
| Watch a page, or have somebody watch it | `confluence::pages::watch`, `confluence::pages::unwatch`, `confluence::api-v1::add-content-watcher`, `confluence::api-v1::remove-content-watcher`, `confluence::api-v1::get-content-watch-status` |  |  |
| Who watches a page | `confluence::api-v1::get-watches-for-page` |  |  |
| The notification inbox |  | `confluence::notifications::list`, browser worker |  |
| Star a page or space, see starred | `confluence::api-v1::create-relationship` (`favourite`, from `user` `current`), `confluence::api-v1::delete-relationship`, CQL `favourite = currentUser()` |  |  |
| Share with people, with a note |  | `confluence::pages::share`, browser worker |  |
| Copy a page's link | The `url` the page, blog post, space, search and upload functions answer |  |  |
| Public link |  | `confluence::public-links::set`, browser worker |  |
| Invite someone to the site by email | `confluence::api::check-access-by-email`, `confluence::api::invite-by-email` |  |  |
| Slide decks: who may view or edit | `confluence::api::get-slide-permissions`, `confluence::api::get-slide-restriction-state`, `confluence::api::set-slide-restriction-state`, `confluence::api::add-slide-permissions`, `confluence::api::set-slide-permissions`, `confluence::api::delete-slide-permissions`, with the [later rights](#later-rights) |  |  |
| Restrictions: who may view or edit | `confluence::api::get-page-permissions`, `confluence::api::get-page-restriction-state`, `confluence::api::set-page-restriction-state`, `confluence::api::add-page-permissions`, `confluence::api::set-page-permissions`, `confluence::api::delete-page-permissions` |  |  |
| Find people and groups | `confluence::api-v1::search-user`, `confluence::api-v1::search-groups`, `confluence::api-v1::get-bulk-user-lookup` |  |  |

### Templates, search, export and analytics

| Feature | Through the API | Another route | Not possible |
| --- | --- | --- | --- |
| Space templates: create, edit, delete | `confluence::api-v1::create-content-template`, `confluence::api-v1::update-content-template`, `confluence::api-v1::remove-template` |  |  |
| Search: quick, filters by space, type, contributor, date, label | `confluence::content::search`, `confluence::api-v1::search-by-cql`, `confluence::api-v1::search-content-by-cql` |  |  |
| Recently viewed, worked on |  | `confluence::content::recent`, browser worker |  |
| Export a page as PDF or Word, print |  | `confluence::pages::export`, browser worker |  |
| A page's views and viewers | `confluence::api-v1::get-views`, `confluence::api-v1::get-viewers` |  |  |
| Atlassian Intelligence: summarize, ask |  | Browser worker on the page, on a site with it on. An agent summarizes from `confluence::pages::get` itself |  |

### You

| Feature | Through the API | Another route | Not possible |
| --- | --- | --- | --- |
| Who am I, my groups | `confluence::api-v1::get-current-user`, `confluence::api-v1::get-group-memberships-for-user` |  |  |
| Personal settings: email notifications, language, time zone, editor |  | `confluence::settings::set`, browser worker |  |
| Email addresses of colleagues |  | `confluence::users::emails`, an API token account |  |
| The admin key (site admins) |  | `confluence::admin-key::get`, `confluence::admin-key::set`, an API token account |  |
| Password, two-step verification, API tokens |  |  | `confluence::account-security::update` fails with `NotPossible`: Atlassian asks for the person's own second factor at each change, which no worker holds, and an agent should not hold |

### The operations left out of the generated functions

Atlassian's Confluence documents have 12 more operations that `openapi/sources.json` leaves out: 7 in v2, 5 in v1.

**7 are what a Connect or Forge app does for itself**, with its own credential, not what a person does: Forge app properties (`getForgeAppProperties`, `getForgeAppProperty`, `putForgeAppProperty`, `deleteForgeAppProperty`, an app's own storage) and Connect's dynamic modules (`getModules`, `registerModules`, `removeModules`, an app registering its own pieces). A person has no use for them. Where an operator does, the route is an app credential through connect (client credentials, or a Forge app of their own) in a suite that takes it beside the sign-in; none is offered here.

**5 Atlassian offers to basic authentication only.** The route is an API token account of the Atlassian suite, once connect lets a suite take one beside the sign-in ([Needs from Connect](#needs-from-connect)):

| Operation | Route |
| --- | --- |
| `getAdminKey`, `enableAdminKey`, `disableAdminKey` | `confluence::admin-key::get`, `confluence::admin-key::set`, which name the route |
| `getPrivacyUnsafeUserEmail`, `getPrivacyUnsafeUserEmailBulk` | `confluence::users::emails`, which names the route |

## Failures

| Failure | Means | What helps |
| --- | --- | --- |
| `AccountNotFound` | No Atlassian account is connected, or none has that name | A person opens its `sign_in_url` |
| `SignInRequired` | The sign-in was revoked, Confluence is not turned on for the account, or the account was signed in before a [later right](#later-rights) was asked for | A person opens its `sign_in_url` |
| `ServiceUnavailable` | Atlassian or connect could not be reached; the sign-in is kept | Try again later |
| `ServiceRefused` | Confluence answered with an error: 404 for an unknown page, 409 for an update against an old version, 400 for a title already used in the space, 403 for a permission the person lacks | Its `status`; its `reason` says "no reason given" until connect reads Confluence's `errors` |
| `UnexpectedAnswer` | Confluence answered with something this worker cannot read | For a change, look before sending it again: it may have happened |
| `SiteNotFound` | The site named is not one the account reaches, or it reaches several and none was named | Pass `site`, or set `default_site` |
| `SpaceNotFound` | No space with that key is visible to the account | `confluence::spaces::list` |
| `InputRefused` | An inline comment's words are not on the page, a draft of a blog post names a parent, or what an update changes is not published; nothing was changed | Its `reason`: copy the words from the page's `text`, leave `parent_id` out, or use the function it names |
| `WouldLoseFormatting` | Plain text would drop what came to the body since it was read, and `lost` says how many of each kind; nothing was changed. What was there when it was read refuses the call as `invalid_input` | Read the `storage`, change that and send it as `storage` |
| `NeedsPersonApproval` | The person has not approved exactly this call, or said no | Its `reason`; ask the person |
| `NotWhatWasApproved` | Something the call names is called otherwise by now (`reads_otherwise`), or Confluence did not say (`unreadable`); nothing was changed | Read what `what` names again, and ask with that |
| `MadeNotDraft` | Confluence made the draft and did not say that it is one; `id` names it | Look at it; `confluence::pages::delete` puts it in the trash |
| `AnswerTooLarge` | A file is larger than connect hands on (its `most_answer_megabytes` setting, 10 by default) | Raise the setting, or open the file in Confluence |
| `NotOffered` | Not offered yet: it names why and the route, a scope, the browser worker or an API token; nothing was sent | Tell the person; see [Not offered yet](#not-offered-yet-their-routes) |
| `NotPossible` | No route can do it for an agent; it says why and what to do instead; nothing was sent | Tell the person its `reason` |

An input is checked before anything is sent: against Atlassian's documented parameters, for a field the function does not take, a name that is missing, a text no line can show, two bodies at once, or an update that changes nothing. Such a call fails as `invalid_input`, saying which. The gate can still ask about it, since it holds a call before the worker sees it; the line then says that the call will be refused and why, and a yes changes nothing.

## Permissions

`iii-permissions.yaml` denies the worker's own `on-config-change` hook to agents first, then the 16 functions no agent is ever offered (marked `administers`), which agent-guard's default list denies too. After them come the two events' polls, and `confluence::on-account-removed`, which deletes what is kept about a removed account. Then it lists what runs: the 9 functions that touch only the person's own, and every read, 213 of them generated. Everything else asks the person or always refuses. `scripts/permissions.ts` writes the file and `scripts/deny.ts` this worker's part of agent-guard's list (`pnpm --filter confluence permissions`, `pnpm --filter confluence deny`); a test fails when either disagrees with the code.

## Needs from Connect

Connect's pull request 20 is in: uploads (`bytes` in `service.send`), downloads (`service.download`), Atlassian API tokens (`auth.type: "api_key"`, `in: "basic"`) and client credentials. Uploading and downloading files work through it now. What is still missing:

- **More than one sign-in kind in a suite.** Connect requires every service of a suite to sign in the same way (`auth` alike but for scopes) and an account to be of its service's one kind. The Atlassian suite signs in with OAuth, so an Atlassian API token cannot be an account of it. What would close it: a service (or suite) that accepts several `auth` kinds, such as `oauth2` and `api_key` with `in: "basic"`, the kind kept on each account and used by `connect::request` for it, and `connect::accounts::list` saying which kind an account is (the atlassian package already reads a token account by its `secret`). That unblocks `confluence::users::emails`, `confluence::admin-key::get` and `confluence::admin-key::set`.
- A second registration of Confluence as a token-only service in a suite of its own would work today, but it would split one person's Atlassian accounts in two and their sites with them; this worker does not do it.

## Prove it without an Atlassian account

`tests/stand-in.ts` is Atlassian on this machine with the fake Confluence behind it; the steps are [Jira's](https://github.com/JustYannicc/iii-workers/blob/main/workers/jira/README.md#prove-it-without-an-atlassian-account) with `service` `confluence`. Run every product of the suite against one stand-in address: connect refuses a product whose sign-in differs from the suite's.

## Files

| File | For |
| --- | --- |
| `src/service.ts` | Confluence in the Atlassian suite: its scopes, the upload header and the field withheld, through `atlassian` |
| `src/contracts.ts`, `src/contracts/` | The contracts, as `confluence/contracts`: what they share, pages, blog posts, comments, the routes not offered yet, and every generated one by name (`apiGetPageById`, `apiV1MovePage`) |
| `src/site.ts`, `src/settings.ts` | Which site a call goes to; the settings |
| `src/storage.ts` | Storage format to and from plain text |
| `src/content.ts` | What pages and blog posts share: v2's answers, space keys to ids, bodies, updates at the next version |
| `src/pages.ts`, `src/blogposts.ts`, `src/comments.ts` | The hand-written handlers |
| `src/api.ts`, `src/generated-handlers.ts` | The generated functions of both documents, on the site lookup, and the handler of each that asks or refuses |
| `src/marks.ts`, `src/marks/` | What each write does in the person's name, and the line of each that asks |
| `src/names/`, `src/before.ts` | What the things a call names are called now, and what a change replaces |
| `src/lacks.ts`, `src/shows.ts` | Why a call is refused, and nothing changes; how files, labels, permissions and roles read in a line |
| `src/lists.ts`, `src/apart.ts` | How everyone on a list reads in a line; how two people of one name are told apart |
| `src/texts.ts`, `src/storage-*.ts`, `src/document-says.ts`, `src/holds-said.ts` | What a text says to the person asked, whom it mentions, and how the line names what it cannot show |
| `src/by-hand.ts`, `src/contracts/asked.ts` | The hand-written functions that ask |
| `src/own.ts`, `src/contracts/own.ts` | What runs because it is the person's own |
| `src/attachments.ts` | An attachment's file, through connect's download |
| `src/events.ts`, `src/event-contracts.ts` | The events: whose a place is, which sites are asked, and what they say |
| `src/changed-content.ts`, `src/content-list.ts`, `src/confluence-time.ts` | What got a new version since the last look: the lists, their paging, Confluence's clock |
| `src/routes.ts` | The handlers that refuse with `NotOffered`, and the routes they name |
| `src/impossible.ts`, `src/contracts/impossible.ts` | What no route can do: the functions that fail with `NotPossible`, and why |
| `src/functions.ts`, `src/index.ts` | Everything served, and the worker |
| `scripts/` | Write `iii-permissions.yaml`, `src/contracts/generated.ts`, `src/generated-handlers.ts` and this worker's part of agent-guard's deny list |
| `tests/fake-confluence.ts`, `tests/fake-v1.ts`, `tests/fake-answers.ts` | A stand-in for Confluence's REST APIs, from Atlassian's published shapes |
| `tests/fake-content.ts`, `tests/events-world.ts`, `live/` | Confluence sites in memory for the events, their test worker, and their proof on an engine |
| `tests/harness.ts`, `tests/confluence-answers.ts` | The functions on a test worker with connect and approval-gate standing in |
| `tests/examples.ts` | A full call of every function that asks, which the tests change field by field and name by name |
| `tests/*.test.ts` | The handlers, the generated functions, uploads and downloads, the routes, the skill's catalog and the permissions file |
| `tests/stand-in.ts` | The fake Confluence and an OAuth server over HTTP, for a proof on an engine |
