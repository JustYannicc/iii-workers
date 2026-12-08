# google-sheets

A person's Google Sheets as functions on the engine: what a spreadsheet holds, the values of its ranges, writing, appending and clearing cells, making spreadsheets, changing their tabs, formatting and structure, and developer metadata, for any Google account connected through [`signalbox-connect`](../connect).

iii's stock `document` worker turns Office files into Markdown, and nothing in iii edits a spreadsheet, so Sheets is not a backend of a stock layer: everything that reads or edits cells of a Google Sheet is here. A Sheet as one CSV is Drive's export (`google-drive::files::read`); an `.xlsx` file kept in Drive goes to `document` once connect can carry bytes.

Sheets is a service of the Google suite. One Google sign-in serves [Gmail](../gmail), [Google Drive](../drive), Sheets and any other Google service a person turns on; turning one on later asks Google only for what it adds. The worker holds no token.

## Connect an account

Google lets no app register itself, so whoever runs the engine sets up one Google OAuth app once (connect's README, "Setting up a suite that needs an OAuth app"), with the **Google Sheets API** enabled in its Google Cloud project. After that, a person opens `<public_url>/connect`, ticks Sheets under **Google**, presses **Connect Google** and agrees at Google.

```sh
pnpm call connect::accounts::sign-in '{"service":"google-sheets","account":"work"}'   # the link to open
```

Sheets asks Google for one scope, `https://www.googleapis.com/auth/spreadsheets`: see, edit, create and delete every spreadsheet of the account. Google classes it as sensitive, not restricted. It covers every function here, including creating spreadsheets, `spreadsheets.batchUpdate`, copying tabs and developer metadata (each method's reference lists it). `spreadsheets.readonly` would not cover the writes, and a scope added later makes every account sign in again.

## Functions

Every function takes `account`, the name of a connected Google account, and uses the default account without it. `google-sheets::spreadsheets::read` is the exception: without `account` it asks every connected account with Sheets turned on whether it can open the spreadsheet, reads it once as the first that can, names them all in `accounts`, and lists the others in `missed`. A spreadsheet's id is the same in every account, so its values are read only once.

| Function | Does |
| --- | --- |
| `google-sheets::spreadsheets::read` | A spreadsheet's tabs (title, sheet id, size) and, given a range, its values, found in whichever account can open it |
| `google-sheets::spreadsheets::get` | Title, locale, time zone, tabs and named ranges; no cells |
| `google-sheets::spreadsheets::get-by-data-filter` | The same, and the cells data filters select, as shown, tab by tab |
| `google-sheets::spreadsheets::create` | Makes a spreadsheet, with the tabs named (writes) |
| `google-sheets::spreadsheets::batch-update` | Google's batchUpdate requests as they are: formatting, borders, merges, rows and columns, rules, protection, charts, named ranges, developer metadata; all or none (writes) |
| `google-sheets::tabs::add` | Adds a tab (writes) |
| `google-sheets::tabs::rename` | Renames a tab (writes) |
| `google-sheets::tabs::delete` | Deletes a tab and its cells (writes) |
| `google-sheets::tabs::copy` | Copies a tab into another spreadsheet, or the same one (writes) |
| `google-sheets::values::get` | The values of one range, with Google's render options |
| `google-sheets::values::batch-get` | The values of several ranges at once |
| `google-sheets::values::batch-get-by-data-filter` | The values data filters select |
| `google-sheets::values::update` | Overwrites a range with rows of values (writes) |
| `google-sheets::values::batch-update` | Overwrites several ranges in one request (writes) |
| `google-sheets::values::batch-update-by-data-filter` | Overwrites what data filters select (writes) |
| `google-sheets::values::append` | Adds rows after the last row of a table (writes) |
| `google-sheets::values::clear` | Empties a range, keeping its formatting (writes) |
| `google-sheets::values::batch-clear` | Empties several ranges (writes) |
| `google-sheets::values::batch-clear-by-data-filter` | Empties what data filters select (writes) |
| `google-sheets::developer-metadata::get` | One developer metadata entry by id |
| `google-sheets::developer-metadata::search` | The developer metadata data filters match |

Ranges are A1 notation (`Sheet1!A1:D20`, `'My tab'!B:B`), a tab's name for all of it, or a named range. Quote a tab name with spaces, or one that reads as a cell (`'Q1'!A1:B2`): bare, `Q1` is cell Q1 of the first tab. Writes store values as given (`RAW`) unless `value_input_option` is `USER_ENTERED`, so text an agent copies from elsewhere never runs as a formula by accident. In rows to write, `null` leaves a cell as it is and `""` empties it.

A tab is named by its sheet id (from `google-sheets::spreadsheets::get`), not its title. A data filter is one of `a1_range`, `grid_range` (a tab's rows and columns by number, from 0, the end left out) or `developer_metadata_lookup` (the rows, columns or tabs that matching developer metadata is attached to); the filter functions take a list, and an item matching any of them counts. `google-sheets::spreadsheets::batch-update` takes Google's own [Request](https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets/request) objects in Google's camelCase, each with a single key naming its kind; the worker checks that shape and Google checks the rest. Developer metadata is made, changed and deleted through it (`createDeveloperMetadata`, `updateDeveloperMetadata`, `deleteDeveloperMetadata`).

```sh
pnpm --filter signalbox-connect dev
pnpm --filter google-sheets dev
pnpm call google-sheets::spreadsheets::read '{"spreadsheet_id":"<id>","range":"Sheet1!A1:D20"}'
pnpm call google-sheets::values::append '{"account":"work","spreadsheet_id":"<id>","range":"Sheet1","rows":[["2026-12-08","Coffee",3.5]]}'
```

### How much a read returns

A read returns at most `maxCells` cells (10,000 unless set) over all its ranges (the values functions and `google-sheets::spreadsheets::get-by-data-filter`). Whole rows are kept up to it (whole columns, when read with `major_dimension` `COLUMNS`), and the first row of the answer always, however wide. A range cut short says `truncated: true`, and `rest_range` names what was left out, such as `Sheet1!A101:D1000`, to read next.

The cap trims what the worker answers, not what Google sends it: a whole tab of a million cells still travels from Google through connect, and may run into connect's 30-second limit. Ask for a bounded range (`Sheet1!A1:F500`) when a tab is big; `google-sheets::spreadsheets::get` gives each tab's size.

```sh
pnpm call configuration::set '{"id":"google-sheets","value":{"maxCells":2000}}'
```

`google-sheets::values::batch-get` sends its ranges in a JSON body to `values:batchGetByDataFilter`, not to `values:batchGet`, which takes each range as a repeated `ranges` query key that `connect::request` cannot send. Google promises no order for that answer, so the worker puts the ranges back in the order asked, by the filter each answer names. `google-sheets::values::batch-get-by-data-filter` answers in Google's order, one range per match.

## Failures

| Failure | Means | What helps |
| --- | --- | --- |
| `AccountNotFound` | No Google account is connected, or none has that name | A person opens its `sign_in_url` |
| `SignInRequired` | The sign-in was revoked, or Sheets is not turned on for the account | A person opens its `sign_in_url` |
| `ServiceUnavailable` | Google or connect could not be reached; the sign-in is kept | Try again later |
| `ServiceRefused` | Google answered with an error: 404 for a spreadsheet the account cannot open, 400 for a range it cannot parse | Read its `reason` |
| `UnexpectedAnswer` | Google answered with something this worker cannot read | For a write, look before sending it again: it may have happened |

## Permissions

The reads change nothing, but they read a person's spreadsheets, so none is open to agents without approval until a rule decides what an agent may read unattended. The writes change the spreadsheet in the person's name and always need approval: `google-sheets::tabs::delete` and a `deleteSheet` request in `google-sheets::spreadsheets::batch-update` take a tab and its cells away, and only Google Sheets' version history brings them back. The worker's own `on-config-change` function re-reads the settings; agents may not call it.

## Not here

Every Sheets API method has a function. What the worker leaves to others: finding a spreadsheet by name is Drive's search (`google-drive::files::list`); comments and sharing are Drive's; a Sheet as one CSV file is Drive's export (`google-drive::files::read`). The cell formats and notes in `spreadsheets.get`'s grid data are not read back: `google-sheets::spreadsheets::get-by-data-filter` gives the values as shown, and formats are set through `google-sheets::spreadsheets::batch-update`.

## Files

| File | For |
| --- | --- |
| `src/service.ts` | Sheets in the Google suite: its address and scope |
| `src/settings.ts` | `maxCells` |
| `src/contracts.ts`, `src/contracts/` | The functions' contracts, one module per resource, and what they share |
| `src/google.ts`, `src/google-spreadsheet.ts`, `src/google-filters.ts` | Google's answers the worker reads, and data filters and developer metadata in Google's shape |
| `src/cells.ts`, `src/answers.ts` | The cell cap and the range of what it left out; answers about values, shaped |
| `src/spreadsheets.ts`, `src/structure.ts`, `src/values.ts`, `src/filters.ts`, `src/metadata.ts` | The handlers, by resource; `src/served.ts` serves them all |
| `tests/` | The handlers against a stand-in for connect |
| `live/` | Google Sheets in memory, for the local proof with google-suite's stand-in |
