// Every function the hub serves.
import {
  accountsListLive,
  attachmentsGetLive,
  backendsListLive,
  chatsGetLive,
  chatsListLive,
  deliverLive,
  getLive,
  listLive,
  onMessageLive,
  peopleSearchLive,
  searchLive,
} from "./reads.ts";
import { writes } from "./writes.ts";

export const functions = [
  backendsListLive,
  accountsListLive,
  chatsListLive,
  chatsGetLive,
  listLive,
  searchLive,
  getLive,
  attachmentsGetLive,
  peopleSearchLive,
  onMessageLive,
  deliverLive,
  ...writes,
] as const;
