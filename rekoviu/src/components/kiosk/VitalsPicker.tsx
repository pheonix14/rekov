'use client';

import React, { useState, useEffect, useCallback } from 'react';
import { VitalsInput } from '@/types';

interface VitalsPickerProps {
  vitals: VitalsInput;
  onChange: (vitals: VitalsInput) => void;
}

type VitalField = 'systolic_bp' | 'diastolic_bp' | 'heart_rate' | 'temperature_c' | 'pain_score';

interface VitalConfig {
  key: VitalField;
  label: string;
  shortLabel: string;
  unit: string;
  min: number;
  max: number;
  defaultVal: number;
  normalRange: string;
  fineStep: number;
  coarseStep: number;
  presets: { label: string; value: number }[];
}

const VITALS_CONFIG: Record<VitalField, VitalConfig> = {
  systolic_bp: {
    key: 'systolic_bp',
    label: 'Systolic Blood Pressure',
    shortLabel: 'Systolic BP',
    unit: 'mmHg',
    min: 60,
    max: 220,
    defaultVal: 120,
    normalRange: '90 – 120 mmHg (Normal)',
    fineStep: 1,
    coarseStep: 5,
    presets: [
      { label: '110 (Low/Normal)', value: 110 },
      { label: '120 (Standard)', value: 120 },
      { label: '135 (Elevated)', value: 135 },
      { label: '150 (High)', value: 150 },
    ],
  },
  diastolic_bp: {
    key: 'diastolic_bp',
    label: 'Diastolic Blood Pressure',
    shortLabel: 'Diastolic BP',
    unit: 'mmHg',
    min: 40,
    max: 140,
    defaultVal: 80,
    normalRange: '60 – 80 mmHg (Normal)',
    fineStep: 1,
    coarseStep: 5,
    presets: [
      { label: '70 (Low/Normal)', value: 70 },
      { label: '80 (Standard)', value: 80 },
      { label: '88 (Borderline)', value: 88 },
      { label: '95 (High)', value: 95 },
    ],
  },
  heart_rate: {
    key: 'heart_rate',
    label: 'Heart Rate (Pulse)',
    shortLabel: 'Heart Rate',
    unit: 'bpm',
    min: 40,
    max: 200,
    defaultVal: 75,
    normalRange: '60 – 100 bpm (Normal)',
    fineStep: 1,
    coarseStep: 5,
    presets: [
      { label: '60 (Resting)', value: 60 },
      { label: '75 (Normal)', value: 75 },
      { label: '90 (Elevated)', value: 90 },
      { label: '110 (Tachycardia)', value: 110 },
    ],
  },
  temperature_c: {
    key: 'temperature_c',
    label: 'Body Temperature',
    shortLabel: 'Body Temp',
    unit: '°C',
    min: 34.0,
    max: 42.0,
    defaultVal: 36.8,
    normalRange: '36.5 – 37.5 °C (Normal)',
    fineStep: 0.1,
    coarseStep: 0.5,
    presets: [
      { label: '36.5°C', value: 36.5 },
      { label: '36.8°C (Normal)', value: 36.8 },
      { label: '37.3°C', value: 37.3 },
      { label: '38.2°C (Fever)', value: 38.2 },
    ],
  },
  pain_score: {
    key: 'pain_score',
    label: 'Pain Level (0 – 10)',
    shortLabel: 'Pain Level',
    unit: '/10',
    min: 0,
    max: 10,
    defaultVal: 0,
    normalRange: '0 (None) to 10 (Severe)',
    fineStep: 1,
    coarseStep: 2,
    presets: [
      { label: '0 (No Pain)', value: 0 },
      { label: '3 (Mild)', value: 3 },
      { label: '5 (Moderate)', value: 5 },
      { label: '8 (Severe)', value: 8 },
    ],
  },
};

const COMMON_SYMPTOMS = ['Fever', 'Headache', 'Chest Discomfort', 'Cough', 'Dizziness', 'Shortness of Breath'];

const NUMPAD_KEYS = [
  ['1', '2', '3'],
  ['4', '5', '6'],
  ['7', '8', '9'],
  ['0', '⌫'],
];

export const VitalsPicker: React.FC<VitalsPickerProps> = ({ vitals, onChange }) => {
  const [selectedVital, setSelectedVital] = useState<VitalField>('systolic_bp');
  const [typingBuffer, setTypingBuffer] = useState<string>('');

  const cfg = VITALS_CONFIG[selectedVital];
  const currentValue = vitals[selectedVital];

  // Reset typing buffer when selected vital changes
  useEffect(() => {
    setTypingBuffer('');
  }, [selectedVital]);

  const updateVital = useCallback((field: VitalField, val: number) => {
    const fieldCfg = VITALS_CONFIG[field];
    const clamped = Math.max(fieldCfg.min, Math.min(fieldCfg.max, field === 'temperature_c' ? Math.round(val * 10) / 10 : Math.round(val)));
    onChange({ ...vitals, [field]: clamped });
  }, [vitals, onChange]);

  const stepVital = (delta: number) => {
    const current = vitals[selectedVital];
    const nextVal = selectedVital === 'temperature_c'
      ? Math.round((current + delta) * 10) / 10
      : current + delta;
    updateVital(selectedVital, nextVal);
    setTypingBuffer('');
  };

  const handleNumpadPress = (key: string) => {
    if (key === '⌫') {
      const nextBuf = typingBuffer.slice(0, -1);
      setTypingBuffer(nextBuf);
      if (nextBuf.length > 0) {
        const parsed = parseFloat(nextBuf);
        if (!isNaN(parsed)) {
          const val = selectedVital === 'temperature_c' && !nextBuf.includes('.') && parsed >= 100 ? parsed / 10 : parsed;
          updateVital(selectedVital, val);
        }
      }
      return;
    }

    if (key === '.') {
      if (selectedVital !== 'temperature_c') return; // only temp accepts decimals
      if (typingBuffer.includes('.')) return;
      const nextBuf = (typingBuffer || '0') + '.';
      setTypingBuffer(nextBuf);
      return;
    }

    const nextBuf = typingBuffer + key;
    const rawParsed = parseFloat(nextBuf);
    if (isNaN(rawParsed)) return;

    // For temperature, allow typing 3 digits like 375 -> 37.5 seamlessly without needing a dot key
    const effectiveVal =
      selectedVital === 'temperature_c' && !nextBuf.includes('.') && nextBuf.length === 3
        ? rawParsed / 10
        : rawParsed;

    if (effectiveVal <= cfg.max * 1.5 && nextBuf.length <= 4) {
      setTypingBuffer(
        selectedVital === 'temperature_c' && !nextBuf.includes('.') && nextBuf.length === 3
          ? effectiveVal.toFixed(1)
          : nextBuf
      );
      updateVital(selectedVital, effectiveVal);
    }
  };

  const clearCurrentVital = () => {
    setTypingBuffer('');
    updateVital(selectedVital, cfg.defaultVal);
  };

  const nextVital = () => {
    const fields: VitalField[] = ['systolic_bp', 'diastolic_bp', 'heart_rate', 'temperature_c', 'pain_score'];
    const idx = fields.indexOf(selectedVital);
    const nextIdx = (idx + 1) % fields.length;
    setSelectedVital(fields[nextIdx]);
    setTypingBuffer('');
  };

  // Physical keyboard listener
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        e.target instanceof HTMLSelectElement
      ) {
        return;
      }
      if (
        e.target instanceof Element &&
        (e.target.closest('[role="dialog"], [data-floating-board="true"], aside[aria-label="24/7 Voice AI Assistant Overlay"]') ||
          (e.target as HTMLElement).isContentEditable)
      ) {
        return;
      }
      if (document.querySelector('[data-floating-board="true"], [role="dialog"][aria-label="Scan Document"]')) {
        return;
      }

      if (e.key >= '0' && e.key <= '9') {
        e.preventDefault();
        handleNumpadPress(e.key);
      } else if (e.key === '.') {
        e.preventDefault();
        handleNumpadPress('.');
      } else if (e.key === 'Backspace') {
        e.preventDefault();
        handleNumpadPress('⌫');
      } else if (e.key === 'Tab' || e.key === 'Enter') {
        e.preventDefault();
        nextVital();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        stepVital(cfg.fineStep);
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        stepVital(-cfg.fineStep);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [selectedVital, typingBuffer, cfg, handleNumpadPress, nextVital, stepVital]);

  const toggleSymptom = (sym: string) => {
    const list = vitals.symptoms || [];
    const exists = list.includes(sym);
    onChange({
      ...vitals,
      symptoms: exists ? list.filter(s => s !== sym) : [...list, sym],
    });
  };

  const getStatusBadge = (field: VitalField, val: number) => {
    if (field === 'systolic_bp') {
      if (val < 90) return { text: 'LOW', color: '#ff9f0a' };
      if (val <= 120) return { text: 'OPTIMAL', color: '#30d158' };
      if (val <= 139) return { text: 'ELEVATED', color: '#ff9f0a' };
      return { text: 'HIGH', color: '#D91636' };
    }
    if (field === 'diastolic_bp') {
      if (val < 60) return { text: 'LOW', color: '#ff9f0a' };
      if (val <= 80) return { text: 'OPTIMAL', color: '#30d158' };
      if (val <= 89) return { text: 'ELEVATED', color: '#ff9f0a' };
      return { text: 'HIGH', color: '#D91636' };
    }
    if (field === 'heart_rate') {
      if (val < 60) return { text: 'BRADYCARDIA', color: '#ff9f0a' };
      if (val <= 100) return { text: 'NORMAL', color: '#30d158' };
      return { text: 'TACHYCARDIA', color: '#D91636' };
    }
    if (field === 'temperature_c') {
      if (val < 36.0) return { text: 'HYPOTHERMIC', color: '#0a84ff' };
      if (val <= 37.5) return { text: 'NORMAL', color: '#30d158' };
      return { text: 'FEVER', color: '#D91636' };
    }
    if (field === 'pain_score') {
      if (val === 0) return { text: 'NO PAIN', color: '#30d158' };
      if (val <= 3) return { text: 'MILD', color: '#30d158' };
      if (val <= 6) return { text: 'MODERATE', color: '#ff9f0a' };
      return { text: 'SEVERE', color: '#D91636' };
    }
    return { text: 'RECORDED', color: '#30d158' };
  };

  const currentStatus = getStatusBadge(selectedVital, currentValue);

  const getCardStyle = (field: VitalField): React.CSSProperties => {
    const isSelected = selectedVital === field;
    return {
      background: isSelected ? 'rgba(217, 22, 54, 0.12)' : 'rgba(255, 255, 255, 0.03)',
      border: `1.5px solid ${isSelected ? '#D91636' : 'rgba(255, 255, 255, 0.12)'}`,
      borderRadius: 12,
      padding: '8px 12px',
      cursor: 'pointer',
      transition: 'all 0.22s cubic-bezier(0.16, 1, 0.3, 1)',
      boxShadow: isSelected ? '0 0 18px rgba(217, 22, 54, 0.35)' : 'none',
      transform: isSelected ? 'scale(1.015)' : 'scale(1)',
      userSelect: 'none',
    };
  };

  return (
    <div style={{
      display: 'flex',
      gap: 20,
      alignItems: 'stretch',
      width: '100%',
      maxWidth: 1220,
      margin: '0 auto',
      justifyContent: 'center',
      userSelect: 'none',
    }}>
      <style dangerouslySetInnerHTML={{ __html: `
        @keyframes vPulse { 0%,100%{transform:scale(1);} 50%{transform:scale(1.08);} }
        .v-key {
          transition: all 0.12s cubic-bezier(0.2, 0, 0, 1) !important;
          user-select: none;
          touch-action: manipulation;
        }
        .v-key:hover {
          background: rgba(217, 22, 54, 0.25) !important;
          border-color: rgba(217, 22, 54, 0.7) !important;
          color: #fff !important;
          transform: translateY(-2px);
          box-shadow: 0 4px 14px rgba(217, 22, 54, 0.35);
        }
        .v-key:active {
          transform: translateY(1px) scale(0.95) !important;
          background: rgba(217, 22, 54, 0.5) !important;
          border-color: #D91636 !important;
          box-shadow: 0 0 20px rgba(217, 22, 54, 0.6) !important;
        }
        .preset-btn {
          transition: all 0.15s ease;
        }
        .preset-btn:hover {
          background: rgba(217, 22, 54, 0.2) !important;
          border-color: #D91636 !important;
          color: #fff !important;
          transform: translateY(-1px);
        }
        .symptom-chip {
          transition: all 0.15s ease;
        }
        .symptom-chip:hover {
          transform: scale(1.04);
        }
      `}} />

      {/* ── LEFT COLUMN: SELF-TRIAGE VITALS SUMMARY CARD ── */}
      <div style={{
        flex: '1.15 1 520px',
        maxWidth: 640,
        background: 'rgba(255, 255, 255, 0.04)',
        border: '1px solid var(--border-color)',
        borderRadius: 18,
        padding: '12px 18px',
        boxShadow: '0 12px 40px rgba(0,0,0,0.5)',
        backdropFilter: 'blur(16px)',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        gap: 7,
      }}>
        {/* Header */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, borderBottom: '1px solid rgba(255,255,255,0.08)', paddingBottom: 6 }}>
          <div style={{
            width: 30, height: 30, borderRadius: '50%',
            background: 'rgba(217, 22, 54, 0.2)', border: '1.5px solid #D91636',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            color: '#D91636', fontSize: 15, fontWeight: 700
          }}>
            &#9878;
          </div>
          <div>
            <h2 style={{ fontFamily: "'Bebas Neue'", fontSize: 20, color: '#fff', letterSpacing: '.06em', margin: 0, lineHeight: 1 }}>
              SELF-TRIAGE VITALS
            </h2>
            <p style={{ fontFamily: "'Space Grotesk'", fontSize: 11, color: 'var(--text-secondary)', margin: 0 }}>
              Tap any metric below to type with numpad
            </p>
          </div>
        </div>

        {/* 1. Pain Score Tile */}
        <div style={getCardStyle('pain_score')} onClick={() => setSelectedVital('pain_score')}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 2 }}>
            <span style={{ fontFamily: "'Space Grotesk'", fontSize: 12, fontWeight: 700, color: selectedVital === 'pain_score' ? '#D91636' : '#fff', letterSpacing: '.08em', textTransform: 'uppercase' }}>
              PAIN LEVEL (0 – 10)
            </span>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{
                fontFamily: "'Space Grotesk'", fontSize: 10.5, fontWeight: 700,
                color: getStatusBadge('pain_score', vitals.pain_score).color, background: 'rgba(255,255,255,0.06)',
                padding: '2px 8px', borderRadius: 10
              }}>
                {getStatusBadge('pain_score', vitals.pain_score).text}
              </span>
              <span style={{ fontFamily: "'Bebas Neue'", fontSize: 20, color: selectedVital === 'pain_score' ? '#D91636' : '#fff', lineHeight: 1 }}>
                {vitals.pain_score} / 10
              </span>
            </div>
          </div>
          <input
            type="range" min="0" max="10"
            value={vitals.pain_score}
            onChange={e => updateVital('pain_score', parseInt(e.target.value))}
            style={{ width: '100%', accentColor: '#D91636', cursor: 'pointer' }}
          />
          <div style={{ display: 'flex', justifyContent: 'space-between', fontFamily: "'Space Grotesk'", fontSize: 9.5, color: 'rgba(255,255,255,0.5)' }}>
            <span>NO PAIN (0)</span><span>MILD (3)</span><span>MODERATE (5)</span><span>SEVERE (10)</span>
          </div>
        </div>

        {/* 2. Blood Pressure Tiles */}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
          {/* Systolic */}
          <div style={getCardStyle('systolic_bp')} onClick={() => setSelectedVital('systolic_bp')}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 1 }}>
              <label style={{ fontFamily: "'Space Grotesk'", fontSize: 11, color: selectedVital === 'systolic_bp' ? '#D91636' : 'rgba(255,255,255,0.75)', fontWeight: 700, textTransform: 'uppercase' }}>
                SYSTOLIC BP
              </label>
              {selectedVital === 'systolic_bp' && (
                <span style={{ width: 6, height: 6, borderRadius: '50%', background: '#D91636', boxShadow: '0 0 6px #D91636' }} />
              )}
            </div>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 6 }}>
              <span style={{ fontFamily: "'Space Grotesk'", fontSize: 22, fontWeight: 700, color: '#fff', lineHeight: 1.05 }}>
                {vitals.systolic_bp}
              </span>
              <span style={{ fontFamily: "'Space Grotesk'", fontSize: 12, color: 'rgba(255,255,255,0.6)' }}>mmHg</span>
            </div>
            <span style={{ fontSize: 10.5, fontWeight: 700, color: getStatusBadge('systolic_bp', vitals.systolic_bp).color }}>
              ● {getStatusBadge('systolic_bp', vitals.systolic_bp).text}
            </span>
          </div>

          {/* Diastolic */}
          <div style={getCardStyle('diastolic_bp')} onClick={() => setSelectedVital('diastolic_bp')}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 1 }}>
              <label style={{ fontFamily: "'Space Grotesk'", fontSize: 11, color: selectedVital === 'diastolic_bp' ? '#D91636' : 'rgba(255,255,255,0.75)', fontWeight: 700, textTransform: 'uppercase' }}>
                DIASTOLIC BP
              </label>
              {selectedVital === 'diastolic_bp' && (
                <span style={{ width: 6, height: 6, borderRadius: '50%', background: '#D91636', boxShadow: '0 0 6px #D91636' }} />
              )}
            </div>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 6 }}>
              <span style={{ fontFamily: "'Space Grotesk'", fontSize: 22, fontWeight: 700, color: '#fff', lineHeight: 1.05 }}>
                {vitals.diastolic_bp}
              </span>
              <span style={{ fontFamily: "'Space Grotesk'", fontSize: 12, color: 'rgba(255,255,255,0.6)' }}>mmHg</span>
            </div>
            <span style={{ fontSize: 10.5, fontWeight: 700, color: getStatusBadge('diastolic_bp', vitals.diastolic_bp).color }}>
              ● {getStatusBadge('diastolic_bp', vitals.diastolic_bp).text}
            </span>
          </div>
        </div>

        {/* 3. Heart Rate & Body Temperature Tiles */}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
          {/* Heart Rate */}
          <div style={getCardStyle('heart_rate')} onClick={() => setSelectedVital('heart_rate')}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 1 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                <span style={{ color: '#D91636', fontSize: 12, animation: 'vPulse 1.2s infinite' }}>&#9829;</span>
                <label style={{ fontFamily: "'Space Grotesk'", fontSize: 11, color: selectedVital === 'heart_rate' ? '#D91636' : 'rgba(255,255,255,0.75)', fontWeight: 700, textTransform: 'uppercase' }}>
                  HEART RATE
                </label>
              </div>
              {selectedVital === 'heart_rate' && (
                <span style={{ width: 6, height: 6, borderRadius: '50%', background: '#D91636', boxShadow: '0 0 6px #D91636' }} />
              )}
            </div>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 6 }}>
              <span style={{ fontFamily: "'Space Grotesk'", fontSize: 22, fontWeight: 700, color: '#fff', lineHeight: 1.05 }}>
                {vitals.heart_rate}
              </span>
              <span style={{ fontFamily: "'Space Grotesk'", fontSize: 12, color: 'rgba(255,255,255,0.6)' }}>bpm</span>
            </div>
            <span style={{ fontSize: 10.5, fontWeight: 700, color: getStatusBadge('heart_rate', vitals.heart_rate).color }}>
              ● {getStatusBadge('heart_rate', vitals.heart_rate).text}
            </span>
          </div>

          {/* Temperature */}
          <div style={getCardStyle('temperature_c')} onClick={() => setSelectedVital('temperature_c')}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 1 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                <span style={{ color: '#ff9f0a', fontSize: 12 }}>&#9832;</span>
                <label style={{ fontFamily: "'Space Grotesk'", fontSize: 11, color: selectedVital === 'temperature_c' ? '#D91636' : 'rgba(255,255,255,0.75)', fontWeight: 700, textTransform: 'uppercase' }}>
                  BODY TEMP
                </label>
              </div>
              {selectedVital === 'temperature_c' && (
                <span style={{ width: 6, height: 6, borderRadius: '50%', background: '#D91636', boxShadow: '0 0 6px #D91636' }} />
              )}
            </div>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 6 }}>
              <span style={{ fontFamily: "'Space Grotesk'", fontSize: 22, fontWeight: 700, color: '#fff', lineHeight: 1.05 }}>
                {vitals.temperature_c.toFixed(1)}
              </span>
              <span style={{ fontFamily: "'Space Grotesk'", fontSize: 12, color: 'rgba(255,255,255,0.6)' }}>°C</span>
            </div>
            <span style={{ fontSize: 10.5, fontWeight: 700, color: getStatusBadge('temperature_c', vitals.temperature_c).color }}>
              ● {getStatusBadge('temperature_c', vitals.temperature_c).text}
            </span>
          </div>
        </div>

        {/* 4. Common Symptoms Quick Tags */}
        <div style={{ borderTop: '1px solid rgba(255,255,255,0.08)', paddingTop: 6 }}>
          <label style={{ fontFamily: "'Space Grotesk'", fontSize: 10.5, color: 'rgba(255,255,255,0.65)', fontWeight: 700, letterSpacing: '.06em', textTransform: 'uppercase', display: 'block', marginBottom: 4 }}>
            QUICK SYMPTOMS (OPTIONAL)
          </label>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
            {COMMON_SYMPTOMS.map(sym => {
              const active = vitals.symptoms?.includes(sym);
              return (
                <button
                  key={sym}
                  className="symptom-chip"
                  onClick={() => toggleSymptom(sym)}
                  style={{
                    padding: '3px 9px',
                    borderRadius: 14,
                    background: active ? '#D91636' : 'rgba(255, 255, 255, 0.06)',
                    border: `1px solid ${active ? '#D91636' : 'rgba(255, 255, 255, 0.14)'}`,
                    color: active ? '#fff' : 'rgba(255, 255, 255, 0.88)',
                    fontFamily: "'Space Grotesk'",
                    fontSize: 11,
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  {active ? `✓ ${sym}` : `+ ${sym}`}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* ── RIGHT COLUMN: COMPACT PROPER NUMPAD TERMINAL ── */}
      <div style={{
        flex: '1 1 440px',
        maxWidth: 540,
        background: 'rgba(10, 10, 15, 0.88)',
        border: '1px solid rgba(255, 255, 255, 0.14)',
        borderRadius: 18,
        padding: '14px 20px',
        boxShadow: '0 16px 50px rgba(0, 0, 0, 0.65)',
        backdropFilter: 'blur(16px)',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'center',
        gap: 10,
      }}>
        {/* Proper Compact Numpad: 1-9, 0 & Backspace */}
        <div style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(3, 1fr)',
          gap: 8,
          width: '100%',
          maxWidth: 380,
          margin: '0 auto',
        }}>
          {NUMPAD_KEYS.flat().map((k) => {
            const isZero = k === '0';
            const isBack = k === '⌫';
            return (
              <button
                key={k}
                className="v-key"
                onClick={() => handleNumpadPress(k)}
                style={{
                  gridColumn: isZero ? 'span 2' : 'span 1',
                  height: 48,
                  borderRadius: 11,
                  background: isBack ? 'rgba(255, 80, 80, 0.16)' : 'rgba(255, 255, 255, 0.08)',
                  border: `1.5px solid ${isBack ? 'rgba(255, 80, 80, 0.4)' : 'rgba(255, 255, 255, 0.14)'}`,
                  color: isBack ? '#ff6b6b' : '#fff',
                  fontFamily: "'Space Grotesk'",
                  fontSize: 22,
                  fontWeight: 700,
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                {k}
              </button>
            );
          })}
        </div>

        {/* Bottom Action Bar: Reset & Next Vital */}
        <div style={{ display: 'flex', gap: 10, width: '100%', maxWidth: 380, margin: '0 auto' }}>
          <button
            className="v-key"
            onClick={clearCurrentVital}
            style={{
              flex: 1,
              height: 40,
              borderRadius: 10,
              background: 'rgba(255, 80, 80, 0.14)',
              border: '1.5px solid rgba(255, 80, 80, 0.35)',
              color: '#ff6b6b',
              fontFamily: "'Space Grotesk'",
              fontSize: 13,
              fontWeight: 700,
              cursor: 'pointer',
              letterSpacing: '.06em',
            }}
          >
            RESET
          </button>
          <button
            className="v-key"
            onClick={nextVital}
            style={{
              flex: 1.5,
              height: 40,
              borderRadius: 10,
              background: 'rgba(217, 22, 54, 0.25)',
              border: '1.5px solid #D91636',
              color: '#fff',
              fontFamily: "'Space Grotesk'",
              fontSize: 13,
              fontWeight: 700,
              cursor: 'pointer',
              letterSpacing: '.06em',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 8,
            }}
          >
            <span>NEXT VITAL</span>
            <span>&rarr;</span>
          </button>
        </div>
      </div>
    </div>
  );
};
