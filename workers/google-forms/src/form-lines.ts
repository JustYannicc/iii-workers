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

/** Whether nobody but its editors was given access to the form. */
const isNobody = (who: MayAnswer | null) =>
  who !== null && !who.anyone && who.domains.length === 0 && who.named === 0;

/** Who can open a published form and answer it. */
const whoAnswers = (who: MayAnswer | null, isAmple: boolean) => {
  if (who === null) {
    return "whoever has responder access, which Google did not say,";
  }
  if (who.anyone) {
    return "ANYONE with its link";
  }
  const { domains, named } = who;
  const people = named === 1 ? "person or group" : "people or groups";
  const parts = [
    ...(domains.length === 0
      ? []
      : [
          `everyone at ${domains.map(whole).join(isAmple ? " and at " : ", ")}`,
        ]),
    ...(named === 0
      ? []
      : [`${named} ${people}${isAmple ? " it is shared with" : ""}`]),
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
  says: ({ isAmple, most }) => {
    const called = formCalled(form, most);
    const who = whoAnswers(may_answer_now, isAmple);
    if (!published) {
      return isNobody(may_answer_now)
        ? `Unpublish ${called}: nobody but its editors could answer it, and now nobody can`
        : `Unpublish ${called}: ${who} can no longer open or answer it`;
    }
    // What people are told on a closed form: https://support.google.com/docs/answer/139706
    if (accepting_responses === false) {
      return isAmple
        ? `Publish ${called}, closed: ${who} can open it, but it says that it takes no answers; if its results summary is on, they may see everybody's answers`
        : `Publish ${called}, closed: ${who} can open it, not answer it; they may see all answers if its results summary is on`;
    }
    // Google's API does not show whether the summary is on: https://support.google.com/docs/answer/2839588
    const summary = isAmple
      ? "if its results summary is on, they see everybody's answers"
      : "they see all answers if its results summary is on";
    return `Publish ${called} and take answers: ${who} can open and answer it; ${summary}`;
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
    if (restore === true) {
      return `Take ${form} out of the bin, for everyone who could edit or answer it`;
    }
    // https://support.google.com/drive/answer/2375102 says that others still open a file in the
    // bin; no page says whether people still open a published form there, or answer it.
    const mayBe = published_now !== false;
    if (isAmple) {
      return `Move ${form} to the bin. After 30 days it is deleted for good, for everyone, with its answers; until then others can ${mayBe ? "maybe still open and answer it" : "still open it"}`;
    }
    return `Move ${form} to the bin: ${mayBe ? "others can maybe open and answer it" : "open to others"} until deleted for good in 30 days, with its answers`;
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
