// The input and output of every operation, shared by the hub's functions and every backend's. The
// hub's take and give ids with their backend in front (`bridges:…`); a backend's take and give the
// network's ids as they are.
import { Schema } from "effect";

import {
  Account,
  Attachment,
  Chat,
  Direction,
  HistoryCursors,
  Message,
  optional,
  PageCursors,
  Person,
  said,
} from "./model.ts";

/** The fields of an input: each is read and written as JSON, with no service needed. */
export type WireFields = Readonly<
  Record<
    string,
    Schema.Top & {
      readonly DecodingServices: never;
      readonly EncodingServices: never;
    }
  >
>;

const limit = (most: number, usual: number) =>
  optional(
    Schema.Int.check(Schema.isBetween({ maximum: most, minimum: 1 })).annotate({
      description: `At most this many from each backend asked, ${usual} unless given.`,
    })
  );

const chat = said("The chat, as chats::list gave it.");
const message = said(
  "The message, as messages::list gave it, within the chat."
);
const account = said("The account, as accounts::list gave it.");
const personId = said(
  "Their id from people::search, a named sender or a named chat participant. For an unnamed person, pass the people::search result with name_lookup to the hub."
);
const name = said(
  "The hub checks this name. If a sender or participant has no name, give the hub the name and name_lookup from people::search."
);
/** A person a write names: their id, and their name in words, which the hub checks. */
export const Named = Schema.Struct({
  id: personId,
  name,
});
const cursor = optional(
  said("Where the last page ended: its older or newer cursor.")
);

/** An object in iii's storage worker, by bucket and key. */
export const StoredFile = Schema.Struct({
  bucket: said("The storage bucket."),
  key: said("The object's key in the bucket."),
});

/**
 * An object in iii's storage worker at one version: its bucket, key and the etag storage gave it,
 * as messages::attachments::get and messages::files::get give it. Another object put under the
 * same key has another etag.
 */
export const PinnedFile = Schema.Struct({
  ...StoredFile.fields,
  etag: said(
    "The etag storage has for the object, as messages::attachments::get or messages::files::get gave it. Checked before anything is sent."
  ),
});

const fileSize = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotate({
  description:
    "Its size in bytes, as storage has it. Checked before anything is sent.",
});
const fileType = said(
  "Its type as storage has it, such as image/jpeg or audio/ogg. Checked before anything is sent."
);

/** What storage has for a file a write may send: where, which version, its type and size. */
export const FileInStorage = Schema.Struct({
  file: PinnedFile,
  mime_type: fileType,
  size_bytes: fileSize,
});

/**
 * A file a write sends, by where it is in storage and which version, with what the person
 * approving it reads: its name, type and size. The hub checks the etag, type and size against
 * storage before anything is sent, so the file sent is the one approved.
 */
export const FileShown = Schema.Struct({
  ...FileInStorage.fields,
  file_name: said("The file's name, as the others see it."),
});

/** A file's bytes, base64: how the hub hands a file to a backend. */
export const FileBytes = Schema.Struct({
  base64: said("The file's bytes, base64."),
  file_name: Schema.String,
  mime_type: Schema.String,
});

/** What a backend says beside an answer about everything it has: whose part of it is missing. */
export const MissingNetworks = {
  silent_networks: optional(
    Schema.Array(Schema.String).annotate({
      description:
        "Networks the person has an account on that did not answer just now, as accounts name them: what is theirs is missing here. Left out when every one answered, and when an account or chat was named.",
    })
  ),
  unconnected_networks: optional(
    Schema.Array(Schema.String).annotate({
      description:
        "Networks on which an account of the person's (the one named, when one was) is not connected just now, such as signed out: what arrived since is missing here. Left out when every one is connected.",
    })
  ),
};

export const AccountsListInput = Schema.Struct({});
export const AccountsListOutput = Schema.Struct({
  accounts: Schema.Array(Account),
});

export const Inbox = Schema.Literals(["primary", "archive", "low_priority"]);

export const ChatsListInput = Schema.Struct({
  account: optional(account),
  cursor,
  inbox: optional(
    Inbox.annotate({ description: "Which inbox; all of them unless given." })
  ),
  kind: optional(Schema.Literals(["direct", "group"])),
  limit: limit(100, 25),
  query: optional(
    said("Words in the chat's title or its participants' names.")
  ),
  unread_only: optional(Schema.Boolean),
});
export const ChatsListOutput = Schema.Struct({
  chats: Schema.Array(Chat),
  ...PageCursors,
});

export const ChatInput = Schema.Struct({ chat });

export const ChatsStartInput = Schema.Struct({
  account,
  person: Schema.Struct({
    email: optional(Schema.String),
    id: optional(personId),
    name,
    phone: optional(said("A phone number with its country code.")),
    username: optional(Schema.String),
  }).annotate({
    description:
      "Who to talk to: their name, and one of id, phone, email or username.",
  }),
  text: optional(said("A first message to send.")),
});
export const ChatsStartOutput = Schema.Struct({
  chat,
  created: Schema.Boolean.annotate({
    description: "false when a chat with them existed already.",
  }),
});

/** What the others in a chat see change: a group's name, description, disappearing timer. */
export const ChatsUpdateInput = Schema.Struct({
  chat,
  description: optional(said("A group's description.")),
  disappearing_seconds: optional(
    Schema.NullOr(
      Schema.Int.check(Schema.isBetween({ maximum: 31_536_000, minimum: 1 }))
    ).annotate({
      description:
        "Messages disappear this many seconds after they are sent; null turns it off.",
    })
  ),
  title: optional(said("A group's name.")),
});

/** Where a chat sits for the owner alone: archived, muted, pinned, low priority. */
export const ChatsArrangeInput = Schema.Struct({
  archived: optional(Schema.Boolean),
  chat,
  low_priority: optional(Schema.Boolean),
  muted: optional(Schema.Boolean),
  pinned: optional(Schema.Boolean),
});

export const ChatsCreateInput = Schema.Struct({
  account,
  people: Schema.Array(Named).annotate({
    description: "Who is in the group besides the account's owner.",
  }),
  text: optional(said("A first message to send.")),
  title: said("The group's name."),
});
export const ChatsCreateOutput = Schema.Struct({ chat });

export const MembersInput = Schema.Struct({
  add: optional(Schema.Array(Named)),
  chat,
  remove: optional(Schema.Array(Named)),
});

export const BlockInput = Schema.Struct({
  account,
  blocked: Schema.Boolean.annotate({
    description: "true blocks them, false unblocks.",
  }),
  person: Named,
});

export const TypingInput = Schema.Struct({
  chat,
  typing: Schema.Boolean.annotate({
    description: "Whether the others see the owner typing.",
  }),
});

export const PinInput = Schema.Struct({
  chat,
  message,
  pinned: Schema.Boolean,
});

export const PollInput = Schema.Struct({
  chat,
  choices: Schema.Array(Schema.String).annotate({
    description: "The answers to pick from.",
  }),
  question: Schema.String,
});

export const ProfileInput = Schema.Struct({
  about: optional(said("The line under the owner's name.")),
  account,
  name: optional(said("The owner's name on the network.")),
  photo: optional(
    Schema.Struct({ base64: Schema.String, mime_type: Schema.String }).annotate(
      {
        description: "A new profile photo.",
      }
    )
  ),
});

export const CallInput = Schema.Struct({
  chat,
  video: optional(Schema.Boolean),
});

export const StoryInput = Schema.Struct({
  account,
  attachment: FileBytes,
  text: optional(Schema.String),
});

export const LocationInput = Schema.Struct({
  chat,
  latitude: Schema.Finite.check(
    Schema.isBetween({ maximum: 90, minimum: -90 })
  ).annotate({ description: "Degrees north, negative for south." }),
  longitude: Schema.Finite.check(
    Schema.isBetween({ maximum: 180, minimum: -180 })
  ).annotate({ description: "Degrees east, negative for west." }),
  name: optional(said("The place's name, shown with it.")),
});

export const AdminsInput = Schema.Struct({
  add: optional(
    Schema.Array(Named).annotate({ description: "Members to make admins." })
  ),
  chat,
  remove: optional(
    Schema.Array(Named).annotate({
      description: "Admins to make plain members again.",
    })
  ),
});

export const ReportInput = Schema.Struct({
  chat,
  message: optional(
    said(
      "The message to report, within the chat; without it the chat itself, which in a direct chat is the other person."
    )
  ),
});

export const ForwardInput = Schema.Struct({
  chat: said("The chat it goes to, as chats::list gave it."),
  from_chat: said("The chat the message is in, as chats::list gave it."),
  message: said("The message, within from_chat."),
});

export const MarkReadInput = Schema.Struct({
  chat,
  message: optional(said("Read up to this message; the newest unless given.")),
});

export const Done = Schema.Struct({ done: Schema.Literal(true) });

export const ListInput = Schema.Struct({
  chat,
  cursor,
  direction: optional(Direction),
});
/** A page of a chat's history: as many as the backend pages by, newest first. */
export const MessagesPage = Schema.Struct({
  messages: Schema.Array(Message),
  ...HistoryCursors,
});
/** A page of search results, newest first. */
export const SearchPage = Schema.Struct({
  messages: Schema.Array(Message),
  ...PageCursors,
});

export const SearchInput = Schema.Struct({
  account: optional(account),
  after: optional(said("Only messages after this time, ISO 8601.")),
  before: optional(said("Only messages before this time, ISO 8601.")),
  chat: optional(chat),
  cursor,
  from: optional(
    said(
      "me, others, or a person's id: only messages they sent. Not the sending account a write names as from."
    )
  ),
  limit: limit(100, 20),
  media: optional(
    Schema.Literals(["any", "image", "video", "link", "file"]).annotate({
      description: "Only messages with media of this kind.",
    })
  ),
  query: optional(
    said(
      "Words the message contains, as a person would type them; leave out to filter only."
    )
  ),
});

export const MessageInput = Schema.Struct({ chat, message });

export const SendInput = Schema.Struct({
  attachment: optional(
    FileBytes.annotate({
      description: "One file to send, with text as its caption.",
    })
  ),
  chat,
  reply_to: optional(said("The message this answers, within the chat.")),
  text: optional(Schema.String),
});
export const SendOutput = Schema.Struct({
  chat: said("The chat it went to."),
  message: said(
    "Its id. Until the network confirms it, a pending id that messages::get still finds."
  ),
});

export const EditInput = Schema.Struct({
  chat,
  message,
  text: said("The new text; messages with attachments cannot be edited."),
});

export const DeleteInput = Schema.Struct({
  chat,
  for_everyone: optional(
    Schema.Boolean.annotate({
      description:
        "true (the default) unsends it for everyone. false, only the owner's copy, is refused: the network's own app does that.",
    })
  ),
  message,
});

export const ReactInput = Schema.Struct({
  chat,
  message,
  reaction: said("An emoji, or a key from the network's own reactions."),
  remove: optional(
    Schema.Boolean.annotate({
      description: "true takes the owner's reaction away.",
    })
  ),
});

export const AttachmentInput = Schema.Struct({
  attachment: said("The attachment, as a message's attachments gave it."),
  most_bytes: optional(
    Schema.Int.check(
      Schema.isBetween({ maximum: 50_000_000, minimum: 1 })
    ).annotate({
      description:
        "Refuse files larger than this; the backend's own limit unless given.",
    })
  ),
});
export const AttachmentOutput = Schema.Struct({
  attachment: Attachment.fields.id,
  base64: Schema.String,
  file_name: optional(Schema.String),
  mime_type: optional(Schema.String),
  size_bytes: Schema.Int,
});

export const PeopleSearchInput = Schema.Struct({
  account,
  query: said("A name, handle, phone number or email address."),
});
export const PeopleSearchOutput = Schema.Struct({
  people: Schema.Array(Person),
});
