import React from 'react';
import { Doctor } from '@/types';
import { useCurrency } from '@/contexts/CurrencyContext';

interface DoctorCardProps {
  doctor: Doctor;
  isSelected: boolean;
  onSelect: (id: string) => void;
}

export const DoctorCard: React.FC<DoctorCardProps> = ({ doctor, isSelected, onSelect }) => {
  const { formatPrice } = useCurrency();
  return (
    <button
      onClick={() => onSelect(doctor.id)}
      style={{
        width: '100%', display: 'flex', alignItems: 'start', textAlign: 'left',
        padding: '16px 20px', marginBottom: 10, cursor: 'pointer',
        background: isSelected
          ? 'linear-gradient(180deg, rgba(217, 22, 54, 0.24) 0%, rgba(12, 13, 18, 0.98) 100%)'
          : 'rgba(12, 13, 18, 0.94)',
        border: `1px solid ${isSelected ? '#D91636' : 'rgba(255, 255, 255, 0.18)'}`,
        borderRadius: 10,
        boxShadow: isSelected
          ? '0 0 20px rgba(217, 22, 54, 0.35), 0 4px 16px rgba(0, 0, 0, 0.8)'
          : '0 4px 16px rgba(0, 0, 0, 0.65)',
        backdropFilter: 'blur(16px)',
        WebkitBackdropFilter: 'blur(16px)',
        transition: 'all .2s'
      }}
    >
      <div style={{
        width: 48, height: 48, display: 'flex', alignItems: 'center', justifyContent: 'center',
        marginRight: 16, flexShrink: 0, fontSize: 'clamp(24px, 2.6vw, 28px)',
        borderRadius: 8,
        background: isSelected ? 'rgba(217, 22, 54, 0.25)' : 'rgba(255, 255, 255, 0.08)',
        color: isSelected ? '#ff2d55' : '#ffffff',
        border: `1px solid ${isSelected ? '#D91636' : 'rgba(255, 255, 255, 0.16)'}`
      }}>&#9673;</div>

      <div style={{ flex: 1, minWidth: 0 }}>
        <h4 style={{
          fontFamily: "'Space Grotesk'", fontSize: 'clamp(16px, 1.7vw, 20px)', fontWeight: 700,
          color: '#ffffff', marginBottom: 2,
          overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap'
        }}>{doctor.name}</h4>
        <p style={{
          fontFamily: "'Space Grotesk'", fontSize: 'clamp(13px, 1.3vw, 17px)', color: '#ff3b5c',
          fontWeight: 600, marginBottom: 6
        }}>{doctor.specialty}</p>
        <div style={{ display: 'flex', gap: 16, fontFamily: "'Space Grotesk'", fontSize: 'clamp(12px, 1.2vw, 16px)', color: 'rgba(255, 255, 255, 0.85)' }}>
          <span>Wait: {doctor.estimated_wait_minutes}m</span>
          <span>{doctor.room_number}</span>
          <span>Rating: {doctor.rating}</span>
        </div>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', justifyContent: 'space-between', marginLeft: 8 }}>
        <div style={{
          width: 8, height: 8, borderRadius: '50%',
          background: doctor.is_available ? '#00e676' : '#D91636',
          boxShadow: doctor.is_available ? '0 0 8px #00e676' : '0 0 8px #D91636'
        }} />
        <span style={{
          fontFamily: "'Space Grotesk'", fontSize: 'clamp(16px, 1.7vw, 20px)', fontWeight: 700,
          color: '#ffffff', marginTop: 12
        }}>{formatPrice(doctor.consultation_fee)}</span>
      </div>
    </button>
  );
};
