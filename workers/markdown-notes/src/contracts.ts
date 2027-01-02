// What the worker offers: ids, typed input and output, typed failures. A worker that calls these
// imports this file (`import { read } from "markdown-notes/contracts"`). The reads are in
// contract/notes.ts, the writes, history and conflicts in contract/writes.ts, and what a device's
// plugin calls in contract/sync.ts.
export {
  AgentsFolder,
  BadPath,
  ChoicesIncomplete,
  Commit,
  Conflicted,
  ConflictNotFound,
  FileTooLarge,
  FolderNotSet,
  FolderUnavailable,
  NoteExists,
  NoteChanged,
  NoteNotFound,
  NotInFormat,
  OperationReused,
  RevisionNotFound,
} from "./contract/failures.ts";
export {
  bin,
  describeErase,
  describeForget,
  eraseNote,
  erasing,
  forgetting,
  forgetVersions,
  versions,
} from "./contract/bin.ts";
export {
  bringBack,
  checkNote,
  onChange,
  pageNotes,
  pageText,
  pageVersions,
} from "./contract/page.ts";
export type { Known, Version } from "./contract/page.ts";
export {
  backlinks,
  contents,
  graph,
  list,
  read,
  readDaily,
  search,
  tags,
} from "./contract/notes.ts";
export {
  append,
  appendDaily,
  changes,
  conflicts,
  create,
  devices,
  edit,
  history,
  move,
  remove,
  resolve,
  restore,
} from "./contract/writes.ts";
export {
  Device,
  fetch,
  hello,
  onHead,
  pull,
  push,
  status,
} from "./contract/sync.ts";
