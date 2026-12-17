# 展示资源 / Showcase assets

All assets are original to this repository and covered by the root [MIT license](../LICENSE). The teal mark depicts three repository branches converging into one feature; it is not an Orca logo or approval badge.

| File | Purpose | Dimensions |
| --- | --- | --- |
| `icon.svg` / `icon.png` | Editable original mark / manifest icon | 256 × 256 |
| `cover.png` | Community cover | 1600 × 1000 |
| `feature-overview.png` | Captioned real panel canvas | 1600 × 1000 |
| `auto-group.png` | Captioned real auto-grouping canvas | 1600 × 1000 |
| `panel-overview.png` | Unscaled original panel render | 1000 × 900 |
| `panel-grouping.png` | Unscaled original grouping render | 1000 × 900 |

The fictional **Unified checkout / 统一结账** scenario connects `checkout-web`, `order-service` and `payment-api` on `feature/unified-checkout`. The overview shows all three attached; the earlier grouping preview shows the other two repositories as candidates to join the feature already containing the web repository. Candidates come from the project's real grouping function. Paths are intentionally nonexistent, host identifiers are fictional, and there are no real sessions, user details, credentials or business repositories. Agent states and Git counts are explicit fixture data, not evidence that a session ran.

`src/showcase.ts` supplies static snapshots to the **real** `src/panel.tsx` through `orca/testing`. `scripts/export-showcase.mjs` mounts only that panel on a mock host; it never loads the worker. `scripts/render-assets.mjs` loads the installed Orca component renderer and CSS into a separate headless Chrome process, using a loopback-only HTTP server with external browser requests blocked. The full raw panel images are placed on the canvases at 1:1 size: no stretching, invented controls or obscured UI. Canvas annotations explain actions and context boundaries; they are outside the panel.

Native `orca plugin shot . --scenario communityOverview` was refused because Orca's window was visible. The workflow did not hide, minimize or switch the user's window. No plugin was installed, development-loaded, opened or approved.

To reproduce with your trusted local Orca installation, Node and a separate `playwright-core` installation (do not commit dependencies):

```sh
node --import file:///absolute/path/to/orca/resources/app.asar.unpacked/resources/plugins/declarative/orca-test-register.mjs scripts/export-showcase.mjs
node scripts/render-assets.mjs /absolute/path/to/orca/resources /absolute/path/to/playwright-core
```

The current offline adapter uses the installed bundle's React, ReactDOM and TooltipProvider exports (`hIt`, `t`, `wlt`); those internal export names can change between Orca builds. It fails rather than substituting a hand-drawn panel. Set `CHROME_PATH` when Chrome is elsewhere. Generated trees stay under ignored `.orca/showcase/`; only the final PNGs, original SVG, fixtures and reproduction scripts belong in the release.

The mock-host check scenarios are `communityOverview` and `communityAutoGroup`; the presentation tests verify repository/agent state rendering and grouping without create/launch calls. If Orca is already hidden or minimized, native scenario shots can be taken without changing live storage or sessions, but the checked-in showcase uses the offline method above.
