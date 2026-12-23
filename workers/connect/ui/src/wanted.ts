import { createContext } from "react";

/** The service the page is taking the person to, until they are there: what hides it opens. */
export const WantedContext = createContext<string | undefined>(undefined);
