// "What it may do" in an account's menu: what it has, what it could have, and one press to add what
// is ticked. What is only taken out goes off at once, without a trip to the service.
import { Dialog } from "console-blocks/dialog";
import { Button } from "console-blocks/ui/button";
import { useAtomValue } from "iii-effect-ui/react";
import { useState } from "react";
import type { ReactNode } from "react";

import type { Give } from "../actions.ts";
import { namesIn } from "../choices.ts";
import { calledIn } from "../look.ts";
import type { Manage, UsesChange } from "../manage.ts";
import { endsWhenOff, nothingElse } from "../removal.ts";
import { askedLast } from "../state.ts";
import type { AccountRow, Mutable, SuiteRow } from "../suites.ts";
import { useAgentsWay } from "./agents-way.tsx";
import { useReplaceInput } from "./ahead-dialog.tsx";
import { AccountName } from "./covered.tsx";
import { MENU_WORDS } from "./flow.ts";
import { GoesTooLine } from "./goes-too.tsx";
import { ReviewLines, useReview } from "./review.tsx";
import type { Reviewed } from "./review.tsx";
import { SavedInputs, useDeleteInput } from "./saved-inputs.tsx";
import type { App, Given, Use } from "./service.ts";
import { signInFrom } from "./to-connect.ts";
import { UsesList } from "./uses-list.tsx";
import {
  leftOutNow,
  nothingOn,
  signInsGone,
  turnedOff,
  turnedOn,
  untickedFor,
  usesFrom,
} from "./uses.ts";

/** What taking out something the account has does, said before it is saved. */
const TakenOut = ({
  gone,
  none,
  off,
  service,
}: {
  /** The separate sign-ins that are deleted with it, by name. */
  readonly gone: readonly string[];
  readonly none: boolean;
  readonly off: readonly Use[];
  readonly service: string;
}) => {
  if (off.length === 0) {
    return null;
  }
  const names = namesIn(off.map(({ name }) => name));
  const [signIns, are] =
    gone.length === 1 ? ["sign-in", "is"] : ["sign-ins", "are"];
  const deleted =
    gone.length === 0
      ? ""
      : ` The separate ${signIns} for ${namesIn(gone)} ${are} deleted here too.`;
  return (
    <output className="text-pretty">
      {none
        ? "One thing has to stay on. To stop them all, remove the account."
        : `${names} ${off.length === 1 ? "stops" : "stop"} here as soon as you save.${deleted} ${service} may still list iii as allowed. You can change that there.`}
    </output>
  );
};

type Save = (change: UsesChange, close: boolean) => Promise<void>;
type AgentsEdit = ReturnType<typeof useAgentsWay>;

const AgentsControl = ({
  agents: { back, control },
  save,
  saving,
}: {
  readonly agents: AgentsEdit;
  readonly save: Save;
  readonly saving: boolean;
}) =>
  back === undefined ? (
    control
  ) : (
    <div className="flex flex-wrap items-center gap-2">
      {control}
      <Button
        disabled={saving}
        onClick={() => {
          void save({ leftOut: undefined, way: back }, false);
        }}
        size="sm"
        variant="outline"
      >
        Back to normal
      </Button>
    </div>
  );

const UsesFooter = ({
  adds,
  agents,
  blocked,
  closeAfter,
  kept,
  onAdd,
  onClose,
  save,
  saving,
}: {
  readonly adds: boolean;
  readonly agents: AgentsEdit;
  readonly blocked: boolean;
  readonly closeAfter: boolean;
  readonly kept: readonly string[] | undefined;
  readonly onAdd: () => void;
  readonly onClose: () => void;
  readonly save: Save;
  readonly saving: boolean;
}) => {
  const changed =
    kept !== undefined ||
    agents.change !== undefined ||
    agents.unfinished === true;
  return (
    <>
      {(adds || changed) && (
        <Button disabled={saving} onClick={onClose} variant="ghost">
          Cancel
        </Button>
      )}
      {adds && !changed ? (
        <Button disabled={agents.blocked || saving} onClick={onAdd}>
          Sign in to add
        </Button>
      ) : (
        <Button
          disabled={blocked || saving || (changed && agents.blocked)}
          onClick={() => {
            if (!changed) {
              onClose();
              return;
            }
            // Leave the ticks in place for the next press, Sign in to add.
            void save({ leftOut: kept, way: agents.change }, closeAfter);
          }}
        >
          {changed ? "Save" : "Done"}
        </Button>
      )}
    </>
  );
};

export const UsesDialog = ({
  app,
  give,
  logo,
  manage,
  onClose,
  onTurnOn,
  problem,
  row,
  suite,
}: {
  /** The app the account signs in through. */
  readonly app: App | undefined;
  readonly give: Give;
  readonly logo: ReactNode;
  readonly manage: Manage;
  readonly onClose: () => void;
  /** What the last try at the service said. */
  readonly problem: string | null;
  /** Signs the account in for what was ticked, leaving out the rest. */
  readonly onTurnOn: (given: Given, reviewed: Reviewed) => void;
  readonly row: AccountRow;
  readonly suite: SuiteRow;
}) => {
  const last = useAtomValue(askedLast).get(suite.id)?.input;
  const uses = usesFrom(suite, row);
  // Only a sign-in the page takes to the provider itself asks for several, and the key a declared
  // service keeps is asked about for each.
  const oneAtATime = suite.providerTab !== true || suite.declared !== undefined;
  const [leftOut, setLeftOut] = useState(() => untickedFor(suite, row, last));
  const agents = useAgentsWay(suite, row, leftOut);
  const [saving, setSaving] = useState(false);
  const [remaining, setRemaining] = useState<string>();
  const turnsOn = turnedOn(uses, leftOut);
  const given: Mutable<Given> = { asked: {}, leftOut, turnsOn };
  if (app !== undefined && app.outdated !== true) {
    given.app = app.ref;
  }
  const off = turnedOff(uses, leftOut);
  // What goes off is saved first: a sign-in started beside it would ask for it once more.
  const adds = turnsOn.length > 0 && off.length === 0;
  const none = nothingOn(suite, uses, leftOut);
  const kept = adds ? undefined : leftOutNow(suite, row, leftOut);
  // With nothing left on it cannot be saved, so there is nothing to ask.
  const goesToo = useAtomValue(
    none
      ? nothingElse
      : endsWhenOff(
          suite,
          row,
          off.map(({ id }) => id)
        )
  );
  const reviewed = useReview(
    suite,
    adds ? signInFrom(suite, row, given).input : undefined
  );
  const { onDelete, question, stayed } = useDeleteInput({
    logo,
    manage,
    row,
    suite,
  });
  const { dialog, onReplace } = useReplaceInput({
    give,
    logo,
    problem,
    row,
    suite,
  });
  const inPlace = question ?? dialog;
  if (inPlace !== undefined) {
    return inPlace;
  }
  const save = async (change: UsesChange, close: boolean) => {
    setSaving(true);
    const answer = await manage.saveUses(suite, row, change);
    setSaving(false);
    setRemaining(answer.remaining);
    if (!answer.saved || (close && answer.remaining === undefined)) {
      onClose();
    }
  };
  return (
    <Dialog
      description={<AccountName called={calledIn(suite, row)} />}
      footer={
        <UsesFooter
          adds={adds}
          agents={agents}
          blocked={none || goesToo.asking}
          closeAfter={turnsOn.length === 0}
          kept={kept}
          onAdd={() => {
            onClose();
            onTurnOn(given, reviewed);
          }}
          onClose={onClose}
          save={save}
          saving={saving}
        />
      }
      logo={logo}
      onClose={onClose}
      open
      title={MENU_WORDS.uses}
    >
      {uses.some(({ fixed }) => fixed === undefined) && (
        <p className="text-pretty">Untick what iii should not use.</p>
      )}
      <ReviewLines app={app} reviewed={reviewed} row={row} suite={suite} />
      <UsesList
        leftOut={leftOut}
        onChange={(next) => {
          const added = leftOut.find((id) => !next.includes(id));
          setLeftOut(
            oneAtATime && added !== undefined
              ? uses.map(({ id }) => id).filter((id) => id !== added)
              : next
          );
        }}
        uses={uses}
      />
      <AgentsControl agents={agents} save={save} saving={saving} />
      {remaining !== undefined && <output>{remaining}</output>}
      <TakenOut
        gone={signInsGone(row, leftOut)}
        none={none}
        off={off}
        service={suite.name}
      />
      <GoesTooLine {...goesToo} />
      {row.saved !== undefined && (
        <SavedInputs
          inputs={row.saved}
          onDelete={onDelete}
          onReplace={onReplace}
          stayed={stayed}
          suite={suite}
        />
      )}
    </Dialog>
  );
};
