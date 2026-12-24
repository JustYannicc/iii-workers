# Words for settings

A setting's `title` and `description` are the only thing a person sees beside its control in iii's console. They read the same in every worker. `pnpm check:worker` holds that both are there and that the help is one sentence; the rest is this page.

## Shape

- **Title:** what the setting is, as a short noun phrase in sentence case, with the unit in brackets at the end: `Check interval (minutes)`, `Largest download (MB)`. At most about 45 characters, no full stop, never the field's name with spaces in it. Two settings of one worker never share a title at the same level.
- **Help:** one sentence that says what is different for the person when they change it. Under about 180 characters, ending with a full stop. No second sentence, and no semicolon that hides one.
- Write no abbreviation with a full stop in it (`e.g.`, `a.m.`): say `such as`, or `9:00`. The check takes the stop for the end of a sentence.
- Start a quantity with `How many`, `How long`, `How often` or `The largest`. Start a switch or a choice with a verb: `Keep`, `Check`, `Choose`.
- Talk to the person as `you`. They have not read the code: no function id, error code, event name or name of another field, unless the value they type is one. Say what the function does instead.
- The form already shows the current value and the allowed range, so leave out the default and the limits. Say what an empty value or `0` does whenever it means something special.
- The form shows a choice's raw values, so the help names each one and what it does: `list allows …, while default_deny also …`.
- Keep a consequence that costs money, loses data, sends private text somewhere or lets something run unasked, even when that takes a longer sentence. Everything else that matters goes to the README's Configuration section.
- The text is true: read what the code does with the value before describing it.

## One word per thing

| Say | For | Not |
| --- | --- | --- |
| check | asking a service what changed | look, poll, tick, sweep, pull |
| change | something new the worker reports | event, record, delta |
| account | a sign-in on the Connections page | connection, login, profile, connect name |
| default account | the account used when none is named | first account, main account |
| call | one use of a function | invocation, request |
| request | what the worker sends to the service | call, query, hit |
| when a call does not say | a default a call can override | unless asked, when the caller gives none |
| result | one item a search or list returns | hit, row, record (unless the service says so) |
| cut off | text past a limit is left out | truncated, trimmed |
| refuse | the worker does not do it and says so | reject, fail, error |
| stop | it no longer happens | disable, turn off the schedule |
| storage bucket | a bucket of iii's storage worker | bucket in the hub |
| agent | an AI agent | model, caller, assistant |

## The same setting in many workers

Use these as they stand, changing only the words in angle brackets.

| Setting | Title | Help |
| --- | --- | --- |
| How often a service is checked | `Check interval (<unit>)` | How often to check <service> for <what>, with 0 stopping the checks. (the last part only where 0 does that) |
| Changes waiting to go out | `Waiting changes` | Hold back new changes while this many are waiting for delivery. |
| Tries at one change | `Delivery attempts` | Stop retrying a change after this many attempts with an uncertain result. |
| Changes sent per check | `Changes sent per check` | How many waiting changes one check sends, leaving the rest for the next one. |
| Account that is watched | `Account to watch` | The account whose <what> are checked for changes, or empty for the default account. |
| Several of them | `Accounts to watch` | The accounts whose <what> are checked for changes, or empty for the default account. |
| Site when several are reachable | `Default site` | The site to use when a call does not name one, or empty to refuse such calls when the account reaches several or uses an API token. |
| Length of a list | `Results per page` | How many <things> a list returns when a call does not say. |
| Length of a search | `Search results` | How many <things> a search returns when a call does not say. |
| Text in one answer | `Text per answer (characters)` | How much text of <what> one answer holds before the rest is cut off. |
| Waiting for slow work | `Longest wait for a result (seconds)` | How long a call waits for <what> before answering that it is still being worked on. |
| Time a service may take | `<Service> timeout (seconds)` | How long to wait for <service> before giving up on a request. |
| Size limit | `Largest <thing> (MB)` | Refuse <things> larger than this. |
| Parallel work | `<Things> at once` | How many <things> are <verb> at the same time. |
| Pace | `Minimum gap between requests (milliseconds)` | How long to wait between two requests to <service> for one account. |
| How long something is kept | `<Thing> kept for (<unit>)` | How long <thing> is kept before it is <deleted, read again>. |
| How long a price holds | `Quote valid for (minutes)` | How long a quote can be used before you need a new one. |
| Storage bucket | `Storage bucket` | The storage bucket <what> goes into, which must already exist. |
| Folder in a bucket | `Folder in the bucket` | Where in the storage bucket <what> goes. |
| Time zone | `Time zone` | The time zone used for <what>, such as Europe/Berlin. |
| Language | `Language` | The language of <what>, as a code such as en. |
| First day of history | `History start date` | The earliest day to read, as YYYY-MM-DD, or empty for the whole history. |

`MB` or `MiB` is whichever the code multiplies by: 1,000,000 or 1,048,576.
