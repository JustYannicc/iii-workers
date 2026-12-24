// The lines a person approves about a form as a whole: who can open it, edit it or loses it.
import { quoted, whole } from "./words.ts";
import type { Line } from "./words.ts";

interface OnForm {
  readonly account?: string | undefined;
  readonly title_now: string;
}

/** A form as the person knows it. */
export const formCalled = (title: string, most: number) =>
  title === ""
    ? "the Google Form without a title"
    : `the Google Form ${quoted(title, most)}`;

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
  title_now,
}: OnForm & {
  readonly accepting_responses?: boolean | undefined;
  readonly may_answer_now: MayAnswer | null;
  readonly published: boolean;
}): Line => ({
  account,
  says: ({ most }) => {
    const form = formCalled(title_now, most);
    const who = whoAnswers(may_answer_now);
    if (!published) {
      return `Unpublish ${form}: ${who} can no longer open or answer it`;
    }
    return accepting_responses === false
      ? `Publish ${form}, closed: ${who} can open it, but it takes no answers`
      : `Publish ${form} and take answers: ${who} can open and answer it`;
  },
});

const PUBLISHED = {
  false: "",
  null: ", perhaps published,",
  true: ", published,",
};

export const trashLine = ({
  account,
  name_now,
  published_now,
  restore,
}: {
  readonly account?: string | undefined;
  readonly name_now: string;
  readonly published_now: boolean | null;
  readonly restore?: boolean | undefined;
}): Line => ({
  account,
  says: ({ most }) => {
    const form = `the Google Form ${quoted(name_now, most)}${PUBLISHED[`${published_now}`]}`;
    return restore === true
      ? `Take ${form} out of the bin, for everyone who could edit or answer it`
      : `Move ${form} to the bin, for its editors and those who answer it too: after 30 days it is deleted for good, with its answers`;
  },
});

/** Whom a form is shared with. */
const sharedWith = (input: {
  readonly domain?: string | undefined;
  readonly email?: string | undefined;
  readonly type: "anyone" | "domain" | "group" | "user";
}) => {
  if (input.type === "anyone") {
    return "ANYONE with the link";
  }
  return input.type === "domain"
    ? `everyone at ${whole(input.domain ?? "")}`
    : `${input.type === "group" ? "the group " : ""}${whole(input.email ?? "")}`;
};

export const shareLine = (input: {
  readonly account?: string | undefined;
  readonly domain?: string | undefined;
  readonly email?: string | undefined;
  readonly message?: string | undefined;
  readonly name_now: string;
  readonly notify?: boolean | undefined;
  readonly role: "editor" | "responder";
  readonly type: "anyone" | "domain" | "group" | "user";
}): Line => ({
  account: input.account,
  says: ({ most }) => {
    const form = `the Google Form ${quoted(input.name_now, most)}`;
    if (input.role === "responder") {
      return `Let ${sharedWith(input)} answer ${form}: not possible here yet, so this will be refused`;
    }
    const mails = input.type === "user" || input.type === "group";
    const mail =
      input.notify === false
        ? "Google emails nobody"
        : `Google emails them${input.message === undefined ? "" : ` with ${quoted(input.message, most)}`}`;
    return `Let ${sharedWith(input)} edit ${form} and read everyone's answers${mails ? `. ${mail}` : ""}`;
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
