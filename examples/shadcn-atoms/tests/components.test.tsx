// shadcn's own Select, Switch and Dialog (src/generated/ui, as the shadcn CLI wrote them), each
// driven by nothing but `useAtom`: the pair it returns goes straight into the component's
// value/onValueChange, checked/onCheckedChange or open/onOpenChange. No component here wraps or
// adapts one of shadcn's; each `Page` is what a page of ours would write.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Atom, AtomRegistry } from "effect/reactivity";
import { useAtom } from "iii-effect-ui/react";

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/generated/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/generated/ui/select";
import { Switch } from "@/generated/ui/switch";

import { cleanup, render, settle } from "./dom.tsx";

const people = [
  { label: "Ada", value: "ada" },
  { label: "Grace", value: "grace" },
  { label: "Linus", value: "linus" },
];

const only = (selector: string) => {
  const found = document.querySelectorAll<HTMLElement>(selector);
  assert.equal(found.length, 1, `one ${selector}`);
  const [element] = found;
  assert.ok(element);
  return element;
};

await test("Switch: checked and onCheckedChange take useAtom's pair as it is", async () => {
  const registry = AtomRegistry.make();
  const enabled = Atom.make(false);
  const Page = () => {
    const [on, setOn] = useAtom(enabled);
    return <Switch checked={on} onCheckedChange={setOn} />;
  };
  await render(<Page />, registry);
  const control = only('[role="switch"]');
  assert.equal(control.getAttribute("aria-checked"), "false");

  await settle(() => {
    registry.set(enabled, true);
  });
  assert.equal(control.getAttribute("aria-checked"), "true");

  await settle(() => {
    control.click();
  });
  assert.equal(registry.get(enabled), false);
  assert.equal(control.getAttribute("aria-checked"), "false");
  await cleanup();
});

await test("Select: value and onValueChange take useAtom's pair as it is", async () => {
  const registry = AtomRegistry.make();
  const person = Atom.make<string | null>("ada");
  const Page = () => {
    const [name, setName] = useAtom(person);
    return (
      <Select items={people} onValueChange={setName} value={name}>
        <SelectTrigger>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {people.map((one) => (
            <SelectItem key={one.value} value={one.value}>
              {one.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    );
  };
  await render(<Page />, registry);
  const trigger = only('[data-slot="select-trigger"]');
  assert.match(trigger.textContent, /Ada/u);

  await settle(() => {
    registry.set(person, "grace");
  });
  assert.match(trigger.textContent, /Grace/u);

  await settle(() => {
    trigger.click();
  });
  const linus = [
    ...document.querySelectorAll<HTMLElement>('[role="option"]'),
  ].find((option) => option.textContent.includes("Linus"));
  assert.ok(linus, "the open list shows Linus");
  await settle(() => {
    linus.click();
  });
  assert.equal(registry.get(person), "linus");
  assert.match(trigger.textContent, /Linus/u);
  await cleanup();
});

await test("Dialog: open and onOpenChange take useAtom's pair as it is", async () => {
  const registry = AtomRegistry.make();
  const open = Atom.make(false);
  const Page = () => {
    const [shown, setShown] = useAtom(open);
    return (
      <Dialog onOpenChange={setShown} open={shown}>
        <DialogContent>
          <DialogTitle>Rename the account</DialogTitle>
          <DialogDescription>The name iii shows for it.</DialogDescription>
        </DialogContent>
      </Dialog>
    );
  };
  await render(<Page />, registry);
  assert.equal(document.querySelector('[role="dialog"]'), null);

  await settle(() => {
    registry.set(open, true);
  });
  assert.match(only('[role="dialog"]').textContent, /Rename the account/u);

  // shadcn's DialogContent brings its own close button; pressing it closes through onOpenChange.
  await settle(() => {
    only('[data-slot="dialog-close"]').click();
  });
  assert.equal(registry.get(open), false);
  await cleanup();
});
