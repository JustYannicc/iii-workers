// Changes of a page or a post that is there: its text, its title, where it stands and whose it is. An
// edit can also publish a draft or bring something back from the trash, and then says which text goes out.
import {
  cut,
  exact,
  namesGiven,
  quoted,
  someone,
  textAt,
  valueAt,
  whole,
  words,
} from "atlassian";
import type { Given, LineOf, Show } from "atlassian";

import { kept } from "../before.ts";
import { isFormatting, losing as losingWords, lost } from "../formatting.ts";
import { firstOf, lacks, sameId } from "../lacks.ts";
import type { Check } from "../lacks.ts";
import { asks, has, idAt, known } from "../names/reads.ts";
import {
  formattingNow,
  holdsNow,
  storedIn,
  storedNames,
  storedSaid,
  textNow,
  withStored,
} from "../names/stored.ts";
import type { Written } from "../names/stored.ts";
import { PLACES, parentTitle, read, saying, titled } from "../names/things.ts";
import { bodyText, formattingIn } from "../texts.ts";
import { wherever } from "../written.ts";
import { MAILS, STATUSES, aTitle, oneBody, the } from "./pages.ts";
import type { ConfluenceMarks } from "./refusing.ts";

const VERSION = {
  "body.version.message": words("noting"),
  "body.version.number": exact("as version"),
} satisfies Readonly<Record<string, Show>>;

const NEXT_VERSION = lacks(
  "body.version.number",
  "has to be one more than the version the text was made from, or 1 for a draft"
);

/** A page as a line names it; a blog post has no place it could come back to. */
export const PAGE = "page";
const IN_THE_TRASH = new Set(["deleted", "trashed"]);
/** What an edit does to a page that is not simply published now. */
const from = (now: string, given: Given) => {
  const toDraft = textAt(given, "body", "status") === "draft";
  if (IN_THE_TRASH.has(now)) {
    return "Bring back from the trash";
  }
  if (now === "archived") {
    return "Change, though archived,";
  }
  if (now === "draft") {
    return toDraft ? "Change the draft of" : "Publish the draft of";
  }
  return toDraft
    ? "Turn into a draft, DELETING any with others' text,"
    : "Change";
};
/** The states a line has words for; a page in any other is not changed. */
const KNOWN = ["archived", "current", "deleted", "draft", "trashed"];
export const statusSaid: Check = (given) => {
  const now = textAt(given, "names", "status");
  return now === undefined || KNOWN.includes(now)
    ? undefined
    : `names.status has to be one of ${KNOWN.join(", ")}`;
};
export const statusNow = (kind: Written) =>
  saying(
    `Its status now, as confluence::${kind === "page" ? "pages" : "blogposts"}::get answers it: current, draft, archived or trashed.`,
    read(kind),
    ({ status }) => known(status)
  );

/** How a call says a new text: whether it has one, and what that has beside paragraphs. */
interface Texts {
  readonly has: (given: Given) => boolean;
  readonly formatting: (given: Given) => readonly string[] | undefined;
}
/** The text a call gives, in storage format; undefined when it gives none, or another format. */
const textOfBody = (given: Given) =>
  textAt(given, "body", "body", "representation") === "storage"
    ? textAt(given, "body", "body", "value")
    : undefined;
export const BODY: Texts = {
  formatting: (given) => formattingIn(valueAt(given, "body", "body")),
  has: has("body.body.value"),
};
const hasBody = BODY.has;

/** Whether a call puts another text in place of one: not from the trash, whose own comes back. */
const replacesText = (texts: Texts) => (given: Given) =>
  texts.has(given) && !IN_THE_TRASH.has(textAt(given, "names", "status") ?? "");
/** Refuses a new text whose call does not say what the old one had beside paragraphs. */
export const formattingSaid =
  (texts: Texts = BODY): Check =>
  (given) =>
    replacesText(texts)(given) &&
    (valueAt(given, "names", "formatting") === undefined ||
      !isFormatting(namesGiven(given, "formatting")))
      ? "names.formatting has to be what reading it answers as formatting, [] for nothing: what the new text loses of it is said"
      : undefined;
/** What a new text no longer has of the old one, for a line. */
export const losing = (
  texts: Texts,
  call: Pick<LineOf<string>, "counted" | "given" | "most">
) => {
  const { given } = call;
  const gone = replacesText(texts)(given)
    ? losingWords(
        lost(namesGiven(given, "formatting"), texts.formatting(given) ?? []),
        call
      )
    : [];
  return gone.length === 0 ? "" : `, LOSING ${gone.join(", ")}`;
};
/** What to do about a change of a text that no line can show. */
const IN_STEPS =
  "do less at once: leave out account and site where they are the default, and let a new text that drops many kinds of things go in two steps, some of them in each";
const ONE_AFTER_THE_OTHER =
  "do one after the other: first the new owner or place with the text it has, then the new text";
/** The same for this call: what goes in steps is what it changes. */
const steps = (given: Given) => {
  if (IN_THE_TRASH.has(textAt(given, "names", "status") ?? "")) {
    return "a person brings it back in Confluence, from the space's trash";
  }
  return has("body.ownerId")(given) || has("body.parentId")(given)
    ? ONE_AFTER_THE_OTHER
    : IN_STEPS;
};

/**
 * Whether a call puts out the text that is stored: publishing a draft without a text of its own, and
 * bringing a page back from the trash, which Atlassian does with the old text whatever is sent.
 */
const sendsStored =
  (hasText: (given: Given) => boolean) =>
  (given: Given): boolean => {
    const now = textAt(given, "names", "status") ?? "";
    return (
      IN_THE_TRASH.has(now) ||
      (now === "draft" &&
        !hasText(given) &&
        textAt(given, "body", "status") !== "draft")
    );
  };
/**
 * Whether a call has to carry the text that is stored: when it goes out, and when a draft gets
 * another. A draft has no versions to tell a colleague's change by, so its text is held instead.
 */
const holdsStored =
  (hasText: (given: Given) => boolean) =>
  (given: Given): boolean =>
    sendsStored(hasText)(given) ||
    (textAt(given, "names", "status") === "draft" && hasText(given));

/** Whether a call changes nothing but the status: anything else would be said and not done. */
const isStatusOnly = (given: Given) => {
  const title = textAt(given, "body", "title") ?? textAt(given, "title");
  return (
    (title === undefined || title === textAt(given, "names", "title")) &&
    ["createdAt", "ownerId", "parentId"].every(
      (field) => valueAt(given, "body", field) === undefined
    )
  );
};
/** Refuses an edit whose stored text nobody was shown, or that changes what comes from the trash. */
const goesOut: Check = firstOf(
  storedSaid(holdsStored(hasBody), sendsStored(hasBody)),
  (given) =>
    IN_THE_TRASH.has(textAt(given, "names", "status") ?? "") &&
    ((hasBody(given) && textOfBody(given) !== storedIn(given)) ||
      !isStatusOnly(given))
      ? "what is in the trash comes back with its old text and title only: give those, names.stored and names.title, no other owner, parent or date, and change it afterwards. A page may come back at the top of its space, so more people may see it"
      : undefined
);

/** What every change of a page or a post names, whoever wrote its function. */
export const changed = (
  kind: Written,
  ids: readonly string[],
  texts: Texts
) => ({
  ...titled(read(kind), ids),
  formatting: formattingNow(
    `confluence::${kind === "page" ? "pages" : "blogposts"}::get`,
    (given, at) => textNow(at, kind, idAt(given, "id")),
    replacesText(texts)
  ),
  holds: holdsNow(kind, texts.has),
  status: statusNow(kind),
});
const edited = (kind: Written) => ({
  ...changed(kind, ["body.id", "id"], BODY),
  ...storedNames(kind, holdsStored(hasBody)),
});
/** Where a page may land that comes back, and whom that lets in; the same in fewer words where it counts. */
const atTheTop = ({ counted }: Pick<LineOf<string>, "counted">) =>
  counted
    ? ", maybe atop its space, seen by more people"
    : ", maybe at the top of its space, so more people may see it";
export const editing = (
  what: string,
  said: readonly string[] = ["body.id", "body.status", "id"],
  texts: Texts = BODY
) => ({
  counts: true,
  said,
  tooMuch: steps,
  says: (call: LineOf<string>) => {
    const does = from(call.name("status"), call.given);
    const quiet = textAt(call.given, "body", "status") === "draft";
    const now = call.name("status");
    const isBack = IN_THE_TRASH.has(now);
    const over = now === "draft" || isBack ? "" : ", over any open draft";
    // By hand Atlassian puts it there, without what its old place kept from others; of its API it does
    // not say: https://support.atlassian.com/confluence-cloud/docs/delete-restore-or-purge-a-page/
    const place = isBack && what === PAGE ? atTheTop(call) : "";
    return `${does} ${the(what, call)}${place}${quiet ? "" : `, ${MAILS}${over}`}${withStored(call, sendsStored(hasBody)(call.given))}${losing(texts, call)}`;
  },
});

const KEPT = ["title", "status", "parentId", "ownerId", "createdAt", "version"];
export const contentNow = (kind: Written, field = "id") =>
  kept(
    (at, given) =>
      wherever(PLACES[kind], (state) =>
        at.send({
          method: "GET",
          params: { id: idAt(given, field), place: PLACES[kind] },
          path: `${at.v2}/{place}/{id}`,
          query: state,
        })
      ),
    KEPT
  );

/** How a new text or title shows; not of what comes from the trash, whose own the line says already. */
const unlessBack =
  (show: Show): Show =>
  (value, call) =>
    IN_THE_TRASH.has(call.name("status")) ? "" : show(value, call);
const TITLE_AND_TEXT = {
  "body.body": unlessBack(bodyText("text", true)),
  "body.title": unlessBack(words("titled", whole)),
};

/** Atlassian documents that something comes back from the trash as current, and nothing of a draft. */
const backAsCurrent: Check = (given) =>
  IN_THE_TRASH.has(textAt(given, "names", "status") ?? "") &&
  textAt(given, "body", "status") === "draft"
    ? "body.status has to be current: what is in the trash does not come back as a draft"
    : undefined;

const anEdit = firstOf(
  sameId("id", "body.id"),
  STATUSES,
  statusSaid,
  oneBody,
  lacks(
    "body.body",
    "has to be the text: Confluence replaces title and text together"
  ),
  NEXT_VERSION,
  backAsCurrent,
  goesOut,
  formattingSaid()
);

/** A new title alone never publishes a draft, nor brings anything back. */
const renamed: Check = (given) => {
  const now = textAt(given, "names", "status") ?? "";
  return IN_THE_TRASH.has(now) ||
    (now === "draft" && textAt(given, "body", "status") !== "draft")
    ? `it is ${now} now, and this changes a title only: confluence::api::update-page puts it out, showing its text`
    : undefined;
};

export const edits: ConfluenceMarks = {
  "api::update-blog-post": {
    asks: asks<string>({
      also: { ...TITLE_AND_TEXT, ...VERSION, "body.createdAt": exact("dated") },
      ...editing("blog post"),
      names: edited("blog-post"),
    }),
    before: contentNow("blog-post"),
    mark: "sends",
    refusedFor: anEdit,
    why: "Everyone who reads it sees the change, and who watches it is mailed.",
    without: { "body.spaceId": "Atlassian moves no post to another space" },
  },
  "api::update-page": {
    asks: asks<string>({
      also: {
        ...TITLE_AND_TEXT,
        ...VERSION,
        "body.ownerId": someone("owned by"),
        "body.parentId": (value, { most, name }) =>
          value === null
            ? undefined
            : `moved with all under it to ${quoted(name("parent"), most)} and its restrictions`,
      },
      ...editing(PAGE),
      names: { ...edited("page"), parent: parentTitle() },
      people: ["body.ownerId"],
    }),
    before: contentNow("page"),
    mark: "sends",
    refusedFor: anEdit,
    why: "Everyone who reads it sees the change, and who watches it is mailed.",
    without: {
      "body.spaceId":
        "Atlassian moves no page to another space here: confluence::api-v1::move-page does",
    },
  },
  "api::update-page-title": {
    asks: asks({
      names: { ...titled(read("page")), status: statusNow("page") },
      said: ["body.status", "body.title", "id"],
      says: (call) =>
        `Rename ${the(call.text("body.status") === "draft" ? "draft of" : `${call.name("status") === "archived" ? "archived " : ""}page`, call)} to ${cut(call.text("body.title"), call.most, whole)}${call.text("body.status") === "draft" ? "" : `, ${MAILS}`}`,
    }),
    before: contentNow("page"),
    mark: "sends",
    refusedFor: firstOf(aTitle, STATUSES, statusSaid, renamed),
    why: "Everyone sees the new title.",
  },
};
