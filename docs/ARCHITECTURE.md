# Architecture

Filter is a static site. There is no backend; every step runs in the browser.

## The edit document

`src/state/types.ts` defines `EditState`: a plain, serialisable description of an edit. It holds instructions (slider values, brush strokes, crop, seeds), never pixels. The history is a list of immutable snapshots that share structure. A gesture is shown with `History.preview` and becomes one step with `History.commit`.

Brush strokes and masks are stored in *source space* (0..1 across the upright original), so they stay on their subject through crops, turns and straightening. `src/engine/geometry.ts` holds the only mapping between the finished frame and the source.

## Rendering

`Renderer.render(job)` in `src/engine/renderer.ts` turns a photo and an `EditState` into a finished frame with WebGL 2:

1. **Geometry**: crop, straighten, rotate, flip, resize
2. **Develop**: noise reduction, light, colour, colour mixer, curves, detail, blur
3. **Adjustment masks**: develop and filter again, blended through each mask
4. **Filter**: optional passes (motion, lens blur, poster), a colour grade, then its own effects. Can be limited to the subject or background
5. **Effects**: distortion, aberration, bloom, glow, leaks, fade, vignette, grain
6. **Finish**: background removal or replacement, dithering to 8 bits

Previews and exports call the same function. All radii are fractions of the frame, and grain, leaks and dust come from integer hashes of a stored seed, so both sizes look alike. `tests/e2e/engine.spec.ts` checks this for every filter.

Blurs work on halved copies, so large radii cost no more than small ones. Intermediates are 16-bit float, or 8-bit above 26 megapixels to save memory.

## Photos and memory

`src/engine/photo.ts` keeps a working copy of at most 2560 px (1800 px on phones). The original stays an undecoded file and is decoded again for export. While a slider moves, the preview resolution adapts to the frame rate.

If a device cannot allocate an export, `src/io/export.ts` retries smaller and tells the user the size it reached.

## Retouching

`src/retouch` works on pixel arrays, at any size, from the same instructions.

- **Clone** copies pixels from an offset, sampled as they were before the stroke.
- **Heal** and **Spot** take texture from a source patch and rebuild colour and light from the rim of the painted area: the difference between the two is known at the rim and is interpolated across the hole by solving Laplace's equation. `findHealSource` scores nearby patches; the chosen offset is stored so exports repeat it.

## Selection

`src/segment` runs U²-Net (small, 4.6 MB) with ONNX Runtime in a worker, loaded on first use and released after two idle minutes. The network sees 320 px; a guided filter then snaps the mask to edges at 1024 px.

## Vector export

`src/vector` traces the poster filter's label map. Each ink is drawn beneath the later ones so shapes never show gaps, and shared borders are smoothed with a purely local rule so they stay shared.

## Interface

`src/ui` is TypeScript and CSS without a framework. A `View` is an element plus a `sync(state)` function; `shell.ts` syncs the open panel after each change. `stage.ts` owns the canvas, zoom and painting.
