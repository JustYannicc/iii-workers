// A sign-in that is open while no dialog shows it, said on the service's row: a website's, whose
// page is in iii's browser beside this one where a dialog would cover it, and any other after the
// page was drawn anew. A website's is read from what connect keeps, so it is there in every window.
import { useContext, useState } from "react";
import type { ReactNode } from "react";

import type { Start } from "../actions.ts";
import { ReadinessContext, goesHere } from "../here.ts";
import { accountAt } from "../look.ts";
import type { Manage } from "../manage.ts";
import { useOneSend } from "../one-send.ts";
import type { AccountRow, Action, SuiteRow } from "../suites.ts";
import type { Waiting } from "../waiting.ts";
import type { Entrance } from "./entrance.ts";
import { surelyOwnApp } from "./flow.ts";
import { serviceFrom } from "./from-rows.ts";
import type { Service } from "./service.ts";
import { StripButtons } from "./strip-buttons.tsx";
import { Checking, WaitingStep } from "./waiting-step.tsx";

/** The sign-in to start in this one's place. */
const overOf = (
  website: boolean,
  row: AccountRow | undefined,
  wait: Waiting | undefined,
  retry: Action | undefined
): Action | undefined => {
  if (website) {
    return row?.openSignIn?.over ?? row?.again;
  }
  return wait?.code === undefined
    ? retry
    : { input: wait.code.asked, kind: "sign-in" };
};

/**
 * Starts the same sign-in in a private tab, for another account than the one iii's browser is signed
 * in with: nothing where it cannot open so, or did. Where it goes is asked again, as for any start.
 */
const usePrivately = (
  {
    opening,
    page,
    suite,
    wait,
  }: Pick<Entrance, "opening" | "page" | "suite" | "wait">,
  onStart: Start
): (() => void) | undefined => {
  const readiness = useContext(ReadinessContext);
  const [pressed, setPressed] = useState(false);
  const clicked = page.clickedHere;
  if (
    pressed ||
    opening ||
    // Until connect has made its link, there is nothing a private tab could take the place of.
    wait?.attempt === undefined ||
    clicked === undefined ||
    !goesHere(readiness, suite, clicked, "private")
  ) {
    return;
  }
  const { first: _first, ...same } = clicked;
  return () => {
    setPressed(true);
    onStart(suite, same, "private");
  };
};

/** Starts the sign-in over, where it can be. */
const startOver = (
  { page, suite }: Pick<Entrance, "page" | "suite">,
  row: AccountRow | undefined,
  wait: Waiting | undefined,
  onStart: Start
): (() => void) | undefined => {
  const website = suite.takes === "web";
  const over = overOf(website, row, wait, page.retry);
  return over === undefined || suite.cannotStart !== undefined
    ? undefined
    : () => {
        onStart(suite, over, website ? "here" : "tab");
      };
};

/** Whose sign-in it is, for a screen reader: the account too where there are several. */
const whichOf = (suite: SuiteRow, row: AccountRow | undefined): string =>
  row === undefined || suite.accounts.length < 2
    ? suite.name
    : accountAt(suite, row);

/** What the person does when the page does not notice by itself. */
const FinishWords = ({
  checking,
  ends,
}: {
  readonly checking: boolean;
  /** Whether Cancel ends it. */
  readonly ends: boolean;
}) => (
  <p className="text-muted-foreground text-pretty">
    {checking
      ? "If the tab asks for something else, do that and press I'm signed in again."
      : "If it stays here after you signed in, press I'm signed in."}
    {!ends && " To give up, leave it: it ends by itself."}
  </p>
);

/** Bringing the sign-in of the person's own browser instead, where the site takes one. */
const offered = (
  { ownBrowser }: Service,
  checking: boolean,
  onPress: () => void
) => (checking || ownBrowser === undefined ? undefined : onPress);

const Strip = ({
  children,
  manage,
  onCancel,
  onContinue,
  onOwnBrowser,
  onStart,
  opening,
  page,
  row,
  suite,
  wait,
}: Pick<Entrance, "onContinue" | "opening" | "page" | "suite" | "wait"> & {
  /** What else there is to say of it. */
  readonly children?: ReactNode;
  readonly manage: Manage;
  readonly onCancel: () => void;
  readonly onOwnBrowser: () => void;
  readonly onStart: Start;
  /** Its account, once the lists have it. */
  readonly row: AccountRow | undefined;
}) => {
  const { busy, inFlight, send } = useOneSend();
  const service = serviceFrom(suite);
  const privately = usePrivately({ opening, page, suite, wait }, onStart);
  const open = row?.openSignIn;
  const { openTab } = manage;
  const tab = openTab === undefined ? undefined : open?.tab;
  const checking = busy || wait?.checking === true;
  // A connect that does not say which sign-in is open cannot end it: only its time does.
  const ends = open === undefined || open.id !== undefined;
  const finishOpen =
    open === undefined || row === undefined
      ? undefined
      : () => {
          if (!inFlight()) {
            void send(async () => {
              await manage.finishSignIn(suite, row);
            });
          }
        };
  // Only while connect waits to be told.
  const finish = onContinue ?? finishOpen;
  return (
    <div className="flex flex-col items-start gap-2 rounded-xl border p-3">
      {checking ? (
        <Checking />
      ) : (
        <WaitingStep
          cameBack={wait?.cameBack === true}
          code={wait?.code}
          key={wait?.attempt}
          openTab={page.openTab}
          ownApp={surelyOwnApp(service)}
          service={service}
        />
      )}
      {finish !== undefined && <FinishWords checking={checking} ends={ends} />}
      <StripButtons
        busy={busy}
        onCancel={ends && !checking ? onCancel : undefined}
        onFinish={finish}
        onOpen={
          tab === undefined
            ? undefined
            : () => {
                openTab?.(tab);
              }
        }
        onOwnBrowser={offered(service, checking, onOwnBrowser)}
        onPrivate={checking ? undefined : privately}
        open={open}
        onStartOver={
          checking ? undefined : startOver({ page, suite }, row, wait, onStart)
        }
        which={whichOf(suite, row)}
      />
      {children}
    </div>
  );
};

export const OpenBeside = ({
  children,
  going,
  manage,
  onCancel,
  onContinue,
  onOwnBrowser,
  onStart,
  opening,
  page,
  suite,
  wait: shown,
}: Pick<Entrance, "onContinue" | "opening" | "page" | "suite"> & {
  /** Beside the page's own wait. */
  readonly children?: ReactNode;
  /**
   * The accounts that are being removed: an open sign-in of theirs offers nothing. The others keep
   * the numbers they have beside them.
   */
  readonly going: readonly string[];
  readonly manage: Manage;
  readonly onCancel: (row: AccountRow | undefined) => void;
  /** Hands over the sign-in of the person's own browser in the place of the open one. */
  readonly onOwnBrowser: (row: AccountRow | undefined) => void;
  readonly onStart: Start;
  /** The page's wait, unless a dialog shows it. */
  readonly wait: Waiting | undefined;
}) => {
  const isGoing = (account: string | undefined) =>
    account !== undefined && going.includes(account);
  const wait = isGoing(shown?.account) ? undefined : shown;
  const waited =
    wait === undefined
      ? undefined
      : suite.accounts.find(({ account }) => account === wait.account);
  const others = suite.accounts.filter(
    (row) =>
      row !== waited && row.openSignIn !== undefined && !isGoing(row.account)
  );
  const shared = { manage, onStart, opening, page, suite };
  return (
    <>
      {wait !== undefined && (
        <Strip
          {...shared}
          onCancel={() => {
            onCancel(waited);
          }}
          onContinue={onContinue}
          onOwnBrowser={() => {
            onOwnBrowser(waited);
          }}
          row={waited}
          wait={wait}
        >
          {children}
        </Strip>
      )}
      {others.map((row) => (
        <Strip
          {...shared}
          key={row.account}
          onCancel={() => {
            onCancel(row);
          }}
          onContinue={undefined}
          onOwnBrowser={() => {
            onOwnBrowser(row);
          }}
          row={row}
          wait={undefined}
        />
      ))}
    </>
  );
};
