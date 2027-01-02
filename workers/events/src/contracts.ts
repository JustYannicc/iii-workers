/* oxlint-disable max-classes-per-file -- the two ways a search fails, a few lines each. */
// What the worker offers: ids, typed input and output, typed failures. The engine shows the JSON
// Schemas derived from these, so an agent writes a search from them alone; a worker that calls
// them imports this file (`import { search } from "events/contracts"`).
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

/** The search asked for something it cannot answer; `reason` says what to change. */
export class InvalidSearch extends Schema.TaggedError<InvalidSearch>()(
  "InvalidSearch",
  { reason: Schema.String }
) {
  override get message() {
    return this.reason;
  }
}

/** The store cannot be read: nothing was recorded yet, or its file is unreadable. */
export class StoreUnavailable extends Schema.TaggedError<StoreUnavailable>()(
  "StoreUnavailable",
  { reason: Schema.String }
) {
  override get message() {
    return this.reason;
  }
}

const Scalar = Schema.Union([Schema.String, Schema.Finite, Schema.Boolean]);

const Condition = Schema.Struct({
  atLeast: Schema.optionalKey(
    Schema.Finite.annotate({
      description:
        "The field is a number at or above this, such as durationMs at least 5000. Needs `field`.",
    })
  ),
  atMost: Schema.optionalKey(
    Schema.Finite.annotate({
      description: "The field is a number at or below this. Needs `field`.",
    })
  ),
  contains: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "The value contains this text, ignoring case: part of a link, an error message, a name. Looks at the first 256 characters of a value.",
    })
  ),
  equals: Schema.optionalKey(
    Scalar.annotate({
      description:
        "The value is exactly this, case included: an order number, an account, a trace id, an outcome. 1042 finds both the number and the text.",
    })
  ),
  exists: Schema.optionalKey(
    Schema.Boolean.annotate({
      description:
        "true: the event has this field (`error` finds every event with an error). false: it does not. Needs `field`.",
    })
  ),
  field: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "The field to look at, as a dotted path such as order.id or iii.function (events::fields lists them). Leave it out to look at every field, when you know a value but not where it is kept.",
    })
  ),
}).annotate({
  description:
    "One thing the event must satisfy. Give at least one of equals, contains, atLeast, atMost, exists.",
});

const SessionRef = Schema.Struct({
  continues: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "On a session's own event: the id of the earlier session under the same key that this one continues.",
    })
  ),
  id: Schema.String.annotate({
    description: "The session's id: events::session takes it.",
  }),
  key: Schema.optionalKey(Schema.String),
  name: Schema.String,
  own: Schema.Boolean.annotate({
    description:
      "true when this event is the session's own event, false when it is an invocation that touched the session.",
  }),
});

/** One stored wide event, with what leads on from it pulled out. */
export const StoredEvent = Schema.Struct({
  action: Schema.optionalKey(
    Schema.String.annotate({
      description: "What the event is of: a function id, or a session's name.",
    })
  ),
  event: Schema.Record(Schema.String, Schema.Unknown).annotate({
    description:
      "The wide event itself, or the fields asked for with `select`.",
  }),
  id: Schema.String,
  outcome: Schema.optionalKey(Schema.String),
  sessions: Schema.optionalKey(Schema.Array(SessionRef)),
  time: Schema.String.annotate({
    description: "When it happened, ISO 8601 in UTC.",
  }),
  trace: Schema.optionalKey(
    Schema.String.annotate({
      description:
        'The trace it belongs to. The whole call chain: engine::traces::tree {"trace_id": …}; every wide event of it: search where traceId equals it.',
    })
  ),
  worker: Schema.optionalKey(Schema.String),
});

const When = (which: string) =>
  Schema.String.annotate({
    description: `${which}: an ISO 8601 time (2026-12-03T14:30:00Z; UTC unless it names a zone; a date alone such as 2026-12-03 is its UTC midnight), or how far back from now (30m, 24h, 7d, 2w).`,
  });

const Stopped = Schema.Literals(["limit", "time"]).annotate({
  description:
    "Why the search stopped before the end of what was asked: `limit` events were found, or the time budget ran out. Absent when everything asked for was looked at.",
});

const Hints = Schema.Array(Schema.String).annotate({
  description:
    "Present when nothing was found and the question may be why: a field no event has (with the fields that look like it), a value that differs only in case, a time window outside what is stored.",
});

const History = {
  incompleteHistory: Schema.optionalKey(Schema.Literal(true)),
  retainedFrom: Schema.optionalKey(
    Schema.NullOr(Schema.String).annotate({
      description:
        "When history may be incomplete, the oldest event still stored in UTC, or null for an empty store.",
    })
  ),
};

const TimeWindow = Schema.Struct({
  from: Schema.optionalKey(Schema.String),
  to: Schema.optionalKey(Schema.String),
}).annotate({
  description:
    "The time window as it was understood, in UTC, when `from` or `to` was given.",
});

export const search = defineFunction({
  title: "Search what happened",
  description:
    'Finds wide events by what is known about them: a field that equals or contains a value, a number in a range, a time window, all combined. Newest first. "What happened to order 1042 yesterday?" is {"where":[{"equals":"1042"}],"from":"<yesterday 00:00>","to":"<today 00:00>"}; failures of one function are {"where":[{"field":"iii.function","equals":"shop::pay"},{"field":"outcome","equals":"failure"}]}. Each event carries its trace id. If from precedes stored history, incompleteHistory and retainedFrom report the gap.',
  error: Schema.Union([InvalidSearch, StoreUnavailable]),
  id: "events::search",
  input: Schema.Struct({
    cursor: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "`next` from an earlier answer: continues that search where it stopped. Send the same where, from and to; a cursor of another search is refused.",
      })
    ),
    from: Schema.optionalKey(When("Only events at or after this time")),
    limit: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ maximum: 200, minimum: 1 })).annotate(
        { description: "How many events to return at most. Default 20." }
      )
    ),
    select: Schema.optionalKey(
      Schema.Array(Schema.String).annotate({
        description:
          "Return only these fields of each event (dotted paths, such as order or error.message) instead of the whole event.",
      })
    ),
    to: Schema.optionalKey(When("Only events before this time")),
    where: Schema.optionalKey(
      Schema.Array(Condition).annotate({
        description:
          "Every condition must hold. Leave it out for the newest events of the time window.",
      })
    ),
  }),
  output: Schema.Struct({
    ...History,
    events: Schema.Array(StoredEvent),
    hints: Schema.optionalKey(Hints),
    next: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "Present when the search stopped early. Pass it as `cursor` to continue with older events.",
      })
    ),
    searchedBackTo: Schema.String.annotate({
      description:
        "How far back this call checked stored events. Compare with window.from and check incompleteHistory for gaps.",
    }),
    stopped: Schema.optionalKey(Stopped),
    tookMs: Schema.Finite,
    window: Schema.optionalKey(TimeWindow),
  }),
  readOnly: true,
});

export const count = defineFunction({
  title: "Count what happened",
  description:
    'Counts the wide events that match, and groups them by a field: "how many failures today" is {"where":[{"field":"outcome","equals":"failure"}],"from":"<today 00:00>"}; "which function fails most" adds "by":"iii.function". Takes the same where, from and to as events::search. If from precedes stored history, incompleteHistory and retainedFrom report the gap.',
  error: Schema.Union([InvalidSearch, StoreUnavailable]),
  id: "events::count",
  input: Schema.Struct({
    by: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "Group the count by this field (a dotted path, such as iii.function or outcome): the answer lists its values, most events first.",
      })
    ),
    cursor: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "`next` from an earlier answer: continues that count where it stopped. Send the same where, from and to, and add the answers up.",
      })
    ),
    from: Schema.optionalKey(When("Only events at or after this time")),
    to: Schema.optionalKey(When("Only events before this time")),
    where: Schema.optionalKey(
      Schema.Array(Condition).annotate({
        description:
          "Every condition must hold. Leave it out to count every event of the time window.",
      })
    ),
  }),
  output: Schema.Struct({
    ...History,
    countedBackTo: Schema.String.annotate({
      description:
        "How far back this call checked stored events. Compare with window.from and check incompleteHistory for gaps.",
    }),
    events: Schema.Int.annotate({
      description: "How many events matched, of those counted.",
    }),
    groups: Schema.optionalKey(
      Schema.Array(
        Schema.Struct({
          events: Schema.Int,
          value: Schema.Union([Schema.String, Schema.Finite]),
        })
      ).annotate({
        description:
          "With `by`: the field's values and how many matching events hold each, most first, 50 at most. Events without the field are in none.",
      })
    ),
    hints: Schema.optionalKey(Hints),
    next: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "Present when the time budget ran out before everything was counted. Pass it as `cursor` and add that answer's counts to these.",
      })
    ),
    otherGroups: Schema.optionalKey(
      Schema.Int.annotate({
        description: "With `by`: how many more values there are than listed.",
      })
    ),
    stopped: Schema.optionalKey(
      Schema.Literals(["time"]).annotate({
        description:
          "Present with `next`: the count covers only the events back to `countedBackTo`.",
      })
    ),
    tookMs: Schema.Finite,
    window: Schema.optionalKey(TimeWindow),
  }),
  readOnly: true,
});

const FieldInfo = Schema.Struct({
  example: Schema.optionalKey(
    Schema.Union([Schema.String, Schema.Finite]).annotate({
      description: "A recent value of the field.",
    })
  ),
  field: Schema.String,
  kind: Schema.Literals(["text", "number", "mixed"]),
  manyValues: Schema.Boolean.annotate({
    description:
      "true when the field holds too many different values to count (an id, a link): search it with a value you know. false when its values are counted; `values` then lists the most common.",
  }),
  stored: Schema.Int.annotate({
    description: "How many values of this field are stored.",
  }),
  values: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        events: Schema.Int,
        value: Schema.Union([Schema.String, Schema.Finite]),
      })
    ).annotate({
      description: "The most common values and how many events hold each.",
    })
  ),
});

export const fields = defineFunction({
  title: "List what can be searched",
  description:
    "Lists the fields the stored wide events have, most used first, each with its most common values: what there is to search by. Call it before events::search when you do not know a field's name or what it holds.",
  error: StoreUnavailable,
  id: "events::fields",
  input: Schema.Struct({
    limit: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ maximum: 500, minimum: 1 })).annotate(
        { description: "How many fields to return at most. Default 100." }
      )
    ),
    matching: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "Only fields whose name contains this, ignoring case: `order` finds order.id and order.total.",
      })
    ),
    values: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ maximum: 100, minimum: 0 })).annotate(
        { description: "How many values to list per field. Default 5." }
      )
    ),
  }),
  output: Schema.Struct({
    events: Schema.Int.annotate({
      description: "How many events are stored.",
    }),
    fields: Schema.Array(FieldInfo),
    more: Schema.Boolean.annotate({
      description:
        "true when more fields match than were returned: narrow with `matching` or raise `limit`.",
    }),
    newest: Schema.optionalKey(Schema.String),
    oldest: Schema.optionalKey(Schema.String),
  }),
  readOnly: true,
});

export const session = defineFunction({
  title: "Follow a session",
  description:
    "Follows a session in both directions: returns the session's own wide event (once the session has ended) and the invocation events that touched it, oldest first, with the ids of the session it continues and of the one that continues it. Takes the session id that every event of events::search carries under `sessions`.",
  error: Schema.Union([InvalidSearch, StoreUnavailable]),
  id: "events::session",
  input: Schema.Struct({
    cursor: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "Pass next with the same session id to continue with older events.",
      })
    ),
    id: Schema.String.annotate({ description: "The session's id." }),
    limit: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ maximum: 200, minimum: 1 })).annotate(
        { description: "How many invocation events at most. Default 100." }
      )
    ),
  }),
  output: Schema.Struct({
    continuedBy: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "The id of the session that continues this one under the same key (a touch arrived while this one was ending). Known once that session has ended too.",
      })
    ),
    continues: Schema.optionalKey(
      Schema.String.annotate({
        description: "The id of the earlier session this one continues.",
      })
    ),
    hints: Schema.optionalKey(Hints),
    invocations: Schema.Array(StoredEvent),
    next: Schema.optionalKey(Schema.String),
    session: Schema.optionalKey(
      StoredEvent.annotate({
        description:
          "The session's own event. Absent while the session is still open, or once it is older than what is kept.",
      })
    ),
    stopped: Schema.optionalKey(Stopped),
  }),
  readOnly: true,
});

const Count = Schema.Int;

/** What the recorder has done since it started. */
export const RecorderCounts = Schema.Struct({
  caughtUp: Schema.Int.annotate({
    description:
      "Events found in the engine's recent logs (read after a start, a reconnect, or when the engine reports it dropped records) that had not arrived live.",
  }),
  dropped: Count.annotate({
    description:
      "Events that arrived and were not stored: more waiting than the recorder holds, or the disk refused a write.",
  }),
  duplicates: Count,
  engineDropped: Schema.optionalKey(
    Schema.Record(Schema.String, Schema.Int).annotate({
      description:
        "What the engine did not deliver to the recorder, by its reason (OVERFLOW, INACTIVE, …), since the observer was created.",
    })
  ),
  lastStored: Schema.optionalKey(Schema.String),
  received: Count,
  removed: Count.annotate({
    description:
      "Events removed for being older or more than the limits allow.",
  }),
  since: Schema.String,
  skipped: Count.annotate({
    description:
      "Records that were not kept: not readable as a wide event, or the worker's own events.",
  }),
  state: Schema.Literals(["starting", "recording", "paused"]),
  stored: Count,
  waiting: Count.annotate({
    description: "Events received and not yet written.",
  }),
});

export const status = defineFunction({
  title: "Check the event store",
  description:
    "Says how much is stored, since when, how close the store is to its limits, and what the recorder has stored, skipped and lost since it started. Read it when a search comes back empty and should not have.",
  error: StoreUnavailable,
  id: "events::status",
  input: Schema.Struct({}),
  output: Schema.Struct({
    limits: Schema.Struct({
      megabytes: Schema.Int,
      retentionDays: Schema.Int,
    }),
    recorder: Schema.optionalKey(RecorderCounts),
    stored: Schema.Struct({
      events: Schema.Int,
      megabytes: Schema.Finite,
      newest: Schema.optionalKey(Schema.String),
      oldest: Schema.optionalKey(Schema.String),
    }),
  }),
  readOnly: true,
});
