import { slug } from "connect/service-contract";
// The backend's functions: every one messages calls, under messages-bridges::, internal; the steps
// connect drives to sign a network account in through its bridge; and the look for new messages,
// which the worker's own timer calls.
import {
  MOST_WHY,
  NotConnect,
  StepUnavailable,
  workerSteps,
} from "connect/worker-steps";
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import {
  BackendFailure,
  BackendUnavailable,
  backendContracts,
  Refused,
} from "messages/backend";

const backend = backendContracts("bridges");

export const {
  accounts,
  admins,
  arrange,
  attachment,
  block,
  call,
  chat,
  chats,
  create,
  edit,
  forward,
  get,
  leave,
  list,
  location,
  markRead,
  markUnread,
  members,
  people,
  pin,
  poll,
  profile,
  react,
  report,
  search,
  send,
  start,
  story,
  typing,
  update,
} = backend;
export const remove = backend.delete;

/** Signing a network account in through its bridge, step by step, for connect alone. */
export const { step, cancel, forget } = workerSteps("messages-bridges");

/**
 * Whether a network's sign-in can start on this machine now, for connect alone: connect asks it
 * for each row as its page reads the list, and only an answer of false hides the row's start and
 * shows `why`. The same shape as connect's `workerSteps(worker).available`, defined here until
 * connect exports it: the same id, the row's service as connect's slug, `why` at most MOST_WHY.
 */
export const available = defineFunction({
  description:
    "Whether Connect can start a sign-in for this service. A bridge that does not list its sign-in methods in time is unavailable. Browser sign-ins also need a hand-over function, a connected browser and a usable site. Timeouts on those extra checks leave availability unchanged.",
  error: Schema.Union([NotConnect, StepUnavailable]),
  id: "messages-bridges::sign-in::available",
  input: Schema.Struct({
    service: slug(
      "The service whose row it is, such as messages-bridges-whatsapp."
    ),
  }),
  internal: true,
  observable: false,
  output: Schema.Union([
    Schema.Struct({ available: Schema.Literal(true) }),
    Schema.Struct({
      available: Schema.Literal(false),
      why: Schema.String.check(
        Schema.isMinLength(1),
        Schema.isMaxLength(MOST_WHY)
      ).annotate({ description: "Why it cannot start now, for the person." }),
    }),
  ]),
  readOnly: true,
});

/** How a look ended when it did not take, raise and record everything. */
export const LookCode = Schema.Literals([
  "state_unavailable",
  "record_unreadable",
  "record_failed",
  "record_conflict",
  "homeserver_unavailable",
  "not_raised",
  "gave_up",
  "full",
  "cut_short",
  "accounts_unread",
  "logins_unread",
]).annotate({
  description:
    "state_unavailable: iii's state could not be read, so nothing was taken or raised; record_unreadable: the record is not one this worker wrote, so a new one starts from now and nothing that waited in it is raised; record_failed: a write of the record failed, so the look ended there and the next one carries on from the record as stored; record_conflict: another copy wrote the record first, so the look ended without raising more; homeserver_unavailable: the homeserver did not answer the sync, so nothing new was taken and what waited was raised; not_raised: the engine did not take an event, which stays waiting with its try given back; gave_up: events tried raiseAttempts times without the engine taking them are raised no more; full: a network keeps its earlier sync token until there is room for the rest of its events; cut_short: a room had more new messages than one sync answers (100), and the homeserver left the older ones out; accounts_unread: which accounts are kept here could not be read, so nothing new was taken and the sync token stays where it is (a found login's messages are never taken); logins_unread: a room without a receiver could not be assigned to one kept login. Only its network keeps the earlier sync token.",
});

/** One look for new messages. The worker schedules main and held looks independently. */
export const look = defineFunction({
  description:
    "Asks the homeserver for messages since the last look, retrying held networks from their own sync tokens, records them in iii's state and hands each to the messages hub, which raises messages::on-message. The worker calls it itself. Each event is raised at least once.",
  error: BackendFailure,
  guard: {
    unguarded:
      "Called only by this worker's own timer; it reads, records and hands on what arrived.",
  },
  id: "messages-bridges::events::look",
  input: Schema.Struct({
    only: Schema.optionalKey(Schema.Literals(["main", "held"])).annotate({
      description:
        "Poll the main token or retry due holds. Omit to do both in one look.",
    }),
  }),
  internal: true,
  // It records what arrived in this worker's own state and hands it to the hub: nobody else.
  onBehalf: "nobody_else",
  output: Schema.Struct({
    codes: Schema.Array(LookCode).annotate({
      description:
        "Why the look did not end with everything done; empty when it did.",
    }),
    first: Schema.Boolean.annotate({
      description:
        "True for the first look: where the homeserver is now is the starting point, and nothing was raised.",
    }),
    given_up: Schema.Array(Schema.String).annotate({
      description: "The event_id of each event this look gave up.",
    }),
    new: Schema.Int.annotate({ description: "Messages this look took." }),
    older: Schema.Int.annotate({
      description:
        "Messages this look passed over as sent before their account was signed in here (the history a bridge copies in at a sign-in): never raised, and the sync token moves past them.",
    }),
    raised: Schema.Int.annotate({ description: "Events the engine took." }),
    waiting: Schema.Int.annotate({
      description: "Events still waiting to be raised.",
    }),
  }),
});

/**
 * Whether the homeserver still accepts this worker's own token, for the machine's verify: a
 * person's `iii call` or a deployment's check from the command line. It reads the account the
 * token belongs to and nothing more; the token itself never leaves the worker. Its handler admits
 * the command line alone (the caller the engine names `iii-cli:call`) and refuses every worker.
 */
export const accountCheck = defineFunction({
  // The command line (`iii-cli:call`) must reach it, which `callers: "app"` refuses, so `serve`
  // lets any caller through and the handler itself refuses every caller but the command line,
  // before it reads anything. Agents are also kept out by agent-guard and iii-permissions.yaml.
  callers: "any",
  description:
    "Asks the homeserver whose token this worker holds (Matrix whoami) and answers whether it is the account MESSAGES_BRIDGES_USER names, and lists, apart from that, the logins at the bridges that no account keeps and no sign-in in this worker's memory holds. For the machine's verify from the command line (iii call) alone: any other caller is Refused, 403, before anything is read.",
  error: Schema.Union([BackendUnavailable, Refused]),
  guard: { facts: () => ({ effect: "read" as const }) },
  id: "messages-bridges::account::check",
  input: Schema.Struct({}),
  internal: true,
  output: Schema.Struct({
    ok: Schema.Boolean.annotate({
      description:
        "True only when the homeserver accepted the token and named the account MESSAGES_BRIDGES_USER names.",
    }),
    user_id: Schema.NullOr(Schema.String).annotate({
      description:
        "The account the homeserver says the token belongs to; null when it refused the token.",
    }),
    found: Schema.Struct({
      count: Schema.Int.annotate({ description: "How many were found." }),
      logins: Schema.Array(
        Schema.Struct({
          identity: Schema.String.annotate({
            description:
              "Who it is, as the bridge names the login (its remote name, such as a phone number), else its id.",
          }),
          login: Schema.String.annotate({
            description: "The bridge's id for the login.",
          }),
          network: Schema.String.annotate({
            description: "The network whose bridge holds it.",
          }),
        })
      ),
      unchecked: Schema.Array(Schema.String).annotate({
        description:
          "Networks whose bridge, or iii's state, did not answer, so their logins were not looked at.",
      }),
    }).annotate({
      description:
        "Logins at the bridges that no account keeps and no sign-in in this worker's memory holds: found, never ended by this worker. Apart from ok, which says only whether the homeserver accepts the token.",
    }),
    shared_rooms: Schema.Struct({
      networks: Schema.Array(
        Schema.Struct({
          logins: Schema.Int.annotate({
            description: "How many logins the network's bridge lists.",
          }),
          network: Schema.String.annotate({
            description: "The network whose bridge holds them.",
          }),
          rooms: Schema.Int.annotate({
            description:
              "How many of its portal rooms name no receiver (fi.mau.receiver in their m.bridge state).",
          }),
        })
      ),
      unchecked: Schema.Array(Schema.String).annotate({
        description:
          "Networks whose bridge, or the homeserver, did not answer, so they were not looked at.",
      }),
    }).annotate({
      description:
        "Networks whose bridge lists more than one login while some of their portal rooms name no receiver: the bridge sends into such a room from whichever of those logins it finds first, so none of them is any account's chat, and a further sign-in is refused, until the bridge splits portals per login. Apart from ok. Counts only.",
    }),
  }),
  readOnly: true,
});
