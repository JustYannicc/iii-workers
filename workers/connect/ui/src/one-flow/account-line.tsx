// One account on its service's row: its name, its state, what is known of it, the one thing to press
// where it does not work, and its menu.
import { StatusLabel } from "console-blocks/blocks/status-label";
import type { StatusTone } from "console-blocks/blocks/status-label";
import { Button } from "console-blocks/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "console-blocks/ui/dropdown-menu";
import {
  CircleAlertIcon,
  CircleCheckIcon,
  EllipsisIcon,
  Loader2Icon,
  LogInIcon,
} from "lucide-react";
import { useId } from "react";
import type { ReactNode } from "react";

import { atService } from "../called.ts";
import { isPersonal } from "../personal.ts";
import { useRowPress } from "../row-presses.tsx";
import { AgentsWayNotice } from "./agents-way-notice.tsx";
import { AheadLines } from "./ahead-lines.tsx";
import type { AheadAt } from "./ahead.ts";
import { AS_LINK, CheckNow } from "./check-now.tsx";
import type { Check } from "./check-now.tsx";
import { AccountDetails, Covered } from "./covered.tsx";
import { MENU_WORDS, menuOf } from "./flow.ts";
import type { MenuEntry } from "./flow.ts";
import { OwnBrowserButton } from "./own-browser-button.tsx";
import { PageButton } from "./page-button.tsx";
import type { Account, Service } from "./service.ts";
import { FIX_WORDS, STATE_WORDS, workedWords } from "./status.ts";
import type { Fix, State } from "./status.ts";

/** Something goes on that the row waits for. */
const BUSY = {
  icon: (
    <Loader2Icon
      aria-hidden
      className="animate-spin motion-reduce:animate-none"
    />
  ),
  tone: "neutral",
} as const;

const LOOKS: Readonly<
  Record<State, { readonly icon: ReactNode; readonly tone: StatusTone }>
> = {
  checking: BUSY,
  connected: { icon: <CircleCheckIcon aria-hidden />, tone: "good" },
  error: { icon: <CircleAlertIcon aria-hidden />, tone: "bad" },
  needs_sign_in: { icon: <LogInIcon aria-hidden />, tone: "warning" },
  removing: BUSY,
};

const StateLabel = ({ state }: { readonly state: State }) => (
  <StatusLabel indicator={LOOKS[state].icon} tone={LOOKS[state].tone}>
    {STATE_WORDS[state]}
  </StatusLabel>
);

/** The menu's entry an account's one button does the same as: off with it. */
const STANDS_FOR: Readonly<Partial<Record<Fix["does"], MenuEntry>>> = {
  remove: "remove",
  "sign-in": "again",
};

const NO_LINES: readonly string[] = [];
const LINE =
  "text-muted-foreground text-sm text-pretty [overflow-wrap:anywhere]";

/** The lines there are, each once. */
const linesOf = (all: readonly (string | undefined)[]): readonly string[] => [
  ...new Set(all.filter((line) => line !== undefined)),
];

/** What is known of an account, one sentence a line, with Check now after what a check showed. */
const AccountLines = ({
  account: { about = NO_LINES, called, ends, left, off, program, status },
  checkNow,
  isPart,
  now,
}: {
  readonly account: Account;
  readonly checkNow: ReactNode;
  /** Whether it stands on another account's line, which says who it is. */
  readonly isPart: boolean;
  readonly now: number;
}) => {
  const known = linesOf(about);
  const worked = workedWords(status, now);
  // Check now stands behind the last of them. It checks the account, not what belongs to it and has
  // ended: there it goes behind when the account last worked.
  const said =
    status.fix?.does === "part" ? [status.said, worked] : [worked, status.said];
  const checked = linesOf(said).filter((line) => !known.includes(line));
  const last = checked.pop();
  const drawn = (line: string) => (
    <span className={LINE} key={line}>
      <Covered called={called} text={line} />
    </span>
  );
  return (
    <>
      {called !== undefined && !isPart && (
        <span className={`${LINE} flex flex-col items-start gap-0.5`}>
          <AccountDetails called={called} />
        </span>
      )}
      {[...known, ...checked].map(drawn)}
      {(last !== undefined || checkNow !== null) && (
        <span className={`${LINE} flex flex-wrap items-center gap-x-2`}>
          {last !== undefined && <Covered called={called} text={last} />}
          {checkNow}
        </span>
      )}
      {linesOf([program, ends, left, off]).map(drawn)}
    </>
  );
};

/** The new sign-in the site did not confirm, beside the one the account works with: only of this visit. */
const KeptLine = ({
  account: { called: covers, kept },
  called,
  onCheck,
}: {
  readonly account: Account;
  readonly called: string;
  readonly onCheck: () => void;
}) =>
  kept === undefined ? null : (
    <span className={`${LINE} flex flex-wrap items-center gap-x-2`}>
      <Covered called={covers} text={kept.said} />
      {kept.settled !== true && (
        <Button
          aria-label={`${FIX_WORDS.confirm}: ${called}`}
          className={AS_LINK}
          disabled={kept.checking === true}
          onClick={onCheck}
          size="sm"
          variant="link"
        >
          {kept.checking === true ? "Checking…" : FIX_WORDS.confirm}
        </Button>
      )}
    </span>
  );

/** The one thing to press where an account does not work as it should. */
const FixButton = ({
  account,
  called,
  fix,
  off,
  onFix,
}: {
  readonly account: Account;
  readonly called: string;
  readonly fix: Fix;
  readonly off: boolean;
  readonly onFix: () => void;
}) =>
  // Switching something on at the provider's page waits for no list of this page.
  "url" in fix && !(off && fix.does === "allow") ? (
    <PageButton
      called={account.called}
      label={`${FIX_WORDS[fix.does]}: ${called}`}
      onOpen={onFix}
      size="sm"
      url={fix.url}
      variant="outline"
    >
      {FIX_WORDS[fix.does]}
    </PageButton>
  ) : (
    <Button
      aria-label={`${FIX_WORDS[fix.does]}: ${called}`}
      disabled={off}
      onClick={onFix}
      size="sm"
      variant="outline"
    >
      {FIX_WORDS[fix.does]}
    </Button>
  );

const NO_REASONS: NonNullable<Account["whyNot"]> = {};

/** One entry of the menu, and under one that is off, why. */
const LineMenuEntry = ({
  entry,
  off,
  onMenu,
  why,
}: {
  readonly entry: MenuEntry;
  readonly off: boolean;
  readonly onMenu: (entry: MenuEntry) => void;
  readonly why: string | undefined;
}) => {
  const id = useId();
  const says = off && why !== undefined;
  return (
    <>
      <DropdownMenuItem
        aria-describedby={says ? id : undefined}
        disabled={off}
        onClick={() => {
          onMenu(entry);
        }}
        variant={entry === "remove" ? "destructive" : "default"}
      >
        {MENU_WORDS[entry]}
      </DropdownMenuItem>
      {says && (
        <p
          className="text-muted-foreground px-2 pb-1.5 text-xs text-pretty"
          id={id}
        >
          {why}
        </p>
      )}
    </>
  );
};

const LineMenu = ({
  called,
  cannot,
  entries,
  onMenu,
  whyNot = NO_REASONS,
}: {
  readonly called: string;
  readonly cannot: readonly MenuEntry[];
  readonly entries: readonly MenuEntry[];
  readonly onMenu: (entry: MenuEntry) => void;
  readonly whyNot: Account["whyNot"];
}) => (
  <DropdownMenu>
    <DropdownMenuTrigger
      render={
        <Button
          aria-label={`More for ${called}`}
          size="icon-sm"
          variant="ghost"
        />
      }
    >
      <EllipsisIcon aria-hidden />
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end" className="w-60">
      {entries.map((entry) => (
        <LineMenuEntry
          entry={entry}
          key={entry}
          off={cannot.includes(entry)}
          onMenu={onMenu}
          why={whyNot[entry]}
        />
      ))}
    </DropdownMenuContent>
  </DropdownMenu>
);

/** What there is to press where it does not work: a check says on its own button that it goes on. */
const LineFix = ({
  account,
  actsOn,
  called,
  check,
  locked,
  onFix,
}: {
  readonly account: Account;
  /** Whether anything can be done with the account here. */
  readonly actsOn: boolean;
  readonly called: string;
  readonly check: Check | undefined;
  readonly locked: boolean;
  readonly onFix: () => void;
}) => {
  const { cannot, checksSignIn, status } = account;
  const { fix } = status;
  if (fix?.does === "check" && check !== undefined) {
    return (
      <CheckNow called={called} check={check} look="button" off={locked} />
    );
  }
  return fix !== undefined && (actsOn || "url" in fix) ? (
    <FixButton
      account={account}
      called={called}
      fix={fix}
      off={
        locked ||
        (checksSignIn === true && fix.does === "sign-in") ||
        cannot?.some((entry) => STANDS_FOR[fix.does] === entry) === true
      }
      onFix={onFix}
    />
  ) : null;
};

/**
 * Whether the list of what needs its person may press the account's button. What is switched on at
 * the provider waits for no list of this page, and is asked about after that press. None starts
 * beside a sign-in that is being checked: the row says so.
 */
const canPress = (
  { cannot, checksSignIn, status: { fix } }: Account,
  fixes: boolean,
  locked: boolean
): boolean =>
  checksSignIn !== true &&
  (!locked || fix?.does === "switch-on") &&
  (fixes || cannot?.includes("again") !== true);

/** Whether Check now stands on the account's line: where it is the thing to press, its button does. */
const checksOnLine = ({ checks, status }: Account): boolean =>
  checks === true && status.fix?.does !== "check";

/** Whether an entry of the menu leads to a change: the limits are only shown. */
const changes = (entry: MenuEntry): boolean => entry !== "limits";

/** The entries that can't be pressed: while its list is not this visit's, every one that changes something. */
const offIn = (
  entries: readonly MenuEntry[],
  cannot: readonly MenuEntry[],
  locked: boolean
): readonly MenuEntry[] =>
  locked ? [...cannot, ...entries.filter(changes)] : cannot;

const calledOf = (
  { name, nameless, through }: Account,
  service: Service
): string => {
  const way = (through ?? service).name;
  if (nameless === true) {
    return atService(name, way);
  }
  return through === undefined ? name : `${name} at ${way}`;
};

/** Something that could be signed in to and is not: what it is for, and the one press it takes. */
export const OfferLine = ({
  adds,
  label,
  name,
  off,
  onOffer,
  words,
}: {
  readonly adds: string | undefined;
  /** What its button says to a reader who cannot see the row. */
  readonly label: string;
  readonly name: string;
  readonly off: boolean;
  readonly onOffer: () => void;
  readonly words: string;
}) => (
  <li className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t py-2">
    <div className="flex min-w-0 flex-1 basis-40 flex-col gap-0.5">
      <span className="font-medium">{name}</span>
      {adds !== undefined && <span className={LINE}>{adds}</span>}
    </div>
    <Button
      aria-label={label}
      disabled={off}
      onClick={onOffer}
      size="sm"
      variant="outline"
    >
      {words}
    </Button>
  </li>
);

const NO_OFFERS: readonly Service[] = [];

/** The websites of an account: those signed in for it, and those it could be signed in to. */
const Websites = ({
  called,
  children,
  locked,
  offers = NO_OFFERS,
  onOffer,
}: {
  readonly called: string;
  readonly children: ReactNode;
  readonly locked: boolean;
  readonly offers: Account["offers"];
  readonly onOffer: (website: Service) => void;
}) =>
  children === undefined && offers.length === 0 ? null : (
    <ul aria-label={`Websites of ${called}`} className="pl-4">
      {children}
      {offers.map((website) => (
        <OfferLine
          adds={website.adds}
          key={website.id}
          label={`Sign in to ${website.name}: ${called}`}
          name={website.name}
          off={locked}
          onOffer={() => {
            onOffer(website);
          }}
          words="Sign in"
        />
      ))}
    </ul>
  );

/** What a line starts with: whose it is, or for a website of an account which and what for. */
const AccountHead = ({
  account: {
    name,
    status: { state },
    through,
  },
  isPart,
  ownName,
  showsDefault,
  showsWay,
}: {
  readonly account: Account;
  readonly isPart: boolean;
  readonly ownName: string | undefined;
  readonly showsDefault: boolean;
  readonly showsWay: boolean;
}) => {
  const website = isPart ? through : undefined;
  return (
    <>
      <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span
          className={`min-w-0 font-medium ${isPersonal(name) ? "wrap-anywhere" : "truncate"}`}
        >
          {website?.name ?? name}
        </span>
        {state !== undefined && <StateLabel state={state} />}
        {showsDefault && (
          <span className="text-muted-foreground text-sm">Default</span>
        )}
      </span>
      {website === undefined && through !== undefined && showsWay && (
        <span className="text-muted-foreground text-sm">{through.name}</span>
      )}
      {ownName !== undefined && (
        <span className="text-muted-foreground text-sm">{ownName}</span>
      )}
      {website?.adds !== undefined && (
        <span className={LINE}>{website.adds}</span>
      )}
    </>
  );
};

export const AccountLine = ({
  account,
  check,
  children,
  isPart = false,
  locked = false,
  movesDefault,
  now,
  onFix,
  onGive,
  onKept,
  onMenu,
  onOffer,
  ownName,
  onOwnBrowser,
  service,
  showsDefault,
  showsWay,
}: {
  readonly account: Account;
  /** What Check now asks, where its service or its worker can be asked. */
  readonly check: Check | undefined;
  /** The websites signed in for it, each a line of its own. */
  readonly children?: ReactNode;
  /** Whether it is a website on the line of the account it was signed in for. */
  readonly isPart?: boolean;
  /** What such a website is called, where that is not what its account is. */
  readonly ownName?: string | undefined;
  /** Whether its list is not this visit's yet: only what changes nothing can be pressed. */
  readonly locked?: boolean;
  /** Whether it can be made the default: another account is. */
  readonly movesDefault: boolean;
  readonly now: number;
  readonly onFix: () => void;
  /** Opens what a worker asked for ahead. */
  readonly onGive: (at: AheadAt) => void;
  /** Asks about the sign-in kept beside it. */
  readonly onKept: () => void;
  readonly onMenu: (entry: MenuEntry) => void;
  /** Signs in to a website for it. */
  readonly onOffer: (website: Service) => void;
  /** Hands over the sign-in of the person's own browser; none unless this one needs a sign-in. */
  readonly onOwnBrowser?: (() => void) | undefined;
  readonly service: Service;
  /** Whether it is the default among several. */
  readonly showsDefault: boolean;
  /** Whether the way in it uses has to be said: the row's other accounts use another. */
  readonly showsWay: boolean;
}) => {
  const { fix } = account.status;
  const called = calledOf(account, service);
  const entries = menuOf(account.through ?? service, movesDefault);
  const cannot = account.cannot ?? [];
  const actsOn = entries.some((entry) => !cannot.includes(entry));
  /** Its button's work is not a sign-in, so it is there also where none can start. */
  const fixes =
    fix?.does === "confirm" ||
    fix?.does === "app" ||
    fix?.does === "part" ||
    fix?.does === "switch-on";
  const signIn = fixes
    ? onFix
    : () => {
        onMenu("again");
      };
  useRowPress(
    (account.through ?? service).id,
    account.id,
    canPress(account, fixes, locked) ? signIn : undefined
  );
  const line = (
    <div className="flex items-center gap-3 py-2">
      {/* On a phone the button goes under what is said of the account, which keeps its width. */}
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-2">
        <div className="flex min-w-0 flex-1 basis-40 flex-col gap-0.5">
          <AccountHead
            account={account}
            isPart={isPart}
            ownName={ownName}
            showsDefault={showsDefault}
            showsWay={showsWay}
          />
          <AccountLines
            account={account}
            checkNow={
              checksOnLine(account) && check !== undefined ? (
                <CheckNow
                  called={called}
                  check={check}
                  look="link"
                  off={locked}
                />
              ) : null
            }
            isPart={isPart}
            now={now}
          />
          {account.cure !== undefined && (
            <span className="py-1">
              <PageButton
                called={account.called}
                label={`${account.cure.button}: ${called}`}
                size="sm"
                url={account.cure.url}
                variant="outline"
              >
                {account.cure.button}
              </PageButton>
            </span>
          )}
          <AgentsWayNotice
            check={check}
            locked={locked}
            onUses={() => {
              onMenu("uses");
            }}
          />
          <KeptLine account={account} called={called} onCheck={onKept} />
          <AheadLines
            asked={account.asked}
            called={called}
            locked={locked}
            onGive={onGive}
          />
        </div>
        <LineFix
          account={account}
          actsOn={actsOn}
          called={called}
          check={check}
          locked={locked}
          onFix={onFix}
        />
        <OwnBrowserButton
          called={called}
          onPress={locked ? undefined : onOwnBrowser}
        />
      </div>
      {actsOn && (
        <LineMenu
          called={called}
          cannot={offIn(entries, cannot, locked)}
          entries={entries}
          onMenu={onMenu}
          whyNot={account.whyNot}
        />
      )}
    </div>
  );
  return (
    <li className="border-t first:border-t-0">
      {line}
      <Websites
        called={called}
        locked={locked}
        offers={account.offers}
        onOffer={onOffer}
      >
        {children}
      </Websites>
    </li>
  );
};
