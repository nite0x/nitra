# Nitra brand reference

<img src="nitra-logo-reference-v2.png" alt="Nitra application icon" width="160">

The [vector master](../../../web/nitra.svg) defines the application icon. Keep the rounded white N and the four-point star above its right stroke on a black rounded square. Preserve the transparent corners, spacing and proportions shown in the [approved reference](nitra-logo-reference-v2.png).

Use the symbol alone for application icons. When pairing it with a wordmark, use only **Nitra** and center the text vertically against the symbol.

## Production assets

After `npm ci`, run `npm run brand:icons` from the repository root whenever the master changes. The script uses the locked Tauri CLI and updates these files.

- Browser — `web/nitra.png` and `web/nitra.ico` alongside the SVG master
- Desktop startup — `desktop/nitra.svg`
- Website — `website/assets/nitra.svg`
- Desktop packaging — `src-tauri/icons/icon.png`, `icon.ico` and `icon.icns`

The macOS icon centers the artwork at 81.25% of the canvas width. Check small sizes on light and dark backgrounds before release.

## Other artwork

The supplied [black mark](marks/nitra-black.svg) and [white mark](marks/nitra-white.svg) have transparent backgrounds. The [inverse icon](marks/nitra-inverse.svg) uses a white tile. These variants are maintained separately from the generated assets.

Keep previous references when adding a new version. The [original reference](nitra-logo-reference-v1.png) is retained for historical use. See the [migration guide](migration.md) for retained data and installation identities.
