import { FormSheet } from "console-blocks/blocks/forms";
import { Settings4 } from "console-blocks/blocks/settings/settings-04";
// A page on the kit, for tests/build.test.ts: a block, a form in a sheet (drawn in a Base UI
// portal), a shadcn button, and class names of the page's own.
import { Blocks } from "console-blocks/react";
import { Button } from "console-blocks/ui/button";

export const Page = ({
  onOpenChange,
  open,
}: {
  readonly onOpenChange: (open: boolean) => void;
  readonly open: boolean;
}) => (
  <Blocks>
    <main className="flex flex-col gap-4 p-4">
      <Settings4
        description="Services this page reads."
        integrations={[
          {
            category: "Tasks",
            description: "Reads tasks.",
            id: "todoist",
            name: "Todoist",
            status: "connected",
          },
        ]}
        title="Integrations"
      />
      <FormSheet
        footer={<Button type="submit">Save</Button>}
        onOpenChange={onOpenChange}
        onSubmit={(event) => {
          event.preventDefault();
        }}
        open={open}
        title="A setting"
      >
        <p className="fixture-own">In a portal.</p>
      </FormSheet>
      <Button variant="outline">Refresh</Button>
    </main>
  </Blocks>
);
