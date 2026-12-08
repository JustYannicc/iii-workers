// What a person pastes for a file: its id, or the link Drive, Docs, Sheets or Slides shows. The
// id is taken out of the link here, so drive::files::read is one call for either.

/** A file id as Drive spells them; anything else could be read as part of the address. */
export const ID = /^[A-Za-z0-9_-]+$/u;

/**
 * docs.google.com/{document,spreadsheets,presentation}/d/<id>, with an optional /u/<n> for a
 * second signed-in account, and drive.google.com/file/d/<id> or drive.google.com/open?id=<id>.
 * Real ids are long; the length keeps a published link (/spreadsheets/d/e/2PACX-…) out.
 */
export const LINK =
  /^https:\/\/(?:docs\.google\.com\/(?:document|spreadsheets|presentation)(?:\/u\/\d+)?\/d\/|drive\.google\.com\/(?:file(?:\/u\/\d+)?\/d\/|open\?id=))(?<id>[A-Za-z0-9_-]{10,})(?:[/?#&].*)?$/u;

/** The file id in an id or a link the contract accepted; undefined for anything else. */
export const fileIdOf = (given: string): string | undefined =>
  ID.test(given) ? given : LINK.exec(given)?.groups?.id;
