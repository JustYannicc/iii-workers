// One way into a service, with what the page knows of its last sign-in and what it lends the row.
import type { ReactNode } from "react";

import type { Opener } from "../sign-in-tab.ts";
import type { Action, SuiteRow } from "../suites.ts";
import type { Waiting } from "../waiting.ts";

/** What the page knows of the suite's last sign-in, and what it lends the row. */
export interface PageKnows {
  /** What the person can press when its sign-in is blocked from outside the page; runs `onPress`. */
  readonly blockedAction: ((onPress: () => void) => ReactNode) | null;
  /** The last sign-in click that went to iii's browser. */
  readonly clickedHere: Action | undefined;
  /** Whether that one was refused or ran out: the next goes to a tab of its own. */
  readonly fallen: boolean;
  /** Whether the lists are not this visit's yet: nothing that changes something can be pressed. */
  readonly locked?: boolean;
  readonly openTab: () => Opener;
  /** Whether the lists are being read again now. */
  readonly reading?: boolean;
  /** The sign-in that waits, to start it again. */
  readonly retry: Action | undefined;
}

export interface Entrance {
  /** For a website whose sign-in the person says is done; none where iii notices by itself. */
  readonly onContinue: (() => void) | undefined;
  /** Whether the suite's sign-in is opening now. */
  readonly opening: boolean;
  readonly page: PageKnows;
  readonly problem: string | null;
  readonly suite: SuiteRow;
  readonly wait: Waiting | undefined;
}
