// The page: add a word with what it is heard as, approve or reject what devices and agents
// suggested, and remove words. The console draws the frame (PageShell, its header with split and
// close); inside it, Dashboard Blocks from console-blocks, drawn inside `Blocks`. State is the
// atoms in state.ts, wired straight into each control.
import { PageHeader, PageMain, PageShell } from "@iii-dev/console-ui";
import type { PageRenderProps } from "@iii-dev/console-ui";
import { BlockMessage } from "console-blocks/blocks/block-state";
import { FormSection } from "console-blocks/blocks/forms";
import { Tag } from "console-blocks/blocks/tag";
import { Blocks } from "console-blocks/react";
import { Button } from "console-blocks/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "console-blocks/ui/card";
import { Field, FieldDescription, FieldLabel } from "console-blocks/ui/field";
import { Input } from "console-blocks/ui/input";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { failureOf } from "iii-effect-ui";
import {
  LastUpdate,
  PageScroll,
  useAtom,
  useAtomRefresh,
  useAtomValue,
  useStanding,
  useUnsaved,
} from "iii-effect-ui/react";
import { BookA, CircleAlert } from "lucide-react";
import { useEffect } from "react";

import type { ListedEntry as Entry } from "../../src/contracts.ts";
import { keyOf } from "../../src/entries.ts";
import {
  addWord,
  approveWord,
  entries,
  heardAs,
  phrases,
  removeWord,
  word,
} from "./state.ts";

/** What a failed call says, for the person. */
const Failed = ({
  result,
  title,
}: {
  readonly result: AsyncResult.AsyncResult<unknown, Error>;
  readonly title: string;
}) =>
  AsyncResult.isFailure(result) ? (
    <BlockMessage
      description={failureOf(result)?.message ?? "Something failed."}
      icon={<CircleAlert />}
      title={title}
      tone="error"
    />
  ) : null;

/** The add form: the word, and what a recogniser hears instead. */
const AddWord = ({ setDirty }: Pick<PageRenderProps, "setDirty">) => {
  const [typed, setTyped] = useAtom(word);
  const [heard, setHeard] = useAtom(heardAs);
  useUnsaved(setDirty, `${typed}${heard}`.trim() !== "");
  const [added, addIt] = useAtom(addWord);
  // The fields empty once the word is in, and keep what was typed when it was refused.
  useEffect(() => {
    if (AsyncResult.isSuccess(added) && !added.waiting) {
      setTyped("");
      setHeard("");
    }
  }, [added, setHeard, setTyped]);
  return (
    <Card>
      <CardHeader>
        <CardTitle>Add a word</CardTitle>
        <CardDescription>
          Words you add here are yours at once: dictation replaces what it hears
          with them, and speech says them as you say.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (typed.trim() === "") {
              return;
            }
            addIt({ replaces: phrases(heard), word: typed.trim() });
          }}
        >
          <FormSection description="As it is spelled." title="Word">
            <Field>
              <FieldLabel className="sr-only" htmlFor="dictionary-word">
                Word
              </FieldLabel>
              <Input
                autoComplete="off"
                disabled={added.waiting}
                id="dictionary-word"
                onChange={(event) => {
                  setTyped(event.target.value);
                }}
                value={typed}
              />
            </Field>
          </FormSection>
          <FormSection
            description="What dictation hears instead."
            title="Heard as"
          >
            <Field>
              <FieldLabel className="sr-only" htmlFor="dictionary-heard">
                Heard as
              </FieldLabel>
              <Input
                autoComplete="off"
                disabled={added.waiting}
                id="dictionary-heard"
                onChange={(event) => {
                  setHeard(event.target.value);
                }}
                value={heard}
              />
              <FieldDescription>Separate phrases with commas.</FieldDescription>
            </Field>
          </FormSection>
          <div className="flex justify-end">
            <Button
              disabled={added.waiting || typed.trim() === ""}
              type="submit"
            >
              Add
            </Button>
          </div>
          <Failed result={added} title="Not added" />
        </form>
      </CardContent>
    </Card>
  );
};

const usageText = (uses: number | null) => {
  if (uses === null) {
    return "Use count unavailable";
  }
  return uses === 1 ? "Used once" : `Used ${uses} times`;
};

/**
 * An entry's languages in words. A suggestion that names none keeps the word's languages on
 * approve when the person has the word, else it is every language's; an empty list, and an active
 * entry without any, is every language.
 */
const languagesText = (entry: Entry, wordIsActive: boolean) => {
  if (entry.languages === undefined) {
    // Approving one for a word the person does not have yet makes it every language's.
    return entry.status === "suggested" && wordIsActive
      ? "keeps the word's languages"
      : "every language";
  }
  return entry.languages.length === 0
    ? "every language"
    : entry.languages.join(", ");
};

/** One entry: its word, what it replaces, and the buttons for it. */
const Row = ({
  entry,
  fresh,
  wordIsActive,
}: {
  readonly entry: Entry;
  /** Whether the list was read in this visit: only then may its buttons act on it. */
  readonly fresh: boolean;
  readonly wordIsActive: boolean;
}) => {
  const [approving, approveIt] = useAtom(approveWord);
  const [removing, removeIt] = useAtom(removeWord);
  // One answer at a time: a second click before the first answers would find nothing to act on.
  const locked = !fresh || approving.waiting || removing.waiting;
  const suggested = entry.status === "suggested";
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 border-b py-2 last:border-b-0">
      <div className="flex min-w-0 flex-col gap-1">
        <span className="font-medium break-words">{entry.word}</span>
        <span className="text-muted-foreground text-sm break-words">
          {entry.replaces.length === 0
            ? "Replaces nothing"
            : `Replaces ${entry.replaces.join(", ")}`}
          {entry.say?.respell === undefined
            ? ""
            : ` · Said ${entry.say.respell}`}
          {entry.say?.ipa === undefined ? "" : ` · /${entry.say.ipa}/`}
          {` · ${languagesText(entry, wordIsActive)}`}
        </span>
      </div>
      <div className="flex items-center gap-2">
        {suggested ? (
          <Tag>{entry.source}</Tag>
        ) : (
          <Tag>{usageText(entry.uses)}</Tag>
        )}
        {suggested ? (
          <Button
            disabled={locked}
            onClick={() => {
              approveIt({ word: entry.word });
            }}
            size="sm"
          >
            Approve
          </Button>
        ) : null}
        <Button
          disabled={locked}
          onClick={() => {
            removeIt({ status: entry.status, word: entry.word });
          }}
          size="sm"
          variant="outline"
        >
          {suggested ? "Reject" : "Remove"}
        </Button>
      </div>
    </li>
  );
};

/** A list of entries under a title, or a line saying there are none. */
const Section = ({
  active,
  description,
  empty,
  fresh,
  rows,
  title,
}: {
  /** The words the person has, as `keyOf` gives them. */
  readonly active: ReadonlySet<string>;
  readonly description: string;
  readonly empty: string;
  readonly fresh: boolean;
  readonly rows: readonly Entry[];
  readonly title: string;
}) => (
  <Card>
    <CardHeader>
      <CardTitle>{title}</CardTitle>
      <CardDescription>{description}</CardDescription>
    </CardHeader>
    <CardContent>
      {rows.length === 0 ? (
        <p className="text-muted-foreground text-sm">{empty}</p>
      ) : (
        <ul className="flex flex-col">
          {rows.map((entry) => (
            <Row
              entry={entry}
              fresh={fresh}
              key={`${entry.status}:${entry.word}`}
              wordIsActive={active.has(keyOf(entry.word))}
            />
          ))}
        </ul>
      )}
    </CardContent>
  </Card>
);

/** The list, split into suggestions and words, as dictionary::list gives it. */
const Lists = () => {
  const result = useAtomValue(entries);
  const [approved] = useAtom(approveWord);
  const [removed] = useAtom(removeWord);
  const fresh = useStanding(result).kind === "fresh";
  const last = AsyncResult.value(result);
  if (Option.isNone(last)) {
    return AsyncResult.isFailure(result) ? (
      <Failed result={result} title="The dictionary could not be read" />
    ) : (
      <p className="text-muted-foreground text-sm">Reading the dictionary…</p>
    );
  }
  const { entries: all, version } = last.value;
  const active = new Set(
    all
      .filter((entry) => entry.status === "active")
      .map((entry) => keyOf(entry.word))
  );
  return (
    <>
      <Failed result={approved} title="Not approved" />
      <Failed result={removed} title="Not removed" />
      <Section
        active={active}
        description="Learned by your devices and agents. Approve them to have them applied."
        empty="Nothing waits for you."
        fresh={fresh}
        rows={all.filter((entry) => entry.status === "suggested")}
        title="Suggestions"
      />
      <Section
        active={active}
        description={`Version ${version}. Dictation, spelling checks and speech use these.`}
        empty="No words yet."
        fresh={fresh}
        rows={all.filter((entry) => entry.status === "active")}
        title="Your words"
      />
    </>
  );
};

/** Says when the words are from an earlier visit. */
const Age = () => {
  const result = useAtomValue(entries);
  return <LastUpdate onRetry={useAtomRefresh(entries)} result={result} />;
};

export const Page = ({ onRequestClose, setDirty }: PageRenderProps) => (
  <PageShell>
    <PageHeader
      description="Your words, for dictation, spelling and speech"
      icon={<BookA size={16} />}
      onClose={onRequestClose}
      title="Dictionary"
    />
    <PageMain>
      <PageScroll label="Dictionary">
        <Age />
        <Blocks>
          <div className="@container mx-auto flex w-full max-w-3xl flex-col gap-4 p-4">
            <AddWord setDirty={setDirty} />
            <Lists />
          </div>
        </Blocks>
      </PageScroll>
    </PageMain>
  </PageShell>
);
