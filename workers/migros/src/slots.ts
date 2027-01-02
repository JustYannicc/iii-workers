// Where it is delivered and when: the account's addresses, and the slots the shop offers for a
// postcode. The shop answers every slot it plans for that postcode, so the days asked for are
// picked out here. Without an account a postcode is enough, asked as any visitor would.
import { Clock, DateTime, Duration, Effect, Schema } from "effect";
import { implement } from "iii-effect";

import { swissDay } from "./catalogue.ts";
import { listAddresses, listSlots, NotFound } from "./contracts.ts";
import type { SlotQuery } from "./contracts.ts";
import { ask, noteOn } from "./migros/client.ts";
import {
  availabilityCodes,
  toAddresses,
  toSlot,
  WireAddress,
  WireSlots,
} from "./migros/delivery.ts";
import { routes } from "./migros/routes.ts";
import type { ShopRequest } from "./route.ts";

const note = noteOn("slots");

const addressesOf = (account: string | undefined) =>
  ask(routes.addresses(account), Schema.Array(WireAddress)).pipe(
    Effect.map(toAddresses)
  );

export const listAddressesLive = implement(listAddresses, ({ account }) =>
  addressesOf(account).pipe(Effect.map((addresses) => ({ addresses })))
);

/** Today in Switzerland, where the slots are: their times name no zone. */
export const today = Clock.currentTimeMillis.pipe(Effect.map(swissDay));

/** The postcode of the address named, else of the one the account's deliveries go to. */
const zipOf = (account: string | undefined, address: string | undefined) =>
  addressesOf(account).pipe(
    Effect.flatMap((addresses) => {
      const found = addresses.find((each) =>
        address === undefined ? each.default : each.id === address
      );
      return found === undefined
        ? Effect.fail(
            new NotFound({ id: address ?? "default", what: "address" })
          )
        : Effect.succeed(found.zip);
    })
  );

const slotsFrom = (request: ShopRequest) =>
  Effect.gen(function* readSlots() {
    const { timeslots } = yield* ask(request, WireSlots);
    yield* note({
      codes: availabilityCodes(timeslots),
      listed: timeslots.length,
    });
    return timeslots.map(toSlot);
  });

/** Every slot the shop offers the account for a postcode. */
export const slotsAt = (account: string | undefined, zip: string) =>
  slotsFrom(routes.slots(account, zip));

const DAYS = 7;

/** Count calendar days, independent of the length of a Swiss day at a clock change. */
export const afterDays = (first: string, days: number) =>
  DateTime.formatIsoDateUtc(
    DateTime.addDuration(
      DateTime.makeUnsafe(`${first}T00:00:00Z`),
      Duration.days(days)
    )
  );

/** The slots of the days asked for, at the postcode given or the address's. */
export const slotsOf = ({ account, address, days, from, zip }: SlotQuery) =>
  Effect.gen(function* findSlots() {
    const slots = yield* zip !== undefined && account === undefined
      ? slotsFrom(routes.visitorSlots(zip))
      : slotsAt(account, zip ?? (yield* zipOf(account, address)));
    const first = from ?? (yield* today);
    const after = afterDays(first, days ?? DAYS);
    return slots.filter(({ start }) => {
      const day = start.slice(0, 10);
      return day >= first && day < after;
    });
  });

export const listSlotsLive = implement(listSlots, (query) =>
  slotsOf(query).pipe(Effect.map((slots) => ({ slots })))
);
