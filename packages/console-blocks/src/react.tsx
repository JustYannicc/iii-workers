// The element a page's blocks are drawn in. iii's console draws its own components inside the
// page's scope too (PageShell, PageHeader, the worker's settings form), with Tailwind classes of
// the console's own sheet; the kit's rules reach only what is inside `Blocks`, so neither sheet
// restyles the other's elements. It draws nothing of its own (`display: contents`).
import type { ReactNode } from "react";

export const Blocks = ({ children }: { readonly children: ReactNode }) => (
  <div data-console-blocks="" style={{ display: "contents" }}>
    {children}
  </div>
);
