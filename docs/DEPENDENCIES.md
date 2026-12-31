# Dependencies

Shipped to users (full texts in [`public/licenses.txt`](../public/licenses.txt)):

| What | Why | Licence |
| --- | --- | --- |
| [onnxruntime-web](https://github.com/microsoft/onnxruntime) | Runs the selection model in WebAssembly. Loaded on first use (about 4 MB compressed) | MIT |
| [U²-Net small](https://github.com/xuebinqin/U-2-Net) | Finds the subject. ONNX conversion from [rembg](https://github.com/danielgatis/rembg/releases/tag/v0.0.0); 4.6 MB, loaded on first use | Apache-2.0 |
| [Barlow Semi Condensed](https://github.com/jpt/barlow) | Interface typeface, served from this site | OFL-1.1 |

Development only: TypeScript, Vite, Vitest, Playwright.

Test photos `coffee.jpg` (Rachel Michetti) and `cat.jpg` (Stéfan van der Walt) are CC0, from the [scikit-image](https://github.com/scikit-image/scikit-image) sample data.
