// The lines a person approves about a form as a whole: who can open it, edit it or loses it.
import { quoted, whole } from "./words.ts";
import type { Line } from "./words.ts";

interface OnForm {
  readonly account?: string | undefined;
  readonly id: string;
  readonly title_now: string;
}

/** How a form's id ends, as its link shows it: two forms can be called the same. */
const ending = (id: string) => `(…${id.slice(-6)})`;

/** A form as the person knows it: what it is called, and how its id ends. */
export const formCalled = (
  { id, title_now }: Pick<OnForm, "id" | "title_now">,
  most: number
) =>
  `the Google Form ${title_now === "" ? "without a title" : quoted(title_now, most)} ${ending(id)}`;

/** The same as a file in Drive, whose name is never cut. */
const fileCalled = ({
  id,
  name_now,
}: {
  readonly id: string;
  readonly name_now: string;
}) => `the Google Form ${whole(name_now)} ${ending(id)}`;

export interface MayAnswer {
  readonly anyone: boolean;
  readonly domains: readonly string[];
  readonly named: number;
}

/** Who can open a published form and answer it. */
const whoAnswers = (who: MayAnswer | null) => {
  if (who === null) {
    return "whoever has responder access, which Google did not say,";
  }
  if (who.anyone) {
    return "ANYONE with its link";
  }
  const parts = [
    ...who.domains.map((domain) => `everyone at ${whole(domain)}`),
    ...(who.named === 0
      ? []
      : [
          `${who.named} ${who.named === 1 ? "person or group" : "people or groups"} it is shared with`,
        ]),
  ];
  return parts.length === 0
    ? "nobody but its editors yet"
    : parts.join(" and ");
};

export const publishLine = ({
  accepting_responses,
  account,
  may_answer_now,
  published,
  ...form
}: OnForm & {
  readonly accepting_responses?: boolean | undefined;
  readonly may_answer_now: MayAnswer | null;
  readonly published: boolean;
}): Line => ({
  account,
  says: ({ most }) => {
    const called = formCalled(form, most);
    const who = whoAnswers(may_answer_now);
    if (!published) {
      return `Unpublish ${called}: ${who} can no longer open or answer it`;
    }
    return accepting_responses === false
      ? `Publish ${called}, closed: ${who} can open it, but it takes no answers`
      : `Publish ${called} and take answers: ${who} can open and answer it`;
  },
});

const PUBLISHED = {
  false: "",
  null: ", perhaps published,",
  true: ", published,",
};

export const trashLine = ({
  account,
  published_now,
  restore,
  ...file
}: {
  readonly account?: string | undefined;
  readonly id: string;
  readonly name_now: string;
  readonly published_now: boolean | null;
  readonly restore?: boolean | undefined;
}): Line => ({
  account,
  says: ({ isAmple }) => {
    const form = `${fileCalled(file)}${PUBLISHED[`${published_now}`]}`;
    return restore === true
      ? `Take ${form} out of the bin, for everyone who could edit or answer it`
      : `Move ${form} to the bin, for ${isAmple ? "its editors and those who answer it too" : "everyone"}: after 30 days it is deleted for good, with its answers`;
  },
});

/** What a call that is not offered yet would do, and that nobody needs to decide on it. */
export const plannedLine =
  (does: string) =>
  ({
    account,
    id,
  }: {
    readonly account?: string | undefined;
    readonly id: string;
  }): Line => ({
    account,
    says: () =>
      `${does} (the Google Form ${whole(id)}): not possible here yet, so this will be refused`,
  });
