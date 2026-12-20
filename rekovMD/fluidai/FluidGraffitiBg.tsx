/**
 * MediVERSE (http://localhost:3000/) & XTREME Command Center Obsidian Backdrop.
 * Combines pure pitch-black void, subtle film texture, radial vignette, giant faint REKOVMD watermark,
 * and centered brushstroke Panda glow without cursor hijacking or clutter.
 */
export function FluidGraffitiBg() {
  return (
    <div className="fluid-graffiti-bg" data-testid="fluid-graffiti-3d-bg" aria-hidden="true">
      <div className="xtreme-bg-grain" />
      <div className="xtreme-bg-vignette" />
      <div className="xtreme-bg-watermark">REKOVMD</div>
      <div className="panda-center-stage">
        <div className="panda-center-halo" />
        <img src="./panda-glow.png" alt="" className="panda-center-emblem" />
      </div>
    </div>
  );
}
