// `use-sync-external-store/shim` and `/shim/with-selector` as ES modules, which build.ts puts in
// place of the package's CommonJS files. Base UI imports both, and their `require("react")`
// cannot reach the React iii's console serves through its import map: a page that draws a
// sheet, a select or a menu would fail to load with "Dynamic require of react is not supported".
// React 19 has useSyncExternalStore itself; useSyncExternalStoreWithSelector is the package's
// own, from use-sync-external-store 1.x, written as an ES module, under its license:
//
// MIT License
//
// Copyright (c) Meta Platforms, Inc. and affiliates.
//
// Permission is hereby granted, free of charge, to any person obtaining a copy of this software
// and associated documentation files (the "Software"), to deal in the Software without
// restriction, including without limitation the rights to use, copy, modify, merge, publish,
// distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the
// Software is furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in all copies or
// substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING
// BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
// NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
// DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
import {
  useDebugValue,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react";

export { useSyncExternalStore } from "react";

/** The selection last rendered, once there is one (a selection may itself be undefined). */
interface Instance<Selection> {
  last: { readonly value: Selection } | undefined;
}

/** Remembers the last snapshot and what `selector` made of it, so equal selections keep their identity. */
export const memoized = <Snapshot, Selection>(
  inst: Instance<Selection>,
  selector: (snapshot: Snapshot) => Selection,
  isEqual: ((a: Selection, b: Selection) => boolean) | undefined
) => {
  let memo: { snapshot: Snapshot; selection: Selection } | undefined;
  return (nextSnapshot: Snapshot): Selection => {
    if (memo === undefined) {
      const nextSelection = selector(nextSnapshot);
      const { last } = inst;
      const kept =
        isEqual !== undefined &&
        last !== undefined &&
        isEqual(last.value, nextSelection);
      const selection = kept ? last.value : nextSelection;
      memo = { selection, snapshot: nextSnapshot };
      return selection;
    }
    if (Object.is(memo.snapshot, nextSnapshot)) {
      return memo.selection;
    }
    const nextSelection = selector(nextSnapshot);
    if (isEqual !== undefined && isEqual(memo.selection, nextSelection)) {
      memo = { selection: memo.selection, snapshot: nextSnapshot };
      return memo.selection;
    }
    memo = { selection: nextSelection, snapshot: nextSnapshot };
    return nextSelection;
  };
};

export const useSyncExternalStoreWithSelector = <Snapshot, Selection>(
  subscribe: (onStoreChange: () => void) => () => void,
  getSnapshot: () => Snapshot,
  getServerSnapshot: (() => Snapshot) | undefined,
  selector: (snapshot: Snapshot) => Selection,
  isEqual?: (a: Selection, b: Selection) => boolean
): Selection => {
  const instRef = useRef<Instance<Selection>>({ last: undefined });
  const inst = instRef.current;
  const [getSelection, getServerSelection] = useMemo(() => {
    const select = memoized(inst, selector, isEqual);
    const client = () => select(getSnapshot());
    const server =
      getServerSnapshot === undefined
        ? undefined
        : () => select(getServerSnapshot());
    return [client, server] as const;
  }, [inst, getSnapshot, getServerSnapshot, selector, isEqual]);
  const value = useSyncExternalStore(
    subscribe,
    getSelection,
    getServerSelection
  );
  useEffect(() => {
    inst.last = { value };
  }, [inst, value]);
  useDebugValue(value);
  return value;
};

/**
 * The module as its CommonJS entry points hand it over, for a library that imports it whole
 * (`import shim from "use-sync-external-store/shim/with-selector.js"`, as zustand 4 does): the
 * plugin resolves every entry point of the package here, whoever imports it.
 */
export default { useSyncExternalStore, useSyncExternalStoreWithSelector };
