// Every function the worker serves, in one list for the worker and its tests.
import { chipHandlers } from "./chips-live.ts";
import { commentHandlers } from "./comments-live.ts";
import { fileHandlers } from "./files-live.ts";
import { insertRefusals } from "./planned-editor.ts";
import { fileRefusals } from "./planned-files.ts";
import { toolRefusals } from "./planned-tools.ts";
import {
  countDocumentLive,
  findTextLive,
  getDocumentLive,
  getTextLive,
} from "./read.ts";
import { sharingHandlers } from "./sharing-live.ts";
import { structureHandlers } from "./structure-live.ts";
import { tableHandlers } from "./tables-live.ts";
import { handlers as editHandlers } from "./write.ts";

export const allHandlers = [
  getDocumentLive,
  getTextLive,
  findTextLive,
  countDocumentLive,
  ...editHandlers,
  ...structureHandlers,
  ...tableHandlers,
  ...chipHandlers,
  ...commentHandlers,
  ...fileHandlers,
  ...sharingHandlers,
  ...insertRefusals,
  ...toolRefusals,
  ...fileRefusals,
] as const;
