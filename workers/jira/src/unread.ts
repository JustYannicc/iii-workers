// A failure of the look before a write, saying that nothing was written.
import {
  AnswerTooLarge,
  given,
  ServiceRefused,
  ServiceUnavailable,
  UnexpectedAnswer,
} from "connect/service";

/**
 * A failure of reading `what` before it is changed, saying that it was not. The two that say a
 * request may have taken effect, which a read does not, become `notChanged`.
 */
export const unread =
  <F>(what: string, notChanged: (reason: string) => F) =>
  <E>(failure: E) => {
    const said = `The ${what} could not be read first, so it was not changed.`;
    if (failure instanceof ServiceRefused) {
      return new ServiceRefused({
        ...given({ code: failure.code, retry_after: failure.retry_after }),
        reason: `${said} ${failure.reason}`,
        service: failure.service,
        status: failure.status,
      });
    }
    if (failure instanceof ServiceUnavailable) {
      return new ServiceUnavailable({
        reason: `${said} ${failure.reason}`,
        service: failure.service,
      });
    }
    return failure instanceof UnexpectedAnswer ||
      failure instanceof AnswerTooLarge
      ? notChanged(said)
      : failure;
  };
