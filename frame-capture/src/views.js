// The capture sequence. One instruction per step, shown one at a time.
// scale: 'strip' = the fold-up stand strip in the plane of the frame front
//        'mat'   = the flat mat under a temple lying on the paper
//        'none'  = no reference can sit in the right plane, so the view stays unscaled
export const VIEWS = [
  {
    key: 'front',
    title: 'Front',
    instruction: 'Open both temples. Rest the bottom of the frame on top of the printed strip so the front of the frame lines up with the strip face. Hold the phone straight in front at lens height.',
    tip: 'Plain light wall behind. Whole frame and at least two strip markers in view.',
    instructionNoPrint: 'Open both temples and stand the glasses on a plain light surface, lenses facing you. Hold the phone straight in front at lens height.',
    tipNoPrint: 'No printout mode: this view is kept unscaled. Plain light wall behind, whole frame in view.',
    scale: 'strip',
    expectLenses: true,
  },
  {
    key: 'leftTemple',
    title: 'Left temple',
    instruction: 'Fold the right temple closed. Lay the glasses on their left side on the mat so the open left temple lies flat on the paper. Shoot straight down.',
    tip: 'Keep three or more corner markers and the whole temple in view.',
    instructionNoPrint: 'Fold the right temple closed. Lay the glasses on their left side on plain light paper so the open left temple lies flat. Shoot straight down.',
    tipNoPrint: 'No printout mode: this view is kept unscaled. Keep the whole temple in view.',
    scale: 'mat',
    side: 'left',
  },
  {
    key: 'rightTemple',
    title: 'Right temple',
    instruction: 'Fold the left temple closed. Lay the glasses on their right side on the mat so the open right temple lies flat on the paper. Shoot straight down.',
    tip: 'Keep three or more corner markers and the whole temple in view.',
    instructionNoPrint: 'Fold the left temple closed. Lay the glasses on their right side on plain light paper so the open right temple lies flat. Shoot straight down.',
    tipNoPrint: 'No printout mode: this view is kept unscaled. Keep the whole temple in view.',
    scale: 'mat',
    side: 'right',
  },
  {
    key: 'top',
    title: 'Top',
    instruction: 'Stand the glasses on a plain light surface with both temples open. Hold the phone directly above and shoot straight down.',
    tip: 'This view stays unscaled: no printed reference can sit at the height of the top bar.',
    scale: 'none',
    unscaledReason: 'No reference can be placed in the plane of the top bar, so this view is kept unscaled on purpose.',
  },
  {
    key: 'angled',
    title: 'Angled',
    instruction: 'Keep the glasses standing. Step to the side so you see the front and the left temple together, about halfway between the two. Shoot from lens height.',
    tip: 'This view stays unscaled: depth changes across the frame, so one reference cannot scale it.',
    scale: 'none',
    unscaledReason: 'Oblique view: the frame spans many depths, so no single reference plane is valid. Kept unscaled on purpose.',
  },
];

export const VIEW_BY_KEY = Object.fromEntries(VIEWS.map(v => [v.key, v]));

export const NO_PRINT_REASON = 'No printout mode: there is no reference in the picture, so this view is kept unscaled.';

// The view as it should be captured under the current mode. Without a printout no
// view waits for markers or tries to scale.
export function effectiveView(v, noPrint) {
  if (!noPrint || v.scale === 'none') return v;
  return { ...v, scale: 'none', instruction: v.instructionNoPrint, tip: v.tipNoPrint, unscaledReason: NO_PRINT_REASON, scaleIntent: v.scale };
}
