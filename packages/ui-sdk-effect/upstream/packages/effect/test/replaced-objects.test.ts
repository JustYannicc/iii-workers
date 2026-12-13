// @vitest-environment happy-dom
// A component follows an object option the app replaces with a changed copy:
// Solid's in-place store writes, which Effect UI's immutable models make copies.
import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import { expect, it } from "vitest"
import { ImageCropper } from "../src/image-cropper"
import { mounted, tick } from "./helpers"

type Crop = Record<string, number>

const Page = (next: (crop: Crop) => Crop, read: (crop: Crop) => unknown) =>
  Html.component({
    name: "Page",
    model: Schema.Struct({
      crop: Schema.Record(Schema.String, Schema.Number),
    }),
    message: Schema.Struct({ _tag: Schema.Literal("Change") }),
  }).make({
    init: () => ({ crop: { x: 0.1, y: 0.1, width: 0.5, height: 0.5 } }),
    update: ($) => ({ crop: next($.model.crop) }),
    view: (h, model) =>
      h.div(
        h.button
          .class("change")
          .on("click", () => ({ _tag: "Change" as const }))
          .children("Change"),
        ImageCropper(h, {
          props: { src: "a.png", crop: model.crop as never },
          view: (cropper) =>
            cropper
              .root(h.div)
              .class("cropper")
              .attr("data-instance", String(read(cropper.instance.get().crop)))
              .attr(
                "data-part",
                String(read(cropper.stateOf("root").crop as never))
              ),
        })
      ),
  })

it("follows a crop replaced with a changed copy, in the instance and the part's state", () =>
  mounted(
    Page(
      (crop) => ({ ...crop, x: 0.3 }),
      (crop) => crop.x
    ),
    (app) =>
      Effect.gen(function* () {
        const root = app.querySelector<HTMLElement>(".cropper")!
        expect(root.dataset.instance).toBe("0.1")
        expect(root.dataset.part).toBe("0.1")
        app.querySelector<HTMLElement>(".change")!.click()
        yield* tick
        expect(root.dataset.instance).toBe("0.3")
        expect(root.dataset.part).toBe("0.3")
      })
  ))

it("follows a crop whose field is swapped for another with the same value", () =>
  mounted(
    Page(
      ({ height: _height, ...crop }) => ({ ...crop, depth: 0.5 }),
      (crop) => crop.height
    ),
    (app) =>
      Effect.gen(function* () {
        const root = app.querySelector<HTMLElement>(".cropper")!
        expect(root.dataset.instance).toBe("0.5")
        app.querySelector<HTMLElement>(".change")!.click()
        yield* tick
        expect(root.dataset.instance).toBe("undefined")
      })
  ))
