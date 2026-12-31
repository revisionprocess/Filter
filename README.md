# Filter

A private, browser-based photography studio featuring creative filters, intelligent selection, and powerful image editing tools.

**[Open Filter](https://revisionprocess.github.io/0-filter/)**

![Filter with a photo open and the filmstrip of live filter previews](docs/screenshot.jpg)

- **17 filters**, each with its own rendering, previewed live on your photo
- **Light, colour, colour mixer, curves, detail and effects**, with a live histogram and one-tap enhancement
- **Subject selection on your device**: remove or replace the background, or limit any filter to the subject
- **Adjustment masks**: paint as many independent local edits as you need
- **Clone, heal, spot removal, dodge, burn, local blur and sharpen**
- **Crop, straighten, rotate, flip and resize**
- **Full-resolution export** to JPG, PNG and WebP, and true vector SVG from the poster filter
- **Non-destructive**: undo, history, before and after, saved presets, settings that copy between photos

Photos are never uploaded. There are no accounts, ads, analytics or watermarks.

See [features and limits](docs/FEATURES.md), [architecture](docs/ARCHITECTURE.md) and [dependencies](docs/DEPENDENCIES.md).

## Development

Requires Node.js 22 or later.

```sh
npm install
npm run dev        # development server
npm run build      # type-check and build into dist/
npm run preview    # serve the build
npm test           # unit tests
npx playwright install   # once, for browser tests
npm run build && npm run e2e   # browser tests, against the build
```

Add `-- --project chromium` to run the browser tests in one engine.

## Deployment

Every push to `main` runs `.github/workflows/ci.yml`. If the Chromium and phone tests pass, the build is published to the `gh-pages` branch. In the repository settings, **Pages** must be set to deploy from the `gh-pages` branch. The build uses relative URLs and works from any path.

## Browser support

Filter needs WebGL 2 and module workers: Chrome and Edge 91+, Firefox 114+, Safari 16.4+ on Mac, iPhone and iPad. These minimums come from the features used, not from testing each old version. Without WebGL 2 the app explains what is missing.

Where a browser cannot do something, Filter adapts: WebP export is hidden if the browser cannot write it, automatic selection falls back to painting by hand, and HEIC opens only where the browser can decode it (Safari).

## Licence

[MIT](LICENSE)
