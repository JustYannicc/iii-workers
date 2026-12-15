// A block as shadcn's CLI writes one from another registry into a page outside this repository:
// it imports shadcn's components from `@/components/ui` and `cn` from `@/lib/utils`, which the
// page aliases to the kit's.
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/utils";

export const UsageCard = ({ used }: { readonly used: number }) => (
  <Card>
    <CardHeader>
      <CardTitle>Usage</CardTitle>
    </CardHeader>
    <CardContent
      className={cn("tabular-nums", used === 0 && "text-muted-foreground")}
    >
      {used}
    </CardContent>
  </Card>
);
