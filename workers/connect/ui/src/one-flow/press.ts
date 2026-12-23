// Which press of a row's sign-in is still wanted, while its address is on its way: Cancel, or the
// next press, leaves the one before behind, and its tab closes without a word.
import { useRef } from "react";

/** The person cancelled before the sign-in opened: nothing went wrong, so nothing is said. */
export class CancelledError extends Error {
  constructor() {
    super("The sign-in was cancelled before it opened.");
    this.name = "CancelledError";
  }
}

export const usePresses = () => {
  const last = useRef(0);
  const drop = () => {
    last.current += 1;
  };
  return {
    drop,
    /** Takes a press; what it answers gives its address on only while the press is wanted. */
    take: () => {
      drop();
      const mine = last.current;
      return async <A>(asked: Promise<A>): Promise<A> => {
        try {
          const answer = await asked;
          if (mine === last.current) {
            return answer;
          }
        } catch (error) {
          if (mine === last.current) {
            throw error;
          }
        }
        throw new CancelledError();
      };
    },
  };
};
