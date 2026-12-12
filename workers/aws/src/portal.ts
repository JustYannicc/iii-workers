// The AWS access portal's API: the accounts a sign-in is assigned and its roles in each. Shapes
// as AWS documents them (Portal API Reference: ListAccounts, ListAccountRoles); connect adds the
// sign-in's bearer token.
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { send } from "./send.ts";
import { AwsAccountId, AwsRefused } from "./shapes.ts";

const NextToken = Schema.optionalKey(Schema.NullOr(Schema.String));

const AccountsPage = Schema.Struct({
  accountList: Schema.Array(
    Schema.Struct({ accountId: AwsAccountId, accountName: Schema.String })
  ),
  nextToken: NextToken,
});

const RolesPage = Schema.Struct({
  nextToken: NextToken,
  roleList: Schema.Array(
    Schema.Struct({
      accountId: Schema.optionalKey(Schema.String),
      roleName: Schema.String,
    })
  ),
});

/** Most pages read before the answer is taken as broken: 100 pages of 100. */
const MOST_PAGES = 100;

/**
 * An answer not in the shape AWS documents. Its content is not repeated: a schema's message quotes
 * the input, which is a script's output or the person's details.
 */
const UNREADABLE =
  "not in the shape AWS documents (its content is not repeated here)";

const unreadable = (reason: string) =>
  new AwsRefused({
    reason: `the access portal's answer: ${reason}`,
    status: 200,
  });

/** Every page of a listing, following nextToken; a token seen twice is a broken answer. */
const pages = <A extends { readonly nextToken?: string | null }, I, R>(
  account: string | undefined,
  listing: {
    readonly path: string;
    readonly query: Readonly<Record<string, string>>;
    readonly schema: Schema.Codec<A, I>;
    readonly rows: (page: A) => readonly R[];
  }
) =>
  Effect.gen(function* everyPage() {
    const all: R[] = [];
    const seen = new Set<string>();
    let token: string | undefined;
    for (let page = 0; page < MOST_PAGES; page += 1) {
      const first = { ...listing.query, max_result: "100" };
      const query =
        token === undefined ? first : { ...first, next_token: token };
      const get = { method: "GET", path: listing.path, query } as const;
      const reply = yield* send(
        account === undefined ? get : { ...get, account },
        false
      );
      const decoded = yield* Schema.decodeUnknownEffect(listing.schema)(
        reply.body
      ).pipe(Effect.mapError(() => unreadable(UNREADABLE)));
      all.push(...listing.rows(decoded));
      const following = decoded.nextToken;
      if (following === undefined || following === null || following === "") {
        return { all, signIn: reply.account };
      }
      if (seen.has(following)) {
        return yield* unreadable("it repeated a page");
      }
      seen.add(following);
      token = following;
    }
    return yield* unreadable(`more than ${MOST_PAGES} pages`);
  });

/** The accounts the sign-in is assigned, by id and name, and the sign-in connect used. */
export const listAccounts = (account: string | undefined) =>
  pages(account, {
    path: "/assignment/accounts",
    query: {},
    rows: (page) => page.accountList,
    schema: AccountsPage,
  }).pipe(
    Effect.flatMap(({ all, signIn }) =>
      new Set(all.map((each) => each.accountId)).size === all.length
        ? Effect.succeed({
            accounts: all.map((each) => ({
              account_id: each.accountId,
              account_name: each.accountName,
            })),
            signIn,
          })
        : Effect.fail(unreadable("an account is listed twice"))
    )
  );

/** The roles the sign-in has in one account, each once. */
export const listRoles = (account: string | undefined, accountId: string) =>
  pages(account, {
    path: "/assignment/roles",
    query: { account_id: accountId },
    rows: (page) => page.roleList,
    schema: RolesPage,
  }).pipe(
    Effect.flatMap(({ all }) =>
      all.some(
        (role) => role.accountId !== undefined && role.accountId !== accountId
      )
        ? Effect.fail(unreadable("a role of another account came back"))
        : Effect.succeed([...new Set(all.map((role) => role.roleName))])
    )
  );
