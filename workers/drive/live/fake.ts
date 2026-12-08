// Drive for the local proof (packages/google-suite/live/stand-in.ts): a few made-up files per
// account, answered in the shapes Drive documents, with the refusals the worker has to live with.
//
//   III_URL=ws://127.0.0.1:49364 node packages/google-suite/live/stand-in.ts workers/drive/live/fake.ts
import type { Answer } from "signalbox-connect/testing";

import type { Fake } from "../../../packages/google-suite/live/fake.ts";

interface Stored {
  readonly id: string;
  readonly name: string;
  readonly mimeType: string;
  readonly modifiedTime: string;
  readonly content: string;
  readonly target?: string;
}

const DOC = "application/vnd.google-apps.document";
const SHEET = "application/vnd.google-apps.spreadsheet";
const SLIDES = "application/vnd.google-apps.presentation";
const SHORTCUT = "application/vnd.google-apps.shortcut";

// https://developers.google.com/workspace/drive/api/guides/ref-export-formats
const EXPORTS: Readonly<Record<string, readonly string[]>> = {
  [DOC]: ["text/markdown", "text/plain", "text/html"],
  [SHEET]: ["text/csv", "text/tab-separated-values"],
  [SLIDES]: ["text/plain"],
};

const DRIVES: Readonly<Record<string, readonly Stored[]>> = {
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

const error = (status: number, message: string, reason: string): Answer => ({
  body: { error: { code: status, errors: [{ message, reason }], message } },
  status,
});

// https://developers.google.com/workspace/drive/api/reference/rest/v3/files#File
const noRoute = (method: string, path: string) =>
  error(404, `The Drive fake has no route for ${method} ${path}.`, "notFound");

const resource = (file: Stored) => ({
  id: file.id,
  kind: "drive#file",
  mimeType: file.mimeType,
  modifiedTime: file.modifiedTime,
  name: file.name,
  ...(file.target === undefined
    ? {}
    : { shortcutDetails: { targetId: file.target, targetMimeType: SHEET } }),
  webViewLink: `https://drive.google.com/file/d/${file.id}/view`,
});

const unquoted = (value: string) => value.replaceAll(/\\(?<c>.)/gu, "$<c>");

// Enough of Drive's search language for the proof: the words of contains terms (any matches),
// and mimeType = or contains.
const matches = (file: Stored, q: string) => {
  const words = [...q.matchAll(/contains '(?<v>(?:[^'\\]|\\.)*)'/gu)]
    .filter((match) => !match[0].startsWith("mimeType"))
    .map((match) => unquoted(match.groups?.v ?? "").toLowerCase());
  const haystack = `${file.name}\n${file.content}`.toLowerCase();
  const mime = /mimeType = '(?<v>[^']+)'/u.exec(q)?.groups?.v;
  return (
    (words.length === 0 || words.some((word) => haystack.includes(word))) &&
    (mime === undefined || file.mimeType === mime)
  );
};

const list = (files: readonly Stored[], query: Record<string, string>) => {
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
  return {
    body: {
      files: sorted.slice(0, Number(query.pageSize ?? 100)).map(resource),
      incompleteSearch: false,
      kind: "drive#fileList",
    },
    status: 200,
  };
};

const fake: Fake = {
  answer: ({ account, method, path, query = {} }) => {
    const files = DRIVES[account] ?? [];
    if (method !== "GET") {
      return noRoute(method, path);
    }
    if (path === "/drive/v3/files") {
      return list(files, query);
    }
    const [, id, exporting] =
      /^\/drive\/v3\/files\/(?<id>[^/]+)(?<e>\/export)?$/u.exec(path) ?? [];
    const file = files.find((each) => each.id === id);
    if (id === undefined) {
      return noRoute(method, path);
    }
    if (file === undefined) {
      return error(404, `File not found: ${id}.`, "notFound");
    }
    if (exporting !== undefined) {
      return (EXPORTS[file.mimeType] ?? []).includes(query.mimeType ?? "")
        ? { body: file.content, status: 200 }
        : error(
            403,
            "Export only supports Docs Editors files.",
            "fileNotExportable"
          );
    }
    if (query.alt === "media") {
      return file.mimeType.startsWith("application/vnd.google-apps.")
        ? error(
            403,
            "Only files with binary content can be downloaded. Use Export with Docs Editors files.",
            "fileNotDownloadable"
          )
        : { body: file.content, status: 200 };
    }
    return { body: resource(file), status: 200 };
  },
  service: "drive",
};

export default fake;
