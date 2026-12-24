// Every function the worker serves, in one list for the worker and its tests.
import { chipHandlers } from "./chips-live.ts";
import { commentAskHandlers } from "./comment-asks-live.ts";
import { commentHandlers } from "./comments-live.ts";
import { describing } from "./describing.ts";
import { fileHandlers } from "./files-live.ts";
import {
  countDocumentLive,
  findTextLive,
  getDocumentLive,
  getTextLive,
} from "./read.ts";
import { refusals } from "./refusals.ts";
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
  ...commentAskHandlers,
  ...fileHandlers,
  ...sharingHandlers,
  ...describing,
  ...refusals,
] as const;
