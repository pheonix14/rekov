'use client';

/**
 * Pure GPU-composited dark clinical ambient backdrop.
 * Avoids external image CDN requests so pages load immediately offline and online.
 */
export function BackgroundLayer() {
  return (
    <div
      id="bg-wrap"
      style={{
        background:
          'radial-gradient(circle at 18% 22%, rgba(217, 22, 54, 0.14) 0%, transparent 45%), radial-gradient(circle at 82% 78%, rgba(217, 22, 54, 0.08) 0%, transparent 48%), #050508',
      }}
    />
  );
}
