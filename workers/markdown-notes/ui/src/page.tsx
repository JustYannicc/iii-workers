// The page: every note with who changed it last, and for one of them its versions, what each said,
// and the button that brings it back. The console draws the frame; inside it, Dashboard Blocks from
// console-blocks. State is the atoms in state.ts.
import { PageHeader, PageMain, PageShell } from "@iii-dev/console-ui";
import type { PageRenderProps } from "@iii-dev/console-ui";
import { BlockMessage } from "console-blocks/blocks/block-state";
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
import { Input } from "console-blocks/ui/input";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { failureOf } from "iii-effect-ui";
import {
  LastUpdate,
  PageScroll,
  useAtom,
  useAtomRefresh,
  useAtomSet,
  useAtomValue,
  useStanding,
} from "iii-effect-ui/react";
import { ArrowLeft, CircleAlert, NotebookText } from "lucide-react";

import type { Known, Version } from "../../src/contract/page.ts";
import {
  bringVersionBack,
  chosen,
  matching,
  MOST,
  notes,
  opened,
  sayChecked,
  textOf,
  versionOf,
  versionsOf,
  wanted,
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

const WHEN = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

type Made = Pick<Version, "by" | "name" | "time">;

/** Who made a change, and when. A change in the folder itself has no name to give. */
const madeBy = ({ by, name, time }: Made) =>
  `${by === "folder" ? "In the folder" : name}, ${WHEN.format(new Date(time))}`;

const Row = ({ note }: { readonly note: Known }) => {
  const choose = useAtomSet(chosen);
  const open = useAtomSet(opened);
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 border-b py-2 last:border-b-0">
      <div className="flex min-w-0 flex-col gap-1">
        <span className="font-medium break-words">{note.path}</span>
        <span className="text-muted-foreground text-sm break-words">
          {madeBy(note)}
        </span>
      </div>
      <div className="flex items-center gap-2">
        {note.deleted ? <Tag>Deleted</Tag> : null}
        <Button
          onClick={() => {
            open(undefined);
            choose(note.id);
          }}
          size="sm"
          variant="outline"
        >
          {note.versions === 1 ? "1 version" : `${note.versions} versions`}
        </Button>
      </div>
    </li>
  );
};

const Notes = () => {
  const result = useAtomValue(notes);
  const [typed, setTyped] = useAtom(wanted);
  const last = AsyncResult.value(result);
  if (Option.isNone(last)) {
    return AsyncResult.isFailure(result) ? (
      <Failed result={result} title="The notes could not be read" />
    ) : (
      <p className="text-muted-foreground text-sm">Reading the notes…</p>
    );
  }
  const found = matching(last.value.notes, typed);
  const shown = found.slice(0, MOST);
  return (
    <Card>
      <CardHeader>
        <CardTitle>Notes</CardTitle>
        <CardDescription>
          The last changed first. Every change is kept, whoever made it.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <Input
          aria-label="Find a note by its name"
          autoComplete="off"
          onChange={(event) => {
            setTyped(event.target.value);
          }}
          placeholder="Find a note by its name"
          value={typed}
        />
        {shown.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            {typed.trim() === "" ? "No notes yet." : "No note has that name."}
          </p>
        ) : (
          <ul className="flex flex-col">
            {shown.map((note) => (
              <Row key={note.id} note={note} />
            ))}
          </ul>
        )}
        {found.length > shown.length ? (
          <p className="text-muted-foreground text-sm">
            {`${found.length - shown.length} more. Type part of a name to find one.`}
          </p>
        ) : null}
      </CardContent>
    </Card>
  );
};

/** What the note said in one version. */
const Said = ({ version }: { readonly version: string }) => {
  const result = useAtomValue(textOf(version));
  const last = AsyncResult.value(result);
  if (Option.isNone(last)) {
    return AsyncResult.isFailure(result) ? (
      <Failed result={result} title="This version could not be read" />
    ) : (
      <p className="text-muted-foreground text-sm">Reading…</p>
    );
  }
  const { text } = last.value;
  return text === null ? (
    <p className="text-muted-foreground text-sm">
      This is no text, or too long to show. It can still be brought back.
    </p>
  ) : (
    <pre className="bg-muted max-h-96 overflow-auto rounded-md p-3 text-sm break-words whitespace-pre-wrap">
      {text === "" ? "(empty)" : text}
    </pre>
  );
};

const VersionRow = ({
  fresh,
  id,
  path,
  version,
}: {
  /** Whether the list was read in this visit: only then may its button act on it. */
  readonly fresh: boolean;
  readonly id: string;
  /** Where the note is now. */
  readonly path: string;
  readonly version: Version;
}) => {
  const [shown, show] = useAtom(opened);
  const [bringing, bring] = useAtom(bringVersionBack);
  const isShown = shown === version.commit;
  return (
    <li className="flex flex-col gap-2 border-b py-2 last:border-b-0">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-col gap-1">
          <span className="break-words">{madeBy(version)}</span>
          {version.path === path ? null : (
            <span className="text-muted-foreground text-sm break-words">
              {`Then called ${version.path}`}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          {version.now ? <Tag>Now</Tag> : null}
          {version.erased ? (
            <Tag>Erased</Tag>
          ) : (
            <Button
              aria-expanded={isShown}
              onClick={() => {
                show(isShown ? undefined : version.commit);
              }}
              size="sm"
              variant="outline"
            >
              {isShown ? "Hide" : "Show"}
            </Button>
          )}
          {version.same || version.erased ? null : (
            <Button
              disabled={!fresh || bringing.waiting}
              onClick={() => {
                bring({ commit: version.commit, id });
              }}
              size="sm"
            >
              Bring back
            </Button>
          )}
        </div>
      </div>
      {isShown ? <Said version={versionOf(id, version.commit)} /> : null}
    </li>
  );
};

/** Whether the person has checked the note as it is now, and the button that says so. */
const Checked = ({
  commit,
  fresh,
  id,
  isChecked,
}: {
  /** The version they see: one that came since has to be looked at first. */
  readonly commit: string;
  readonly fresh: boolean;
  readonly id: string;
  readonly isChecked: boolean;
}) => {
  const [saying, say] = useAtom(sayChecked);
  return isChecked ? (
    <Tag>You have checked this</Tag>
  ) : (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-muted-foreground text-sm">
        Not checked by you since its last change.
      </span>
      <Button
        disabled={!fresh || saying.waiting}
        onClick={() => {
          say({ commit, id });
        }}
        size="sm"
        variant="outline"
      >
        I have checked this
      </Button>
    </div>
  );
};

const Versions = ({ id }: { readonly id: string }) => {
  const result = useAtomValue(versionsOf(id));
  const choose = useAtomSet(chosen);
  const [brought] = useAtom(bringVersionBack);
  const [said] = useAtom(sayChecked);
  const fresh = useStanding(result).kind === "fresh";
  const last = AsyncResult.value(result);
  return (
    <>
      <div>
        <Button
          onClick={() => {
            choose(undefined);
          }}
          size="sm"
          variant="ghost"
        >
          <ArrowLeft />
          All notes
        </Button>
      </div>
      <Failed result={brought} title="Not brought back" />
      <Failed result={said} title="Not marked as checked" />
      {Option.isNone(last) ? (
        <>
          <Failed result={result} title="The versions could not be read" />
          {AsyncResult.isFailure(result) ? null : (
            <p className="text-muted-foreground text-sm">
              Reading the versions…
            </p>
          )}
        </>
      ) : (
        <Card>
          <CardHeader>
            <CardTitle className="break-words">{last.value.path}</CardTitle>
            <CardDescription>
              {last.value.deleted === null
                ? "Bringing a version back makes a new one, so nothing is lost."
                : `Deleted: ${madeBy(last.value.deleted)}. Bring a version back and the note is there again.`}
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            {last.value.checked === null ? null : (
              <Checked
                commit={last.value.versions[0]?.commit ?? ""}
                fresh={fresh}
                id={id}
                isChecked={last.value.checked}
              />
            )}
            <ul className="flex flex-col">
              {last.value.versions.map((version) => (
                <VersionRow
                  fresh={fresh}
                  id={id}
                  key={version.commit}
                  path={last.value.path}
                  version={version}
                />
              ))}
            </ul>
          </CardContent>
        </Card>
      )}
    </>
  );
};

/** Says when what is shown is from an earlier visit. */
const Age = () => {
  const result = useAtomValue(notes);
  return <LastUpdate onRetry={useAtomRefresh(notes)} result={result} />;
};

const Body = () => {
  const id = useAtomValue(chosen);
  return id === undefined ? <Notes /> : <Versions id={id} />;
};

export const Page = ({ onRequestClose }: PageRenderProps) => (
  <PageShell>
    <PageHeader
      description="Every note with its versions, and the way back to each"
      icon={<NotebookText size={16} />}
      onClose={onRequestClose}
      title="Notes"
    />
    <PageMain>
      <PageScroll label="Notes">
        <Age />
        <Blocks>
          <div className="@container mx-auto flex w-full max-w-3xl flex-col gap-4 p-4">
            <Body />
          </div>
        </Blocks>
      </PageScroll>
    </PageMain>
  </PageShell>
);
