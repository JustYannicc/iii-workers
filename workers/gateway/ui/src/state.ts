import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import {
  action,
  callNow,
  clearings,
  consoleClient,
  consoleRuntime,
  failureOf,
  live,
  query,
  requireConnected,
  visit,
} from "iii-effect-ui";
import { call } from "iii-effect/client";

import {
  removeAccount,
  setEnabled,
  signInCancel,
  signInFinish,
  signInStart,
  signInStatus,
} from "../../src/accounts-contract.ts";
import {
  balanceApply,
  balanceExplain,
  balanceRun,
} from "../../src/balance-contract.ts";
import { capacityRunway, capacitySample } from "../../src/capacity-contract.ts";
import { accountsList, poolMode } from "../../src/contracts.ts";
import {
  historySync,
  usageAccounts,
  usageSeries,
} from "../../src/history-contract.ts";
import type { UsageAccountSeries } from "../../src/history-contract.ts";
import {
  resetsAllow,
  resetsList,
  resetsUsed,
  resetUse,
} from "../../src/resets-contract.ts";
import type { AccountResets } from "../../src/resets-contract.ts";
import { accountsAway, balanceAway, noAnswer } from "./old-figures.ts";
import { accountPages, addAccountPage } from "./pool/account-pages.ts";
import type { Outlooks } from "./pool/outlook-words.ts";
import { resultOf } from "./pool/summary-data.ts";
import type { Breakdown, Metric } from "./pool/summary-model.ts";
import { defaultRange, rangeKey } from "./pool/summary-range.ts";
import type { RangeChoice } from "./pool/summary-range.ts";
import { readUsage, UsageIncomplete, usageView } from "./pool/usage-reading.ts";
import type { UsageView } from "./pool/usage-reading.ts";
import type { SharedLab } from "./shares-words.ts";
import { signInDriver } from "./sign-in-driver.ts";
import { idle, nextCheckIn, signInStep } from "./sign-in-flow.ts";
import type { SignInEvent, SignInFlow } from "./sign-in-flow.ts";
import type { SignInProvider } from "./types.ts";

type Unanswered = NonNullable<
  Extract<AccountResets, { state: "read" }>["unanswered"]
>;

interface Recorded {
  /** How often the page was cleared when these were read. */
  readonly cleared: number;
  readonly known: ReadonlyMap<string, Unanswered>;
}

const configChanged = "gateway::on-config-change";
/** What makes every figure on the page another thing's: nothing from before it comes back. */
export const forgetOn = [configChanged];
// A sign-in with a device code, and one whose address the proxy took itself, ends in a status read.
const signedIn = {
  filters: { "output.status": { $eq: "ok" } },
  function_id: signInStatus.id,
};
// What a read names here also drops its last answer, so nothing from before a write comes back as
// its result. A reset used changes the limits in the account list, and with them the shares.
const listChanges = [
  configChanged,
  setEnabled,
  removeAccount,
  signInFinish,
  signedIn,
  resetUse,
];
const balanceChanges = [balanceApply, balanceRun, ...listChanges];
const historyChanges = [historySync, configChanged];

// One proxy request can take 120 seconds. A write can make two.
const callOptions = { timeout: 150_000 };
const writeOptions = { timeout: 270_000 };
// A figure that may be old is never passed off as current, so a change is read at once.
const readOptions = { ...callOptions, paced: false };

// Never remembered: an old answer could open the other mode's page.
export const mode = query(poolMode, {}, [], { remember: false });
export const accounts = query(accountsList, {}, listChanges, {
  ...readOptions,
  unavailable: accountsAway,
});
export const balance = query(balanceExplain, {}, balanceChanges, {
  ...readOptions,
  unavailable: balanceAway,
});
/**
 * When each lab's accounts run out. An old forecast is no forecast, so none is remembered, and after
 * an account changed the gateway gives none until it has read the accounts again.
 */
const runway = query(capacityRunway, {}, [capacitySample, ...listChanges], {
  ...readOptions,
  keepOutdated: false,
  remember: false,
});
/** By lab, from this visit's last answer, or why there is none; none at all without an answer. */
export const outlooks = Atom.make((get): Outlooks | undefined => {
  const result = get(runway);
  return AsyncResult.isSuccess(result)
    ? new Map(result.value.kinds.map((each) => [each.kind, each]))
    : undefined;
});
// Each read asks the vendors, so no timer makes one: only opening the page, "Read again" and what a
// person changed here or in another tab. It is remembered although nobody may observe it: read for
// every account at once, it does not say whose they are. It is kept while the page is open, so rows
// that go and come back with the account list do not ask again.
export const resets = query(resetsList, {}, listChanges, {
  ...readOptions,
  // A count from before a use says nothing, wherever the use was made.
  keepOutdated: false,
  remember: true,
  unavailable: noAnswer,
}).pipe(Atom.keepAlive);
/**
 * The uses nobody answered, by account. A read that fails, or that says nothing of an account, does
 * not settle one, so its line stays until a reading does, or until the settings point at another
 * proxy, whose accounts these are not.
 */
const unansweredOf = Atom.make((get): Recorded => {
  const result = get(resets);
  const cleared = get(clearings);
  const before = Option.getOrUndefined(get.self<Recorded>());
  const known = new Map(before?.cleared === cleared ? before.known : undefined);
  if (AsyncResult.isSuccess(result)) {
    for (const entry of result.value.accounts) {
      if (entry.state === "read") {
        known.delete(entry.index);
        if (entry.unanswered !== undefined) {
          known.set(entry.index, entry.unanswered);
        }
      }
    }
  }
  return { cleared, known };
}).pipe(Atom.keepAlive);
export const unanswered = Atom.make((get) => get(unansweredOf).known);
/** What the gateway used by itself. Kept like the resets above, so that redrawn rows do not ask again. */
export const resetsByGateway = query(
  resetsUsed,
  {},
  listChanges,
  readOptions
).pipe(Atom.keepAlive);
/** How often the person had the resets read again. */
export const resetReadings = Atom.make(0);

export const range = Atom.make<RangeChoice>(defaultRange);
export const breakdown = Atom.make<Breakdown>("provider");
export const metric = Atom.make<Metric>("cost");
export const showIncidents = Atom.make(false);
export const showHeatHours = Atom.make(false);
export const openLabs = Atom.make<ReadonlySet<string>>(new Set<string>());

/** The same clock supplies range requests and the page's ticking relative times. */
export const clock = Atom.make({ read: () => Date.now() });
export const now = Atom.make((get) => {
  const { read } = get(clock);
  const timer = setInterval(() => {
    get.setSelf(read());
  }, 30_000);
  get.addFinalizer(() => {
    clearInterval(timer);
  });
  return read();
});

class UsageWindow extends Data.Class<{
  readonly from: string;
  readonly to: string;
}> {}

export const rangeInput = ({ from, to }: { from: string; to: string }) =>
  new UsageWindow({ from, to });

/** Whether models read on their own were refused since the last reading of the whole began. */
const modelsRefused = Atom.make(() => ({ now: false })).pipe(Atom.keepAlive);

/** The history of the chosen range, read and remembered as one: never part by part. */
const usageReading = live(
  (get) => {
    const models = get.once(modelsRefused);
    const refused = models.now;
    models.now = false;
    return readUsage({
      // Models asked for later are read on their own, and the rest is not read again.
      byModel: get.once(breakdown) === "model",
      choice: get(range),
      now: get(clock).read,
      options: callOptions,
      refused,
    });
  },
  historyChanges,
  {
    paced: false,
    remember: (get) => `usage ${rangeKey(get(range))}`,
    unavailable: (failure) =>
      failure instanceof UsageIncomplete ? !failure.refused : noAnswer(failure),
  }
);

/** The models of a window whose reading has none. */
const modelsFor = Atom.family((input: { from: string; to: string }) =>
  consoleRuntime.atom((get) =>
    call(usageSeries, input, callOptions).pipe(
      Effect.tapError((failure) =>
        Effect.sync(() => {
          // A refusal of one part is one of the whole, which only a reading of the whole forgets.
          if (!noAnswer(failure)) {
            get.once(modelsRefused).now = true;
            get.refresh(usageReading);
          }
        })
      )
    )
  )
);

/** What every part of a reading that failed said: one refused does not wait for the others. */
const incomplete = Atom.make((get) => {
  const failure = failureOf(get(usageReading));
  return failure === undefined ? Effect.never : Fiber.join(failure.reading);
});

interface UsageShown {
  /** How often the page was cleared when it was read. */
  readonly cleared: number;
  readonly view: UsageView;
}

/** What the page shows of the history. */
const usageShown = Atom.make((get): UsageShown => {
  // The reading first: asked of the clearings first, it would still be the one from before.
  const result = get(usageReading);
  const cleared = get(clearings);
  const before = Option.getOrUndefined(get.self<UsageShown>());
  const view = usageView({
    by: get(breakdown),
    incomplete: () => {
      const parts = get(incomplete);
      // While it waits it still holds what an earlier reading said.
      return AsyncResult.isSuccess(parts) && !parts.waiting
        ? parts.value
        : undefined;
    },
    modelsOf: ({ bounds }) => resultOf(get(modelsFor(rangeInput(bounds)))),
    result,
    // Changed settings point at another place, whose figures these are not.
    shown: before?.cleared === cleared ? before.view : undefined,
    visit: get(visit),
  });
  return { cleared, view };
});
export const usage = Atom.make((get) => get(usageShown).view);

export const retryUsage = Atom.fnSync<undefined>()((_input, get) => {
  get.refresh(usageReading);
});

// Atoms hold the read and its pages: a family keeps a member only while something else does.
export const accountUsage = Atom.family(
  (input: { from: string; to: string }) => {
    const retry = Atom.make(0);
    // Each attempt has pages of its own.
    const attemptPages = Atom.make((get) => {
      get(retry);
      return Atom.family((cursor: string | undefined) =>
        query(
          usageAccounts,
          cursor === undefined ? input : { ...input, cursor },
          historyChanges,
          { ...readOptions, remember: false }
        )
      );
    });
    const result = Atom.make((get) => {
      const pageFor = get(attemptPages);
      return Effect.gen(function* readPages() {
        const pages = new Map<string, UsageAccountSeries>();
        let cursor: string | undefined;
        let asOf: string | null | undefined;
        for (let page = 0; page < accountPages; page += 1) {
          const answer = yield* get.result(pageFor(cursor), {
            suspendOnWaiting: true,
          });
          if (asOf !== undefined && asOf !== answer.asOf) {
            return {
              groups: [...pages.values()],
              truncated: false,
              asOfChanged: true,
            };
          }
          ({ asOf } = answer);
          addAccountPage(pages, answer.groups);
          if (answer.next === null) {
            return {
              groups: [...pages.values()],
              truncated: false,
              asOfChanged: false,
            };
          }
          ({ next: cursor } = answer);
        }
        return {
          groups: [...pages.values()],
          truncated: true,
          asOfChanged: false,
        };
      });
    });
    return Atom.make({ result, retry });
  }
);

/** Keep a row busy through the list read, including when its write gets refused or times out. */
export const accountWrite = Atom.family((index: string) => {
  const toggle = action(setEnabled, writeOptions);
  const remove = action(removeAccount, writeOptions);
  return Atom.fn<{ kind: "toggle"; enabled: boolean } | { kind: "remove" }>()(
    (change, get) =>
      Effect.gen(function* writeAccount() {
        const write =
          change.kind === "toggle"
            ? get
                .setResult(toggle, { index, enabled: change.enabled })
                .pipe(Effect.asVoid)
            : get.setResult(remove, { index }).pipe(Effect.asVoid);
        const written = yield* Effect.exit(write);
        get.refresh(accounts);
        yield* Effect.ignore(get.result(accounts, { suspendOnWaiting: true }));
        yield* written;
      })
  );
});

/**
 * Has a lab's shares used by the proxy, or no longer. The gateway changes nothing when others are in
 * use than the person saw. Busy until what is in use has been read again, however it went.
 */
const sendAllow = action(resetsAllow, writeOptions);

export const applyShares = Atom.family((provider: SharedLab) => {
  const send = action(balanceApply, writeOptions);
  return Atom.fn<{
    readonly instance: string;
    readonly inUse: readonly SharedLab[];
    readonly on: boolean;
  }>()((asked, get) =>
    Effect.gen(function* applyLab() {
      // A call made while the tab is away would go out once it is back, long after the yes.
      yield* requireConnected;
      const answered = yield* Effect.exit(
        get.setResult(send, { ...asked, provider })
      );
      get.refresh(balance);
      get.refresh(accounts);
      yield* Effect.ignore(get.result(balance, { suspendOnWaiting: true }));
      return yield* answered;
    })
  );
});

/** The switch that lets the gateway use saved resets by itself. */
export const allowResets = Atom.fn<boolean>()((on, get) =>
  Effect.gen(function* allow() {
    // A call made while the tab is away would go out once it is back, long after the yes.
    yield* requireConnected;
    const answered = yield* Effect.exit(get.setResult(sendAllow, { on }));
    get.refresh(resetsByGateway);
    return yield* answered;
  })
);

/** One account's resets and limits, asked of the vendor now: what the question before a use says. */
export const checkResets = Atom.family((index: string) => {
  const read = action(resetsList, callOptions);
  return Atom.fn<undefined>()((_input, get) =>
    get
      .setResult(read, { index })
      .pipe(Effect.map(({ accounts: [entry], readAt }) => ({ entry, readAt })))
  );
});

/** An account's last use that ended. */
interface UseEnded {
  /** The fingerprint of the account it was sent for. */
  readonly account: string;
  /** How often the page was cleared when it ended. */
  readonly cleared: number;
  /** The same when it was sent. */
  readonly sent: number;
}

export const resetEnded = Atom.family((_index: string) =>
  Atom.make<UseEnded | undefined>(undefined).pipe(Atom.keepAlive)
);

/**
 * Uses one reset. The row stays busy until what is left has been read again, however it went. How it
 * went is kept while the page is open, also while a refused account list or changed settings take
 * the row away: a use under way is not sent a second time.
 */
export const useReset = Atom.family((index: string) => {
  const send = action(resetUse, writeOptions);
  return Atom.fn<typeof resetUse.input.Type>()((input, get) => {
    const sent = get.registry.get(clearings);
    return Effect.gen(function* sendReset() {
      // A call made while the tab is away would go out once it is back, long after the yes.
      yield* requireConnected;
      const answered = yield* Effect.exit(get.setResult(send, input));
      get.refresh(resets);
      get.refresh(accounts);
      yield* Effect.ignore(get.result(resets, { suspendOnWaiting: true }));
      return yield* answered;
    }).pipe(
      // Before the answer is there, so the row never asks how a use went that has just ended.
      Effect.ensuring(
        Effect.sync(() => {
          get.set(resetEnded(index), {
            account: input.account,
            cleared: get.registry.get(clearings),
            sent,
          });
        })
      )
    );
  }).pipe(Atom.keepAlive);
});

// Each sign-in call is a plain call, not an atom, so it settles after the panel closes. The
// driver can then cancel even a sign-in whose start answered after the person left.
const started = async (work: Promise<void>) => {
  try {
    await work;
  } catch (error) {
    queueMicrotask(() => {
      throw new Error("The sign-in panel could not complete a step.", {
        cause: error,
      });
    });
  }
};

export const signIn = Atom.make((get): SignIn => {
  const client = get(consoleClient);
  let flow: SignIn["flow"] = idle;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const dispatch = (event: SignInEvent) => {
    flow = signInStep(flow, event);
    get.setSelf({ ...commands, flow });
    clearTimeout(timer);
    const delay = nextCheckIn(flow);
    timer = delay === null ? undefined : setTimeout(commands.check, delay);
  };
  const driver = signInDriver({
    calls: () => ({
      signInStart: async (provider) =>
        await callNow(client, signInStart, { provider }, writeOptions),
      signInFinish: async (provider, state, redirectUrl) =>
        await callNow(
          client,
          signInFinish,
          { provider, redirectUrl, state },
          writeOptions
        ),
      signInCancel: async (state) =>
        await callNow(client, signInCancel, { state }, writeOptions),
      signInStatus: async (state) =>
        await callNow(client, signInStatus, { state }, callOptions),
    }),
    dispatch,
    read: () => flow,
    onSignedIn: () => {
      get.refresh(accounts);
    },
  });
  const commands = {
    start: (provider: SignInProvider) => {
      void started(driver.start(provider));
    },
    finish: () => {
      void started(driver.finish());
    },
    check: () => {
      void started(driver.check());
    },
    cancel: () => {
      void started(driver.cancel());
    },
    setAddress: (value: string) => {
      dispatch({ type: "address", value });
    },
  };
  get.addFinalizer(() => {
    clearTimeout(timer);
    void started(driver.abandon());
  });
  return { ...commands, flow };
});

export interface SignIn {
  readonly flow: SignInFlow;
  readonly start: (provider: SignInProvider) => void;
  readonly finish: () => void;
  readonly check: () => void;
  readonly cancel: () => void;
  readonly setAddress: (value: string) => void;
}

export const signInAddress = Atom.writable(
  (get) => {
    const { flow } = get(signIn);
    return flow.phase === "open" ? flow.address : "";
  },
  (get, value: string) => {
    get.get(signIn).setAddress(value);
  }
);
