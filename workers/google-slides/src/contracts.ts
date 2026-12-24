// What the worker offers: ids, typed input and output, typed failures. Every function takes
// `account`, the name of a connected Google account; without it the default account is used.
// Another worker imports them as `google-slides/contracts`.
export { ServiceRefused, UnexpectedAnswer } from "connect/service";
export {
  batchUpdate,
  createImage,
  createPresentation,
  createShape,
  createSlide,
  createTable,
  deleteObject,
  duplicateObject,
  moveSlides,
  transformObject,
} from "./contracts/editing.ts";
export {
  copyPresentation,
  exportPresentation,
  renamePresentation,
  describeSharePresentation,
  sharePresentation,
  trashPresentation,
} from "./contracts/files.ts";
export {
  alignText,
  createLine,
  createVideo,
  groupObjects,
  orderObjects,
  setAltText,
  setBackground,
  setBullets,
  skipSlide,
  ungroupObjects,
} from "./contracts/layout.ts";
export {
  animateObject,
  BROWSER,
  createChart,
  createComment,
  describeCreateComment,
  createVideoFromDrive,
  createWordArt,
  cropImage,
  DRIVE,
  importSlides,
  listComments,
  PLANNED,
  presentationHistory,
  publishPresentation,
  describePublishPresentation,
  resolveComment,
  describeResolveComment,
  restoreVersion,
  ROUTES,
  SCOPE,
  setLayout,
  setTheme,
  setTransition,
  uploadImage,
} from "./contracts/routes.ts";
export {
  deleteText,
  insertText,
  replaceText,
  styleText,
  updateNotes,
} from "./contracts/text.ts";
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
  NeedsAnotherRoute,
  ObjectNotFound,
  PageSummary,
} from "./contracts/shared.ts";
