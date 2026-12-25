// What the worker offers: ids, typed input and output, typed failures. Every function takes
// `account`, the name of a connected Google account; without it the default account is used.
// Another worker imports them as `google-forms/contracts`.
export { ServiceRefused, UnexpectedAnswer } from "connect/service";
export {
  AsksFirst,
  CannotChange,
  CopyMayBePublished,
  FieldNotTaken,
  NotCreated,
  NotWhatWasApproved,
} from "./asks.ts";
export {
  batchUpdate,
  batchUpdateAny,
  createForm,
  describeBatchUpdateAny,
  describePublish,
  getForm,
  MayAnswer,
  prefilledLink,
  QuestionNotFound,
  setPublishSettings,
} from "./contracts/forms.ts";
export {
  copyForm,
  describeTrashAny,
  renameForm,
  describeShareForm,
  shareForm,
  trashAny,
  trashForm,
} from "./contracts/files.ts";
export {
  createQuestion,
  deleteItem,
  describeDeleteItem,
  moveItem,
  QuestionType,
  setSettings,
  updateForm,
} from "./contracts/items.ts";
export {
  Answer,
  FormResponse,
  getResponse,
  listResponses,
} from "./contracts/responses.ts";
export {
  BROWSER,
  createFileUpload,
  deleteResponses,
  describeCreateFileUpload,
  describeDeleteResponses,
  describeLinkSheet,
  describeSendForm,
  describeSetClosedMessage,
  describeSetResponseOptions,
  describeSetTheme,
  describeSetValidation,
  linkSheet,
  PLANNED,
  sendForm,
  ROUTES,
  setClosedMessage,
  setEmailNotifications,
  setResponseOptions,
  setTheme,
  setValidation,
  shortLink,
} from "./contracts/routes.ts";
export { Before, NamedRequest, Request } from "./contracts/requests.ts";
export {
  Changed,
  Failure,
  Form,
  Item,
  ItemNotFound,
  KINDS,
  NeedsAnotherRoute,
  Published,
} from "./contracts/shared.ts";
export {
  createWatch,
  deleteWatch,
  listWatches,
  renewWatch,
  Watch,
} from "./contracts/watches.ts";
export { NeedsPersonApproval } from "person-approval/contract";
