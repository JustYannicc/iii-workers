---
name: google-sheets
description: >-
  Reads and writes a person's Google Sheets as they see them: values, formulas, notes, links, formats and how each tab is built; overwriting, appending and clearing cells; making spreadsheets; adding, renaming, copying and deleting tabs; formatting through Google's batchUpdate requests; developer metadata. Use it when a person asks what a spreadsheet says or how it is set up, wants rows added to a log or tracker, wants a sheet made or reshaped, or an automation keeps a sheet up to date.
---

# google-sheets

This worker reads and writes Google Sheets. Each function acts in one Google account that a person connected by signing in through `connect`; the worker itself holds no token. A person can connect several Google accounts and give each a name, such as `personal` and `work`. Every function takes that name as `account` and uses the default account without it, except `google-sheets::spreadsheets::read`, which then finds which accounts can open the spreadsheet and reads it as the first of them.

A spreadsheet is named by its id, the part after `/d/` in its address. Ranges are A1 notation such as `Sheet1!A1:D20` or `'My tab'!B:B`, a tab's name for the whole tab, or a named range. Quote a tab name with spaces or one that reads as a cell, such as `'Q1'`. It needs `connect` running on the same engine and a Google account with Sheets turned on; creating, export and import also need the `google-drive` worker and Google Drive turned on for the account. To find a spreadsheet by its name, search Drive first.

## When to Use

- A person shares a spreadsheet link and asks what is in it: `google-sheets::spreadsheets::read` with a range, or without one to see the tabs first.
- A person wants a row added to a log, a budget or a tracker: `google-sheets::values::append` with the tab's name.
- A person wants cells changed: `google-sheets::values::update` for one range, `google-sheets::values::batch-update` for several at once.
- A person wants numbers as numbers, or the formulas themselves: `google-sheets::values::get` with `value_render_option`.
- A person wants a new spreadsheet for something: `google-sheets::spreadsheets::create`, then write its first rows.
- A person wants a tab added, renamed, copied or removed: `google-sheets::tabs::*`, naming the tab by its sheet id from `google-sheets::spreadsheets::get`; into another spreadsheet `google-sheets::tabs::copy-any`, which asks the person.
- A person wants a header bold, columns resized, cells merged, a dropdown or a chart: `google-sheets::spreadsheets::batch-update` with Google's Request objects. Who may edit some cells: `google-sheets::protected-ranges::change`, which asks the person.
- An automation tags rows it wrote so it can find them again after people sort or insert rows: `createDeveloperMetadata` through batch-update, then the `*-by-data-filter` functions and `google-sheets::developer-metadata::search` with a `developer_metadata_lookup`.
- A person asks what a cell's formula, note or link is, how it is formatted, or which dropdown it has: `google-sheets::cells::get`. What is frozen, protected, merged, filtered or charted: `google-sheets::spreadsheets::structure`.
- A function fails with `NotOffered`: the worker cannot do it yet; tell the person, with the route the failure names, and offer what works now (an image in a cell with `=IMAGE(...)` through `google-sheets::values::update-any-formula`, a download as xlsx, pdf or csv with `google-sheets::spreadsheets::export`).
- A function fails with `AccountNotFound` or `SignInRequired`: give the person the `sign_in_url` it carries. If the reason says Sheets is not turned on, the link turns it on.

## Boundaries

- A read returns at most the worker's `maxCells` cells. A cut range says `truncated` and names the rest in `rest_range`: read that next, or a narrower range. On a big tab, ask for a bounded range rather than the whole tab: the cap trims the answer, not what Google sends.
- Writes store values as given unless `value_input_option` is `USER_ENTERED`; only use that when the person wants formulas to run or text read as dates and numbers. A formula with `IMAGE`, an `IMPORT` function, `AI`, a script's function or a name that is not English is refused there; `google-sheets::values::update-any-formula` types it once the person approved the call. Write the address out in the formula: of one that comes from a cell the person reads that nobody can judge where it goes.
- In rows to write, `null` leaves a cell as it is and `""` empties it. `google-sheets::values::clear` empties values and keeps formatting.
- `google-sheets::spreadsheets::batch-update` takes Google's requests in Google's camelCase, all or none. It refuses by name what is more than an edit inside the spreadsheet: protected ranges, comments, chips, connected databases, pasted or filled data, and a formula that may reach outside. It also refuses a field in `fields` without a value, and what a chart or a tab's filter would lose, unless `resets` names it: name in `fields` only what changes, and the deepest ones, since a field given in part may lose the rest, read a chart or a tab's filter with `google-sheets::spreadsheets::structure` and give all of it, or name what it loses in `resets`. Prefer the named tab functions for tab changes. It answers in `before` the named ranges, filter views and developer metadata it changed or deleted, those that went with a deleted tab or changed or moved where rows, columns or cells were deleted too, and the old title, since Google does not say that the version history keeps them (`missing` says what could not be told, and when a batch is done though its answer was too large: never send that one again; what `deleteDeveloperMetadata` deleted is in the replies). Keep that answer to set them back; put a deleted tab, row or column back first, where it was and the tab with the same `sheetId`, or they land on what is there now. Name the fields to change: `"*"` is every field, and cells do not take it.
- What asks (`google-sheets::values::update-any-formula`, `google-sheets::tabs::copy-any`, `google-sheets::protected-ranges::change`) waits for the person's approval of exactly that call: give titles and who may edit as `google-sheets::spreadsheets::get` and `google-sheets::spreadsheets::structure` answer them. For the first the person has to be shown the whole call, not only its line. `NotWhatWasApproved` means Google has something else by now: read again, then ask again.
- A spreadsheet published to the web shows an edit there by itself, unless whoever published it turned that off.
- Deleting a tab, or a `deleteSheet` request, takes its cells away; only Google Sheets' version history brings them back. Confirm with the person first.
- It does not find spreadsheets by name: that is Drive's search. Sharing, copying, moving, trashing, publishing, versions and comments are google-drive's; the functions here fail with `NotOffered`, naming the one to call. An xls or ods file, or an xlsx that `google-sheets::spreadsheets::import` refuses, becomes a Google Sheet with `google-drive::files::upload`, then `google-drive::files::copy-any` with `convert_to`, which asks the person.
- Restoring or naming a version, a cell's edit history, named functions, images over cells, drawings, Apps Script, linking a form, notification settings, spelling, Gemini, data extraction, downloading one tab or as ods, tsv or zipped HTML, publish, the activity dashboard, timelines and add-ons have functions that fail with `NotOffered` until their route is built.
- A 404 means the account cannot open the spreadsheet: try another account, or read without `account`.
- While people are asked to approve the file (`google-drive::approvals::list`), an edit takes back the approvals already given, unless the request was started otherwise. Tell the person before editing such a spreadsheet.
- `blanked: true` on an xlsx or pdf export: something in it was changed on the way, so it is not byte for byte Google's. Tell the person, and never upload it in place of the original.

## Functions

- `google-sheets::spreadsheets::read` — a spreadsheet's tabs and, given a range, its values, from whichever account can open it.
- `google-sheets::spreadsheets::get` and `google-sheets::spreadsheets::get-by-data-filter` — title, locale, time zone, tabs with their sizes, and named ranges; the second also the cells data filters select.
- `google-sheets::spreadsheets::create` — make a spreadsheet with named tabs, which only the account can open (needs google-drive running).
- `google-sheets::spreadsheets::batch-update` — Google's batchUpdate requests: formatting, rows and columns, rules, charts, named ranges, developer metadata.
- `google-sheets::protected-ranges::change` — who may edit some cells: protect them, change who may, or stop protecting them; asks the person.
- `google-sheets::tabs::add`, `google-sheets::tabs::rename`, `google-sheets::tabs::delete` and `google-sheets::tabs::copy` — add, rename, delete a tab, or copy it within its spreadsheet.
- `google-sheets::tabs::copy-any` — copy a tab into another spreadsheet, once the person approves the call.
- `google-sheets::values::get`, `google-sheets::values::batch-get` and `google-sheets::values::batch-get-by-data-filter` — the values of one range, several, or what data filters select.
- `google-sheets::values::update`, `google-sheets::values::batch-update` and `google-sheets::values::batch-update-by-data-filter` — overwrite one range, several, or what data filters select.
- `google-sheets::values::update-any-formula` — overwrite one range, given with its tab (`Costs!B2`), with formulas that may reach outside the spreadsheet, once the person approves the call.
- `google-sheets::values::append` — add rows after the last row of the table in a range.
- `google-sheets::values::clear`, `google-sheets::values::batch-clear` and `google-sheets::values::batch-clear-by-data-filter` — empty one range, several, or what data filters select.
- `google-sheets::cells::get` — what a person sees in cells beyond values: formula, note, link, format, rule, smart chips.
- `google-sheets::spreadsheets::structure` — settings, frozen rows, merges, conditional formats, filters, protected ranges, charts, groups and the rest, per tab.
- `google-sheets::versions::restore` and `google-sheets::versions::name` — restore or name a version; not offered yet.
- `google-sheets::cells::history` — a cell's edit history; not offered yet.
- `google-sheets::named-functions::list` and `google-sheets::named-functions::create` — named functions; not offered yet.
- `google-sheets::images::insert` and `google-sheets::drawings::insert` — an image or a drawing over cells; not offered yet.
- `google-sheets::scripts::create` — an Apps Script project bound to the spreadsheet; not offered yet.
- `google-sheets::forms::link` — a form whose responses land in the spreadsheet; not offered yet.
- `google-sheets::notifications::set` — notification settings; not offered yet.
- `google-sheets::spelling::check` — spelling suggestions; not offered yet.
- `google-sheets::gemini::ask` — Gemini in Sheets; not offered yet.
- `google-sheets::chips::extract` — data extraction from smart chips; not offered yet.
- `google-sheets::spreadsheets::export` — download it as xlsx, pdf, or the first tab as csv, through google-drive (needs google-drive running).
- `google-sheets::spreadsheets::publish` — publish to the web; not offered yet.
- `google-sheets::activity::get` — who viewed the spreadsheet; not offered yet.
- `google-sheets::timelines::create` — a timeline view; not offered yet.
- `google-sheets::add-ons::install` — install an add-on; not offered yet.
- `google-sheets::spreadsheets::copy`, `google-sheets::spreadsheets::share`, `google-sheets::spreadsheets::move` and `google-sheets::spreadsheets::trash` — the spreadsheet as a Drive file; not offered yet.
- `google-sheets::spreadsheets::import` — make a new sheet from a csv or tsv file without a function in it, or an xlsx whose formulas reach no address, through google-drive; into an existing one not offered yet.
- `google-sheets::spreadsheets::email` — email it as a file; not offered yet.
- `google-sheets::versions::list` — the list of versions; not offered yet.
- `google-sheets::comments::list` and `google-sheets::comments::add` — read, add, reply to and resolve comments; not offered yet.
- `google-sheets::chips::insert-file` — a file smart chip; not offered yet.
- `google-sheets::developer-metadata::get` and `google-sheets::developer-metadata::search` — developer metadata by id, or by data filter.
