import React from 'react';
import { Department } from '@/types';

interface CategoryNavProps {
  departments: Department[];
  selectedId: string | null;
  onSelect: (id: string) => void;
}

const DEPT_SYMBOLS: Record<string, string> = {
  'GEN': '\u2695',
  'CARD': '\u2661',
  'PED': '\u2606',
  'ORTH': '\u2726',
  'RX': '\u271A',
  'EMG': '\u26A0',
};

export const CategoryNav: React.FC<CategoryNavProps> = ({ departments, selectedId, onSelect }) => {
  return (
    <>
      <style>{`
        .category-scroll-container::-webkit-scrollbar {
          width: 14px;
        }
        .category-scroll-container::-webkit-scrollbar-track {
          background: rgba(0, 0, 0, 0.4);
          border-radius: 8px;
          border: 1px solid rgba(255, 255, 255, 0.08);
        }
        .category-scroll-container::-webkit-scrollbar-thumb {
          background: #D91636;
          border-radius: 8px;
          border: 2px solid #111;
        }
        .category-scroll-container::-webkit-scrollbar-thumb:hover {
          background: #ff2d55;
        }
        .dept-card {
          position: relative;
          display: flex;
          flex-direction: column;
          align-items: center;
          text-align: center;
          cursor: pointer;
          border-radius: 12px;
          padding: 10px 12px;
          transition: all 0.22s cubic-bezier(0.16, 1, 0.3, 1);
          outline: none;
        }
        .dept-card:hover {
          transform: translateY(-3px);
          box-shadow: 0 12px 28px rgba(0, 0, 0, 0.85), inset 0 1px 0 rgba(255, 255, 255, 0.12) !important;
          border-color: rgba(255, 255, 255, 0.4) !important;
        }
        .dept-card:active {
          transform: translateY(0);
        }
        .dept-card.selected {
          border-color: #D91636 !important;
          box-shadow: 0 0 24px rgba(217, 22, 54, 0.4), 0 8px 24px rgba(0, 0, 0, 0.8) !important;
        }
        body.light-mode .dept-card {
          background: #ffffff !important;
          border-color: rgba(0, 0, 0, 0.14) !important;
          box-shadow: 0 4px 16px rgba(0, 0, 0, 0.06) !important;
        }
        body.light-mode .dept-card:hover {
          box-shadow: 0 8px 24px rgba(0, 0, 0, 0.12) !important;
          border-color: rgba(0, 0, 0, 0.28) !important;
        }
        body.light-mode .dept-card h3 {
          color: #111111 !important;
          text-shadow: none !important;
        }
        body.light-mode .dept-card p {
          color: #4b5563 !important;
          text-shadow: none !important;
        }
        body.light-mode .dept-card .wait-badge {
          background: #f1f3f5 !important;
          border-color: rgba(0, 0, 0, 0.15) !important;
          color: #111111 !important;
        }
      `}</style>
      <div 
        className="category-scroll-container"
        style={{ 
          display: 'grid', 
          gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', 
          gap: 9
        }}
      >
        {departments.map((dep) => {
          const isSelected = selectedId === dep.id;
          const sym = DEPT_SYMBOLS[dep.code] || '\u2695';

          const cardBg = isSelected
            ? 'linear-gradient(180deg, rgba(217, 22, 54, 0.28) 0%, rgba(12, 13, 18, 0.98) 100%)'
            : 'rgba(12, 13, 18, 0.94)';

          return (
            <button
              key={dep.id}
              onClick={() => onSelect(dep.id)}
              className={`dept-card ${isSelected ? 'selected' : ''}`}
              style={{
                background: cardBg,
                border: isSelected ? '2px solid #D91636' : '1px solid rgba(255, 255, 255, 0.18)',
                backdropFilter: 'blur(20px)',
                WebkitBackdropFilter: 'blur(20px)',
                boxShadow: isSelected
                  ? '0 0 24px rgba(217, 22, 54, 0.4), 0 8px 24px rgba(0, 0, 0, 0.8)'
                  : '0 8px 24px rgba(0, 0, 0, 0.7), inset 0 1px 0 rgba(255, 255, 255, 0.06)'
              }}
            >
              <span style={{
                fontSize: 20,
                marginBottom: 3,
                color: isSelected ? '#ff2d55' : '#ffffff',
                filter: isSelected ? 'drop-shadow(0 0 8px rgba(217,22,54,0.6))' : 'none',
                transition: 'color 0.2s'
              }}>
                {sym}
              </span>
              <h3 style={{
                fontFamily: "'Space Grotesk'",
                fontSize: 'clamp(14.5px, 1.35vw, 18px)',
                fontWeight: 700,
                color: '#ffffff',
                letterSpacing: '0.02em',
                marginBottom: 2,
                textShadow: '0 1px 2px rgba(0,0,0,0.8)'
              }}>
                {dep.name}
              </h3>
              <p style={{
                fontFamily: "'Space Grotesk'",
                fontSize: 'clamp(11.5px, 1.05vw, 13px)',
                color: '#d1d5db',
                lineHeight: 1.28,
                fontWeight: 400,
                textShadow: '0 1px 2px rgba(0,0,0,0.6)'
              }}>
                {dep.description}
              </p>
              {dep.wait_time_minutes > 0 && (
                <span
                  className="wait-badge"
                  style={{
                    position: 'absolute',
                    top: 7,
                    right: 8,
                    fontFamily: "'Space Grotesk'",
                    fontSize: 'clamp(10.5px, 1vw, 13px)',
                    fontWeight: 700,
                    padding: '2px 7px',
                    background: 'rgba(0, 0, 0, 0.85)',
                    border: '1px solid rgba(255, 255, 255, 0.22)',
                    borderRadius: 6,
                    color: '#ffffff',
                    letterSpacing: '.04em',
                    boxShadow: '0 2px 8px rgba(0,0,0,0.6)'
                  }}
                >
                  {dep.wait_time_minutes}m
                </span>
              )}
            </button>
          );
        })}
      </div>
    </>
  );
};
