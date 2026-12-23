// The icons of this repository's own workers that sit on the Connections page with no vendor
// behind them, and the plug ServiceLogo draws until a service's icon is there. Drawn here on the 24-unit grid, one plain shape each. Black, so ServiceLogo draws
// them in the page's text colour.
import type { SimpleIcon } from "./render.ts";

export const ownIcons: readonly SimpleIcon[] = [
  {
    // An arch with an arrow going in.
    hex: "000000",
    path: "M3 21V11a9 9 0 0 1 18 0v10h-3.5V11a5.5 5.5 0 0 0-11 0v10ZM12 11l3.75 4.5H13.25V21h-2.5v-5.5H8.25Z",
    slug: "own-gateway",
    title: "Gateway",
  },
  {
    // A speech bubble with three dots left out of it.
    evenOdd: true,
    hex: "000000",
    path: "M4.5 3h15A2.5 2.5 0 0 1 22 5.5v10a2.5 2.5 0 0 1-2.5 2.5H12l-5 4v-4H4.5A2.5 2.5 0 0 1 2 15.5v-10A2.5 2.5 0 0 1 4.5 3ZM6 10.5a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0ZM10.5 10.5a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0ZM15 10.5a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0Z",
    slug: "own-messages",
    title: "Messages Bridges",
  },
  {
    // A plug.
    hex: "000000",
    path: "M7.5 2h2v5h5V2h2v5H19v4a7 7 0 0 1-6 6.93V22h-2v-4.07A7 7 0 0 1 5 11V7h2.5Z",
    slug: "own-service",
    title: "Service",
  },
];
