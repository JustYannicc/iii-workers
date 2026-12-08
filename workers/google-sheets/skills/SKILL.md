---
name: google-sheets
description: >-
  Reads and writes a person's Google Sheets: the values of ranges, overwriting, appending and clearing cells, making spreadsheets, adding, renaming, copying and deleting tabs, formatting through Google's batchUpdate requests, and developer metadata. Use it when a person asks what a spreadsheet says, wants rows added to a log or tracker, wants a sheet made or reshaped, or an automation keeps a sheet up to date.
---

# google-sheets

This worker reads and writes Google Sheets. Each function acts in one Google account that a person connected by signing in through `signalbox-connect`; the worker itself holds no token. A person can connect several Google accounts and give each a name, such as `personal` and `work`. Every function takes that name as `account` and uses the default account without it, except `google-sheets::spreadsheets::read`, which then finds which accounts can open the spreadsheet and reads it as the first of them.

A spreadsheet is named by its id, the part after `/d/` in its address. Ranges are A1 notation such as `Sheet1!A1:D20` or `'My tab'!B:B`, a tab's name for the whole tab, or a named range. Quote a tab name with spaces or one that reads as a cell, such as `'Q1'`. It needs `signalbox-connect` running on the same engine and a Google account with Sheets turned on. To find a spreadsheet by its name, search Drive first.

## When to Use

- A person shares a spreadsheet link and asks what is in it: `google-sheets::spreadsheets::read` with a range, or without one to see the tabs first.
- A person wants a row added to a log, a budget or a tracker: `google-sheets::values::append` with the tab's name.
- A person wants cells changed: `google-sheets::values::update` for one range, `google-sheets::values::batch-update` for several at once.
- A person wants numbers as numbers, or the formulas themselves: `google-sheets::values::get` with `value_render_option`.
- A person wants a new spreadsheet for something: `google-sheets::spreadsheets::create`, then write its first rows.
- A person wants a tab added, renamed, copied elsewhere or removed: `google-sheets::tabs::*`, naming the tab by its sheet id from `google-sheets::spreadsheets::get`.
- A person wants a header bold, columns resized, cells merged, a dropdown, a protected range or a chart: `google-sheets::spreadsheets::batch-update` with Google's Request objects.
- An automation tags rows it wrote so it can find them again after people sort or insert rows: `createDeveloperMetadata` through batch-update, then the `*-by-data-filter` functions and `google-sheets::developer-metadata::search` with a `developer_metadata_lookup`.
- A function fails with `AccountNotFound` or `SignInRequired`: give the person the `sign_in_url` it carries. If the reason says Sheets is not turned on, the link turns it on.

## Boundaries

- A read returns at most the worker's `maxCells` cells. A cut range says `truncated` and names the rest in `rest_range`: read that next, or a narrower range. On a big tab, ask for a bounded range rather than the whole tab: the cap trims the answer, not what Google sends.
- Writes store values as given unless `value_input_option` is `USER_ENTERED`; only use that when the person wants formulas to run or text read as dates and numbers.
- In rows to write, `null` leaves a cell as it is and `""` empties it. `google-sheets::values::clear` empties values and keeps formatting.
- `google-sheets::spreadsheets::batch-update` passes Google's requests through in Google's camelCase; the worker checks only that each is one kind with its body. All apply or none do. Prefer the named tab functions for tab changes.
- Deleting a tab, or a `deleteSheet` request, takes its cells away; only Google Sheets' version history brings them back. Confirm with the person first.
- It does not find spreadsheets by name, share them or read comments: those are Drive's.
- A 404 means the account cannot open the spreadsheet: try another account, or read without `account`.

## Functions

- `google-sheets::spreadsheets::read` — a spreadsheet's tabs and, given a range, its values, from whichever account can open it.
- `google-sheets::spreadsheets::get` and `google-sheets::spreadsheets::get-by-data-filter` — title, locale, time zone, tabs with their sizes, and named ranges; the second also the cells data filters select.
- `google-sheets::spreadsheets::create` — make a spreadsheet with named tabs.
- `google-sheets::spreadsheets::batch-update` — Google's batchUpdate requests: formatting, rows and columns, rules, protection, charts, named ranges, developer metadata.
- `google-sheets::tabs::add`, `google-sheets::tabs::rename`, `google-sheets::tabs::delete` and `google-sheets::tabs::copy` — add, rename, delete a tab, or copy it into another spreadsheet.
- `google-sheets::values::get`, `google-sheets::values::batch-get` and `google-sheets::values::batch-get-by-data-filter` — the values of one range, several, or what data filters select.
- `google-sheets::values::update`, `google-sheets::values::batch-update` and `google-sheets::values::batch-update-by-data-filter` — overwrite one range, several, or what data filters select.
- `google-sheets::values::append` — add rows after the last row of the table in a range.
- `google-sheets::values::clear`, `google-sheets::values::batch-clear` and `google-sheets::values::batch-clear-by-data-filter` — empty one range, several, or what data filters select.
- `google-sheets::developer-metadata::get` and `google-sheets::developer-metadata::search` — developer metadata by id, or by data filter.
