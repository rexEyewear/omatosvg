# Frame capture prototype

A phone web app that walks someone through photographing an eyewear frame from five views, checks each photo on the device, and exports one local bundle per scan for the Studio import (built separately). Capture and handoff only. Nothing here touches Studio, and no image is sent anywhere: the photos are analysed in the phone's browser, stored in its IndexedDB, and leave the phone only when the user exports the zip.

## Open it on a phone

You need a computer and a phone on the same Wi-Fi.

1. On the computer: `cd frame-capture && python3 serve.py`
2. It prints an address such as `https://192.168.1.23:8443/`. Type that into the phone's browser.
3. The certificate is self-signed, so the phone warns once. iPhone Safari: Show Details, then "visit this website", then Visit Website. Android Chrome: Advanced, then Proceed.
4. Allow camera access when asked.
5. Print the reference from the same address plus `print.html` (any printer, 100% / Actual size).

`python3 serve.py --http` also works and needs no certificate, but browsers block the live camera on plain HTTP, so auto capture is off and each step uses the phone's own camera app instead.

HTTPS needs the `openssl` command, which macOS and Linux already have. The certificate lands in `frame-capture/.certs/` (ignored by git) and lasts 30 days.

## The flow

1. **Print check.** The user measures the 100 mm check line on the printout. A wrong printer scale becomes a correction factor; not measuring is allowed but widens every scaled uncertainty and is written into the bundle. **I don't have a printout** starts No printout mode: the app never waits for markers, ignores any that happen to be in a photo, and keeps every view unscaled with that reason. The quality checks (blur, clipping, obstruction, exposure) still apply.
2. **Five views, one instruction at a time:** front, left temple, right temple, top, angled. Each step shows a single instruction, the live camera, and one hint at a time ("Move closer", "Hold still", "Show at least 2 strip markers").
3. **Auto capture** fires when the preview has been steady for 0.8 s (frame to frame difference) and the quick checks pass. The shutter button is always there as a manual fallback, and "Camera app" uses the phone's native camera.
4. **Review.** Every capture is fully analysed. A rejected photo taken with the shutter button or the camera app can be **saved as an unverified reference**: it goes into the bundle with its rejection reasons, flagged as never usable for measurements or automatic reconstruction, and with no scale or measurements at all. Auto capture never produces one; it only fires on photos that pass. Defects it can detect block acceptance with a plain reason and a Retake button. A missing or unreliable scale reference never blocks the photo: the user chooses to retake with the reference or keep the view explicitly unscaled.
5. **Overview.** Accepted views stay put. Retaking one view never touches the others, and a failed retake can fall back to the previous good photo. A view can be skipped; it is recorded as missing, never mirrored from the other side.
6. **Export** writes `<scanId>_<captureRevision>.zip`.
7. **Change print calibration** (on the overview) re-measures every accepted photo from its stored bytes with the new correction.

### Which views are scaled

| View | Reference | Why |
|---|---|---|
| Front | Fold up stand strip, 3 markers | The frame rests on the strip, so the strip face is within a few mm of the frame front |
| Left / right temple | Flat mat, 4 corner markers | The open temple lies flat on the paper |
| Top | none, unscaled on purpose | No reference can sit at the height of the top bar |
| Angled | none, unscaled on purpose | The frame spans many depths; one plane cannot scale it |

Scale comes from a homography fitted to every visible marker corner (8 to 16 points), so phone tilt within the reference plane is corrected rather than ignored.

## What the checks can detect

| Check | How | Blocks? |
|---|---|---|
| Too dark / blown out | mean luma, share of clipped pixels | yes |
| No frame / too small | dark silhouette after lighting normalisation; span under 30% of the image | yes |
| Clipped | frame pixels on the image border | yes |
| Obstruction from outside | any non paper region (dark or off colour, e.g. skin) joining the frame to the image edge | yes |
| Blur and motion blur | edge sharpness = max gradient / local contrast, worst of 4 edge directions (catches one directional motion blur) | yes |
| Front lens openings | two enclosed openings must be visible | yes |
| Scale reference missing / too oblique | marker count; fit residual; scale ratio across the reference | asks: retake or keep unscaled |

**It cannot detect:** a dark object lying on the frame fully inside the picture (it merges with the rim; included as a documented test case), a frame that is not in the reference plane (stated as an assumption, never verified), wrong view content (it does not know a temple from a front), reflections inside the lens openings, and clear or very light frames, which do not separate from white paper.

## Bundle format (the handoff contract)

### Scan ID and capture revision

Every bundle names two IDs, in `manifest.json`, in every `views/*.json`, in `README.txt` and in the file name:

* `scanId` (e.g. `FC-20261207-153012-7K3Q`) is fixed when the scan starts and never changes.
* `captureRevision` (e.g. `cr-50acb9361a373841d11a5cff`) is a fingerprint of the capture: the scan ID, the print calibration, and for each view either the accepted photo (sha256 of the stored JPEG, its capture time, the user's decisions such as "kept unscaled") or the skip.

So:

| What happens | scanId | captureRevision |
|---|---|---|
| Rejected photo saved as unverified reference | same | new |
| Switching to or from No printout mode | same | new |
| Same capture downloaded again later | same | same (only `exportedAt` differs) |
| Retake rejected, original photo kept | same | same |
| Replacement photo accepted (any view) | same | new |
| Print calibration changed | same | new |
| Same calibration entered again | same | same |
| View skipped | same | new |

Export time, attempt counters and rejected retakes are not inputs, so they cannot move the revision. `revisionHistory` in the manifest lists every revision of the scan with its time and what changed (for example `leftTemple photo replaced`, `calibration changed (100 -> 98 mm on the 100 mm line)`). The hash is computed in plain JS so it also works on plain HTTP, where the browser's own crypto API is unavailable.

### Layout

```
FC-20261207-153012-7K3Q/
  manifest.json          everything below, plus print check, reference layout, analyzer settings
  README.txt             human summary
  views/front.jpg        accepted photo, re-encoded (EXIF and location stripped)
  views/front.json       per view record
  views/leftTemple.jpg|json
  views/top.jpg|json
  views/angled.jpg|json
```

`manifest.json` has `schema: "frame-capture-bundle/3"`, `captureMode` (`printout` or `no-printout`), `measurementViews`, `reconstructionViews`, `referenceOnlyViews`, `scanId`, `captureRevision`, `captureRevisionDefinition`, `revisionHistory`, `print` (`verified`, `measuredMm`, `correction`), `reference` (marker layout in mm), `analyzerConfig`, `viewOrder`, `uncertaintyNotes` and `views`. Each view is either

* `status: "accepted"` with `scanId`, `captureRevision`, `file`, `imageSha256`, `captureMode` (`auto`, `manual`, `camera-app`), `attempts` (count when this photo was accepted), `image` sizes, `scale`, `measurements`, `checks`, `markersAnalysisPx`, `userDecisions`; or
* `status: "unverified_reference"` with `file` (`views/<view>.unverified.jpg`), `imageSha256`, `rejectionReasons` (code and message), `diagnostics.metricsAtCapture`, `usableForMeasurement: false`, `usableForReconstruction: false`, and deliberately no `scale`, `measurements` or marker geometry; or
* `status: "missing"` with `reason` and a note that nothing was mirrored or inferred.

Accepted views also carry `usableForMeasurement` (true only when scaled) and `usableForReconstruction` (true). The importer should build from `reconstructionViews` and measure from `measurementViews` only.

`scale` is either `{status: "scaled", method, markersUsed, pxPerMmAtFrame, homographyMmToAnalysisPx, analysisToOriginalScale, reprojectionRmsPx, tiltRatio, estimatedCameraDistanceMm, printCorrection, printVerified, relativeSigma, planeAssumption}` or `{status: "unscaled", reason}`. The homography maps reference mm to analysis pixels; multiply by `analysisToOriginalScale` for the stored JPEG.

Measurements are computed from the stored JPEG itself, so they reproduce from the bundle's own files. They are estimates with `valueMm` and `u95Mm` (an approximate 95% band combining marker fit, the plane assumption, the print check and edge localisation). Front: overall width and height, boxing A and B per lens, DBL. Image left is the wearer's right lens and is labelled that way. Temples: the longest straight line across the silhouette (tip to the raised front), which is not the length along the curve. Unscaled views carry pixel values only, marked "do not convert to mm".

## Tests

All tests use synthetic images with known geometry: each scene is drawn in mm in the reference plane, then projected through a camera homography with tilt, roll, lighting gradient, vignetting, sensor noise and JPEG compression. Ground truth comes from the drawn geometry, never from the analyzer.

```
cd frame-capture/tests
python3 gen_fixtures.py dev                 # 30 dev fixtures
node run-fixtures.mjs dev                   # analyzer in a phone sized Chromium
python3 gen_fixtures.py y4m /tmp/cam.y4m    # fake camera video
node e2e.mjs /tmp/cam.y4m /tmp/e2e          # full phone flow, seven exports, revision cases
python3 gen_fixtures.py y4m /tmp/cam_nostrip.y4m nostrip
node e2e-fallbacks.mjs /tmp/cam_nostrip.y4m /tmp/e2e-fb   # unverified references and No printout mode
node check-print.mjs /tmp                   # printable reference decodes at true size
python3 gen_fixtures.py holdout && node run-fixtures.mjs holdout
```

Needs Python 3 with numpy and Pillow, Node 18+, and Playwright with Chromium.

### Results

* **Dev, 30/30.** Round, rectangular and cat eye fronts in small, medium and large sizes, black, tortoise and navy, a thin metal style rim, an asymmetric frame (round left lens, rectangular right lens, different sizes), a strongly rolled and tilted shot, an asymmetric temple pair of different lengths. 66 measurements, worst error 0.27 mm, mean 0.17 mm, every one inside its own stated band. Every detectable defect (gaussian blur, motion blur, clipped front, clipped temple, finger on the front, hand on a temple, underexposure, frame too far away, motion blurred top, blurred angled) requested a retake with the right reason. Mild blur (sigma 1 px) was correctly accepted. Missing strip, single marker, two of four mat markers and an extremely oblique strip all left the photo acceptable but refused to invent a scale. The coin on the rim was not detected, as expected and documented.
* **Holdout, 5/5, run once after freezing.** Aviator with a double bridge (an extra enclosed opening the dev set never had), asymmetric hexagonal lenses, a clipped aviator, a blurred hexagon, a thin temple. Worst error 0.27 mm.
* **End to end:** see `tests/results/e2e.txt`. Auto capture from a live (fake) camera, retake flow, skipped temple recorded as missing with no file, explicit keep unscaled, and seven exports covering the revision rules: a repeat download keeps both IDs, a rejected retake keeps the revision, an accepted replacement and a calibration change each issue a new revision under the same scan ID, and recalibration rescales the front measurements by exactly the correction (x0.98) without touching any photo.
* **Fallbacks:** see `tests/results/e2e-fallbacks.txt`. With a camera showing no markers, printout mode keeps waiting (no auto capture in 5 s, hint asks for strip markers) while No printout mode auto captures in about 3 s. A genuinely clipped front and a genuinely clipped temple are still rejected in both modes; saved as unverified references they appear in the zip as `*.unverified.jpg` with the reason, outside `measurementViews` and `reconstructionViews`, and with no scale or measurement fields anywhere. A No printout bundle contains no mm value at all. Adding the printout later re-measures views whose photos contain markers; the clipped temple stays unmeasured.
* **Printable reference:** PDF at A4 and Letter rasterised at 254 dpi measures exactly 184 x 250 mm across the mat markers and 162 mm across the strip; the detector decodes all 7 markers from the rendered page.

### Not tuning to fixtures

`src/config.js` holds one set of physical and image quality limits for every view, written before the first test run. It was never changed: the first dev run and the holdout run report the same sha256 (`549bd117…`), recorded in `tests/config.lock`, and `run-fixtures.mjs` refuses the holdout run if the file changes. The two dev failures on the first run were fixture bugs (a bridge that did not touch its rims, and a "clipped" temple that was not actually clipped), fixed in the generator, not the analyzer.

## Known cause of real phone rejections (found, not yet fixed)

On a real Android phone, front, temple and top shots were rejected even on white paper. A synthetic reproduction points at one likely cause: when the table shows along any edge of the picture, the largest dark region is the table, the scanner takes it for the frame, and reports the frame as clipped. The same photos pass when the paper fills the picture. Separately, mildly soft photos sit right on the blur limit. The fix (telling a solid background region at the edge apart from a thin frame) is an analyzer change, so it was left out of this change on purpose. It should be checked against the real photos first: the unverified references in an exported zip now carry the photo, the rejection codes and the check metrics needed to confirm it.

## Needs real world testing

* Real phones: iOS Safari and Android Chrome camera resolution, autofocus hunting, how video frames compare with full photos, and whether the auto capture stability threshold feels right in a hand.
* Real frames: glossy acetate reflections, transparent and light coloured frames, thin metal and rimless frames (rimless has no closed outline at all), nose pads, demo lenses with logos or glare.
* Real printers and paper: curl, toner gain, strip stability when folded and taped to a book.
* The front plane assumption: how far real frame fronts sit behind the strip face, and frame wrap (curvature) versus a flat reference.
* The temple view: the raised front near the hinge projects outward with perspective, which lengthens the straight line measurement by an amount that depends on camera height.
* Real backgrounds: shadows, textured tables, patterned walls; the analyzer expects plain light paper or wall.
* Thresholds: blur (0.20) and the 4 mm plane offset are reasoned estimates; real captures should calibrate them, once, globally.
* Studio import: the bundle schema is a proposal for that team to confirm.

## Files

```
index.html, styles.css   phone UI
print.html               printable mat and stand strip, drawn from src/layout.json
serve.py                 local HTTPS/HTTP server for testing on a phone
src/app.js               flow, live camera loop, auto capture, review, export
src/analyze.js           checks, marker detection, homography scale, measurements (pure, no DOM)
src/geometry.js          homography fit, hull, line fit
src/config.js            the single set of analyzer limits (frozen)
src/views.js             the five steps, their instructions, No printout variants
src/layout.json          marker codes and printed positions in mm
src/revision.js          capture revision fingerprint and history
src/sha256.js            plain JS SHA-256 (works without https)
src/store.js, zip.js     on device storage, zip writer
tests/                   fixture generator, runners, results
```
