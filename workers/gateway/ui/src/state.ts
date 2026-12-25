import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import {
  action,
  callNow,
  consoleClient,
  query,
  requireConnected,
} from "iii-effect-ui";

import {
  removeAccount,
  setEnabled,
  signInCancel,
  signInFinish,
  signInStart,
  signInStatus,
} from "../../src/accounts-contract.ts";
import { balanceExplain, balanceRun } from "../../src/balance-contract.ts";
import { accountsList, poolMode } from "../../src/contracts.ts";
import {
  historyStatus,
  historySync,
  usageAccounts,
  usageForecast,
  usageOverview,
  usageSeries,
} from "../../src/history-contract.ts";
import type { UsageAccountSeries } from "../../src/history-contract.ts";
import { resetsList, resetUse } from "../../src/resets-contract.ts";
import { accountPages, addAccountPage } from "./pool/account-pages.ts";
import { resultOf, summarize } from "./pool/summary-data.ts";
import type { SummaryState } from "./pool/summary-data.ts";
import type { Breakdown, Metric } from "./pool/summary-model.ts";
import { defaultRange, summaryRange } from "./pool/summary-range.ts";
import type { RangeChoice } from "./pool/summary-range.ts";
import { signInDriver } from "./sign-in-driver.ts";
import { idle, nextCheckIn, signInStep } from "./sign-in-flow.ts";
import type { SignInEvent, SignInFlow } from "./sign-in-flow.ts";
import type { SignInProvider } from "./types.ts";

const configChanged = "gateway::on-config-change";
const listChanges = [configChanged, setEnabled, removeAccount, signInFinish];
// Each reset read asks the vendors, so no timer makes one: only opening the page, "Read again" and
// what a person changed here or in another tab.
const resetChanges = [resetUse, ...listChanges];
const balanceChanges = [balanceRun, ...listChanges];
const historyChanges = [historySync, configChanged];

// One proxy request can take 120 seconds. A write can make two.
// A figure that may be old is never left up, so a change is read at once.
const readOptions = { paced: false, timeout: 150_000 };
const writeOptions = { timeout: 270_000 };

export const mode = query(poolMode, {});
export const accounts = query(accountsList, {}, listChanges, readOptions);
export const balance = query(balanceExplain, {}, balanceChanges, readOptions);
export const resets = query(resetsList, {}, resetChanges, readOptions);
/** How often the person had the resets read again. */
export const resetReadings = Atom.make(0);
export const history = query(historyStatus, {}, historyChanges, readOptions);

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

const bounds = Atom.make((get) => {
  const choice = get(range);
  const status = get(history);
  const { read } = get(clock);
  return status.waiting || AsyncResult.isInitial(status)
    ? undefined
    : summaryRange(
        choice,
        read(),
        AsyncResult.value(status).pipe(
          Option.map((value) => value.timezone),
          Option.getOrElse(() => "UTC")
        )
      );
});

class UsageWindow extends Data.Class<{
  readonly from: string;
  readonly to: string;
}> {}

export const rangeInput = ({ from, to }: { from: string; to: string }) =>
  new UsageWindow({ from, to });

const overviewFor = Atom.family((input: { from: string; to: string }) =>
  query(usageOverview, input, historyChanges, readOptions)
);
const forecastFor = Atom.family((input: { from: string; to: string }) =>
  query(usageForecast, input, historyChanges, readOptions)
);
const modelsFor = Atom.family((input: { from: string; to: string }) =>
  query(usageSeries, input, historyChanges, readOptions)
);

interface UsageView {
  readonly state?: SummaryState;
  readonly shownBy: Breakdown;
  readonly updating: boolean;
}

export const usage = Atom.make((get): UsageView => {
  const by = get(breakdown);
  const window = get(bounds);
  const previous = Option.getOrUndefined(get.self<UsageView>());
  if (window !== undefined) {
    const input = rangeInput(window);
    const status = resultOf(get(history));
    const overview = resultOf(get(overviewFor(input)));
    const forecast = resultOf(get(forecastFor(input)));
    const models = by === "model" ? resultOf(get(modelsFor(input))) : null;
    if (status && overview && forecast && models !== undefined) {
      return {
        state: summarize(window, status, overview, forecast, models),
        shownBy: by,
        updating: false,
      };
    }
  }
  return { ...previous, shownBy: previous?.shownBy ?? by, updating: true };
});

export const retryUsage = Atom.fnSync<undefined>()((_input, get) => {
  const window = get(bounds);
  if (window !== undefined) {
    const input = rangeInput(window);
    get.refresh(overviewFor(input));
    get.refresh(forecastFor(input));
    if (get(breakdown) === "model") {
      get.refresh(modelsFor(input));
    }
  }
  get.refresh(history);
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
          readOptions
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

/** One account's resets and limits, asked of the vendor now: what the question before a use says. */
export const checkResets = Atom.family((index: string) => {
  const read = action(resetsList, readOptions);
  return Atom.fn<undefined>()((_input, get) =>
    get
      .setResult(read, { index })
      .pipe(Effect.map(({ accounts: [entry], readAt }) => ({ entry, readAt })))
  );
});

/** Uses one reset. The row stays busy until what is left has been read again, however it went. */
export const useReset = Atom.family((_index: string) => {
  const send = action(resetUse, writeOptions);
  return Atom.fn<typeof resetUse.input.Type>()((input, get) =>
    Effect.gen(function* sendReset() {
      // A call made while the tab is away would go out once it is back, long after the yes.
      yield* requireConnected;
      const answered = yield* Effect.exit(get.setResult(send, input));
      get.refresh(resets);
      get.refresh(accounts);
      yield* Effect.ignore(get.result(resets, { suspendOnWaiting: true }));
      return yield* answered;
    })
  );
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
        await callNow(client, signInStatus, { state }, readOptions),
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
