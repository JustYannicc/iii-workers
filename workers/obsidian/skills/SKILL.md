---
name: obsidian
description: >-
  Searches, reads and writes a person's folder of Markdown notes, such as their Obsidian vault: find notes, read one with its links, see what links to it, append to a note or today's daily note, create a note. Use it whenever a person refers to their notes, vault, journal or daily note.
---

# obsidian

This worker offers one folder of Markdown notes, usually a person's Obsidian vault, as functions. It reads the files as they are at the moment of the call, so what it returns is what the person sees in Obsidian once their devices have synced. Links are read the way Obsidian reads them, so `obsidian::read` and `obsidian::backlinks` follow `[[links]]` between notes.

Reach for it before asking the person to paste a note. Notes are private: quote only what the task needs. The folder is set by a person in the worker's settings; until it is, every function fails with `FolderNotSet`, and only the person can fix that.

## When to Use

- A person mentions a note by name, or asks what they wrote about something: `obsidian::search`, then `obsidian::read`.
- You need the context around a note: `obsidian::read` lists the notes it links to, `obsidian::backlinks` the notes that link to it.
- A person asks to jot something down, log what was done today, or add to their journal: `obsidian::daily::append`.
- A person asks to add to an existing note, such as a list or a project log: `obsidian::append` with the note's exact path, read from `obsidian::search` or `obsidian::list`.
- A person asks for a new note: `obsidian::create`.
- You need what changed recently: `obsidian::list` returns notes newest first.

## Boundaries

- It never rewrites or deletes text. It appends, or creates a note that does not exist; to change existing text, ask the person to do it in Obsidian.
- The three writes change the person's notes and show up on all their devices. Write only what the person asked for.
- The writes take an exact path; a name that matches two notes is not guessed. `obsidian::read` and `obsidian::backlinks` accept a name.
- Search matches every word of the query as text, not meaning. Try other words or `obsidian::list` before concluding a note does not exist.
- It does not read attachments (images, PDFs) or files and folders whose name starts with a dot, and it does not sync anything.
- A daily note this worker creates does not get the person's Obsidian template.

## Functions

- `obsidian::list` — notes newest first, optionally under one folder.
- `obsidian::search` — notes containing every word of a query, with the matching lines.
- `obsidian::read` — one note's text, when it changed, and the notes it links to.
- `obsidian::backlinks` — the notes that link to a note, with the lines the links are on.
- `obsidian::append` — writes: adds text at the end of an existing note.
- `obsidian::daily::append` — writes: adds text to a day's daily note, creating it when needed.
- `obsidian::create` — writes: creates a new note; never replaces one.
