// The Drive fake's files: a few made-up files per account, how Drive answers one, and enough of
// its search language for the proof.
import { error } from "./fake-kit.ts";

export interface Stored {
  readonly id: string;
  name: string;
  readonly mimeType: string;
  modifiedTime: string;
  readonly content: string;
  /** When it was made; one from before the stand-in started has none. */
  readonly createdTime?: string;
  readonly target?: string;
  parents?: string[];
  starred?: boolean;
  trashed?: boolean;
  description?: string;
}

const DOC = "application/vnd.google-apps.document";
export const SHEET = "application/vnd.google-apps.spreadsheet";
const SLIDES = "application/vnd.google-apps.presentation";
export const SHORTCUT = "application/vnd.google-apps.shortcut";

// https://developers.google.com/workspace/drive/api/guides/ref-export-formats
const OFFICE = "application/vnd.openxmlformats-officedocument";
export const EXPORTS: Readonly<Record<string, readonly string[]>> = {
  [DOC]: [
    "text/markdown",
    "text/plain",
    "text/html",
    "application/pdf",
    `${OFFICE}.wordprocessingml.document`,
  ],
  [SHEET]: [
    "text/csv",
    "text/tab-separated-values",
    "application/pdf",
    `${OFFICE}.spreadsheetml.sheet`,
  ],
  [SLIDES]: [
    "text/plain",
    "application/pdf",
    `${OFFICE}.presentationml.presentation`,
  ],
};

/** My Drive itself, which every account has and nobody else can open. */
export const ROOT: Stored = {
  content: "",
  id: "root",
  mimeType: "application/vnd.google-apps.folder",
  modifiedTime: "2026-01-01T00:00:00.000Z",
  name: "My Drive",
  parents: [],
};

export const DRIVES: Record<string, Stored[]> = {
  personal: [
    {
      content:
        "# Holiday budget\n\n| Item | Cost |\n| --- | --- |\n| Train | 120 |",
      id: "1PersonalBudgetDoc000000",
      mimeType: DOC,
      modifiedTime: "2026-12-04T10:00:00.000Z",
      name: "Holiday budget",
    },
    {
      content: "month,spent\nNovember,840\nDecember,910",
      id: "1PersonalSpendingSheet00",
      mimeType: SHEET,
      modifiedTime: "2026-11-20T08:00:00.000Z",
      name: "Spending",
    },
    {
      content: "",
      id: "1PersonalShortcutToSheet",
      mimeType: SHORTCUT,
      modifiedTime: "2026-11-21T08:00:00.000Z",
      name: "Spending (shortcut)",
      target: "1PersonalSpendingSheet00",
    },
    {
      // A Google Form, for the google-forms worker's proof: Drive keeps it, Forms edits it.
      content: "",
      id: "1PersonalPartyForm0000000",
      mimeType: "application/vnd.google-apps.form",
      modifiedTime: "2026-12-03T10:00:00.000Z",
      name: "Summer party",
    },
    {
      content: "%PDF-1.7",
      id: "1PersonalScannedReceipt0",
      mimeType: "application/pdf",
      modifiedTime: "2026-10-02T12:00:00.000Z",
      name: "Receipt.pdf",
    },
    {
      content: "Water the plants on Sunday.",
      id: "1PersonalNotesText000000",
      mimeType: "text/plain",
      modifiedTime: "2026-12-06T07:30:00.000Z",
      name: "notes.txt",
    },
  ],
  work: [
    {
      content: "# Team budget 2027\n\nHiring: two people.",
      id: "1WorkTeamBudgetDoc000000",
      mimeType: DOC,
      modifiedTime: "2026-12-05T15:00:00.000Z",
      name: "Team budget 2027",
    },
    {
      content: "Quarterly review\nRevenue up",
      id: "1WorkQuarterlySlides0000",
      mimeType: SLIDES,
      modifiedTime: "2026-12-01T09:00:00.000Z",
      name: "Quarterly review",
    },
  ],
};

// https://developers.google.com/workspace/drive/api/reference/rest/v3/files#File
export const resource = (file: Stored) => {
  const { content, target, ...fields } = file;
  return {
    // What the account may take out of the bin again, its own files among them.
    capabilities: { canUntrash: true },
    createdTime: "2026-01-01T00:00:00.000Z",
    kind: "drive#file",
    ownedByMe: true,
    shared: false,
    ...(file.mimeType.startsWith("application/vnd.google-apps.")
      ? {}
      : { size: String(content.length) }),
    ...fields,
    parents: file.parents ?? ["root"],
    starred: file.starred ?? false,
    trashed: file.trashed ?? false,
    webViewLink: `https://drive.google.com/file/d/${file.id}/view`,
    ...(target === undefined
      ? {}
      : { shortcutDetails: { targetId: target, targetMimeType: SHEET } }),
  };
};

const unquoted = (value: string) => value.replaceAll(/\\(?<c>.)/gu, "$<c>");

// Enough of Drive's search language for the proof: the words of contains terms (any matches),
// and mimeType = or contains.
const matches = (file: Stored, q: string) => {
  const words = [...q.matchAll(/contains '(?<v>(?:[^'\\]|\\.)*)'/gu)]
    .filter((match) => !match[0].startsWith("mimeType"))
    .map((match) => unquoted(match.groups?.v ?? "").toLowerCase());
  const haystack = `${file.name}\n${file.content}`.toLowerCase();
  const mime = /mimeType = '(?<v>[^']+)'/u.exec(q)?.groups?.v;
  const binned = /trashed = (?<v>true|false)/u.exec(q)?.groups?.v;
  return (
    (binned === undefined || (file.trashed === true) === (binned === "true")) &&
    (words.length === 0 || words.some((word) => haystack.includes(word))) &&
    (mime === undefined || file.mimeType === mime)
  );
};

export const list = (
  files: readonly Stored[],
  query: Record<string, string>
) => {
  const q = query.q ?? "";
  if (query.orderBy !== undefined && q.includes("fullText")) {
    return error(
      400,
      "Sorting is not supported for queries with fullText terms. Results are always in descending relevance order.",
      "badRequest"
    );
  }
  const found = files.filter((file) => matches(file, q));
  const sorted =
    query.orderBy === "modifiedTime desc"
      ? found.toSorted((a, b) => b.modifiedTime.localeCompare(a.modifiedTime))
      : found;
  const start = Number(query.pageToken ?? 0);
  if (!Number.isSafeInteger(start) || start < 0) {
    return error(400, "Invalid page token.", "badRequest");
  }
  const end = start + Number(query.pageSize ?? 100);
  return {
    body: {
      files: sorted.slice(start, end).map(resource),
      ...(end < sorted.length && { nextPageToken: String(end) }),
      incompleteSearch: false,
      kind: "drive#fileList",
    },
    status: 200,
  };
};
