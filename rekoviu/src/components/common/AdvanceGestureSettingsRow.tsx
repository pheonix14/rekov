'use client';

import React from 'react';
import { estimateDistanceCm, useGesture } from '@/contexts/GestureContext';

interface AdvanceGestureSettingsRowProps {
  borderColor: string;
  textColor: string;
  mutedColor: string;
  accentColor?: string;
}

export function AdvanceGestureSettingsRow({
  borderColor,
  textColor,
  mutedColor,
  accentColor = '#D91636',
}: AdvanceGestureSettingsRowProps) {
  const {
    pointerSpeed,
    setPointerSpeed,
    gestureSensitivity,
    setGestureSensitivity,
    resetGestureTuning,
    advanceGesture,
    setAdvanceGesture,
    proximityThreshold,
    setProximityThreshold,
    previewOpen,
    setPreviewOpen,
    telemetry,
  } = useGesture();

  const targetCm = estimateDistanceCm(proximityThreshold) ?? 73;
  const speedDisplay = `${pointerSpeed.toFixed(1)}x`;
  const sensitivityPct = Math.round(gestureSensitivity * 100);
  const isTuningCustom = Math.abs(pointerSpeed - 1.0) > 0.01 || Math.abs(gestureSensitivity - 1.0) > 0.01;

  return (
    <>
      {/* Touchpad Pointer Speed & Gesture Sensitivity */}
      <div
        style={{
          marginTop: 12,
          padding: '10px 12px',
          borderRadius: 10,
          background: 'rgba(255,255,255,0.03)',
          border: `1px solid ${borderColor}`,
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span style={{ fontFamily: "'Space Grotesk'", fontSize: 12, fontWeight: 700, color: textColor }}>
            Touchpad Pointer Controls
          </span>
          {isTuningCustom && (
            <button
              type="button"
              onClick={resetGestureTuning}
              style={{
                background: 'none',
                border: `1px solid ${borderColor}`,
                color: mutedColor,
                fontFamily: "'Space Grotesk'",
                fontSize: 10,
                fontWeight: 700,
                padding: '2px 7px',
                borderRadius: 4,
                cursor: 'pointer',
              }}
            >
              Reset
            </button>
          )}
        </div>

        {/* Speed */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 11 }}>
            <span style={{ color: mutedColor, fontFamily: "'Space Grotesk'" }}>Gesture Speed</span>
            <strong style={{ color: accentColor, fontFamily: "'Space Grotesk'" }}>{speedDisplay}</strong>
          </div>
          <input
            type="range"
            min={0.4}
            max={2.5}
            step={0.1}
            aria-label="Gesture Speed"
            value={pointerSpeed}
            onChange={(e) => setPointerSpeed(parseFloat(e.target.value))}
            style={{ width: '100%', accentColor, cursor: 'pointer' }}
          />
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10, color: mutedColor }}>
            <span>Slow (0.4x)</span>
            <span>Balanced (1.0x)</span>
            <span>Fast (2.5x)</span>
          </div>
        </div>

        {/* Sensitivity */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 11 }}>
            <span style={{ color: mutedColor, fontFamily: "'Space Grotesk'" }}>Gesture Sensitivity</span>
            <strong style={{ color: accentColor, fontFamily: "'Space Grotesk'" }}>{sensitivityPct}%</strong>
          </div>
          <input
            type="range"
            min={0.3}
            max={2.0}
            step={0.05}
            aria-label="Gesture Sensitivity"
            value={gestureSensitivity}
            onChange={(e) => setGestureSensitivity(parseFloat(e.target.value))}
            style={{ width: '100%', accentColor, cursor: 'pointer' }}
          />
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10, color: mutedColor }}>
            <span>Steady (30%)</span>
            <span>Normal (100%)</span>
            <span>Ultra (200%)</span>
          </div>
        </div>

        <span style={{ fontFamily: "'Space Grotesk'", fontSize: 10, color: mutedColor, lineHeight: 1.35 }}>
          Touchpad glide: flick fast to cross screen, close fist or re-enter hand to clutch.
        </span>
      </div>

      {/* Advance Gesture (Proximity Lock) */}
      <div style={{ marginTop: 14, paddingTop: 14, borderTop: `1px solid ${borderColor}` }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          <span style={{ fontFamily: "'Space Grotesk'", fontSize: 15, color: textColor }}>
            Advance Gesture
          </span>
          <span style={{ fontFamily: "'Space Grotesk'", fontSize: 11, color: mutedColor }}>
            {advanceGesture
              ? `Face & near-distance gate active (within ~${targetCm} cm). Blocks random clicks.`
              : 'Activate gestures only when a nearby human face is controlling.'}
          </span>
        </div>

        <button
          type="button"
          role="switch"
          aria-checked={advanceGesture}
          onClick={() => setAdvanceGesture(!advanceGesture, !advanceGesture)}
          style={{
            background: advanceGesture ? 'rgba(16,185,129,0.18)' : 'none',
            border: `1px solid ${advanceGesture ? '#10b981' : borderColor}`,
            color: advanceGesture ? '#10b981' : mutedColor,
            padding: '4px 12px',
            fontSize: 13,
            fontFamily: "'Space Grotesk'",
            borderRadius: 4,
            cursor: 'pointer',
            fontWeight: 700,
            minWidth: 56,
          }}
        >
          {advanceGesture ? 'ON' : 'OFF'}
        </button>
      </div>

      {advanceGesture && (
        <div
          style={{
            marginTop: 12,
            padding: '10px 12px',
            borderRadius: 10,
            background: 'rgba(255,255,255,0.03)',
            border: `1px solid ${borderColor}`,
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 11 }}>
            <span style={{ color: mutedColor, fontFamily: "'Space Grotesk'" }}>
              Near Distance Limit: <strong style={{ color: textColor }}>~{targetCm} cm</strong>
            </span>
            <span
              style={{
                fontFamily: "'Space Grotesk'",
                fontWeight: 700,
                color: telemetry.withinRange ? '#10b981' : '#f59e0b',
              }}
            >
              {telemetry.withinRange
                ? `In Range (~${telemetry.estimatedCm ?? targetCm} cm)`
                : telemetry.detected
                ? `Too Far (~${telemetry.estimatedCm ?? '?'} cm)`
                : 'No Face Detected'}
            </span>
          </div>

          <input
            type="range"
            min={0.10}
            max={0.45}
            step={0.01}
            aria-label="Advance Gesture activation closeness"
            value={proximityThreshold}
            onChange={(e) => setProximityThreshold(parseFloat(e.target.value))}
            style={{ width: '100%', accentColor: '#10b981', cursor: 'pointer' }}
          />

          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10, color: mutedColor }}>
            <span>Further (~160cm)</span>
            <span>Closer (~36cm)</span>
          </div>

          <button
            type="button"
            onClick={() => setPreviewOpen(!previewOpen)}
            style={{
              width: '100%',
              padding: '6px 10px',
              borderRadius: 6,
              border: `1px solid ${previewOpen ? '#10b981' : accentColor}`,
              background: previewOpen ? 'rgba(16,185,129,0.16)' : 'rgba(217,22,54,0.12)',
              color: previewOpen ? '#34d399' : accentColor,
              fontFamily: "'Space Grotesk'",
              fontSize: 11,
              fontWeight: 700,
              letterSpacing: '0.04em',
              cursor: 'pointer',
            }}
          >
            {previewOpen ? 'HIDE LIVE DISTANCE PREVIEW' : 'OPEN LIVE DISTANCE PREVIEW'}
          </button>
        </div>
      )}
      </div>
    </>
  );
}
