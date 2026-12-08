// What the worker offers: ids, typed input and output, typed failures. Every function takes
// `account`, the name of a connected Google account; without it the default account is used.
// Another worker imports them as `google-forms/contracts`.
export { ServiceRefused, UnexpectedAnswer } from "signalbox-connect/service";
export {
  batchUpdate,
  createForm,
  getForm,
  setPublishSettings,
} from "./contracts/forms.ts";
export {
  Answer,
  FormResponse,
  getResponse,
  listResponses,
} from "./contracts/responses.ts";
export { Failure, Form, Item, KINDS, Published } from "./contracts/shared.ts";
export {
  createWatch,
  deleteWatch,
  listWatches,
  renewWatch,
  Watch,
} from "./contracts/watches.ts";
