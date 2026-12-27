// The lines a person approves about a form as a whole: who can open it, edit it or loses it.
import { between, inWords } from "google-suite/words";
import {
  address,
  approvalLine,
  count,
  cutName,
  exact,
  line,
  nothing,
} from "person-approval/line";
import type { Said } from "person-approval/line";

interface OnForm {
  readonly account?: string | undefined;
  readonly id: string;
  readonly title_now: string;
}

/** How a form's id ends, as its link shows it: two forms can be called the same. */
const ending = (id: string) => line`(${exact(`…${id.slice(-6)}`)})`;

/** A form as the person knows it: how its name begins, and how its id ends. */
export const formCalled = ({
  id,
  title_now,
}: Pick<OnForm, "id" | "title_now">) =>
  line`the Google Form ${title_now === "" ? line`without a title` : cutName(title_now)} ${ending(id)}`;

/** The same as a file in Drive, whose name is never cut. */
const fileCalled = ({
  id,
  name_now,
}: {
  readonly id: string;
  readonly name_now: string;
}) => line`the Google Form ${exact(name_now)} ${ending(id)}`;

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
    return line`whoever it is shared with, which Google did not say,`;
  }
  if (who.anyone) {
    return line`ANYONE with its link`;
  }
  const { domains, named } = who;
  const parts = [
    ...(domains.length === 0
      ? []
      : [
          line`everyone at ${between(domains.map(address), isAmple ? line` and at ` : line`, `)}`,
        ]),
    ...(named === 0
      ? []
      : [
          line`${count(named, "person or group", "people or groups")}${isAmple ? line` it is shared with` : nothing}`,
        ]),
  ];
  return parts.length === 0
    ? line`nobody but its editors yet`
    : between(parts, line` and `);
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
}) =>
  inWords(
    (isAmple) => {
      const called = formCalled(form);
      const who = whoAnswers(may_answer_now, isAmple);
      if (!published) {
        return isNobody(may_answer_now)
          ? line`Unpublish ${called}: nobody but its editors could answer it, and now nobody can`
          : line`Unpublish ${called}: ${who} can no longer answer it`;
      }
      // What people are told on a closed form: https://support.google.com/docs/answer/139706
      if (accepting_responses === false) {
        return isAmple
          ? line`Publish ${called}, closed: ${who} can open it, but it says that it takes no answers; if its results summary is on, they may see everybody's answers`
          : line`Publish ${called}, closed: ${who} can open it, not answer it; they may see all answers if its results summary is on`;
      }
      // Google's API does not show whether the summary is on: https://support.google.com/docs/answer/2839588
      const summary = isAmple
        ? line`if its results summary is on, they see everybody's answers`
        : line`they see all answers if its results summary is on`;
      return line`Publish ${called} and take answers: ${who} can open and answer it; ${summary}`;
    },
    { account }
  );

const PUBLISHED = {
  false: nothing,
  null: line`, perhaps published,`,
  true: line`, published,`,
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
}) =>
  inWords(
    (isAmple) => {
      const form = line`${fileCalled(file)}${PUBLISHED[`${published_now}`]}`;
      if (restore === true) {
        return line`Take ${form} out of the bin, for everyone who could edit or answer it`;
      }
      // https://support.google.com/drive/answer/2375102 says that others still open a file in the
      // bin; no page says whether people still open a published form there, or answer it.
      const mayBe = published_now !== false;
      if (isAmple) {
        return line`Move ${form} to the bin. After 30 days it is deleted for good, for everyone, with its answers; until then others can ${mayBe ? line`maybe still open and answer it` : line`still open it`}`;
      }
      return line`Move ${form} to the bin: ${mayBe ? line`others can maybe open and answer it` : line`open to others`} until deleted for good in 30 days, with its answers`;
    },
    { account }
  );

/** What a call that is not offered yet would do, and that nobody needs to decide on it. */
export const plannedLine =
  (does: Said) =>
  ({
    account,
    id,
  }: {
    readonly account?: string | undefined;
    readonly id: string;
  }) =>
    approvalLine(
      line`${does} (the Google Form ${exact(id)}): not possible here yet, so this will be refused`,
      { account }
    );
