// Global analyzer settings. One set of values for every view and every frame.
// These are physical or image quality limits chosen from first principles,
// never per fixture. tests/config.lock records the hash used for the holdout run.
export const CONFIG = {
  analysisLongSide: 1600,      // px; captured images are analysed at this size
  previewLongSide: 480,        // px; live camera checks

  // exposure
  tooDarkMean: 55,             // mean luma (0..255) below this = too dark
  tooBrightClippedFrac: 0.35,  // share of pixels at >= 252 luma = blown out
  minPaperContrast: 0.35,      // dark class must be this much darker than paper (normalised)

  // segmentation
  illumBlock: 48,              // px block for paper brightness estimate (analysis size)
  minComponentFrac: 0.0004,    // components smaller than this share of image are noise/text

  // framing
  minFrameLongSideFrac: 0.30,  // frame must span at least this share of the image long side
  borderTouchPx: 2,            // frame pixels within this many px of the edge count as clipped
  borderTouchMinPx: 3,         // at least this many touching pixels before we call it clipped

  // sharpness: max gradient / local contrast at frame edges.
  // A step edge scores ~0.5; gaussian blur sigma s scores ~0.4/s.
  // 0.2 corresponds to roughly sigma 2 px at analysis size.
  minEdgeSharpness: 0.20,
  sharpnessWindow: 7,          // half window (px) for local contrast

  // markers
  markerMinSidePx: 14,
  markerBorderDarkFrac: 0.85,
  markerMaxBitErrors: 1,

  // scale reliability
  maxReprojRmsPx: 1.5,         // homography fit worse than this = unreliable scale
  maxCardTiltRatio: 1.25,      // local scale ratio across the reference; above = too oblique
  edgeLocPx: 0.5,              // 1 sigma edge localisation per edge
  frontPlaneOffsetMm: 4,       // assumed max gap between strip face and frame front
  phoneHfovDeg: [60, 75],      // assumed horizontal field of view range of a phone main camera
  unverifiedPrintRel: 0.03,    // 1 sigma scale error when the 100 mm check was not measured

  // front view: lens openings
  minLensFrac: 0.004,          // a lens opening must cover at least this share of the image
  minSecondLensRatio: 0.25,    // second opening at least this share of the first

  // live auto capture
  stableDiff: 2.2,             // mean abs diff (0..255) between preview frames
  stableMs: 800,
  autoCooldownMs: 2500,
};
