import { describe, expect, it } from "vitest"
import { menuCheckable } from "../src/menu"
import { Select, selectItemIcons, selectSelectAll } from "../src/select"

describe("with", () => {
  it("makes one component for each set of features", () => {
    const both = Select.with(selectSelectAll, selectItemIcons)
    expect(Select.with(selectItemIcons, selectSelectAll)).toBe(both)
    expect(Select.with(selectSelectAll).with(selectItemIcons)).toBe(both)
    expect(both.with(selectSelectAll)).toBe(both)
    expect(Select.with()).toBe(Select)
  })

  it("refuses a feature whose parts the component doesn't have", () => {
    // @ts-expect-error a menu's feature
    expect(() => Select.with(menuCheckable)).toThrow(/optional parts/)
  })
})
