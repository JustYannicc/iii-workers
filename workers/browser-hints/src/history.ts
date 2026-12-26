import { destination, lookup } from "./catalog.ts";
import type { Catalog } from "./catalog.ts";
import type { reason, visit } from "./contracts.ts";

type Before = typeof reason.input.Type;
type After = typeof visit.input.Type;
type Why = "function_missing" | "worker_failed" | "unspecified";
interface Page {
  site: string;
  host: string;
  worker: string;
}
export interface Gap {
  host: string;
  worker: string;
  reason: Why;
}
interface Task {
  tabs: Map<string, Page>;
  shown: Map<string, { worker: string; step: number; login: boolean }>;
  hints: Map<string, string>;
  logged: Set<string>;
  reasons: Map<string, Why>;
  retry: Map<string, Page & { reason: Why }>;
}
interface Advice {
  hint?: string;
  gap?: Gap;
}
const labels = new Map<string, Why>([
  ["Function missing", "function_missing"],
  ["Worker failed", "worker_failed"],
]);
const taskKey = (input: Before) =>
  JSON.stringify([input.session_id, input.turn_id, input.call.namespace]);
const fresh = (): Task => ({
  tabs: new Map(),
  shown: new Map(),
  hints: new Map(),
  logged: new Set(),
  reasons: new Map(),
  retry: new Map(),
});
const limit = 512;

const finalUrl = (details: After["result"]["details"]) =>
  details?.url ?? details?.page?.url ?? details?.details?.url;
// Only a fresh match may produce a hint. A worker disappearing after a
// suggestion must not erase the evidence of a later fallback on that host.
const remembered = (task: Task, url: string | undefined) => {
  const page = url === undefined ? undefined : destination(url);
  if (!page) {
    return;
  }
  const site = task.shown.has(page.scoped) ? page.scoped : page.host;
  const shown = task.shown.get(site);
  return shown === undefined
    ? undefined
    : { host: page.host, site, worker: shown.worker };
};
const resolvePage = (
  task: Task,
  tab: string,
  { call, result }: After,
  catalog: Catalog
) => {
  const previous = task.tabs.get(tab);
  const { details } = result;
  const navigation =
    call.function_id === "browser::navigate" ||
    call.function_id === "browser::sessions::start";
  const url = finalUrl(details);
  if (navigation || url !== undefined) {
    task.tabs.delete(tab);
  }
  if (
    result.is_error ||
    details?.ok === false ||
    (details?.error !== undefined && details.error !== null) ||
    (details?.download !== undefined && details.download !== null)
  ) {
    return { page: undefined, match: undefined };
  }
  const active = url === undefined ? undefined : lookup(catalog, url);
  return {
    page:
      navigation || url !== undefined
        ? (active ?? remembered(task, url))
        : previous,
    match: navigation ? active : undefined,
  };
};

const followTab = (
  task: Task,
  tab: string,
  input: After,
  catalog: Catalog,
  label: Why | undefined
) => {
  const retry = task.retry.get(tab);
  const prior = task.tabs.get(tab) ?? retry;
  const why = label ?? retry?.reason ?? "unspecified";
  task.retry.delete(tab);
  const { page, match } = resolvePage(task, tab, input, catalog);
  if (
    !page &&
    prior &&
    why !== "unspecified" &&
    (input.result.is_error ||
      input.result.details?.ok === false ||
      task.tabs.get(tab) === prior)
  ) {
    task.retry.set(tab, {
      site: prior.site,
      host: prior.host,
      worker: prior.worker,
      reason: why,
    });
  }
  const same =
    page !== undefined &&
    prior?.site === page.site &&
    prior.worker === page.worker;
  return { page, match, reason: label ?? (same ? why : "unspecified") };
};

const repeated = (
  catalog: Catalog,
  result: After["result"],
  hint: string
): Advice => {
  const current = lookup(catalog, finalUrl(result.details) ?? "");
  return current?.hint === hint && !result.is_error ? { hint } : {};
};
const record = (
  task: Task,
  tab: string,
  input: After,
  { page, match, reason: why }: ReturnType<typeof followTab>
): Advice => {
  const { call, result } = input;
  if (!page) {
    return {};
  }
  const { host, site, worker } = page;
  task.tabs.set(tab, { host, site, worker });
  const shown = task.shown.get(site);
  if (shown && shown.worker !== worker) {
    return {};
  }
  const answer: Advice = {};
  // Calls batched in the same model reply cannot have seen the hint yet.
  if (shown && input.step > shown.step && !task.logged.has(site)) {
    task.logged.add(site);
    answer.gap = { host, worker, reason: why };
  }
  if (
    match &&
    (result.content?.length ?? 0) > 0 &&
    (!shown || (match.login && !shown.login))
  ) {
    task.shown.set(site, {
      worker,
      step: shown?.step ?? input.step,
      login: match.login,
    });
    task.hints.set(call.id, match.hint);
    answer.hint = match.hint;
  }
  return answer;
};

export const history = () => {
  const tasks = new Map<string, Task>();
  const taskFor = (input: Before) => {
    const key = taskKey(input);
    const task = tasks.get(key) ?? fresh();
    tasks.delete(key);
    tasks.set(key, task);
    if (tasks.size > limit) {
      const first = tasks.keys().next();
      if (first.done !== true) {
        tasks.delete(first.value);
      }
    }
    return task;
  };
  const before = (input: Before) => {
    const why = labels.get(input.call.description ?? "");
    if (why) {
      taskFor(input).reasons.set(input.call.id, why);
    }
  };
  const after = (input: After, catalog: Catalog): Advice => {
    const task = taskFor(input);
    const { call, result } = input;
    const { details } = result;
    const label = task.reasons.get(call.id);
    task.reasons.delete(call.id);
    const replay = task.hints.get(call.id);
    if (replay !== undefined) {
      return repeated(catalog, result, replay);
    }
    const tab = call.arguments?.session_id ?? details?.session_id;
    if (tab === undefined || tab === "") {
      return {};
    }
    return record(
      task,
      tab,
      input,
      followTab(task, tab, input, catalog, label)
    );
  };
  return { after, before };
};
