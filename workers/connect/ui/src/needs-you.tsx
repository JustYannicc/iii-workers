// The list at the top of the page (ends-list.tsx), in its place. Sign in again there starts what the
// account's own row starts, through the same functions, inside the same click. Each way of signing in
// has a part here that draws nothing and holds that start; an account whose row offers no sign-in now
// is shown on its row, which says why.
import { useAtomSet, useAtomValue } from "iii-effect-ui/react";
import {
  useContext,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import type { Ref } from "react";

import { keySend } from "./actions.ts";
import type { Give, Start } from "./actions.ts";
import { pasteKey, startReplacing } from "./declared.ts";
import { useSettledPress } from "./double-press.ts";
import { askingOf, endKey } from "./ends-accounts.ts";
import type { ListedEnd } from "./ends-accounts.ts";
import { EndsList } from "./ends-list.tsx";
import type { EndsAccount } from "./ends-words.ts";
import { ReadinessContext, goesHere } from "./here.ts";
import { sentFor, useKeySheet } from "./key-sheet.tsx";
import { accountTitle, reconnectPlace } from "./look.ts";
import { useMcpActions } from "./mcp-account-actions.ts";
import type { OpenTab } from "./mcp-account-actions.ts";
import { connectable } from "./mcp-accounts.ts";
import { useRowDialogs } from "./row-dialogs.ts";
import { KeySheet } from "./sheets.tsx";
import { problems } from "./state.ts";
import { driveOf, phases } from "./steps-state.ts";
import { IDLE, inProgress, signInOf, startable } from "./steps.ts";

/** Where the list can take the person on the page. */
export interface Reach {
  /** Shows the row a service's accounts are on and focuses it, then does `next`. */
  readonly show: (service: string, next?: () => void) => void;
  /** The same, unless the person has put the focus somewhere else since. */
  readonly follow: (service: string) => void;
  /** Opens the Needs attention tab. */
  readonly handleMore: () => void;
}

/** What the page does for the rows, handed to the parts here as it is to them. */
export interface RowWays {
  readonly give: Give;
  readonly onStart: Start;
  readonly openTab: OpenTab;
  /** Why each service's last try did not go through, as its row says it. */
  readonly said: Readonly<Record<string, string>>;
}

type From<K extends ListedEnd["from"]> = Extract<
  ListedEnd,
  { readonly from: K }
>;

interface PartProps<K extends ListedEnd["from"]> {
  readonly at: From<K>;
  /** Starts the sign-in, for the list's click to call. */
  readonly renew: Ref<() => void>;
  readonly show: (next?: () => void) => void;
  readonly ways: RowWays;
}

/** A sign-in on a consent page, by code, or on the service's own website. */
const SignInPart = ({
  at: { checking, row, suite },
  renew,
  show,
  ways: { give, onStart },
}: PartProps<"suite">) => {
  const readiness = useContext(ReadinessContext);
  const { confirm } = useRowDialogs();
  useImperativeHandle(renew, () => () => {
    const { again } = row;
    const { inMenu, onRow } = reconnectPlace(suite, row);
    if (again === undefined || checking || !(inMenu || onRow)) {
      show();
      return;
    }
    void startReplacing(
      suite,
      again,
      suite.providerTab === true || goesHere(readiness, suite, again, "here"),
      async (title) =>
        await confirm({
          confirmLabel: "Replace",
          description: "This sign-in's key takes its place.",
          title,
          tone: "danger",
        }),
      async (account, service) => await give.consent(suite, account, service),
      (action) => {
        onStart(suite, action);
      }
    );
  });
  return null;
};

/** A key: the same form as on the account's row, over that row. */
const KeyPart = ({
  at: { row, suite },
  renew,
  show,
  ways: { give, said },
}: PartProps<"suite">) => {
  const { confirm } = useRowDialogs();
  const problem = said[suite.id] ?? null;
  const sheet = useKeySheet(suite, problem);
  useImperativeHandle(renew, () => () => {
    // The row first, so closing the form leaves the person there.
    show(sheet.handleOpen);
  });
  const action = reconnectPlace(suite, row).byKey ? "reconnect" : "replace";
  return (
    <KeySheet
      site={row.keySite}
      onLink={async (key) => {
        await pasteKey(
          suite,
          key,
          async (title) =>
            await confirm({
              confirmLabel: "Replace",
              description: "This key takes its place.",
              title,
              tone: "danger",
            }),
          async (account, service) =>
            await give.consent(suite, account, service),
          async (sent) => {
            await give.linkKey(suite, sentFor(action, row.account, sent));
          },
          row.account
        );
        sheet.answered();
      }}
      onOpenChange={sheet.handleOpenChange}
      open={sheet.open}
      pending={give.pending(keySend(suite))}
      problem={problem}
      suite={suite}
      target={{ action, title: accountTitle(row).title }}
    />
  );
};

/** A sign-in the service's own worker takes the person through, on its row. */
const StepPart = ({
  at: { account, step },
  renew,
  show,
}: PartProps<"step">) => {
  const phase = useAtomValue(phases)[step.id] ?? IDLE;
  const drive = useAtomSet(driveOf(step.id));
  useImperativeHandle(renew, () => () => {
    // As its row: a live login is never replaced, nor a sign-in under way.
    if (
      !startable(step) ||
      account.status === "connected" ||
      inProgress(phase) ||
      signInOf(phase) !== undefined
    ) {
      show();
      return;
    }
    drive({ account: account.account, kind: "start" });
  });
  return null;
};

/** An MCP server's account. */
const McpPart = ({
  at: { account, row, service },
  renew,
  show,
  ways: { openTab },
}: PartProps<"mcp">) => {
  const { confirm } = useRowDialogs();
  const { actions, busy, said } = useMcpActions({
    accounts: row.accounts,
    checking: false,
    confirm,
    onStart: undefined,
    openTab,
    service,
  });
  const setProblems = useAtomSet(problems);
  const failed = said?.failed === true ? said : undefined;
  const told = useRef(failed);
  const from = useRef<Element>(null);
  useEffect(() => {
    if (told.current === failed) {
      return;
    }
    told.current = failed;
    // Why it did not start is said on the row, where its own button says it.
    if (failed !== undefined) {
      setProblems((before) => ({ ...before, [service.id]: failed.text }));
      // Unless the person has gone on to something else since the press.
      if (document.activeElement === from.current) {
        show();
      }
    }
  }, [failed, service.id, setProblems, show]);
  useImperativeHandle(renew, () => () => {
    if (busy) {
      return;
    }
    from.current = document.activeElement;
    if (service.notYet === undefined && connectable(row)) {
      actions.signIn(account);
    } else {
      show();
    }
  });
  return null;
};

const Part = ({
  at,
  ...rest
}: Omit<PartProps<"suite">, "at"> & { readonly at: ListedEnd }) => {
  if (at.from === "step") {
    return <StepPart at={at} {...rest} />;
  }
  if (at.from === "mcp") {
    return <McpPart at={at} {...rest} />;
  }
  const { byKey, replaceKey } = reconnectPlace(at.suite, at.row);
  return byKey || replaceKey ? (
    <KeyPart at={at} {...rest} />
  ) : (
    <SignInPart at={at} {...rest} />
  );
};

/**
 * How long a change can wait for its read: the page reads again at most once a second
 * (iii-effect-ui's changes), and the read then has to begin.
 */
const HELD_READ_MS = 1500;

/**
 * The accounts whose sign-in is open, and those whose sign-in just ended, until the lists were read
 * since: before that a line would come back for one that works by now.
 */
const useSigningIn = (
  all: readonly ListedEnd[],
  reading: boolean
): ReadonlySet<string> => {
  const open = all.flatMap(({ shown }) =>
    shown.signingIn === true ? [endKey(shown)] : []
  );
  const now = JSON.stringify(open);
  const [last, setLast] = useState({ now, open });
  const [ended, setEnded] = useState<readonly string[]>([]);
  // Whether the read for what ended has begun by now, if one was held back.
  const [begun, setBegun] = useState(false);
  if (last.now !== now) {
    setLast({ now, open });
    setEnded([...ended, ...last.open].filter((key) => !open.includes(key)));
    setBegun(false);
  } else if (ended.length > 0 && begun && !reading) {
    setEnded([]);
  }
  useEffect(() => {
    if (ended.length === 0) {
      return;
    }
    const timer = setTimeout(() => {
      setBegun(true);
    }, HELD_READ_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [ended]);
  return new Set([...open, ...ended]);
};

export const NeedsYou = ({
  all,
  reach,
  reading,
  ways,
}: {
  /** Every account of the page (listedEnds). */
  all: readonly ListedEnd[];
  reach: Reach;
  /** Whether a list the accounts come from is being read again. */
  reading: boolean;
  ways: RowWays;
}) => {
  const starts = useRef(new Map<string, () => void>());
  const [pressed, setPressed] = useState<EndsAccount>();
  const signingIn = useSigningIn(all, reading);
  const { lineGone, pressed: settlePress } = useSettledPress();
  const started =
    pressed !== undefined && signingIn.has(endKey(pressed))
      ? pressed
      : undefined;
  const followed = useRef<EndsAccount>(undefined);
  // Its line and the button pressed are gone: the row goes on from here, once for each press.
  useEffect(() => {
    if (started === undefined || started === followed.current) {
      return;
    }
    followed.current = started;
    lineGone();
    reach.follow(started.service);
  }, [lineGone, reach, started]);
  return (
    <>
      <EndsList
        accounts={all.map(({ shown }) => ({
          ...shown,
          signingIn: signingIn.has(endKey(shown)),
        }))}
        onMore={() => {
          settlePress();
          reach.handleMore();
        }}
        onRenew={(account) => {
          settlePress();
          setPressed(account);
          starts.current.get(endKey(account))?.();
        }}
        onShow={({ service }) => {
          settlePress();
          reach.show(service);
        }}
      />
      {askingOf(all).map((at) => {
        const key = endKey(at.shown);
        return (
          <Part
            at={at}
            key={key}
            renew={(start) => {
              if (start === null) {
                starts.current.delete(key);
              } else {
                starts.current.set(key, start);
              }
            }}
            show={(next) => {
              reach.show(at.shown.service, next);
            }}
            ways={ways}
          />
        );
      })}
    </>
  );
};
