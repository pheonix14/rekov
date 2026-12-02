'use client';

import React, { useEffect, useRef } from 'react';
import { estimateDistanceCm, useGesture } from '@/contexts/GestureContext';

export function AdvanceGesturePreviewModal() {
  const {
    enabled,
    setEnabled,
    advanceGesture,
    setAdvanceGesture,
    proximityThreshold,
    setProximityThreshold,
    previewOpen,
    setPreviewOpen,
    telemetry,
    status,
    getVideoElement,
  } = useGesture();

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const latestRef = useRef({ telemetry, proximityThreshold, status, advanceGesture });

  useEffect(() => {
    latestRef.current = { telemetry, proximityThreshold, status, advanceGesture };
  }, [telemetry, proximityThreshold, status, advanceGesture]);

  useEffect(() => {
    if (!previewOpen) return;
    let rafId = 0;

    const drawFrame = () => {
      const canvas = canvasRef.current;
      const video = getVideoElement();
      if (canvas) {
        const ctx = canvas.getContext('2d');
        if (ctx) {
          const w = canvas.width;
          const h = canvas.height;
          ctx.clearRect(0, 0, w, h);

          if (video && video.readyState >= 2) {
            // Draw horizontally mirrored camera feed so movement matches user perspective
            ctx.save();
            ctx.translate(w, 0);
            ctx.scale(-1, 1);
            ctx.drawImage(video, 0, 0, w, h);
            ctx.restore();
          } else {
            ctx.fillStyle = '#0b0e14';
            ctx.fillRect(0, 0, w, h);
            ctx.fillStyle = '#94a3b8';
            ctx.font = '600 12px "Space Grotesk", sans-serif';
            ctx.textAlign = 'center';
            ctx.fillText('Starting camera & face proximity sensor...', w / 2, h / 2);
          }

          const { telemetry: tel, proximityThreshold: thresh, advanceGesture: advOn } = latestRef.current;
          // Draw subtle framing guide corners
          ctx.strokeStyle = 'rgba(255,255,255,0.22)';
          ctx.lineWidth = 1.5;
          const pad = 12;
          const leg = 14;
          ctx.beginPath();
          ctx.moveTo(pad, pad + leg); ctx.lineTo(pad, pad); ctx.lineTo(pad + leg, pad);
          ctx.moveTo(w - pad - leg, pad); ctx.lineTo(w - pad, pad); ctx.lineTo(w - pad, pad + leg);
          ctx.moveTo(pad, h - pad - leg); ctx.lineTo(pad, h - pad); ctx.lineTo(pad + leg, h - pad);
          ctx.moveTo(w - pad - leg, h - pad); ctx.lineTo(w - pad, h - pad); ctx.lineTo(w - pad, h - pad - leg);
          ctx.stroke();

          if (tel.detected && tel.box) {
            const bw = tel.box.wNorm * w;
            const bh = tel.box.hNorm * h;
            // Mirror X coordinate because feed is mirrored horizontally
            const bx = Math.max(2, w - (tel.box.xNorm * w + bw));
            const by = Math.max(2, tel.box.yNorm * h);

            const unlocked = !advOn || tel.withinRange;
            const strokeColor = unlocked ? '#10b981' : '#f59e0b';
            ctx.strokeStyle = strokeColor;
            ctx.lineWidth = 2.5;
            ctx.strokeRect(bx, by, bw, bh);

            const labelText = unlocked
              ? `HUMAN OK ~${tel.estimatedCm ?? '?'}cm`
              : `TOO FAR ~${tel.estimatedCm ?? '?'}cm`;
            ctx.font = '700 11px "Space Grotesk", sans-serif';
            const pillW = Math.max(108, ctx.measureText(labelText).width + 14);
            const pillY = Math.max(4, by - 22);
            ctx.fillStyle = unlocked ? 'rgba(6, 95, 70, 0.9)' : 'rgba(146, 64, 14, 0.9)';
            ctx.fillRect(bx, pillY, pillW, 18);
            ctx.fillStyle = '#ffffff';
            ctx.textAlign = 'left';
            ctx.fillText(labelText, bx + 6, pillY + 13);
          } else if (video && video.readyState >= 2 && advOn) {
            ctx.fillStyle = 'rgba(127, 29, 29, 0.78)';
            ctx.fillRect(w / 2 - 110, h - 34, 220, 22);
            ctx.fillStyle = '#fecaca';
            ctx.font = '700 11px "Space Grotesk", sans-serif';
            ctx.textAlign = 'center';
            ctx.fillText('NO HUMAN FACE — GESTURES LOCKED', w / 2, h - 19);
          }
        }
      }
      rafId = requestAnimationFrame(drawFrame);
    };

    rafId = requestAnimationFrame(drawFrame);
    return () => cancelAnimationFrame(rafId);
  }, [previewOpen, getVideoElement]);

  if (!previewOpen) return null;

  const targetMaxCm = estimateDistanceCm(proximityThreshold) ?? 73;
  const meterPct = Math.min(100, Math.round((telemetry.faceRatio / 0.45) * 100));
  const thresholdPct = Math.min(100, Math.round((proximityThreshold / 0.45) * 100));
  const isUnlocked = !advanceGesture || telemetry.withinRange;

  return (
    <div
      style={{
        position: 'fixed',
        right: 18,
        bottom: 18,
        zIndex: 99995,
        width: 'min(350px, calc(100vw - 36px))',
        borderRadius: 14,
        background: 'rgba(11, 13, 18, 0.96)',
        border: `1.5px solid ${
          !enabled
            ? 'rgba(255,255,255,0.22)'
            : isUnlocked
            ? 'rgba(16, 185, 129, 0.75)'
            : 'rgba(245, 158, 11, 0.75)'
        }`,
        boxShadow: '0 20px 50px rgba(0,0,0,0.85)',
        backdropFilter: 'blur(14px)',
        padding: 12,
        color: '#f8fafc',
        fontFamily: "'Space Grotesk', sans-serif",
      }}
    >
      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span
            style={{
              width: 9,
              height: 9,
              borderRadius: '50%',
              background: !enabled ? '#64748b' : isUnlocked ? '#10b981' : '#f59e0b',
              boxShadow: enabled && isUnlocked ? '0 0 8px #10b981' : 'none',
            }}
          />
          <span style={{ fontWeight: 800, fontSize: 12, letterSpacing: '0.06em' }}>
            ADVANCE GESTURE PREVIEW
          </span>
        </div>
        <button
          type="button"
          onClick={() => setPreviewOpen(false)}
          aria-label="Close gesture preview"
          style={{
            background: 'rgba(255,255,255,0.08)',
            border: '1px solid rgba(255,255,255,0.16)',
            color: '#e2e8f0',
            width: 24,
            height: 24,
            borderRadius: 6,
            cursor: 'pointer',
            fontSize: 14,
            lineHeight: 1,
          }}
        >
          x
        </button>
      </div>

      {/* Live Video + Face Detection Overlay Canvas */}
      <div style={{ borderRadius: 10, overflow: 'hidden', border: '1px solid rgba(255,255,255,0.12)', background: '#05070a' }}>
        <canvas
          ref={canvasRef}
          width={320}
          height={180}
          style={{ width: '100%', height: 'auto', display: 'block' }}
        />
      </div>

      {/* Real-time Telemetry Badges */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 8, fontSize: 11 }}>
        <span style={{ color: '#cbd5e1' }}>
          Detected:{' '}
          <strong style={{ color: '#fff' }}>
            {telemetry.detected && telemetry.estimatedCm ? `~${telemetry.estimatedCm} cm` : 'No Face'}
          </strong>
        </span>
        <span
          style={{
            padding: '2px 8px',
            borderRadius: 999,
            fontWeight: 700,
            fontSize: 10,
            background: !enabled
              ? 'rgba(100,116,139,0.22)'
              : isUnlocked
              ? 'rgba(16,185,129,0.2)'
              : 'rgba(245,158,11,0.2)',
            color: !enabled ? '#94a3b8' : isUnlocked ? '#34d399' : '#fbbf24',
          }}
        >
          {!enabled
            ? 'CAMERA OFF'
            : !advanceGesture
            ? 'GATE OFF'
            : isUnlocked
            ? telemetry.handDetected
              ? 'UNLOCKED + HAND READY'
              : 'UNLOCKED (SHOW HAND)'
            : 'LOCKED (ANTI-MISCLICK)'}
        </span>
      </div>

      {/* Near-Distance Progress Gauge */}
      <div style={{ marginTop: 8 }}>
        <div
          style={{
            position: 'relative',
            height: 8,
            borderRadius: 999,
            background: 'rgba(255,255,255,0.1)',
            overflow: 'hidden',
          }}
        >
          <div
            style={{
              height: '100%',
              width: `${meterPct}%`,
              background: isUnlocked ? '#10b981' : '#f59e0b',
              transition: 'width 80ms linear, background 120ms ease',
            }}
          />
          <div
            title={`Activation threshold: <= ~${targetMaxCm} cm`}
            style={{
              position: 'absolute',
              top: 0,
              bottom: 0,
              left: `${thresholdPct}%`,
              width: 2.5,
              background: '#ffffff',
              boxShadow: '0 0 6px #ffffff',
            }}
          />
        </div>
      </div>

      {/* Activation Distance Slider */}
      <div style={{ marginTop: 10 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: '#cbd5e1', marginBottom: 4 }}>
          <span>Required Closeness</span>
          <strong style={{ color: '#34d399' }}>Within ~{targetMaxCm} cm ({Math.round(proximityThreshold * 100)}%)</strong>
        </div>
        <input
          type="range"
          min={0.10}
          max={0.45}
          step={0.01}
          value={proximityThreshold}
          onChange={(e) => setProximityThreshold(parseFloat(e.target.value))}
          style={{ width: '100%', accentColor: '#10b981', cursor: 'pointer' }}
        />
        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10, color: '#64748b', marginTop: 2 }}>
          <span>Far (~160 cm)</span>
          <span>Desk (~73 cm)</span>
          <span>Very Close (~36 cm)</span>
        </div>
      </div>

      {/* Quick Presets + Enable Action */}
      <div style={{ display: 'flex', gap: 6, marginTop: 10, flexWrap: 'wrap' }}>
        {[
          { label: 'Close ~45cm', val: 0.35 },
          { label: 'Normal ~73cm', val: 0.22 },
          { label: 'Wide ~115cm', val: 0.14 },
        ].map((preset) => (
          <button
            key={preset.label}
            type="button"
            onClick={() => setProximityThreshold(preset.val)}
            style={{
              flex: 1,
              padding: '5px 6px',
              borderRadius: 6,
              fontSize: 10,
              fontWeight: 700,
              cursor: 'pointer',
              border:
                Math.abs(proximityThreshold - preset.val) < 0.015
                  ? '1px solid #10b981'
                  : '1px solid rgba(255,255,255,0.16)',
              background:
                Math.abs(proximityThreshold - preset.val) < 0.015
                  ? 'rgba(16,185,129,0.18)'
                  : 'rgba(255,255,255,0.04)',
              color: '#e2e8f0',
            }}
          >
            {preset.label}
          </button>
        ))}
        {(!enabled || !advanceGesture) && (
          <button
            type="button"
            onClick={() => {
              setEnabled(true);
              setAdvanceGesture(true, true);
            }}
            style={{
              width: '100%',
              marginTop: 4,
              padding: '7px 10px',
              borderRadius: 6,
              border: 'none',
              background: '#10b981',
              color: '#022c22',
              fontSize: 11,
              fontWeight: 800,
              cursor: 'pointer',
            }}
          >
            ACTIVATE ADVANCE GESTURE NOW
          </button>
        )}
      </div>
    </div>
  );
}
