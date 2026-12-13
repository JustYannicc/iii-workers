// What a person does with their chats that no backend's API takes part in, answered by the hub
// itself: NotSupported, naming the route that does it, so an agent can tell the person where.
// Nothing is asked of a backend and nothing changes.
import { Effect } from "effect";
import { implement } from "iii-effect";

import { accountsLink, backupsCreate } from "./contracts.ts";
import { split } from "./ids.ts";
import { notSupported } from "./model.ts";
import { note } from "./route.ts";

export const accountsLinkLive = implement(accountsLink, (input) =>
  note({ backend: input.backend, network: input.network }).pipe(
    Effect.andThen(
      Effect.fail(
        notSupported({
          backend: input.backend,
          network: input.network,
          operation: "accounts::link",
          route: "another_route",
          why: "the backend's own app, where the person signs in to the network or scans its code",
        })
      )
    )
  )
);

export const backupsCreateLive = implement(backupsCreate, (input) =>
  split(input.account).pipe(
    Effect.tap(({ backend }) => note({ backend })),
    Effect.flatMap(({ backend }) =>
      Effect.fail(
        notSupported({
          backend,
          operation: "backups::create",
          route: "another_route",
          why: "the network's own app backs up or exports its chats; messages::list reads the history",
        })
      )
    )
  )
);

export const elsewhere = [accountsLinkLive, backupsCreateLive] as const;
