// A sign-in from the person's own browser, for a service whose own worker signs it in: its cookies go
// to that worker alone, and an account it made is kept here only once the person said that it is
// theirs. Until then its worker lists it as unconfirmed and lets nobody use it.
import { Effect, Option } from "effect";
import type { Types } from "effect";
import { call, EvlogLogger, implement } from "iii-effect";

import {
  stepsBring,
  stepsConfirm,
  stepsDropBrought,
  UnknownService,
} from "./contracts.ts";
import { SharedAnswers } from "./shared-answers.ts";
import { finished } from "./steps-done.ts";
import { findStepService, saidOf } from "./steps-records.ts";
import type { StepService } from "./steps-records.ts";
import { refusalWords } from "./steps-words.ts";
import { workerSteps } from "./worker-steps.ts";

/** A no is told to the network and waited for. */
const CONFIRM_TIMEOUT = "45 seconds";

const serviceOf = (id: string) =>
  findStepService(id).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () =>
          Effect.fail(new UnknownService({ known: [], service: id })),
        onSome: Effect.succeed,
      })
    )
  );

/** The worker did not answer: nothing is known to have been decided. */
const notAnswering = (service: StepService) => ({
  unavailable: { why: saidOf("steps.not-answering", service).text },
});

/** What the worker says of its service is asked anew: whose accounts wait has changed. */
const askAnew = ({ id, worker }: StepService) =>
  SharedAnswers.pipe(
    Effect.flatMap(({ forgetAvailable }) => forgetAvailable(worker, id))
  );

/** Whether a cookie goes to one of the hosts its worker takes them for. */
const goesTo = (
  hosts: readonly string[],
  {
    domain: given,
    host_only: alone,
  }: (typeof stepsBring.input.Type)["secret_cookies"][number]
) => {
  const domain = given.toLowerCase().replace(/^\.+/u, "");
  return hosts.some(
    (host) =>
      host === domain ||
      (!alone && domain.includes(".") && host.endsWith(`.${domain}`))
  );
};

export const stepsBringLive = implement(stepsBring, (input) =>
  Effect.gen(function* bringing() {
    const log = yield* EvlogLogger;
    const service = yield* serviceOf(input.service);
    const answers = yield* SharedAnswers;
    const said = yield* answers.available(service.worker, service.id);
    const hosts = Option.getOrUndefined(said)?.brings;
    if (hosts === undefined) {
      return notAnswering(service);
    }
    const cookies = input.secret_cookies.flatMap((cookie) =>
      goesTo(hosts, cookie) ? [{ name: cookie.name, value: cookie.value }] : []
    );
    log.set({ connect: { cookies: cookies.length, service: service.id } });
    const answer = yield* call(workerSteps(service.worker).bring, {
      secret_cookies: cookies,
      service: service.id,
    }).pipe(Effect.option);
    if (Option.isNone(answer)) {
      return notAnswering(service);
    }
    return "refused" in answer.value
      ? {
          refused: { why: refusalWords(answer.value.refused.why, service) },
        }
      : answer.value;
  })
);

export const stepsDropBroughtLive = implement(
  stepsDropBrought,
  ({ mark, service: id }) =>
    Effect.gen(function* dropping() {
      const service = yield* serviceOf(id);
      const answer = yield* call(workerSteps(service.worker).dropBrought, {
        mark,
        service: service.id,
      }).pipe(Effect.option);
      const dropped = Option.isSome(answer) && answer.value.dropped;
      (yield* EvlogLogger).set({ connect: { dropped, service: service.id } });
      return { dropped };
    })
);

export const stepsConfirmLive = implement(stepsConfirm, (input) =>
  Effect.gen(function* confirming() {
    const log = yield* EvlogLogger;
    const service = yield* serviceOf(input.service);
    const { account, sign_in: signIn, yes } = input;
    log.set({ connect: { confirmed: yes, service: service.id } });
    const request: Types.Mutable<
      ReturnType<typeof workerSteps>["confirm"]["input"]["Type"]
    > = { account, service: service.id, sign_in: signIn, yes };
    const answer = yield* call(workerSteps(service.worker).confirm, request, {
      timeout: CONFIRM_TIMEOUT,
    }).pipe(Effect.option);
    yield* askAnew(service);
    if (Option.isNone(answer)) {
      return notAnswering(service);
    }
    if ("over" in answer.value) {
      return answer.value;
    }
    if ("refused" in answer.value) {
      return {
        refused: { why: refusalWords(answer.value.refused.why, service) },
      };
    }
    const kept = yield* finished(service, account, answer.value.done, false);
    return "failure" in kept ? { refused: { why: kept.failure.text } } : kept;
  })
);
