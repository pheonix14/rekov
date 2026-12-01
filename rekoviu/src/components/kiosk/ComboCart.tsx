import React from 'react';
import { HealthComboPackage } from '@/types';
import { useCurrency } from '@/contexts/CurrencyContext';

interface ComboCartProps {
  combos: HealthComboPackage[];
  selectedComboIds: string[];
  onToggleCombo: (id: string) => void;
  baseFee: number;
}

export const ComboCart: React.FC<ComboCartProps> = ({ combos, selectedComboIds, onToggleCombo, baseFee }) => {
  const { formatPrice } = useCurrency();
  const selectedCombos = combos.filter(c => selectedComboIds.includes(c.id));
  const comboTotal = selectedCombos.reduce((sum, c) => sum + c.price, 0);
  const grandTotal = baseFee + comboTotal;

  return (
    <div style={{
      background: 'rgba(12, 13, 18, 0.95)', border: '1px solid rgba(255, 255, 255, 0.18)',
      borderRadius: 16, display: 'flex', flexDirection: 'column',
      overflow: 'visible', width: '100%',
      backdropFilter: 'blur(16px)', WebkitBackdropFilter: 'blur(16px)',
      boxShadow: '0 8px 32px rgba(0,0,0,0.6)'
    }}>
      {/* Header */}
      <div style={{
        padding: '18px 24px', borderBottom: '1px solid rgba(255, 255, 255, 0.15)',
        display: 'flex', justifyContent: 'space-between', alignItems: 'center',
        background: 'rgba(0, 0, 0, 0.4)', borderTopLeftRadius: 16, borderTopRightRadius: 16
      }}>
        <div>
          <h2 style={{ fontFamily: "'Bebas Neue'", fontSize: 26, letterSpacing: '.06em', color: '#ffffff', margin: 0 }}>
            DIAGNOSTIC ADD-ONS
          </h2>
          <span style={{ fontFamily: "'Space Grotesk'", fontSize: 13, color: 'rgba(255, 255, 255, 0.8)' }}>
            Optional pre-consultation lab tests & screenings
          </span>
        </div>
        <span style={{
          fontFamily: "'Space Grotesk'", fontSize: 12, fontWeight: 700,
          background: selectedComboIds.length > 0 ? 'rgba(217, 22, 54, 0.25)' : 'rgba(255,255,255,0.08)',
          color: selectedComboIds.length > 0 ? '#ff3b5c' : '#ffffff',
          border: `1px solid ${selectedComboIds.length > 0 ? '#D91636' : 'rgba(255, 255, 255, 0.2)'}`,
          padding: '5px 14px', borderRadius: 20
        }}>
          {selectedComboIds.length} Selected
        </span>
      </div>

      {/* Combos List - No internal scrollbar, full space utilization */}
      <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 12 }}>
        {combos.map((combo) => {
          const isSelected = selectedComboIds.includes(combo.id);
          return (
            <div
              key={combo.id}
              onClick={() => onToggleCombo(combo.id)}
              style={{
                padding: '16px 20px', cursor: 'pointer',
                display: 'flex', alignItems: 'flex-start', gap: 16,
                background: isSelected ? 'rgba(217, 22, 54, 0.18)' : 'rgba(20, 21, 28, 0.9)',
                border: `2px solid ${isSelected ? '#D91636' : 'rgba(255, 255, 255, 0.14)'}`,
                borderRadius: 14,
                boxShadow: isSelected ? '0 4px 20px rgba(217, 22, 54, 0.35)' : '0 2px 8px rgba(0,0,0,0.4)',
                transition: 'all 0.2s ease',
                position: 'relative'
              }}
            >
              {/* Checkbox button designed for easy gesture pinch-click */}
              <div style={{
                width: 24, height: 24, borderRadius: '50%', marginTop: 2,
                border: `2px solid ${isSelected ? '#D91636' : 'rgba(255, 255, 255, 0.4)'}`,
                background: isSelected ? '#D91636' : 'transparent',
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                fontSize: 14, color: '#fff', fontWeight: 700, flexShrink: 0,
                transition: 'all 0.2s'
              }}>
                {isSelected ? '\u2713' : ''}
              </div>

              {/* Combo Info */}
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4, flexWrap: 'wrap', gap: 8 }}>
                  <h4 style={{
                    fontFamily: "'Space Grotesk'", fontSize: 'clamp(15px, 1.6vw, 19px)', fontWeight: 700,
                    color: '#ffffff', margin: 0
                  }}>
                    {combo.title}
                  </h4>
                  <span style={{
                    fontFamily: "'Space Grotesk'", fontSize: 'clamp(15px, 1.6vw, 19px)', fontWeight: 700,
                    color: '#ff3b5c', background: 'rgba(217, 22, 54, 0.15)',
                    padding: '2px 10px', borderRadius: 8, border: '1px solid rgba(217, 22, 54, 0.35)'
                  }}>
                    {formatPrice(combo.price)}
                  </span>
                </div>

                <p style={{
                  fontFamily: "'Space Grotesk'", fontSize: 'clamp(13px, 1.3vw, 16px)',
                  color: '#cbd5e1', lineHeight: 1.45, margin: '4px 0 8px 0'
                }}>
                  {combo.description}
                </p>

                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {combo.included_tests.map((test, idx) => (
                    <span key={idx} style={{
                      fontFamily: "'Space Grotesk'", fontSize: 'clamp(11px, 1.1vw, 14px)', padding: '3px 8px',
                      background: 'rgba(0, 0, 0, 0.65)', border: '1px solid rgba(255, 255, 255, 0.2)',
                      borderRadius: 6, color: '#ffffff'
                    }}>
                      {test}
                    </span>
                  ))}
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* Bill Breakdown & Total */}
      <div style={{
        padding: '18px 24px', borderTop: '1px solid rgba(255, 255, 255, 0.15)',
        background: 'rgba(0,0,0,0.4)', borderBottomLeftRadius: 16, borderBottomRightRadius: 16
      }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', fontFamily: "'Space Grotesk'", fontSize: 'clamp(14px, 1.4vw, 17px)', color: 'rgba(255, 255, 255, 0.85)', marginBottom: 6 }}>
          <span>Consultation Base Fee</span><span>{formatPrice(baseFee)}</span>
        </div>
        <div style={{ display: 'flex', justifyContent: 'space-between', fontFamily: "'Space Grotesk'", fontSize: 'clamp(14px, 1.4vw, 17px)', color: 'rgba(255, 255, 255, 0.85)', marginBottom: 12, paddingBottom: 12, borderBottom: '1px solid rgba(255, 255, 255, 0.15)' }}>
          <span>Diagnostic Add-ons ({selectedComboIds.length})</span><span>{formatPrice(comboTotal)}</span>
        </div>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <span style={{ fontFamily: "'Space Grotesk'", fontSize: 'clamp(16px, 1.7vw, 20px)', fontWeight: 700, color: '#ffffff' }}>Total Due</span>
            <span style={{ display: 'block', fontSize: 12, color: 'rgba(255, 255, 255, 0.65)', fontFamily: "'Space Grotesk'" }}>Pay at kiosk or reception</span>
          </div>
          <span style={{ fontFamily: "'Bebas Neue'", fontSize: 32, color: '#ff2d55', letterSpacing: '.04em' }}>{formatPrice(grandTotal)}</span>
        </div>
      </div>
    </div>
  );
};
