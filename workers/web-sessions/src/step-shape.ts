/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What a run is made of: where a step acts, what it reads, the steps themselves, and whether
// the run reads or writes. Declarative on purpose, so the boundary can be checked.
import { Schema } from "effect";

export const Path = Schema.String.check(
  Schema.isPattern(/^\/[^\s#]*$/u)
).annotate({
  description:
    "A path on the site's first origin, starting with /. One that holds a control character such as a line break is refused, as it is or percent-encoded, and so is a name with a % before 00 to 1F, such as 90%10.",
});
export const Method = Schema.Literals([
  "GET",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
]);

/** Where on the page a step acts: a CSS selector, or the visible text of a control or link. */
export const Target = Schema.Union([
  Schema.Struct({ css: Schema.NonEmptyString }),
  Schema.Struct({ text: Schema.NonEmptyString }),
]).annotate({
  description:
    "A CSS selector ({css}) or the visible text of a button, link or label ({text}). The first visible match is used.",
});
export type Target = typeof Target.Type;

/** One value read off the page. */
export const Field = Schema.Struct({
  attr: Schema.optionalKey(
    Schema.NonEmptyString.annotate({
      description:
        "An attribute to read instead of the text, such as href. An attribute is what the page was sent with: a form control's state now is `prop`",
    })
  ),
  prop: Schema.optionalKey(
    Schema.Literals(["checked", "value", "selected"]).annotate({
      description:
        "A form control's live state instead of the text: whether a switch or box is checked now, a field's value now, whether an option is selected now (as true, false or the text), not the default the page was sent with. A preview that reads one is the step right before the commit",
    })
  ),
  css: Schema.NonEmptyString.annotate({
    description:
      "Where the value is, relative to the item when `each` is given",
  }),
});
export type Field = typeof Field.Type;

const Name = Schema.String.check(
  Schema.isPattern(/^[A-Za-z][A-Za-z0-9_]{0,62}$/u)
).annotate({ description: "The key the step's result is returned under" });
const Timeout = Schema.Int.check(
  Schema.isBetween({ maximum: 60_000, minimum: 100 })
);

/**
 * One step, as a person would take it. Declarative on purpose: a step cannot read cookies,
 * storage or anything the site did not show, and every address it reaches is checked against
 * the site's declared paths.
 */
/** What a read or a preview takes: a name, where to read and which fields. */
const Reading = {
  as: Name,
  each: Schema.optionalKey(
    Schema.NonEmptyString.annotate({
      description:
        "A CSS selector for repeated items: the result is a list, one record per item",
    })
  ),
  fields: Schema.Record(Schema.String, Field),
};

/** Marks the one step that makes a write happen: the order button, send, book. */
const Commits = {
  commits: Schema.optionalKey(
    Schema.Literal(true).annotate({
      description:
        "This step makes the write happen (place the order, send). A failure before it means nothing was done; a failure once it has acted is MaybeDone: read the site back before trying again",
    })
  ),
  prepares: Schema.optionalKey(
    Schema.Literal(true).annotate({
      description:
        "This step acts before the commit, and so before the person approves: it builds what the commit acts on (a cart, a form) and changes only what the person alone sees. It never spends, sends, deletes for good, or holds anything another person sees (a seat, a message, a reservation). Every acting step before the commit says so",
    })
  ),
};

export const Step = Schema.Union([
  Schema.Struct({
    commits: Schema.optionalKey(
      Schema.Literal(true).annotate({
        description:
          "Opening this page is what makes the write happen (a confirmation link the site sends): it counts as acting, as the commit, and no run opens it, since nothing compares the address with what the person approved: click the link on the page that shows it instead. A go is never a preparing step",
      })
    ),
    do: Schema.Literal("go"),
    path: Path,
  }),
  Schema.Struct({
    commits: Schema.optionalKey(Schema.Never),
    do: Schema.Literal("fragment"),
    fragment: Schema.String.annotate({
      description:
        "A declared fragment without #, such as home/dashboard. Opens the current address by GET with only its fragment changed",
    }),
    prepares: Schema.optionalKey(Schema.Never),
  }),
  Schema.Struct({ ...Commits, do: Schema.Literal("click"), target: Target }),
  Schema.Struct({
    ...Commits,
    do: Schema.Literal("fill"),
    target: Target,
    value: Schema.String,
  }),
  Schema.Struct({
    ...Commits,
    do: Schema.Literal("choose"),
    option: Schema.String.annotate({
      description: "The option's value or label",
    }),
    target: Target,
  }),
  Schema.Struct({
    ...Commits,
    do: Schema.Literal("press"),
    key: Schema.Literals(["Enter", "Tab", "Escape", "ArrowDown", "ArrowUp"]),
  }),
  Schema.Struct({
    do: Schema.Literal("wait"),
    gone: Schema.optionalKey(
      Schema.Boolean.annotate({ description: "Wait until it is gone instead" })
    ),
    target: Target,
    timeout_ms: Schema.optionalKey(Timeout),
  }),
  Schema.Struct({ ...Reading, do: Schema.Literal("read") }),
  Schema.Struct({
    ...Reading,
    do: Schema.Literal("preview"),
    act: Schema.optionalKey(
      Schema.NonEmptyString.annotate({
        description:
          "The field that reads the button's text for a single approved click. The site's acts lists the spellings for the approved function",
      })
    ),
    total: Schema.optionalKey(
      Schema.Struct({
        amount: Schema.NonEmptyString.annotate({
          description: "The field that holds the amount",
        }),
        currency: Schema.NonEmptyString.annotate({
          description:
            "The field that holds the currency; the same field as amount when the page shows them together",
        }),
      }).annotate({
        description:
          "Which of this preview's fields are what the person pays in total, in a preview without each. A spend's approval needs exactly one preview with a total, and the approved facts carry it",
      })
    ),
    recipient: Schema.optionalKey(
      Schema.NonEmptyString.annotate({
        description:
          "The field that says to whom it goes, in a preview without each. A send's approval needs exactly one preview with a recipient, published or act",
      })
    ),
    published: Schema.optionalKey(
      Schema.Struct({
        content: Schema.Array(Schema.NonEmptyString)
          .check(Schema.isMinLength(1))
          .annotate({
            description:
              "The fields that hold what is published, as it will read once committed (a headline, a post's text)",
          }),
        audience: Schema.optionalKey(
          Schema.NonEmptyString.annotate({
            description:
              "The field that says who can see it, when the page shows that; otherwise the service worker states it in approvedWrite's audience",
          })
        ),
      }).annotate({
        description:
          "For a send with no single recipient: which of this preview's fields are what is published, and who can see it, in a preview without each. A send's approval needs exactly one preview with a recipient, published or act",
      })
    ),
    removed: Schema.optionalKey(
      Schema.Array(Schema.NonEmptyString)
        .check(Schema.isMinLength(1))
        .annotate({
          description:
            "The fields that say what is deleted for good (its name, its date), in a preview without each. A deletion's approval needs exactly one preview with removed, and the approved facts carry it",
        })
    ),
  }).annotate({
    description:
      "Reads what the person is to approve. A write without approval stops before the commit. With approval the page must match the approved facts or the registered button words",
  }),
  Schema.Struct({
    css: Schema.NonEmptyString.annotate({ description: "Where the text is" }),
    do: Schema.Literal("expect"),
    equals: Schema.optionalKey(
      Schema.Boolean.annotate({
        description: "The whole text, not a part of it",
      })
    ),
    text: Schema.NonEmptyString.annotate({
      description:
        "What the page must say there before the run goes on, such as the price the person agreed to; case and spacing aside",
    }),
  }).annotate({
    description:
      "Stops the run with NotAsAgreed when the page says something else: put it before the step that commits",
  }),
  Schema.Struct({
    ...Commits,
    as: Name,
    body: Schema.optionalKey(Schema.Json),
    do: Schema.Literal("json"),
    method: Method,
    path: Path,
  }),
]).annotate({
  description:
    "go to a path, open a fragment, click, fill, choose, press, wait for something, read fields off the page, or call one of the site's own JSON endpoints from the page",
});
export type Step = typeof Step.Type;

/** The step marked as the one that commits a write, if any. */
/** Fields that must read the same on every matching element, including an act’s button. */
export const termFields = (step: Step): string[] =>
  step.do === "preview"
    ? [
        ...new Set(
          [
            step.act,
            step.total?.amount,
            step.total?.currency,
            step.recipient,
            ...(step.published?.content ?? []),
            step.published?.audience,
            ...(step.removed ?? []),
          ].filter((name) => name !== undefined)
        ),
      ]
    : [];

export const commitsAt = (steps: readonly Step[]): number[] =>
  steps.flatMap((step, index) =>
    "commits" in step && step.commits ? [index] : []
  );

/**
 * Whether a step acts on the site rather than looking at it: a click, a key press, typing,
 * picking an option, a call that is not a GET, or a page opened as the commit. A run's effect is
 * read from its steps, never from what the caller says it is. Opening a page, a GET call and a
 * download otherwise count as looking: a go marked commits says that opening
 * the page changes something, and no run opens it (see `unreadRequest`).
 */
export const acts = (step: Step): boolean =>
  step.do === "click" ||
  step.do === "press" ||
  step.do === "fill" ||
  step.do === "choose" ||
  (step.do === "json" && step.method !== "GET") ||
  (step.do === "go" && step.commits === true);

/**
 * The first step, from the commit on, that sends a request of its own instead of acting on the page
 * the person's facts were read from: nothing compares what it sends with what they approved. A json
 * call that is not a GET, or an address whose opening is the commit.
 */
export const unreadRequest = (steps: readonly Step[]): number | undefined => {
  const [commit = steps.length] = commitsAt(steps);
  const at = steps.findIndex(
    (step, index) =>
      index >= commit &&
      ((step.do === "json" && step.method !== "GET") ||
        (step.do === "go" && step.commits === true))
  );
  return at === -1 ? undefined : at;
};

/**
 * The person's approval of a write, as person-approval's proof carries it, put on the run by the
 * kit's approvedWrite (never by hand): the function they approved, the arguments they approved,
 * and what each preview must show, rebuilt from those arguments. web-sessions checks it before
 * anything is sent and goes past each preview only if the page reads exactly what it says.
 */
export const Approval = Schema.Struct({
  act_digest: Schema.optionalKey(
    Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/u)).annotate({
      description:
        "For an act only, the kit's digest of this write and the approved function's button spellings. Checked against the registered site",
    })
  ),
  account: Schema.NonEmptyString.annotate({
    description:
      "The account the approval is for: a run as another account is refused before anything is sent",
  }),
  arguments: Schema.Json.annotate({
    description: "The arguments the person approved, as the proof carries them",
  }),
  audience: Schema.optionalKey(
    Schema.NonEmptyString.annotate({
      description:
        "Who can see what a send publishes, where the page does not show it: one of the arguments",
    })
  ),
  contract: Schema.Struct({
    id: Schema.NonEmptyString,
    on_behalf: Schema.Literals([
      "spends",
      "sends",
      "acts_physically",
      "deletes_for_good",
    ]),
  }).annotate({
    description:
      "The function the person approved, one of the calling worker's own, and its mark",
  }),
  origin: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "The origin the write was approved for, the site's first when left out: a run on another is refused before anything is sent",
    })
  ),
  nonce: Schema.String.check(Schema.isPattern(/^[0-9a-f]{32}$/u)).annotate({
    description:
      "Spent right before the commit acts: the write runs once, and a run with one already spent is refused with nothing done",
  }),
  shows: Schema.Record(Schema.String, Schema.Json).annotate({
    description:
      "What each preview must read, by its `as`: facts among the approved arguments",
  }),
});
export type Approval = typeof Approval.Type;

/** Whether a run only reads, or changes something in the person's name, and what. */
export const Intent = Schema.Union([
  Schema.Literal("read"),
  Schema.Struct({
    approval: Schema.optionalKey(Approval),
    write: Schema.NonEmptyString.annotate({
      description:
        "Exactly what will happen, as a person would confirm it: 'Order 3 items for USD 42.10, delivery Friday'",
    }),
  }),
]);
export type Intent = typeof Intent.Type;
