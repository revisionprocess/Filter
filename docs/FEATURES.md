# Features

## Filters

Every filter has an intensity from 0 to 100% and can apply to the whole photo, the subject or the background.

| Filter | Character | Own controls |
| --- | --- | --- |
| LUX | Black and white points from the histogram, opened shadows, held highlights, local contrast, protected skin | Clarity, vignette |
| 35MM | Shifted dye curves, soft focus, lens flaws, halation, leaks, dust, grain | Grain, leaks, lens flaws, dust, date, new pattern |
| MONO | Luminance measured in linear light | Contrast, grain |
| NOIR | Red-filter response and a steep film curve | Drama, grain, vignette |
| VELOCITY | Directional or zoom blur with light streaks and colour split | Motion, angle, streaks, split, keep subject sharp |
| Y2K | Flash falloff, clipped highlights, green shadows, real DCT block artefacts | Flash, noise, compression, date, new pattern |
| PORTRAIT | Disc-shaped lens blur that never bleeds the subject | Blur, edge softness, subject light |
| POSTER | Flat inks from 1 to 8 colours, with SVG export | Colours, inks, threshold, spread, detail, simplify, dither, transparent |
| COOL, WARM | White balance in linear light; clean or soft highlights | Chill / gold |
| RETRO | Faded print: greens to olive, blues to teal | Age, grain |
| SUNNY | Light from a chosen side, lifted shadows, bloom | Sunlight, sun position |
| NIGHT | Day for night, with bright lights kept warm and glowing | Darkness, city lights |
| VIVID | Chroma that approaches a limit gradually | Colour, punch |
| CINEMA | Teal and amber grade on a filmic curve | Grade, grain |
| MATTE | Lifted blacks, compressed broad tones | Black lift, smoothness |
| DREAM | Pastels, haze and glow | Haze, pastel |

## Limits worth knowing

- **Selection** finds the most prominent subject, not a named object. Fine hair and glass may need the brush or lasso.
- **Selection edges** are stored at up to 1536 px and interpolated in larger exports.
- **Healing** borrows nearby texture. It suits dust, blemishes and small distractions; it does not invent missing objects.
- **Zoomed previews** show the working copy (2560 px, 1800 px on phones). Exports use every pixel of the original.
- **Export size** is limited by the device's graphics processor: 8192 or 16384 px per side on most, 4096 px on some older phones. If a size cannot be rendered, Filter saves the largest that can and says so.
- **SVG** is offered only for POSTER at 100% on the whole photo without dither. Lens and film effects are left out of it, because they are not flat shapes.
- **Metadata** such as location and camera details is not written to exports. Colours are exported as sRGB with 8 bits per channel.
- **File sizes** shown before exporting are estimates.
