interface HexConeIconProps {
  size?: number;
}

/**
 * Faceted 3D hexagonal cone emblem representing Fluid AI.
 */
export function HexConeIcon({ size = 18 }: HexConeIconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 28 28" fill="none" aria-hidden="true">
      <polygon
        points="14,2 25,8.2 25,19.8 14,26 3,19.8 3,8.2"
        fill="#140408"
        stroke="#D91636"
        strokeWidth="1.6"
      />
      <polygon points="14,13.5 14,2 25,8.2" fill="#D91636" opacity="0.82" />
      <polygon points="14,13.5 25,8.2 25,19.8" fill="#18060B" opacity="0.9" />
      <polygon points="14,13.5 25,19.8 14,26" fill="#D91636" opacity="0.48" />
      <line x1="14" y1="13.5" x2="14" y2="2" stroke="#FFFFFF" strokeWidth="1" opacity="0.85" />
      <line x1="14" y1="13.5" x2="25" y2="8.2" stroke="#FF4D6D" strokeWidth="1" opacity="0.7" />
      <line x1="14" y1="13.5" x2="25" y2="19.8" stroke="#FF4D6D" strokeWidth="1" opacity="0.5" />
      <line x1="14" y1="13.5" x2="14" y2="26" stroke="#FFFFFF" strokeWidth="1" opacity="0.6" />
      <line x1="14" y1="13.5" x2="3" y2="19.8" stroke="#FF4D6D" strokeWidth="1" opacity="0.5" />
      <line x1="14" y1="13.5" x2="3" y2="8.2" stroke="#FF4D6D" strokeWidth="1" opacity="0.7" />
      <circle cx="14" cy="13.5" r="2.2" fill="#FFFFFF" />
    </svg>
  );
}

interface HexConeExpandProps {
  active: boolean;
}

/**
 * Expanding staggered 3D hexagonal cones animation triggered as the Ask Agent popup unfolds.
 */
export function HexConeExpand({ active }: HexConeExpandProps) {
  if (!active) return null;

  return (
    <div className="fluid-hex-cone-stage" data-testid="fluid-hex-cone-expand" aria-hidden="true">
      <svg className="fluid-hex-cone fluid-hex-cone-1" viewBox="0 0 120 120" fill="none">
        <polygon points="60,8 106,34 106,86 60,112 14,86 14,34" stroke="#D91636" strokeWidth="1.4" fill="rgba(217,22,54,0.14)" />
        <line x1="60" y1="54" x2="60" y2="8" stroke="#FF4D6D" strokeWidth="1" opacity="0.65" />
        <line x1="60" y1="54" x2="106" y2="34" stroke="#FF4D6D" strokeWidth="1" opacity="0.6" />
        <line x1="60" y1="54" x2="106" y2="86" stroke="#FFFFFF" strokeWidth="1" opacity="0.4" />
        <line x1="60" y1="54" x2="60" y2="112" stroke="#FF4D6D" strokeWidth="1" opacity="0.45" />
        <line x1="60" y1="54" x2="14" y2="86" stroke="#FF4D6D" strokeWidth="1" opacity="0.45" />
        <line x1="60" y1="54" x2="14" y2="34" stroke="#FFFFFF" strokeWidth="1" opacity="0.55" />
      </svg>

      <svg className="fluid-hex-cone fluid-hex-cone-2" viewBox="0 0 120 120" fill="none">
        <polygon points="60,16 98,38 98,82 60,104 22,82 22,38" stroke="#FFFFFF" strokeWidth="1.6" fill="rgba(14,15,20,0.35)" />
        <line x1="60" y1="58" x2="60" y2="16" stroke="#FFFFFF" strokeWidth="0.9" opacity="0.55" />
        <line x1="60" y1="58" x2="98" y2="38" stroke="#FFFFFF" strokeWidth="0.9" opacity="0.55" />
        <line x1="60" y1="58" x2="98" y2="82" stroke="#D91636" strokeWidth="0.9" opacity="0.5" />
        <line x1="60" y1="58" x2="22" y2="82" stroke="#D91636" strokeWidth="0.9" opacity="0.5" />
      </svg>

      <svg className="fluid-hex-cone fluid-hex-cone-3" viewBox="0 0 120 120" fill="none">
        <polygon points="60,26 88,43 88,77 60,94 32,77 32,43" stroke="#FF4D6D" strokeWidth="1.5" fill="rgba(217,22,54,0.22)" />
        <circle cx="60" cy="60" r="3" fill="#FFFFFF" />
      </svg>
    </div>
  );
}
