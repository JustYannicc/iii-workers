// When a wait has gone on for so long that the person should hear what to do about it. Never an error:
// they may still be reading the service's page, which nothing here can see.
import { useEffect, useState } from "react";

const LATE_MS = 30_000;

/** Whether the part that asks has been shown for a while. */
export const useLate = (): boolean => {
  const [late, setLate] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => {
      setLate(true);
    }, LATE_MS);
    return () => {
      clearTimeout(timer);
    };
  }, []);
  return late;
};
