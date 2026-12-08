// Every function the worker serves, in one list for the worker and its tests.
import { chipHandlers } from "./chips-live.ts";
import { commentHandlers } from "./comments-live.ts";
import { plannedHandlers } from "./planned.ts";
import {
  countDocumentLive,
  findTextLive,
  getDocumentLive,
  getTextLive,
} from "./read.ts";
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
  ...plannedHandlers,
] as const;
