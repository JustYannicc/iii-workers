// Who reads what is written on an issue. On a service desk's request the customer does, and a function that
// writes there wants to be told who it is. That Jira does not say it, and that it could not be asked just
// now, are two things: only the first is a reason to go there.
import { newReaders } from "../names/issues.ts";
import { CUSTOMER } from "../visibility.ts";

export interface Readers {
  /** The look at the project failed this time. */
  readonly hasFailed: boolean;
  /** Whether it is a service desk's request; undefined when that is not known. */
  readonly isRequest: boolean | undefined;
}

/** Who reads a new comment, as its function wants it said; undefined when that is not known. */
export const readersOf = ({ isRequest }: Readers) => newReaders(isRequest);
export const isForCustomer = (readers: string | undefined) =>
  readers === CUSTOMER;

/** Why something can't be written while nobody knows who reads it. */
export const whyUnsaid = ({ hasFailed }: Readers, instead: string) =>
  hasFailed
    ? "Who reads it could not be found out just now. Load the issue again."
    : `Jira does not say who reads it. ${instead}`;
