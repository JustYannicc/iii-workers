// Drive for the local proof (packages/google-suite/live/stand-in.ts): a few made-up files per
// account, answered in the shapes Drive documents, with the refusals the worker has to live with.
//
//   III_URL=ws://127.0.0.1:49364 node packages/google-suite/live/stand-in.ts workers/google-drive/live/fake.ts
import { Predicate } from "effect";
import type { Answer } from "signalbox-connect/testing";

import type { Fake } from "../../../packages/google-suite/live/fake.ts";
import { ACCOUNT } from "./fake-account.ts";
import { bodyOf, error, notFound, NOW, ok, routed } from "./fake-kit.ts";
import type { Request } from "./fake-kit.ts";
import { APPROVALS_AND_COMMENTS, REPLIES_AND_VERSIONS } from "./fake-review.ts";
import { SHARING } from "./fake-sharing.ts";

interface Stored {
  readonly id: string;
  name: string;
  readonly mimeType: string;
  modifiedTime: string;
  readonly content: string;
  readonly target?: string;
  parents?: string[];
  starred?: boolean;
  trashed?: boolean;
  description?: string;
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

const DRIVES: Record<string, Stored[]> = {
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

// https://developers.google.com/workspace/drive/api/reference/rest/v3/files#File
const resource = (file: Stored) => {
  const { content, target, ...fields } = file;
  return {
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

const ROUTES = [
  ...SHARING,
  ...APPROVALS_AND_COMMENTS,
  ...REPLIES_AND_VERSIONS,
  ...ACCOUNT,
];
const others = (request: Request) => routed(ROUTES, request);

let made = 0;
const newId = (prefix: string) => {
  made += 1;
  return `${prefix}${String(made).padStart(20, "0")}`;
};

const textOf = (value: unknown) =>
  typeof value === "string" ? value : undefined;

// A new file from what a create sent: metadata only.
const created = (given: Record<string, unknown>): Stored => ({
  content: "",
  id: newId("1New"),
  mimeType: textOf(given.mimeType) ?? "application/octet-stream",
  modifiedTime: NOW,
  name: textOf(given.name) ?? "Untitled",
  parents: Array.isArray(given.parents) ? given.parents.map(String) : ["root"],
  ...(Predicate.hasProperty(given.shortcutDetails, "targetId")
    ? { target: String(given.shortcutDetails.targetId) }
    : {}),
});

// Creating, changing, copying and deleting, as JSON: no bytes.
const write = (request: Request, files: Stored[]): Answer | undefined => {
  const { method, path, query = {} } = request;
  const given = bodyOf(request);
  if (method === "POST" && path === "/drive/v3/files") {
    const file = created(given);
    files.push(file);
    return ok(resource(file));
  }
  if (method === "DELETE" && path === "/drive/v3/files/trash") {
    files.splice(
      0,
      files.length,
      ...files.filter((file) => file.trashed !== true)
    );
    return { body: null, status: 204 };
  }
  const [, id, copying] =
    /^\/drive\/v3\/files\/(?<id>[A-Za-z0-9_-]+)(?<c>\/copy)?$/u.exec(path) ??
    [];
  const file = files.find((each) => each.id === id);
  if (id === undefined || !["PATCH", "POST", "DELETE"].includes(method)) {
    return undefined;
  }
  if (file === undefined) {
    return notFound(`File ${id}`);
  }
  if (method === "DELETE") {
    files.splice(files.indexOf(file), 1);
    return { body: null, status: 204 };
  }
  if (copying !== undefined) {
    const copy: Stored = {
      ...file,
      id: newId("1Copy"),
      modifiedTime: NOW,
      name: textOf(given.name) ?? `Copy of ${file.name}`,
    };
    files.push(copy);
    return ok(resource(copy));
  }
  if (method !== "PATCH") {
    return undefined;
  }
  const removed = new Set(
    (query.removeParents ?? "").split(",").filter((each) => each !== "")
  );
  const added = (query.addParents ?? "")
    .split(",")
    .filter((each) => each !== "");
  Object.assign(file, given, {
    modifiedTime: NOW,
    parents: [
      ...(file.parents ?? ["root"]).filter((each) => !removed.has(each)),
      ...added,
    ],
  });
  return ok(resource(file));
};

// https://developers.google.com/workspace/drive/api/reference/rest/v3/files/generateIds
const generated = (query: Readonly<Record<string, string>>) =>
  ok({
    ids: Array.from({ length: Number(query.count ?? 10) }, () => newId("1Gen")),
    kind: "drive#generatedIds",
    space: query.space ?? "drive",
  });

// Reading: a list, a file's fields, its text.
const read = (request: Request, files: readonly Stored[]): Answer => {
  const { path, query = {} } = request;
  if (path === "/drive/v3/files") {
    return list(files, query);
  }
  const [, id, exporting] =
    /^\/drive\/v3\/files\/(?<id>[A-Za-z0-9_-]+)(?<e>\/export)?$/u.exec(path) ??
    [];
  if (id === undefined) {
    return others(request) ?? notFound(`GET ${path}`);
  }
  const file = files.find((each) => each.id === id);
  if (file === undefined) {
    return notFound(`File ${id}`);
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
  return ok(resource(file));
};

const fake: Fake = {
  answer: (request) => {
    const { account, method, path, query = {} } = request;
    const files = DRIVES[account] ?? [];
    if (method === "GET" && path === "/drive/v3/files/generateIds") {
      return generated(query);
    }
    if (method === "GET" && path === "/drive/v3/files/generateCseToken") {
      return error(
        403,
        "Client-side encryption is not turned on for this account.",
        "cseDisabled"
      );
    }
    const written = write(request, files);
    if (written !== undefined) {
      return written;
    }
    return method === "GET"
      ? read(request, files)
      : (others(request) ?? notFound(`${method} ${path}`));
  },
  service: "google-drive",
};

export default fake;
