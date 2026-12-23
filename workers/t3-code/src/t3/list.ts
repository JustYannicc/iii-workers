// T3's projects and threads as this worker holds them: a plain function of what T3 sent.
import type { ListItem, Project, Thread } from "./wire.ts";

export interface T3List {
  readonly projects: ReadonlyMap<string, Project>;
  /** Threads that are not archived, a sub-agent's among them, by id. */
  readonly threads: ReadonlyMap<string, Thread>;
}

export const EMPTY_LIST: T3List = { projects: new Map(), threads: new Map() };

const byId = <Row extends { readonly id: string }>(rows: readonly Row[]) =>
  new Map(rows.map((row) => [row.id, row] as const));

const without = <Row>(rows: ReadonlyMap<string, Row>, id: string) => {
  const left = new Map(rows);
  left.delete(id);
  return left;
};

const withRow = <Row extends { readonly id: string }>(
  rows: ReadonlyMap<string, Row>,
  row: Row
) => new Map(rows).set(row.id, row);

/** `list` after T3 sent `item`. */
export const applyItem = (list: T3List, item: ListItem): T3List => {
  switch (item.kind) {
    case "whole": {
      return { projects: byId(item.projects), threads: byId(item.threads) };
    }
    case "projects": {
      return {
        projects: new Map([...list.projects, ...byId(item.projects)]),
        threads: list.threads,
      };
    }
    case "project.updated": {
      return { ...list, projects: withRow(list.projects, item.project) };
    }
    case "project.removed": {
      return { ...list, projects: without(list.projects, item.projectId) };
    }
    case "thread.updated": {
      return {
        ...list,
        threads:
          item.location === "active"
            ? withRow(list.threads, item.thread)
            : without(list.threads, item.thread.id),
      };
    }
    case "thread.removed": {
      return item.location === "active"
        ? { ...list, threads: without(list.threads, item.threadId) }
        : list;
    }
    case "synchronized": {
      return list;
    }
    default: {
      return item satisfies never;
    }
  }
};

/**
 * A thread that stands in T3's own list (its `isListedThreadLineage`): a fork does, a sub-agent's
 * thread, a side chat and a workflow's step stand inside another one's view.
 */
export const isListed = ({ deletedAt, lineage }: Thread) =>
  deletedAt === null &&
  lineage.relationshipToParent !== "subagent" &&
  lineage.sideChat !== true &&
  lineage.workflowStep !== true;

/** T3's projects without the archived ones. */
export const openProjects = (list: T3List) =>
  [...list.projects.values()].filter(
    (project) => (project.archivedAt ?? null) === null
  );
