# podcasts

Follows podcast feeds, public and private, and keeps their episodes in the engine. It reads each feed again on a schedule, reports every new episode as an event, and sits behind [`watching`](https://github.com/JustYannicc/iii-workers/tree/main/workers/watching) as one of its services, so shows and videos are asked for in one place. It plays nothing itself, though it can put an episode into iii's storage for one: it is what a player, an automation or an agent builds on.

iii ships no feed reader, so this worker reads the feeds itself: RSS, Atom and JSON Feed, with the Podcasting 2.0 and Apple tags for chapters, transcripts, video editions, seasons and moves, through [feedsmith](https://github.com/macieklamberski/feedsmith).

## Install

After `pnpm install` at the repository root, pack this worker and start the bundle on the scratch engine.

```sh
bundle="$(pnpm pack-worker podcasts)"
dir="$(mktemp -d)"
mkdir "$dir/podcasts"
tar -xzf "$bundle" -C "$dir/podcasts"
pnpm engine --with cron --with database --with secrets --with web --with "$dir/podcasts"
```

It needs iii's `cron`, `database` with a SQLite connection (the one named `primary` when there are several), `state`, `secrets` for private feeds, `web` for the search, and `storage` with a bucket for copies of episodes.

## Quickstart

```sh
iii call podcasts::search query="night trains"
# { "left_out": 0, "more": false, "podcasts": [ { "title": "…", "author": "…", "address": "https://example.com/feed.xml" } ] }

iii call podcasts::feeds::follow address=https://example.com/feed.xml public=true
# { "id": "…", "title": "…", "episodes": 212, "latest_at": "…", … }

iii call podcasts::episodes::list since=2026-12-01T00:00:00Z limit=10
```

A paid show's address is added on the Podcasts page in iii's console, not in a chat or on a command line: see [Private feeds](#private-feeds).

## Configuration

Entry `default-podcasts` in the default Compose namespace (`podcasts` when started directly), changed in iii's settings or with `configuration::set` while it runs.

| Setting | Default | What it does |
| --- | --- | --- |
| `refresh_minutes` | `60` | How often each followed feed is read again |
| `timeout_seconds` | `20` | How long a host may take to send its feed, or stop for while it sends a recording |
| `largest_feed_megabytes` | `30` | A larger feed is not read; of any feed, the newest 10,000 episodes are kept beside those begun or heard |
| `bucket`, `prefix` | `media`, `podcasts/` | Where copies of episodes go, each under a name of its own; the bucket must exist |
| `largest_recording_megabytes` | `1000` | A larger episode is not copied |
| `keep_copies_days` | `14` | How long a copy stays after it was last asked for |
| `new_within_days` | `14` | An episode that appears now but came out longer ago is kept, not reported |
| `poll_seconds` | `30` | How soon a new episode is reported once its feed was read |
| `event_attempts` | `5` | Tries at reporting an episode before it is passed over |
| `due_limit` | `1000` | New episodes that may wait to be reported before no more are looked for |

`PODCASTS_ALLOW_PRIVATE_ADDRESSES=1` in the worker's environment lets it read feeds on this machine or a private network, for a stand-in in a proof. It belongs to the host, so it is no setting.

## Functions

A write refuses a call with a field it does not take, names the field (`it takes no field …`) and does nothing. What the functions behind the watching layer take is that layer's to say.

| Function | Does | Fails with |
| --- | --- | --- |
| `podcasts::search` | Finds shows by name in Apple's public directory. The words go to Apple, so anything resembling an address stays here. `more` means Apple filled the limit and may have more matches. `left_out` counts matches without a feed address or title. | `DirectoryUnavailable` |
| `podcasts::feeds::follow` | Follows an address with `public: true`, or a private one by the name of the secret holding it; with `once` it is only read now, see [One episode](#one-episode) | `FeedRefused`, `AlreadyFollowed`, `PrivateAddress`, `StoreUnavailable` |
| `podcasts::feeds::list`, `podcasts::feeds::get` | The feeds, and why one could not be read lately | `NoSuchFeed`, `StoreUnavailable` |
| `podcasts::feeds::refresh` | Reads one feed now | `FeedRefused`, `NoSuchFeed`, `StoreUnavailable` |
| `podcasts::feeds::unfollow`, `podcasts::feeds::resume` | Stops reading a feed, and takes it up again | `NoSuchFeed`, `StoreUnavailable` |
| `podcasts::episodes::list`, `podcasts::episodes::get` | Episodes newest first, by feed, time or words; one with its recording, chapters and transcripts | `NoSuchEpisode`, `StoreUnavailable` |
| `podcasts::episodes::item` | One episode as the item `watching::later::save` and `watching::history::record` take | `NoSuchEpisode`, `StoreUnavailable` |
| `podcasts::episodes::copy` | Puts an episode's recording into iii's storage, a private one's too, see [Playing an episode](#playing-an-episode); takes the title, the show and whether it is private too, so whoever is asked reads what comes | `CopyFailed`, `FeedRefused`, `NoSuchEpisode`, `NotThatEpisode`, `StoreUnavailable` |
| `podcasts::episodes::copied` | How far a copy is, its file once it is there, or why the last one failed; starts nothing and asks nobody | `CopyFailed`, `NoSuchEpisode`, `StoreUnavailable` |
| `podcasts::feeds::add`, `podcasts::feeds::move`, `podcasts::feeds::open`, `podcasts::feeds::import` | The console page's own: a typed address, a feed's new address, a private feed that is free after all, another app's exported list (OPML) | `FeedRefused`, `AlreadyFollowed`, `NoSuchFeed`, `PrivateAddress`, `StoreUnavailable` |
| `podcasts::feeds::delete` | Deletes a feed for good on the person's approval of exactly that call, which names it (`title_now`) and says whether it is private (`private_now`): its episodes and positions, the address kept for it, and within minutes its episodes' copies | `FeedRefused`, `FeedsAlike`, `NeedsPersonApproval`, `NoSuchFeed`, `NotThatFeed`, `StoreUnavailable` |
| `podcasts::feeds::remove` | The console page's own button for the same, which asks the person itself | `FeedRefused`, `NoSuchFeed`, `NotThatFeed`, `StoreUnavailable` |

`FeedRefused` and `CopyFailed` carry a `reason` and the host, never an address.

### One episode

For one episode of a show nobody wants to follow, `podcasts::feeds::follow` takes `once: true`: the feed is read now and kept as an unfollowed one is, with its episodes. It is not read again by itself, reports nothing and is no subscription. `podcasts::episodes::item` then gives the episode as an item, and `watching::later::save` keeps it for later. Asked again, the feed is read again; without `once` it is followed from then on, and what came out before is not reported as new.

### Playing an episode

`podcasts::episodes::get` has a public episode's address. A private one's is the listener's key, so it is played from a copy:

```sh
iii call podcasts::episodes::copy --json '{"id":"<episode id>","title_now":"The Night Train","show_now":"Members Only","private_now":true}'
# { "status": "working", "bytes": 31457280 }
iii call podcasts::episodes::copied id=<episode id>
# { "status": "done", "file": { "bucket": "media", "key": "podcasts/<episode id>/<copy>.mp3" }, "content_type": "audio/mpeg", "bytes": …, "sha256": "…", "expires_at": "…" }
iii call storage::presignUrl bucket=media key=<file.key> method=GET expires_in_seconds=3600
```

The link plays in any player, answers `Range`, so one can seek, and ends by itself. The copy goes too, `keep_copies_days` after `copy` was last asked for it; looking with `copied` keeps it no longer. When the feed puts another recording in the episode's place, the next call copies that one. Its `sha256` names these very bytes: a host may put other adverts into the next download, so a position or a clip is right for this copy.

For a private episode the feed is read again, since its rows hold no address, and the episode found in it; one the feed no longer lists cannot be copied (`not_listed`). The host counts a copy as a download by that listener, so ask for what is about to be played, not for a whole archive. The recording passes through a file on the worker's host that only its user may read, two at a time. A copy under way runs on when the call that began it has answered, and `podcasts::episodes::copied` follows it without asking for it again: it waits a while, then says `working`, `done`, `failed` with why (for ten minutes, or until the next try) or `none`. A restart cuts a copy off (`none`); `copy` starts it again.

### Behind the watching layer

The service is `podcasts`: `watching::subscriptions::list` has the shows, `watching::releases::list` what came out, `watching::lists::list` the episodes begun, and `watching::progress::get`, `watching::progress::set` and `watching::watched::set` read and set where the person is, which is kept here since a feed knows nothing of its listeners. An episode is heard from 95% of its length. A feed has no lists to change and no history of plays: those refuse with `NotPossible`.

## What stays the same thing

- **A feed** keeps its id when it moves. It moves when its host redirects there for good (every hop a 301 or 308), or when the feed names a new address and the feed there has an episode of this one; until that is so, it is asked again at every read. A feed's word alone moves nothing, and a private feed's is not acted on at all, since a paid edition often repeats the public one's: when its old host goes, the feed says so and the person gives the new address. Nothing moves from HTTPS to HTTP, a feed with a sign-in never to another host, and a public feed never to an address that holds a key.
- **One address is followed once.** The same address in another spelling, or one its host sends to for good, is `AlreadyFollowed`; when two feeds come to one address later, the one that came is no longer followed and says so (`problem.reason: "same_address"`). An unfollowed feed followed again at its own address is the same feed.
- **A feed that looks like a followed show** has its Podcasting 2.0 id or names its address, and shares an episode with it. All of that is public and can be copied, so nothing is ever taken over on it. Following it is refused with `same_address: false`, and `anyway: true` follows it beside the other; an imported one stops as `same_show` until the person follows it again. A private feed and a public one are never taken for one show; the paid and the free edition of a show are when both are kept as private, as from an imported list.
- **An episode** keeps its id when its title, notes or file change. When a host gives every episode a new id, as after a move, an episode is known by the time it came out, with its title or its recording. An id a feed gives to several recordings counts as none, and one whose title, date and file are all others is another episode.
- **A feed that replaces everything it lists** reports only what is dated after all that is known, so its archive is not news. An undated episode among them is not reported either, nor is one whose id an earlier episode had. One new episode alone is always news: some feeds list only their latest.
- **What a feed no longer lists** is kept, with `listed: false`. An empty or broken answer changes nothing: the feed says why under `problem` and is tried again later each time, up to a day apart, or as long as the host asks.

**A position belongs to one copy of a recording.** Many hosts put adverts into a file as it is downloaded, so the same address can give another length tomorrow. This worker says what the feed says and opens no recording. A clip that must stay in place is bound to the bytes it was cut from, as the [`media`](https://github.com/JustYannicc/iii-workers/tree/main/workers/media) worker's clips are.

## Private feeds

A paid show gives each listener an address of their own, and whoever has it hears the show as them. So:

- A feed is private until somebody says it is not: a key can look like a word, so no address is judged by its looks. The Podcasts page has a box for it when a feed is added or a list is imported, and "It is free, not private" for one already followed; `podcasts::feeds::follow` has `public: true`. A private address is kept in iii's `secrets`, readable by this worker alone. One with a sign-in, or that plainly holds a key (`auth=`, `/private/`, a paid-podcast service), never becomes public, nor does one whose host sends the worker on to such an address when it is added, moved, called free or first read from an imported list. A link signed to expire is no key there: a host makes one for whoever asks. For the same reason a feed that is public stays so when its host starts to redirect later.
- No address of a private feed is ever answered, logged, reported or written to the database: not its own, nor those of its recordings, pictures, chapters or pages. Addresses in its show notes become the name of the site (one with Chinese, Japanese or Korean characters written as they are only up to the first of them, since those scripts go on right after an address), and out of every text goes what could be the key in the feed's address and sign-in, in those it redirects to and in its last five, and whatever looks like a key by itself: ten digits in a row, or letters and digits that take turns. A feed read from a secret of the person's own has no former addresses. Failures name the host only.
- A key that reads like words has a limit there. A part of an address is taken for words when it is up to 11 letters or 6 digits, or several words and numbers (up to 15 letters and 6 digits each) joined by `-`, `_`, `+`, a dot or a space, unless the address calls it a key (`auth=`). A feed that prints such a key bare, outside an address, keeps it in its notes. Longer words are taken out when they stand whole and in the address's own case, unless the address has a plainer key beside them.
- `podcasts::feeds::follow` refuses an address that plainly holds a key (`PrivateAddress`), since it was then already in a chat or a trace, and one given without `public: true` (`reason: "not_said_public"`): kept as private, each would be another secret in the person's vault. The person types it on the Podcasts page, whose functions refuse every other caller and every observer, or keeps it as a secret with `podcasts` among its consumers and gives the secret's name.
- Ids say nothing: a feed's and an episode's are random. What a private feed's are found again by (its address, the show's id, the feed's guids) is kept as an HMAC whose key is in `secrets`, `podcasts.marks-key`. Without that key its episodes are known by title and time alone.
- A feed's user name and password go to the feed's own host, never to one it redirects to.
- A private feed's `ETag` is not kept, since it could hold the key; such a feed is asked for with `Last-Modified` alone.

What this does not cover: any worker on the engine can add itself to a secret's consumers ([the secrets adapter](https://github.com/JustYannicc/iii-workers/blob/main/packages/iii-effect-adapters/README.md#secrets) says more), and whoever may read the bucket hears the copies in it. A recording can hold the listener's name or number inside the file, which this worker does not look for.

## Reaching the hosts

The worker asks podcast hosts itself, not through `web::fetch`: a call's payload is copied into the traces of the worker that serves it, and a private address would be in it. Each address is checked before it is asked, each redirect too, and once more as the connection is made, so a feed leads to nothing on this machine or its private network. An address of more than 4,096 characters is not asked. No span is made for these requests. A feed that has not changed is not sent again (`ETag`, `Last-Modified`).

## Events

`podcasts::on-episode` is raised for each new episode of a followed feed, at least once while observed; dedupe on `event_id`, `podcasts/<episode id>`. It carries `episode_id`, `feed_id` and `published_at`, and for a public feed the `show` and `title`. A private feed's carries no words. Read the episode with `podcasts::episodes::get`.

- Following a feed reports none of the episodes it has, nor does taking it up again.
- At most 500 episodes of one feed are reported at one read.
- What appears late but came out more than `new_within_days` ago is kept and not reported.
- The first look ever starts from now: what came before anything observed is not raised. After that, what comes while nothing observes waits for the first observer back.
- The look behind it reads this worker's table and asks no podcast host. It follows the nine rules of [`changes()`](https://github.com/JustYannicc/iii-workers/blob/main/packages/iii-effect-adapters/README.md#changes), with `event_attempts` tries and `due_limit` waiting.

`podcasts::on-feeds-change` says that feeds were `added`, `moved` or `imported` on the console page, or `deleted` by `podcasts::feeds::delete`, and no more: it is how the page knows to read again. It is a signal of the moment, raised at most once and without an `event_id`; a raise that fails is logged and dropped.

## Permissions

Agents may search, follow, read and unfollow. A copy of an episode (`podcasts::episodes::copy`) costs nothing and reaches no person, so the worker itself asks nobody and a player calls it directly. A private show's host counts it as a download of the listener's, though: a deployment that wants the person asked puts it in the gate's `always_ask`, where they read which episode of which show comes. Every call of `copy` asks then, also one that only keeps a copy longer; `podcasts::episodes::copied` never does, so whoever looks with it first asks once per copy. Deleting is for good, so `podcasts::feeds::delete` runs only once the person approved exactly that call in approval-gate ([`person-approval`](https://github.com/JustYannicc/iii-workers/tree/main/packages/person-approval)): put it in the gate's `always_ask`. A feed whose title reads like that of another one kept, both private or both public, is refused (`FeedsAlike`), since the line the person reads would fit both; they delete it on the page. `podcasts::feeds::remove` is the page's button alone. The page's five functions and the events' poll are denied. The events are private: only the worker raises them, and a chat may observe them.

## Observability

Each invocation is one wide event with the feed's or episode's id and counts: new, changed, gone, skipped, moved. The job that reads the feeds whose turn it is, once a minute, names each that failed and why; the one that deletes copies says how many it could not. A copy has an event of its own (`podcasts::episodes::copy#copy`), with why it failed. Payloads stay out of the engine's traces.
