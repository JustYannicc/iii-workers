// connect::accounts::device: the facts of the device an Amazon device sign-in registered as (the
// customer id, device type and serial), which an Audible download's voucher is sealed for. Only
// the worker that registered the service is answered, as connect::accounts::report checks it;
// the answer holds no token or key, and connect keeps every payload out of traces.
import { Effect, Option } from "effect";
import { CurrentInvocation, EvlogLogger, implement } from "iii-effect";

import {
  findAccount,
  findService,
  linkOf,
  publicUrl,
  suiteOf,
} from "./accounts.ts";
import { accountDevice, isAmazon, NotOwner } from "./contracts.ts";
import { Credentials } from "./credentials.ts";
import { requestRefused, signInRequired } from "./failures.ts";
import { nameOf, say } from "./said.ts";
import { ownerOf } from "./service-owners.ts";

export const accountDeviceLive = implement(accountDevice, (input) =>
  Effect.gen(function* device() {
    const log = yield* EvlogLogger;
    const service = yield* findService(input.service);
    const caller = (yield* CurrentInvocation)?.caller?.worker;
    log.set({
      connect: { caller: caller ?? "unnamed", service: service.id },
    });
    if (
      caller === undefined ||
      !Option.contains(yield* ownerOf(service.id), caller)
    ) {
      log.set({ connect: { refused: "not_owner" } });
      return yield* new NotOwner({ service: service.id });
    }
    if (!isAmazon(service)) {
      return yield* requestRefused(
        say("account-device.not-amazon", { service: nameOf(service) })
      );
    }
    const record = yield* findAccount(
      suiteOf(service),
      input.account,
      service.id
    );
    log.set({ connect: { account: record.account } });
    const facts = yield* (yield* Credentials).device(
      record.service,
      record.account
    );
    if (Option.isNone(facts)) {
      return yield* signInRequired({
        account: record.account,
        reason: say("account-device.none-saved"),
        service: record.service,
        sign_in_url: linkOf(yield* publicUrl, record),
      });
    }
    return {
      customer_id: facts.value.customer_id,
      device_serial_number: facts.value.serial,
      device_type: facts.value.type,
    };
  })
);
