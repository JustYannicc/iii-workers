// What the worker offers: ids, typed input and output, typed failures. Every function takes
// `account`, the name of a connected Google account; without it the default account is used.
// Another worker imports them as `google-slides/contracts`.
export { ServiceRefused, UnexpectedAnswer } from "signalbox-connect/service";
export {
  batchUpdate,
  createImage,
  createPresentation,
  createShape,
  createSlide,
  createTable,
  deleteObject,
  deleteText,
  duplicateObject,
  insertText,
  moveSlides,
  replaceText,
  styleText,
  transformObject,
  updateNotes,
} from "./contracts/editing.ts";
export {
  getPage,
  getPresentation,
  getThumbnail,
  readPresentation,
} from "./contracts/reading.ts";
export {
  Element,
  Failure,
  GroupedElement,
  ObjectNotFound,
  PageSummary,
} from "./contracts/shared.ts";
