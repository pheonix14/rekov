'use client';

import React, { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';

interface FloatingBoardProps {
  isOpen: boolean;
  value: string;
  onChange: (nextValue: string) => void;
  onSubmit: () => void;
  onClose: () => void;
  placeholder?: string;
  inputRef?: React.RefObject<HTMLInputElement | null>;
}

type BoardMode = 'ALPHA' | 'NUM';

const ALPHA_ROWS: string[][] = [
  ['Q', 'W', 'E', 'R', 'T', 'Y'],
  ['U', 'I', 'O', 'P', 'A', 'S'],
  ['D', 'F', 'G', 'H', 'J', 'K'],
  ['L', 'Z', 'X', 'C', 'V', 'B'],
  ['N', 'M', ',', '.', '?', '!'],
];

const NUM_ROWS: string[][] = [
  ['7', '8', '9', '/'],
  ['4', '5', '6', '-'],
  ['1', '2', '3', '+'],
  ['0', '00', '.', ','],
];

const QUICK_CHIPS = ['Yes', 'No', 'Fever', 'Pain', 'Receipt'];

export const FloatingBoard: React.FC<FloatingBoardProps> = ({
  isOpen,
  value,
  onChange,
  onSubmit,
  onClose,
  placeholder = 'Type symptoms or question...',
  inputRef,
}) => {
  const [mode, setMode] = useState<BoardMode>('ALPHA');
  const [isUpper, setIsUpper] = useState<boolean>(false);
  const [mounted, setMounted] = useState<boolean>(false);
  const [pressedKey, setPressedKey] = useState<string | null>(null);

  useEffect(() => {
    setMounted(true);
  }, []);

  // Full external physical keyboard sync while FloatingBoard is open
  useEffect(() => {
    if (!isOpen || typeof window === 'undefined') return;

    const flashKey = (k: string) => {
      setPressedKey(k);
      window.setTimeout(() => {
        setPressedKey(prev => (prev === k ? null : prev));
      }, 140);
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Shift') {
        setIsUpper(true);
        return;
      }
      if (e.key === 'CapsLock') {
        setIsUpper(e.getModifierState('CapsLock'));
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
        return;
      }

      const targetIsChatInput = Boolean(inputRef?.current && e.target === inputRef.current);
      const targetIsOtherInput =
        !targetIsChatInput &&
        (e.target instanceof HTMLInputElement ||
          e.target instanceof HTMLTextAreaElement ||
          e.target instanceof HTMLSelectElement);
      if (targetIsOtherInput) return;

      if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        flashKey('ENTER');
        if (value.trim()) onSubmit();
        return;
      }

      if (e.key === 'Backspace') {
        flashKey('BACKSPACE');
        if (!targetIsChatInput) {
          e.preventDefault();
          e.stopPropagation();
          onChange(value.slice(0, -1));
        }
        return;
      }

      if ((e.ctrlKey || e.metaKey) && (e.key === 'Delete' || e.key.toLowerCase() === 'l')) {
        e.preventDefault();
        e.stopPropagation();
        flashKey('CLEAR');
        onChange('');
        return;
      }

      if (e.key === ' ') {
        flashKey('SPACE');
        if (!targetIsChatInput) {
          e.preventDefault();
          e.stopPropagation();
          onChange(value + ' ');
        }
        return;
      }

      if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
        flashKey(e.key.toUpperCase());
        if (!targetIsChatInput) {
          e.preventDefault();
          e.stopPropagation();
          onChange(value + e.key);
          inputRef?.current?.focus();
        }
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'Shift') {
        setIsUpper(e.getModifierState('CapsLock'));
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp, true);
    };
  }, [isOpen, value, onChange, onSubmit, onClose, inputRef]);

  if (!isOpen || !mounted) return null;

  const handleKey = (key: string) => {
    if (key === 'BACKSPACE') {
      onChange(value.slice(0, -1));
      return;
    }
    if (key === 'CLEAR') {
      onChange('');
      return;
    }
    if (key === 'SPACE') {
      onChange(value + ' ');
      return;
    }
    const char =
      mode === 'ALPHA' && /^[A-Z]$/.test(key)
        ? isUpper
          ? key.toUpperCase()
          : key.toLowerCase()
        : key;
    onChange(value + char);
  };

  const handleChip = (chip: string) => {
    const prefix = value && !value.endsWith(' ') ? value + ' ' : value;
    onChange(prefix + chip.toLowerCase());
  };

  const keyBaseStyle: React.CSSProperties = {
    borderRadius: 14,
    background: 'rgba(24, 27, 36, 0.96)',
    border: '1.5px solid rgba(255, 255, 255, 0.16)',
    boxShadow: '0 4px 0 rgba(0, 0, 0, 0.55), inset 0 1px 0 rgba(255, 255, 255, 0.08)',
    color: '#ffffff',
    fontFamily: "'Space Grotesk', sans-serif",
    fontWeight: 700,
    fontSize: 24,
    cursor: 'pointer',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    userSelect: 'none',
    WebkitUserSelect: 'none',
    touchAction: 'manipulation',
    minHeight: 65,
  };

  return createPortal(
    <div
      role="dialog"
      aria-label="Floating Calculator Keyboard"
      data-floating-board="true"
      onMouseDown={e => e.preventDefault()}
      style={{
        position: 'fixed',
        left: 20,
        top: 14,
        width: 'min(516px, calc(100vw - 475px))',
        minWidth: 336,
        maxHeight: 'calc(100vh - 28px)',
        zIndex: 99998,
        background: 'rgba(11, 13, 19, 0.94)',
        border: '1.5px solid rgba(48, 209, 88, 0.38)',
        borderRadius: 29,
        boxShadow: '0 24px 64px rgba(0, 0, 0, 0.92), 0 0 32px rgba(48, 209, 88, 0.18)',
        backdropFilter: 'blur(24px)',
        WebkitBackdropFilter: 'blur(24px)',
        padding: 19,
        display: 'flex',
        flexDirection: 'column',
        gap: 14,
        overflowY: 'auto',
        animation: 'floatingBoardIn 0.22s cubic-bezier(0.16, 1, 0.3, 1)',
      }}
    >
      <style>{`
        @keyframes floatingBoardIn {
          from { opacity: 0; transform: translateX(-18px) scale(0.97); }
          to { opacity: 1; transform: translateX(0) scale(1); }
        }
        .fb-calc-key {
          transition: transform 0.1s ease, background 0.12s ease, border-color 0.12s ease, box-shadow 0.12s ease;
        }
        .fb-calc-key:hover {
          background: rgba(48, 209, 88, 0.18) !important;
          border-color: rgba(48, 209, 88, 0.65) !important;
          transform: translateY(-1px);
        }
        .fb-calc-key:active {
          transform: translateY(2px) scale(0.96) !important;
          background: rgba(48, 209, 88, 0.38) !important;
          box-shadow: 0 1px 0 rgba(0, 0, 0, 0.6) !important;
        }
        .fb-calc-danger:hover {
          background: rgba(255, 59, 48, 0.28) !important;
          border-color: rgba(255, 59, 48, 0.75) !important;
        }
      `}</style>

      {/* ── Top Calculator Bezel Header ── */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <style>{`
            [data-floating-board="true"] button[data-gesture-hover="true"],
            [data-floating-board="true"] .fb-calc-key[data-gesture-hover="true"] {
              outline: 2px solid #30d158 !important;
              border-color: #30d158 !important;
              box-shadow: 0 0 14px rgba(48, 209, 88, 0.42) !important;
              transform: translateY(-1px) scale(1.03);
            }
            [data-floating-board="true"] button[data-gesture-active="true"],
            [data-floating-board="true"] .fb-calc-key[data-gesture-active="true"] {
              background: rgba(48, 209, 88, 0.42) !important;
              border-color: #30d158 !important;
              color: #ffffff !important;
              transform: translateY(2px) scale(0.95) !important;
            }
          `}</style>
          <span
            style={{
              width: 10,
              height: 10,
              borderRadius: '50%',
              background: '#30d158',
              boxShadow: '0 0 8px #30d158',
              display: 'inline-block',
            }}
          />
          <span
            style={{
              fontFamily: "'Space Grotesk', sans-serif",
              fontSize: 13,
              fontWeight: 700,
              letterSpacing: '0.12em',
              textTransform: 'uppercase',
              color: 'rgba(255, 255, 255, 0.72)',
            }}
          >
            FLOATING BOARD • RITMO INPUT
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
          {/* Mode Switch: ABC / 123 */}
          {(['ALPHA', 'NUM'] as BoardMode[]).map(m => {
            const active = mode === m;
            return (
              <button
                key={m}
                type="button"
                onClick={() => setMode(m)}
                style={{
                  padding: '6px 14px',
                  borderRadius: 12,
                  background: active ? '#30d158' : 'rgba(255, 255, 255, 0.06)',
                  border: `1px solid ${active ? '#30d158' : 'rgba(255, 255, 255, 0.16)'}`,
                  color: active ? '#051b0c' : 'rgba(255, 255, 255, 0.75)',
                  fontFamily: "'Space Grotesk', sans-serif",
                  fontSize: 13,
                  fontWeight: 800,
                  cursor: 'pointer',
                  letterSpacing: '0.06em',
                }}
              >
                {m === 'ALPHA' ? 'ABC' : '123'}
              </button>
            );
          })}

          <button
            type="button"
            onClick={onClose}
            title="Close Floating Board"
            style={{
              width: 36,
              height: 36,
              borderRadius: 12,
              background: 'rgba(255, 59, 48, 0.15)',
              border: '1px solid rgba(255, 59, 48, 0.45)',
              color: '#ff3b30',
              fontSize: 19,
              fontWeight: 700,
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            &times;
          </button>
        </div>
      </div>

      {/* ── Calculator LCD Readout ── */}
      <div
        style={{
          background: 'linear-gradient(180deg, rgba(16, 26, 20, 0.95) 0%, rgba(10, 14, 16, 0.98) 100%)',
          border: '1.5px solid rgba(48, 209, 88, 0.35)',
          borderRadius: 17,
          padding: '14px 17px',
          minHeight: 67,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
          boxShadow: 'inset 0 2px 10px rgba(0, 0, 0, 0.75)',
        }}
      >
        <div
          style={{
            flex: 1,
            fontFamily: "'Space Grotesk', monospace",
            fontSize: 22,
            fontWeight: 700,
            color: value ? '#eafff0' : 'rgba(255, 255, 255, 0.32)',
            wordBreak: 'break-word',
            lineHeight: 1.3,
          }}
        >
          {value || placeholder}
          <span
            style={{
              display: 'inline-block',
              width: 2,
              height: 22,
              background: '#30d158',
              marginLeft: 4,
              verticalAlign: 'middle',
            }}
          />
        </div>
        <span
          style={{
            fontFamily: "'Space Grotesk', monospace",
            fontSize: 12,
            color: 'rgba(48, 209, 88, 0.75)',
            letterSpacing: '0.08em',
            flexShrink: 0,
          }}
        >
          {mode === 'ALPHA' ? (isUpper ? 'CAPS' : 'abc') : 'NUM'}
        </span>
      </div>

      {/* ── Quick Memory / Triage Chips (Calculator M-keys) ── */}
      <div style={{ display: 'flex', gap: 7, flexWrap: 'wrap' }}>
        {QUICK_CHIPS.map(chip => (
          <button
            key={chip}
            type="button"
            className="fb-calc-key"
            onClick={() => handleChip(chip)}
            style={{
              flex: '1 1 auto',
              padding: '8px 12px',
              borderRadius: 12,
              background: 'rgba(255, 255, 255, 0.06)',
              border: '1px solid rgba(255, 255, 255, 0.14)',
              color: '#a7f3d0',
              fontFamily: "'Space Grotesk', sans-serif",
              fontSize: 14,
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            {chip}
          </button>
        ))}
      </div>

      {/* ── Calculator-Shaped Key Matrix ── */}
      {mode === 'ALPHA' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {ALPHA_ROWS.map((row, rIdx) => (
            <div
              key={rIdx}
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(6, minmax(0, 1fr))',
                gap: 10,
              }}
            >
              {row.map(k => {
                const isActive = pressedKey === k.toUpperCase();
                return (
                  <button
                    key={k}
                    type="button"
                    className="fb-calc-key"
                    onClick={() => handleKey(k)}
                    style={{
                      ...keyBaseStyle,
                      ...(isActive
                        ? {
                            background: 'rgba(48, 209, 88, 0.38)',
                            borderColor: '#30d158',
                            transform: 'translateY(2px) scale(0.96)',
                          }
                        : {}),
                    }}
                  >
                    {/^[A-Z]$/.test(k) ? (isUpper ? k : k.toLowerCase()) : k}
                  </button>
                );
              })}
            </div>
          ))}

          {/* Bottom Calculator Action Row */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: '1.1fr 2.2fr 1.2fr 1.2fr',
              gap: 10,
            }}
          >
            <button
              type="button"
              className="fb-calc-key"
              onClick={() => setIsUpper(u => !u)}
              style={{
                ...keyBaseStyle,
                fontSize: 17,
                background: isUpper ? 'rgba(48, 209, 88, 0.22)' : 'rgba(255, 255, 255, 0.08)',
                borderColor: isUpper ? '#30d158' : 'rgba(255, 255, 255, 0.18)',
                color: isUpper ? '#30d158' : '#fff',
              }}
            >
              SHIFT
            </button>
            <button
              type="button"
              className="fb-calc-key"
              onClick={() => handleKey('SPACE')}
              style={{ ...keyBaseStyle, fontSize: 17, letterSpacing: '0.12em' }}
            >
              SPACE
            </button>
            <button
              type="button"
              className="fb-calc-key fb-calc-danger"
              onClick={() => handleKey('BACKSPACE')}
              style={{
                ...keyBaseStyle,
                fontSize: 19,
                background: 'rgba(255, 80, 80, 0.14)',
                borderColor: 'rgba(255, 80, 80, 0.42)',
                color: '#ff7b7b',
              }}
            >
              DEL
            </button>
            <button
              type="button"
              className="fb-calc-key fb-calc-danger"
              onClick={() => handleKey('CLEAR')}
              style={{
                ...keyBaseStyle,
                fontSize: 17,
                background: 'rgba(217, 22, 54, 0.18)',
                borderColor: 'rgba(217, 22, 54, 0.5)',
                color: '#ff6b81',
              }}
            >
              AC
            </button>
          </div>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {NUM_ROWS.map((row, rIdx) => (
            <div
              key={rIdx}
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
                gap: 10,
              }}
            >
              {row.map(k => (
                <button
                  key={k}
                  type="button"
                  className="fb-calc-key"
                  onClick={() => handleKey(k)}
                  style={{ ...keyBaseStyle, minHeight: 74, fontSize: 29 }}
                >
                  {k}
                </button>
              ))}
            </div>
          ))}

          <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr 1fr', gap: 10 }}>
            <button
              type="button"
              className="fb-calc-key"
              onClick={() => handleKey('SPACE')}
              style={{ ...keyBaseStyle, fontSize: 17, letterSpacing: '0.12em' }}
            >
              SPACE
            </button>
            <button
              type="button"
              className="fb-calc-key fb-calc-danger"
              onClick={() => handleKey('BACKSPACE')}
              style={{
                ...keyBaseStyle,
                fontSize: 19,
                background: 'rgba(255, 80, 80, 0.14)',
                borderColor: 'rgba(255, 80, 80, 0.42)',
                color: '#ff7b7b',
              }}
            >
              DEL
            </button>
            <button
              type="button"
              className="fb-calc-key fb-calc-danger"
              onClick={() => handleKey('CLEAR')}
              style={{
                ...keyBaseStyle,
                fontSize: 17,
                background: 'rgba(217, 22, 54, 0.18)',
                borderColor: 'rgba(217, 22, 54, 0.5)',
                color: '#ff6b81',
              }}
            >
              AC
            </button>
          </div>
        </div>
      )}

      {/* ── Big Calculator "=" / SEND Key ── */}
      <button
        type="button"
        onClick={() => {
          if (value.trim()) onSubmit();
        }}
        disabled={!value.trim()}
        style={{
          width: '100%',
          minHeight: 65,
          borderRadius: 17,
          border: 'none',
          background: value.trim() ? '#30d158' : 'rgba(48, 209, 88, 0.2)',
          color: value.trim() ? '#041b0b' : 'rgba(255, 255, 255, 0.35)',
          fontFamily: "'Space Grotesk', sans-serif",
          fontSize: 19,
          fontWeight: 800,
          letterSpacing: '0.12em',
          textTransform: 'uppercase',
          cursor: value.trim() ? 'pointer' : 'not-allowed',
          boxShadow: value.trim() ? '0 8px 24px rgba(48, 209, 88, 0.35)' : 'none',
          transition: 'all 0.15s ease',
        }}
      >
        SEND TO RITMO &#8629;
      </button>
    </div>,
    document.body
  );
};
