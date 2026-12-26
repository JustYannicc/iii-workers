# An upgrade can always go back

An operator who upgrades a pool and finds a fault goes back to the release before. The database stays as the newer release left it: a rollback changes programs, never data. So the previous release has to read everything this one stores, and has to understand it the same way.

`workers/pools/tests/previous-release.test.ts` holds that. It fails when a change on main stores something the previous release cannot read.

## The rule

1. **The previous release is a commit in [`workers/pools/previous-release.json`](../workers/pools/previous-release.json).** It is the release operators have installed. Until the first one is installed it is the candidate for it, as a starting point.
2. **A stored format it cannot read ships its reader one release before its writer.** First a release that reads the new format and still writes the old one, then a release that writes it.
3. **One unknown record costs one account, not the pool.** A reader that meets a record it does not know takes that account out of service and goes on with the others. It never guesses.
4. **Refusing is better than misreading.** The worst fault is a signed-out or held account that the previous release serves again, because nothing fails. A new way of holding an account must also hold it for the previous release.

## What the test does

It unpacks the previous release's source beside this one and lets both work on one in-memory PostgreSQL, set up by the previous release with the real logins. One release writes, the other takes over, and the first takes over again. Both directions run, except for the ways to stop a renewal that only a release waiting for its secret store has. Whenever this release takes over it first starts every part on the data that is there, as an upgrade does.

| Stored by | Checked after the takeover |
| --- | --- |
| Gateway: credential journal, route state, grants | Held, limited and signed-out accounts stay out, the others serve and renew, a paid key keeps its bill |
| Gateway: what finished answers still take from a limit | Never less than the answers no reading covers yet, and nothing once a newer reading covers them all |
| Gateway: a renewal cut off between its two writes | The account serves if the new sign-in was stored and nobody signed it out, and otherwise stays out until it is signed out and in again |
| Gateway outbox and Ledger | Every request is counted once, and a sealed quarter gives the same figures and prices |
| Tool counts | A closed week is delivered once |
| Access | Withdrawn keys stay withdrawn, enrollment history stays verified |
| Watch | Holds and open warnings stay, no notice is sent twice, the forecast keeps its weeks |
| Vault | The empty record of a signed-out account is known |

Where a figure is compared, such as a forecast or a price, a release is held against what it makes of its own data. A better rule changes both sides and fails nothing.

Three checks are there for what nobody thought of:

- **The database schema.** Any table, column, constraint, index, view or right this release changes fails the test, in an upgraded pool and in one it installs itself.
- **Stored documents and account declarations.** They are generated from this release's schemas with every optional field, and both releases must read the same from them. A field the previous release drops fails too.
- **Columns.** A column in which the previous release never saw a value fails the test.

The previous release's own check before a restore runs on the database after most scenarios. If the previous release's commit cannot be fetched, the test fails and says so. It is never skipped.

## When it fails

Ask first whether the change is needed now. If it is, split it by rule 2. While the reader is out and the writer is not, tell the test in `previous-release.json`:

| Entry | For | It takes |
| --- | --- | --- |
| `readNotWritten` | A field this release reads and never writes, or with `value` one new value of it | `document` and `path` as in `tests/previous-release/documents.ts`, `value`, `why` |
| `schemaChanges` | A change of the database the previous release copes with | The `line` the failure printed, `why` |
| `columnsNotCovered` | A column no scenario can fill | `columns`, `why` |

`why` says how the previous release copes, not why the change is useful. An entry in `schemaChanges` also stops the previous release's restore check, which knows every column by name, so say what an operator does instead. A new table, column or kind of record gets a scenario in `tests/previous-release/` that writes it through this release's own code.

The test checks that no row a scenario stored holds what `readNotWritten` says is never written. It cannot check that for an account declaration, which is the operator's file.

Never move the commit to make a failure go away.

### When the previous release does not load

Nothing stored may have changed at all. The test calls both releases by the same file names and in the same way:

- **A module moved.** Name its old path in `moved` in `tests/previous-release/release.ts`.
- **A function takes other arguments.** Give the previous release its own call where the scenario uses it, with a comment to drop it when the commit is raised.
- **A package of this checkout is too new for it,** such as after an Effect upgrade. Ship the upgrade in a release of its own, or let `unpack.ts` link the older package.

## Raising the previous release

**Who:** whoever names the release commit. **When:** once that release is installed on the first pool that people use, and before the next change to stored data lands. **How:** a pull request of its own that

1. sets `commit` to the installed release,
2. empties `readNotWritten` and `schemaChanges`, which the new previous release knows all of, and `moved` in `release.ts`. Once that release waits for its secret store too, `waitsForStore` and the stop with `waits: false` in `renewals.ts` go as well,
3. removes readers of formats only older releases wrote. This is the one moment to drop them, because nobody can go back that far any more.

From then on the writers that waited for their readers may land.

## What it cannot show

- The previous release runs on this checkout's third-party packages, not on those it shipped with.
- One session at a time: no lock waits between two connections, and PGlite instead of the PostgreSQL an operator runs.
- No images, no installer, no engine. The release rehearsal covers those.
- The sealed credential itself, which the proxy writes, the secrets worker's own storage, and Ledger's signed captures.
- A new value in a text column without a constraint, unless a scenario writes it.
- A change of meaning in a value no scenario looks at. When you change what a stored value means, add the scenario that would notice.
