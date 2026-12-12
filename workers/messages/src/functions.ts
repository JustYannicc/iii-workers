// Every function the hub serves.
import { descriptions } from "./describe.ts";
import {
  accountsListLive,
  attachmentsGetLive,
  backendsListLive,
  chatsGetLive,
  chatsListLive,
  chatsOwnCandidatesLive,
  chatsOwnLive,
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
  chatsOwnLive,
  chatsOwnCandidatesLive,
  listLive,
  searchLive,
  getLive,
  attachmentsGetLive,
  peopleSearchLive,
  onMessageLive,
  deliverLive,
  ...writes,
  ...descriptions,
] as const;
