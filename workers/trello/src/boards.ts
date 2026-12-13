// Reading who the account is, its boards and a board's lists: one request through connect each.
// `fields` asks Trello only for what the contracts keep.
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";

import {
  Board,
  fieldsOf,
  getMember,
  List,
  listBoards,
  listLists,
  Member,
} from "./contracts.ts";
import { note, service } from "./service.ts";

export const getMemberLive = implement(getMember, ({ account, id = "me" }) =>
  note({ member: id }).pipe(
    Effect.andThen(
      service.send({
        account,
        method: "GET",
        params: { id },
        path: `/1/members/{id}`,
        query: { fields: fieldsOf(Member) },
      })
    ),
    service.as(Member)
  )
);

export const listBoardsLive = implement(listBoards, ({ account, filter }) =>
  service
    .send({
      account,
      method: "GET",
      path: "/1/members/me/boards",
      query: {
        fields: fieldsOf(Board),
        filter: filter ?? "open",
      },
    })
    .pipe(
      service.as(Schema.Array(Board)),
      Effect.tap((boards) => note({ boards: boards.length })),
      Effect.map((boards) => ({ boards }))
    )
);

export const listListsLive = implement(
  listLists,
  ({ account, board_id, filter }) =>
    note({ board_id }).pipe(
      Effect.andThen(
        service.send({
          account,
          method: "GET",
          params: { board_id },
          path: `/1/boards/{board_id}/lists`,
          query: { fields: fieldsOf(List), filter: filter ?? "open" },
        })
      ),
      service.as(Schema.Array(List)),
      Effect.tap((lists) => note({ lists: lists.length })),
      Effect.map((lists) => ({ lists }))
    )
);
