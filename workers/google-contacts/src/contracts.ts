// What the worker offers: ids, typed input and output, typed failures, by resource in contracts/.
// Every function takes `account`, the name of a connected Google account; without it the default
// account is used, and google-contacts::people::search asks every account.
export {
  Changed,
  ContactName,
  Failure,
  GroupName,
  NextPage,
  OtherContactName,
  PersonName,
  ServiceRefused,
  Total,
  UnexpectedAnswer,
} from "./contracts/shared.ts";
export {
  AsksFirst,
  FieldNotTaken,
  NotWhatWasApproved,
  NoWayBack,
  PartNotKept,
  PartsNotNamed,
} from "./asks.ts";
export { ContactFields, Person, PersonDetails } from "./contracts/person.ts";
export {
  Sort,
  Source,
  getPeople,
  getPerson,
  listPeople,
  searchPeople,
} from "./contracts/people.ts";
export {
  createPeople,
  createPerson,
  deletePeople,
  deletePerson,
  deletePhoto,
  describeReplacePhoto,
  replacePhoto,
  updatePeople,
  updatePerson,
  updatePhoto,
} from "./contracts/changes.ts";
export {
  Group,
  GroupWithMembers,
  createGroup,
  deleteGroup,
  getGroup,
  getGroups,
  listGroups,
  modifyMembers,
  updateGroup,
} from "./contracts/groups.ts";
export { copyOtherContact, listOtherContacts } from "./contracts/others.ts";
export {
  DirectorySource,
  listDirectory,
  searchDirectory,
} from "./contracts/directory.ts";
export { findDuplicates, mergePeople } from "./contracts/fix.ts";
export {
  addDelegate,
  contactHistory,
  deleteOtherContacts,
  describeAddDelegate,
  describeRemoveDelegate,
  emptyTrash,
  frequentPeople,
  getFileAs,
  getSettings,
  listDelegates,
  listTrash,
  NotOffered,
  removeDelegate,
  restoreTrash,
  undoChanges,
  updateFileAs,
  updateSettings,
} from "./contracts/planned.ts";
export { exportPeople, importPeople } from "./contracts/files.ts";
