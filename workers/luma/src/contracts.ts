// What the worker offers, by area: ids, typed input and output, typed failures. Other workers
// import these as `luma/contracts` to call luma's functions or observe luma::on-change.
import { accountRemoved } from "removed-accounts/contract";

export const onAccountRemoved = accountRemoved("luma");

export {
  eventNews,
  eventWatchStatus,
  lookAtEvents,
  unwatchEvent,
  watchEvent,
} from "./contracts/event-watch.ts";
export {
  calendarEvents,
  FeedEvent,
  FeedUnavailable,
} from "./contracts/guest.ts";
export {
  addGuests,
  cancelEvent,
  describeAddGuests,
  describeCancelEvent,
  EventChanged,
  previewCancel,
} from "./contracts/host.ts";
export { invitations, myTicket, registrationForm } from "./contracts/reads.ts";
export {
  accountSettings,
  describeAccountSettings,
  settingsChange,
  Action,
  buy,
  cancelRegistration,
  checkIn,
  describeBuy,
  describeCancel,
  describeCheckIn,
  describeFollow,
  describeRegister,
  describeUnfollow,
  follow,
  NeedsPerson,
  NeedsPersonApproval,
  NotAsAgreed,
  NotPossible,
  OutcomeUnknown,
  PageChanged,
  PageFailure,
  prepare,
  QuoteRefused,
  register,
  Shown,
  TooFast,
  unfollow,
  UnexpectedPage,
} from "./contracts/routes.ts";
export {
  account,
  ApprovalStatus,
  CalendarId,
  EventId,
  Failure,
  GuestRef,
  Instant,
  Money,
  ServiceRefused,
  UnexpectedAnswer,
} from "./contracts/shapes.ts";
export {
  addWatch,
  alert,
  Change,
  ChangeKind,
  check,
  CheckReport,
  listWatches,
  LookUnavailable,
  onChange,
  removeWatch,
  Seen,
  SeenGuest,
  SourceKind,
  Watch,
} from "./contracts/watch.ts";
