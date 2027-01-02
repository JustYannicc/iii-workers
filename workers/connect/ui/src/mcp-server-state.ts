// A write, its next list and any sign-in it started belong to the whole visit.
import * as Atom from "effect/reactivity/Atom";
import { visit } from "iii-effect-ui";

import type { mcpAccountsList, mcpServersAdd } from "../../src/contracts.ts";
import type { PastedOnce } from "./state.ts";

type Inventory = typeof mcpAccountsList.output.Type;
type Added = typeof mcpServersAdd.output.Type;
type SignIn = Extract<Added, { next: "sign_in" }>;
export type ServerAdded =
  | Exclude<Added, SignIn>
  | Omit<SignIn, "authorize_url">;

export interface ServerProblem {
  readonly said: string;
  readonly service?: string;
}

export interface ServerResult {
  readonly added?: Added;
  readonly problem?: ServerProblem;
}

export const serverReply = () =>
  Atom.make<{ readonly added?: ServerAdded; readonly problem?: ServerProblem }>(
    {}
  );
type ServerReply = ReturnType<typeof serverReply>;

export type ServerPress =
  | ({
      readonly action: "add";
      readonly reply: ServerReply;
      readonly console: string;
    } & ({ readonly address: PastedOnce } | { readonly proposal: string }))
  | {
      readonly action: "dismiss";
      readonly proposal: string;
      readonly host: string;
    }
  | {
      readonly action: "remove";
      readonly server: string;
      readonly revision: string;
    };

export const ADDRESS_FORM = "add/address";
export const serverTabOpened = Atom.family((_attempt: string) =>
  Atom.make(false)
);

interface Change {
  readonly busy?: ServerPress["action"];
  readonly finished?: symbol;
  readonly problem?: ServerProblem;
  readonly removal?: { readonly server: string; readonly revision: string };
  readonly link?: SignIn;
  readonly seen?: {
    readonly revision: string;
    readonly until: string | undefined;
  };
}

type Changes = ReadonlyMap<string, Change>;
export const serverChanges = Atom.make<Changes>(new Map());

export const finishServerWrite = Atom.writable(
  () => null,
  (
    ctx,
    {
      key,
      press,
      result,
    }: { key: string; press: ServerPress; result: ServerResult }
  ) => {
    const entries = new Map(ctx.get(serverChanges));
    const { added, problem } = result;
    const finished = Symbol("server write");
    const change: Change = { busy: press.action, finished };
    if (press.action === "add") {
      if (added?.next === "sign_in") {
        // The form knows which attempt to display. Only the shared entry holds its URL.
        const { attempt, next, server } = added;
        entries.set(`pending/${server}`, { link: added, finished });
        ctx.set(press.reply, { added: { attempt, next, server } });
      } else {
        ctx.set(press.reply, result);
      }
    }
    const removal =
      press.action === "remove"
        ? { removal: { server: press.server, revision: press.revision } }
        : {};
    entries.set(
      key,
      problem === undefined || key === ADDRESS_FORM
        ? change
        : { ...change, problem, ...removal }
    );
    ctx.set(serverChanges, entries);
  }
);

const usable = Atom.make<
  { inventory: Inventory; visit: Atom.Type<typeof visit> } | undefined
>(undefined);
export const serverInventory = Atom.make((get) => {
  const last = get(usable);
  return last?.visit === get(visit) ? last?.inventory : undefined;
});

// Snapshot write identities at the start of a read. A write settling even one
// tick later has a different identity and must wait for a subsequent read.
export const acceptInventory = Atom.writable(
  () => null,
  (ctx, { inventory, before }: { inventory: Inventory; before: Changes }) => {
    if (inventory.manual_status === "cant_check") {
      return;
    }
    ctx.set(usable, { inventory, visit: ctx.get(visit) });
    if (inventory.manual_status !== "ready") {
      return;
    }
    const entries = new Map(ctx.get(serverChanges));
    for (const [key, change] of entries) {
      if (
        change.finished === undefined ||
        before.get(key)?.finished !== change.finished
      ) {
        continue;
      }
      const { link, seen, problem, removal } = change;
      if (link !== undefined) {
        const row = inventory.manual?.find(
          ({ server }) => server === link.server
        );
        if (row?.added_here === true && row.pending) {
          const { revision, pending_until: until } = row;
          if (seen === undefined) {
            entries.set(key, { ...change, seen: { revision, until } });
            continue;
          }
          if (seen.revision === revision && seen.until === until) {
            continue;
          }
        }
      }
      if (problem === undefined) {
        entries.delete(key);
      } else {
        entries.set(
          key,
          removal === undefined ? { problem } : { problem, removal }
        );
      }
    }
    ctx.set(serverChanges, entries);
  }
);
