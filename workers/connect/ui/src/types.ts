// What the page reads and sends, as plain types: the shapes of connect's contracts
// (src/contracts.ts). tests/ui-contract.test.ts stops type-checking when the two drift apart, so
// the page never needs Effect in the browser.

export interface ServiceEntry {
  readonly accounts: readonly string[];
  readonly id: string;
  readonly name: string;
  readonly sign_in_url: string;
  readonly site?: string;
  readonly suite: string;
  readonly suite_name: string;
  readonly takes: "sign_in" | "key";
}

export interface ServiceList {
  readonly services: readonly ServiceEntry[];
}

export interface Account {
  readonly account: string;
  readonly checked_at?: string;
  readonly connected_at: string;
  readonly default: boolean;
  readonly expires_at?: string;
  readonly identity: { readonly id: string; readonly name: string };
  readonly last_error?: string;
  readonly reason?: string;
  readonly labels: readonly string[];
  readonly renewed_at?: string;
  readonly scopes: readonly string[];
  readonly secret?: string;
  readonly service: string;
  readonly site?: string;
  readonly user?: string;
  readonly services: readonly string[];
  readonly sign_in_url: string;
  readonly status: "connected" | "needs_sign_in";
}

export interface AccountList {
  readonly accounts: readonly Account[];
}

/** What connect::accounts::on-changed carries: one account of a suite connected, needing a person, or removed. */
export interface AccountEvent {
  readonly account: string;
  readonly at: string;
  readonly message: string;
  readonly reason?: string;
  readonly service: string;
  readonly sign_in_url?: string;
  readonly status: "connected" | "needs_sign_in" | "removed";
}

// What the page sends: each function's input as its contract has it.
/** `connect::services::list` takes nothing. */
export type ServicesInput = Readonly<Record<string, never>>;

export interface AccountsInput {
  readonly needs_person?: boolean;
  readonly service?: string;
}

export interface SignInInput {
  readonly account?: string;
  readonly service: string;
  readonly site?: string;
}

export interface SignInLink {
  readonly account: string;
  readonly service: string;
  readonly url: string;
}

/** What the page shows: the services a person can connect now, and every account. */
export interface Snapshot {
  readonly services: ServiceList["services"];
  readonly accounts: AccountList["accounts"];
}
