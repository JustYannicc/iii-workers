// Every function the hub serves.
import { descriptions } from "./describe.ts";
import { elsewhere } from "./elsewhere.ts";
import { deliverLive, onMessageLive } from "./events.ts";
import {
  accountsListLive,
  attachmentsGetLive,
  backendsListLive,
  chatsGetLive,
  chatsListLive,
  chatsOwnCandidatesLive,
  chatsOwnLive,
  getLive,
  listLive,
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
  ...elsewhere,
  ...descriptions,
] as const;
