// The fisheye lens on the far view: which save the pointer means, and where each tile is drawn relative to rest. Free of
// "@/" imports so its tests run under node. The lens never writes a position.
export {
  LENS_DIM,
  LENS_MIN,
  LENS_PREVIEW_RADIUS,
  LENS_RADIUS,
  LENS_SHOWN,
  LENS_SIZE,
  LENS_SPRING,
  lensStrengthAtZoom,
  lensTargets,
  pickTile,
  PROXY_KEEP,
  springCoefficients,
  type Geometry,
  type LensInput,
  type Point,
} from "../../lib/fisheye-math"
