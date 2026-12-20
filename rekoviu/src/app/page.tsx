'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { useLanguage, Language } from '@/contexts/LanguageContext';
import { useGesture } from '@/contexts/GestureContext';
import { MediVERSENav } from '@/components/common/MediVERSENav';
import { SmartQRCard } from '@/components/common/SmartQRCard';
import { ChatChannelQRCards } from '@/components/common/ChatChannelQRCards';

const LANG_GROUPS = [
  { id: 'primary', tLabel: 'primary_lang', items: [
    { code: 'EN', name: 'English', local: 'ENG' },
    { code: 'HI', name: 'हिन्दी (Hindi)', local: 'HIN' },
    { code: 'BN', name: 'বাংলা (Bengali)', local: 'BEN' },
  ]},
  { id: 'jharkhand', tLabel: 'jharkhand_lang', items: [
    { code: 'SAT', name: 'ᱥᱟᱱᱛᱟᱲᱤ (Santali)', local: 'SAT' },
    { code: 'KVN', name: 'कुड़ुख़ (Kurukh)', local: 'KVN' },
    { code: 'HOC', name: '𑢹𑣗𑣁 (Ho)', local: 'HOC' },
    { code: 'UNW', name: 'मुंडारी (Mundari)', local: 'UNW' },
  ]},
  { id: 'indian', tLabel: 'other_indian', items: [
    { code: 'TA', name: 'தமிழ் (Tamil)', local: 'TAM' },
    { code: 'TE', name: 'తెలుగు (Telugu)', local: 'TEL' },
    { code: 'MR', name: 'मराठी (Marathi)', local: 'MAR' },
    { code: 'GU', name: 'ગુજરાતી (Gujarati)', local: 'GUJ' },
    { code: 'UR', name: 'اردو (Urdu)', local: 'URD' },
    { code: 'KN', name: 'ಕನ್ನಡ (Kannada)', local: 'KAN' },
    { code: 'ML', name: 'മലയാളം (Malayalam)', local: 'MAL' },
    { code: 'PA', name: 'ਪੰਜਾਬੀ (Punjabi)', local: 'PUN' },
  ]},
];

export default function Home() {
  const router = useRouter();
  const { lang, setLang, t } = useLanguage();
  const { enabled: gestureEnabled, setEnabled: setGestureEnabled } = useGesture();
  const [expandedGroup, setExpandedGroup] = useState<string>('primary');
  const [isGestureSectionOpen, setIsGestureSectionOpen] = useState(false);
  const [localNodeUrl, setLocalNodeUrl] = useState<string>('');

  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (!window.location.hostname.includes('onrender.com')) return;
    fetch(`${window.location.origin}/api/v1/local-node`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!d?.active || typeof d?.url !== 'string') return;
        const clean = d.url.trim().replace(/\/+$/, '');
        if (!clean.startsWith('https://')) return;
        try {
          const parsed = new URL(clean);
          const selfOrigin = window.location.origin.replace(/\/+$/, '');
          if (clean === selfOrigin || parsed.hostname.toLowerCase().endsWith('.onrender.com')) {
            return;
          }
          setLocalNodeUrl(clean);
        } catch {}
      })
      .catch(() => {});
  }, []);
  const [startingKiosk, setStartingKiosk] = useState(false);

  const clearKioskSessionStorage = () => {
    if (typeof window === 'undefined') return;
    try {
      sessionStorage.removeItem('rekov_active_kiosk_session');
      for (let i = sessionStorage.length - 1; i >= 0; i--) {
        const k = sessionStorage.key(i);
        if (k && k.startsWith('rekov_kiosk_state_')) {
          sessionStorage.removeItem(k);
        }
      }
    } catch {
      // ignore storage errors
    }
  };

  useEffect(() => {
    clearKioskSessionStorage();
    try {
      router.prefetch('/kiosk/identity/');
      router.prefetch('/kiosk/service/');
      router.prefetch('/kiosk/');
    } catch {}
  }, [router]);

  const handleSelect = (l: Language) => { setLang(l); };
  const handleContinue = () => {
    if (startingKiosk) return;
    setStartingKiosk(true);
    clearKioskSessionStorage();
    router.push('/kiosk/identity/');
  };

  return (
    <>
      <style>{`
        .home-viewport {
          position: relative;
          z-index: 10;
          height: 100vh;
          max-height: 100vh;
          overflow: hidden;
          display: flex;
          align-items: stretch;
          justify-content: center;
          background: transparent;
          color: var(--text-primary);
          padding: 76px 24px 16px 24px;
        }
        @media (max-width: 1024px) {
          .home-viewport {
            height: auto;
            max-height: none;
            min-height: 100vh;
            overflow-y: auto;
            padding: 86px 16px 28px 16px;
          }
        }
      `}</style>
      <MediVERSENav currentModule="home" />
      {localNodeUrl && (
        <div
          style={{
            margin: '76px 24px 0',
            padding: '12px 18px',
            borderRadius: 12,
            background: 'rgba(16, 185, 129, 0.14)',
            border: '1px solid rgba(16, 185, 129, 0.45)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            flexWrap: 'wrap',
            fontFamily: "'Space Grotesk', sans-serif",
            position: 'relative',
            zIndex: 20,
          }}
        >
          <div style={{ color: '#a7f3d0', fontSize: 13, fontWeight: 700 }}>
            LOCAL KIOSK ACTIVE — Render is in User Management Mode
          </div>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <a
              href="/rekovmd/"
              style={{
                padding: '7px 14px',
                borderRadius: 8,
                background: '#10b981',
                border: 'none',
                color: '#042f2e',
                fontSize: 12,
                fontWeight: 800,
                textDecoration: 'none',
                display: 'inline-flex',
                alignItems: 'center',
              }}
            >
              OPEN USER MANAGEMENT
            </a>
            <a
              href={localNodeUrl}
              target="_blank"
              rel="noreferrer"
              style={{
                padding: '7px 14px',
                borderRadius: 8,
                background: 'rgba(255,255,255,0.08)',
                border: '1px solid rgba(255,255,255,0.2)',
                color: '#fff',
                fontSize: 12,
                fontWeight: 700,
                textDecoration: 'none',
              }}
            >
              OPEN LIVE KIOSK
            </a>
          </div>
        </div>
      )}
      <div className="home-viewport" style={localNodeUrl ? { paddingTop: 14, height: 'auto', minHeight: 'calc(100vh - 130px)' } : undefined}>
      
      {/* 3-Segment Layout */}
      <div
        className="home-three-col"
        style={{
          display: 'flex',
          flexDirection: 'row',
          flexWrap: 'wrap',
          gap: 24,
          width: '100%',
          maxWidth: 1400,
          justifyContent: 'center',
          alignItems: 'stretch',
        }}
      >
        
        {/* SEGMENT 1 (LEFT): Language Selection */}
        <div style={{ flex: '1 1 360px', maxWidth: 460, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center' }}>
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', marginBottom: 6 }}>
            <h2 style={{ fontFamily: "'Bebas Neue', sans-serif", fontSize: 'clamp(34px, 4.2vw, 52px)', lineHeight: 0.95, margin: 0, letterSpacing: '.1em', color: 'var(--text-primary)', textShadow: '0 4px 12px rgba(0,0,0,0.3)' }}>REKOV</h2>
          </div>
          
          <h1 style={{
            fontFamily: "'Bebas Neue', sans-serif", fontSize: 'clamp(22px, 2.6vw, 28px)',
            letterSpacing: '.08em', marginBottom: 2, textAlign: 'center', lineHeight: 1.05
          }}>
            {t('select_language')}
          </h1>
          <p style={{ fontFamily: "'Space Grotesk', sans-serif", color: 'var(--text-secondary)', marginBottom: 10, fontSize: 13, textAlign: 'center' }}>
            {t('choose_pref')}
          </p>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, width: '100%', marginBottom: 12 }}>
            {LANG_GROUPS.map(group => {
              const isExpanded = expandedGroup === group.id;
              return (
                <div key={group.id} style={{
                  background: 'var(--bg-card)', border: '1px solid var(--border-color)', borderRadius: 10, overflow: 'hidden',
                  transition: 'border-color 0.3s'
                }}>
                  <button
                    onClick={() => setExpandedGroup(isExpanded ? '' : group.id)}
                    style={{
                      width: '100%', padding: '9px 14px', background: 'transparent', border: 'none',
                      color: 'var(--text-primary)', fontFamily: "'Space Grotesk', sans-serif", fontSize: 14, fontWeight: 700,
                      cursor: 'pointer', display: 'flex', justifyContent: 'space-between', alignItems: 'center'
                    }}
                  >
                    {t(group.tLabel)}
                    <span style={{ color: '#D91636', fontSize: 12, transform: isExpanded ? 'rotate(90deg)' : 'rotate(0deg)', transition: 'transform 0.3s' }}>▶</span>
                  </button>
                  
                  <div className={`accordion-content ${isExpanded ? 'expanded' : ''}`}>
                    <div style={{
                      display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(95px, 1fr))', gap: 6, padding: '0 10px 10px 10px'
                    }}>
                      {group.items.map(item => (
                        <button
                          key={item.code}
                          data-no-translate="true"
                          onClick={() => handleSelect(item.code as Language)}
                          style={{
                            padding: '7px 6px', background: lang === item.code ? 'rgba(217, 22, 54, 0.12)' : 'rgba(255,255,255,0.03)',
                            border: `1px solid ${lang === item.code ? '#D91636' : 'var(--border-color)'}`,
                            borderRadius: 8, color: lang === item.code ? '#D91636' : 'var(--text-primary)',
                            fontFamily: "'Space Grotesk', sans-serif", cursor: 'pointer', transition: 'all 0.2s',
                            display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 1
                          }}
                        >
                          <span style={{ fontSize: 11, letterSpacing: '.08em', color: 'var(--text-secondary)' }}>{item.local}</span>
                          <span style={{ fontSize: 13, fontWeight: 700, lineHeight: 1.2 }}>{item.name}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          <button
            onClick={handleContinue}
            disabled={startingKiosk}
            className="btn-continue-slide"
            style={{
              padding: '15px 36px', background: startingKiosk ? 'rgba(180,10,35,0.85)' : '#D91636', color: '#fff', border: 'none', borderRadius: 20,
              fontFamily: "'Space Grotesk', sans-serif", fontSize: 'clamp(18px, 2vw, 22px)', fontWeight: 700, cursor: startingKiosk ? 'wait' : 'pointer',
              boxShadow: '0 8px 32px rgba(217, 22, 54, 0.4)', transition: 'transform 0.2s, box-shadow 0.2s', width: '100%',
              display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 6, position: 'relative', overflow: 'hidden'
            }}
          >
            <span>{startingKiosk ? 'LOADING KIOSK...' : t('continue_btn')}</span>
            {startingKiosk && (
              <span
                style={{
                  width: '100%',
                  height: 4,
                  background: 'rgba(255,255,255,0.22)',
                  borderRadius: 4,
                  overflow: 'hidden',
                  display: 'block',
                }}
              >
                <span
                  style={{
                    display: 'block',
                    height: '100%',
                    width: '72%',
                    background: '#ffffff',
                    animation: 'loaderFill 0.55s ease-out forwards',
                  }}
                />
              </span>
            )}
          </button>
        </div>

        {/* Divider 1 */}
        <div style={{ width: 1, background: 'var(--border-color)', flexShrink: 0, alignSelf: 'center', height: '72vh' }} className="mobile-hidden" />

        {/* SEGMENT 2 (MIDDLE): Dedicated Hand Gesture Guidance */}
        <div style={{ flex: '1 1 380px', maxWidth: 480, display: 'flex', flexDirection: 'column', justifyContent: 'center' }}>
          
          <div style={{
            background: 'var(--bg-card)', border: `1.5px solid ${gestureEnabled ? '#00e676' : 'var(--border-color)'}`,
            borderRadius: 20, padding: 20, display: 'flex', flexDirection: 'column', gap: 12
          }}>
            
            {/* Header */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <div style={{
                  width: 10, height: 10, borderRadius: '50%',
                  background: gestureEnabled ? '#00e676' : '#D91636',
                  boxShadow: gestureEnabled ? '0 0 8px #00e676' : 'none'
                }} />
                <h3 style={{ fontFamily: "'Bebas Neue', sans-serif", fontSize: 24, letterSpacing: '.06em', color: 'var(--text-primary)', margin: 0 }}>
                  TOUCHLESS HAND GESTURE GUIDANCE
                </h3>
              </div>

              <button
                onClick={() => setGestureEnabled(!gestureEnabled)}
                style={{
                  padding: '8px 16px',
                  background: gestureEnabled ? 'rgba(0,230,118,0.15)' : '#D91636',
                  border: `1px solid ${gestureEnabled ? '#00e676' : '#D91636'}`,
                  borderRadius: 10, color: gestureEnabled ? '#00e676' : '#fff',
                  fontFamily: "'Space Grotesk', sans-serif", fontSize: 12, fontWeight: 700,
                  cursor: 'pointer', transition: 'all 0.2s', letterSpacing: '.04em'
                }}
              >
                {gestureEnabled ? 'GESTURES ACTIVE' : 'ENABLE GESTURES'}
              </button>
            </div>

            <p style={{ fontFamily: "'Space Grotesk', sans-serif", color: 'var(--text-secondary)', fontSize: 12, margin: 0 }}>
              Control the entire kiosk screen using camera AI vision. Zero data saved.
            </p>

            {/* Bilingual Instructions Boxes (Full Space) */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginTop: 4 }}>
              
              {/* English Instructions */}
              <div style={{
                background: 'rgba(0,0,0,0.5)', border: '1px solid var(--border-color)', borderRadius: 12, padding: 14
              }}>
                <div style={{ fontSize: 12, fontWeight: 800, color: '#D91636', letterSpacing: '.06em', textTransform: 'uppercase', marginBottom: 8 }}>
                  [GUIDE] English Instructions
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, color: 'var(--text-primary)' }}>
                  <div><strong>1. Palm Touchpad:</strong> Glide open palm like a laptop touchpad (flick fast to cross screen; close fist or re-enter to clutch).</div>
                  <div><strong>2. Pinch to Click:</strong> Pinch thumb and index fingertips together to click.</div>
                  <div><strong>3. Swipe / Drag:</strong> Drag hand vertically or horizontally to scroll pages.</div>
                </div>
              </div>

              {/* Hindi Instructions */}
              <div style={{
                background: 'rgba(0,0,0,0.5)', border: '1px solid var(--border-color)', borderRadius: 12, padding: 14
              }}>
                <div style={{ fontSize: 12, fontWeight: 800, color: '#00e676', letterSpacing: '.06em', textTransform: 'uppercase', marginBottom: 8 }}>
                  [निर्देश] हिन्दी गाइड (Hindi)
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, color: 'var(--text-primary)' }}>
                  <div><strong>1. हथेली टचपैड:</strong> खुली हथेली से लैपटॉप टचपैड की तरह कर्सर चलाएं (तेज़ मूवमेंट से पूरी स्क्रीन तक; रीसेट के लिए मुट्ठी बंद करें)।</div>
                  <div><strong>2. पिंच क्लिक:</strong> क्लिक करने के लिए अंगूठे और पहली उंगली को मिलाएं।</div>
                  <div><strong>3. स्वाइप / स्क्रॉल:</strong> स्क्रॉल करने के लिए हाथ को ऊपर-नीचे या दाएं-बाएं घुमाएं।</div>
                </div>
              </div>

            </div>

            <div style={{ marginTop: 'auto', paddingTop: 8, borderTop: '1px solid var(--border-color)', fontSize: 11, color: 'var(--text-secondary)' }}>
              [Privacy] 100% on-device vision processing. No video streams stored or uploaded.
            </div>

          </div>

        </div>

        {/* Divider 2 */}
        <div style={{ width: 1, background: 'var(--border-color)', flexShrink: 0, alignSelf: 'center', height: '72vh' }} className="mobile-hidden" />

        {/* SEGMENT 3 (RIGHT): Top-Right Smart Session QR + WhatsApp & Telegram Registration QRs */}
        <div
          style={{
            flex: '1 1 360px',
            maxWidth: 440,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'stretch',
            justifyContent: 'flex-start',
            paddingTop: 4,
            gap: 12,
          }}
        >
          {/* Smart Session QR Card anchored top-right */}
          <SmartQRCard />

          {/* Dual WhatsApp + Telegram Registration QR Panel */}
          <ChatChannelQRCards />
        </div>

      </div>

    </div>
    </>
  );
}
