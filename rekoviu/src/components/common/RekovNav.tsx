'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { useLanguage, SUPPORTED_LANGUAGES, Language } from '@/contexts/LanguageContext';
import { useGesture } from '@/contexts/GestureContext';
import { AdvanceGestureSettingsRow } from './AdvanceGestureSettingsRow';
import { readStaffRole, clearStaffSession, StaffRole } from '@/services/staffAuth';

const NAV_ITEMS = [
  { href: '/kiosk', label: 'Kiosk', symbol: '\u25C8' },
  { href: '/queue-board', label: 'Queue', symbol: '\u25C9' },
  { href: '/doctor-desk', label: 'Desk', symbol: '\u25CE' },
  { href: '/receptionist', label: 'Receptionist', symbol: '\u25A3' },
  { href: '/history', label: 'History', symbol: '\u25B6' },
];

export function RekovNav({ currentModule }: { currentModule: string }) {
  const pathname = usePathname();
  const router = useRouter();
  const [scrolled, setScrolled] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [staffRole, setStaffRole] = useState<StaffRole>(null);
  const isReceptionist = staffRole === 'RECEPTIONIST';
  const isDoctor = staffRole === 'DOCTOR';
  
  // Use the global LanguageContext instead of local state
  const { lang, setLang, t } = useLanguage();
  
  const { enabled: gestureEnabled, setEnabled: setGestureEnabled } = useGesture();
  const [theme, setTheme] = useState('DARK');
  const [currency, setCurrency] = useState('INR');
  const [aiMode, setAiMode] = useState<'local' | 'huggingface' | 'simple'>('local');
  const [listen247, setListen247] = useState<boolean>(false);
  const [hfToken, setHfToken] = useState('');
  const [hfReveal, setHfReveal] = useState(false);

  const getApiUrl = () => {
    if (process.env.NEXT_PUBLIC_API_URL) return process.env.NEXT_PUBLIC_API_URL;
    if (typeof window !== 'undefined') return `${window.location.origin}/api/v1`;
    return 'http://localhost:3000/api/v1';
  };

  useEffect(() => {
    const syncRole = () => setStaffRole(readStaffRole(pathname));
    syncRole();
    window.addEventListener('storage', syncRole);
    window.addEventListener('mediverse-role-change', syncRole);
    return () => {
      window.removeEventListener('storage', syncRole);
      window.removeEventListener('mediverse-role-change', syncRole);
    };
  }, [pathname]);

  const handleSignOutStaff = () => {
    const nextRoute = clearStaffSession(pathname, staffRole);
    setStaffRole(null);
    setMobileOpen(false);
    if (nextRoute) router.push(nextRoute);
  };

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 60);
    window.addEventListener('scroll', onScroll);
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  // Load currency from localStorage on mount, then try backend
  useEffect(() => {
    const savedCurrency = localStorage.getItem('rekov_currency');
    if (savedCurrency) setCurrency(savedCurrency);

    const apiUrl = getApiUrl();
    const savedMode = localStorage.getItem('MediVERSE_ai_mode') as 'local' | 'huggingface' | 'simple' | null;
    if (savedMode && ['local', 'huggingface', 'simple'].includes(savedMode)) {
      setAiMode(savedMode);
    }

    fetch(`${apiUrl}/settings/ai_mode`)
      .then(r => r.json())
      .then(d => {
        if (d?.mode && ['local', 'huggingface', 'simple'].includes(d.mode)) {
          setAiMode(d.mode);
          localStorage.setItem('MediVERSE_ai_mode', d.mode);
        }
      })
      .catch(() => {});

    const savedListen = localStorage.getItem('MediVERSE_listen_24_7');
    if (savedListen !== null) {
      setListen247(savedListen === 'true');
    }
    fetch(`${apiUrl}/settings/listen_247`)
      .then(r => r.json())
      .then(d => {
        if (typeof d?.enabled === 'boolean') {
          setListen247(d.enabled);
          localStorage.setItem('MediVERSE_listen_24_7', String(d.enabled));
          window.dispatchEvent(new CustomEvent('mediverse-listen-247-change', { detail: { enabled: d.enabled } }));
        }
      })
      .catch(() => {});

    fetch(`${apiUrl}/settings/currency`)
      .then(r => r.json())
      .then(d => {
        if (d.currency) {
          setCurrency(d.currency);
          localStorage.setItem('rekov_currency', d.currency);
        }
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!isReceptionist) {
      setHfToken('');
      setHfReveal(false);
      return;
    }
    const apiUrl = getApiUrl();
    const authToken = typeof window !== 'undefined' ? window.localStorage.getItem('auth_token') || '' : '';
    fetch(`${apiUrl}/settings/hf_token`, {
      headers: {
        'X-Staff-Role': 'RECEPTIONIST',
        ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
      },
    })
      .then(r => (r.ok ? r.json() : { token: '' }))
      .then(d => {
        if (d?.token) {
          setHfToken(d.token);
        }
      })
      .catch(() => {});
  }, [isReceptionist]);

  // Load theme from localStorage
  useEffect(() => {
    const savedTheme = localStorage.getItem('rekov_theme');
    if (savedTheme) {
      setTheme(savedTheme);
      document.body.classList.toggle('light-mode', savedTheme === 'LIGHT');
    }
  }, []);

  const handleThemeToggle = () => {
    const newTheme = theme === 'DARK' ? 'LIGHT' : 'DARK';
    setTheme(newTheme);
    localStorage.setItem('rekov_theme', newTheme);
    document.body.classList.toggle('light-mode', newTheme === 'LIGHT');
  };

  const handleCurrencyChange = (newCurrency: string) => {
    setCurrency(newCurrency);
    localStorage.setItem('rekov_currency', newCurrency);
    // Also persist to backend
    const apiUrl = getApiUrl();
    fetch(`${apiUrl}/settings/currency`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ currency: newCurrency })
    }).catch(() => {});
  };

  const handleAiModeChange = (mode: 'local' | 'huggingface' | 'simple') => {
    setAiMode(mode);
    localStorage.setItem('MediVERSE_ai_mode', mode);
    window.dispatchEvent(new CustomEvent('mediverse-ai-mode-change', { detail: { mode } }));
    const apiUrl = getApiUrl();
    fetch(`${apiUrl}/settings/ai_mode`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode }),
    }).catch(() => {});
  };

  const handleListen247Toggle = () => {
    const next = !listen247;
    setListen247(next);
    localStorage.setItem('MediVERSE_listen_24_7', String(next));
    window.dispatchEvent(new CustomEvent('mediverse-listen-247-change', { detail: { enabled: next } }));
    const apiUrl = getApiUrl();
    fetch(`${apiUrl}/settings/listen_247`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: next }),
    }).catch(() => {});
  };

  const handleHfTokenChange = (newToken: string) => {
    if (!isReceptionist) return;
    setHfToken(newToken);
    const apiUrl = getApiUrl();
    const authToken = typeof window !== 'undefined' ? window.localStorage.getItem('auth_token') || '' : '';
    fetch(`${apiUrl}/settings/hf_token`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'X-Staff-Role': 'RECEPTIONIST',
        ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
      },
      body: JSON.stringify({ token: newToken })
    }).catch(() => {});
  };

  const isLight = theme === 'LIGHT';
  const overlayBg = isLight ? 'rgba(255,255,255,0.95)' : 'rgba(0,0,0,0.95)';
  const textColor = 'var(--text-primary)';
  const mutedColor = 'var(--text-secondary)';
  const borderColor = 'var(--border-color)';

  return (
    <>
      <nav className={`rekov-nav ${scrolled ? 'scrolled' : ''}`} style={{ zIndex: 9999, display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <Link href="/" className="rekov-logo" onClick={() => setMobileOpen(false)}>REKOV</Link>

        {/* Navbar-Centered Burger Menu Button */}
        <button 
          onClick={() => { setMobileOpen(!mobileOpen); setSettingsOpen(false); }}
          style={{
            position: 'relative', zIndex: 10000,
            background: 'rgba(255,45,85,0.9)', border: '1px solid rgba(255,255,255,0.2)', 
            color: '#fff', fontSize: 20, cursor: 'pointer',
            width: 44, height: 44, borderRadius: '50%',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            boxShadow: '0 2px 12px rgba(255,45,85,0.4)',
            backdropFilter: 'blur(8px)',
            transition: 'transform 0.2s ease-out',
            transform: mobileOpen ? 'rotate(90deg)' : 'rotate(0deg)'
          }}
        >
          {mobileOpen ? '\u2715' : '\u2630'}
        </button>

        {/* Right Side Status Container */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 100, justifyContent: 'flex-end', marginRight: isReceptionist ? 0 : (isDoctor ? 205 : 0) }}>
          {(isReceptionist || isDoctor) && (
            <button
              type="button"
              onClick={handleSignOutStaff}
              title={isDoctor ? 'Sign out Doctor Desk session' : 'Sign out Receptionist and restore normal user Voice AI chat'}
              style={{
                padding: '6px 13px',
                borderRadius: 999,
                border: '1px solid rgba(255, 45, 85, 0.7)',
                background: 'rgba(255, 45, 85, 0.16)',
                color: '#ff6b81',
                fontFamily: "'Space Grotesk', sans-serif",
                fontSize: 11,
                fontWeight: 800,
                letterSpacing: '0.05em',
                textTransform: 'uppercase',
                cursor: 'pointer',
                whiteSpace: 'nowrap',
              }}
            >
              {isDoctor ? 'Sign Out Doctor' : 'Sign Out Receptionist'}
            </button>
          )}
        </div>
      </nav>

      {/* Fullscreen Overlay Menu */}
      {mobileOpen && (
        <div style={{
          position: 'fixed', inset: 0, background: overlayBg, zIndex: 9998,
          display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
          padding: '100px 24px 40px 24px', backdropFilter: 'blur(16px)', overflowY: 'auto', pointerEvents: 'auto'
        }}>
          {/* Side-by-Side Content Container */}
          <div style={{
            display: 'flex', flexDirection: 'row', flexWrap: 'wrap', gap: 40,
            width: '100%', maxWidth: 900, justifyContent: 'center', alignItems: 'flex-start'
          }}>
            {/* LEFT COLUMN: Navigation Options */}
            <div style={{ flex: '1 1 320px', maxWidth: 420 }}>
              <div style={{
                fontFamily: "'Bebas Neue'", fontSize: 24, letterSpacing: '.12em', color: '#ff2d55',
                marginBottom: 16, borderBottom: `1px solid ${borderColor}`, paddingBottom: 8, textTransform: 'uppercase'
              }}>
                Navigation
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 12 }}>
                {NAV_ITEMS.map(item => (
                  <Link 
                    key={item.href}
                    href={item.href} 
                    onClick={() => setMobileOpen(false)}
                    style={{ 
                      background: currentModule === item.href.slice(1) ? 'rgba(255,45,85,0.18)' : 'rgba(255,255,255,0.03)',
                      border: `1px solid ${currentModule === item.href.slice(1) ? '#ff2d55' : borderColor}`,
                      padding: '16px 12px', borderRadius: 12, textDecoration: 'none',
                      color: currentModule === item.href.slice(1) ? '#ff2d55' : textColor,
                      fontFamily: "'Bebas Neue'", fontSize: 24, letterSpacing: '.08em',
                      display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8,
                      transition: 'all 0.2s', textAlign: 'center'
                    }}
                  >
                    <span>{item.symbol}</span>
                    <span>{item.label}</span>
                  </Link>
                ))}
              </div>
              {(isReceptionist || isDoctor) && (
                <button
                  type="button"
                  onClick={handleSignOutStaff}
                  style={{
                    width: '100%',
                    marginTop: 14,
                    padding: '12px 16px',
                    borderRadius: 10,
                    border: '1px solid #ff2d55',
                    background: 'rgba(255, 45, 85, 0.16)',
                    color: '#ff6b81',
                    fontFamily: "'Space Grotesk', sans-serif",
                    fontSize: 13,
                    fontWeight: 800,
                    letterSpacing: '0.06em',
                    textTransform: 'uppercase',
                    cursor: 'pointer',
                  }}
                >
                  {isDoctor ? 'Sign Out Doctor Desk' : 'Sign Out Receptionist (Restore Normal AI Chat)'}
                </button>
              )}
            </div>

            {/* RIGHT COLUMN: Settings & Configuration */}
            <div style={{
              flex: '1 1 340px', maxWidth: 420, background: 'rgba(255,255,255,0.02)',
              border: `1px solid ${borderColor}`, borderRadius: 16, padding: 24
            }}>
              <div style={{
                fontFamily: "'Bebas Neue'", fontSize: 24, letterSpacing: '.12em', color: '#ff2d55',
                marginBottom: 20, borderBottom: `1px solid ${borderColor}`, paddingBottom: 8, textTransform: 'uppercase'
              }}>
                Settings & Configuration
              </div>

              {/* Theme */}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
                <span style={{ fontFamily: "'Space Grotesk'", fontSize: 15, color: textColor }}>Theme</span>
                <button 
                  onClick={handleThemeToggle}
                  style={{ background: 'none', border: `1px solid ${borderColor}`, color: '#ff2d55', padding: '4px 12px', fontSize: 13, fontFamily: "'Space Grotesk'", borderRadius: 4, cursor: 'pointer', fontWeight: 600 }}
                >
                  {theme}
                </button>
              </div>

              {/* Language */}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
                <span style={{ fontFamily: "'Space Grotesk'", fontSize: 15, color: textColor }}>{t('language_label')}</span>
                <select 
                  data-no-translate="true"
                  aria-label="Website Language"
                  value={lang}
                  onChange={(e) => setLang(e.target.value as Language)}
                  style={{ background: 'var(--bg-main)', border: `1px solid ${borderColor}`, color: '#ff2d55', padding: '4px 8px', fontSize: 13, fontFamily: "'Space Grotesk'", borderRadius: 4, cursor: 'pointer', outline: 'none' }}
                >
                  {SUPPORTED_LANGUAGES.map(opt => (
                    <option key={opt.code} value={opt.code}>{opt.selectLabel}</option>
                  ))}
                </select>
              </div>

              {/* Currency */}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
                <span style={{ fontFamily: "'Space Grotesk'", fontSize: 15, color: textColor }}>Currency</span>
                <select 
                  value={currency}
                  onChange={(e) => handleCurrencyChange(e.target.value)}
                  style={{ background: 'var(--bg-main)', border: `1px solid ${borderColor}`, color: '#ff2d55', padding: '4px 8px', fontSize: 13, fontFamily: "'Space Grotesk'", borderRadius: 4, cursor: 'pointer', outline: 'none' }}
                >
                  <option value="USD">USD ($)</option>
                  <option value="INR">INR (&#8377;)</option>
                  <option value="EUR">EUR (&euro;)</option>
                  <option value="GBP">GBP (&pound;)</option>
                  <option value="JPY">JPY (&yen;)</option>
                </select>
              </div>

              {/* AI Mode: Local / HuggingFace / Simple Mode + HF API Token */}
              <div style={{ marginTop: 16, paddingTop: 16, borderTop: `1px solid ${borderColor}` }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                  <span style={{ fontFamily: "'Space Grotesk'", fontSize: 14, color: textColor, fontWeight: 600 }}>AI Mode</span>
                  <span style={{ fontFamily: "'Space Grotesk'", fontSize: 10, fontWeight: 700, color: aiMode === 'local' ? '#00e676' : aiMode === 'simple' ? '#ffc107' : '#64d2ff', textTransform: 'uppercase' }}>
                    {aiMode === 'local' ? 'LOCAL' : aiMode === 'huggingface' ? 'HUGGINGFACE' : 'SIMPLE MODE'}
                  </span>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 6, marginBottom: 10 }}>
                  {(
                    [
                      { id: 'local', label: 'Local' },
                      { id: 'huggingface', label: 'HuggingFace' },
                      { id: 'simple', label: 'Simple Mode' },
                    ] as const
                  ).map(opt => {
                    const active = aiMode === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => handleAiModeChange(opt.id)}
                        style={{
                          padding: '6px 4px',
                          borderRadius: 6,
                          background: active ? 'rgba(255,45,85,0.2)' : 'rgba(255,255,255,0.04)',
                          border: `1px solid ${active ? '#ff2d55' : borderColor}`,
                          color: active ? '#fff' : mutedColor,
                          fontFamily: "'Space Grotesk'",
                          fontSize: 11,
                          fontWeight: 700,
                          cursor: 'pointer',
                        }}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
                {isReceptionist ? (
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                    <span style={{ fontFamily: "'Space Grotesk'", fontSize: 13, color: textColor, fontWeight: 600 }}>HF API Token</span>
                    <div style={{ display: 'flex', gap: 4 }}>
                      <input 
                        type={hfReveal ? 'text' : 'password'}
                        value={hfToken}
                        onChange={(e) => handleHfTokenChange(e.target.value)}
                        placeholder="hf_..."
                        style={{ background: 'var(--bg-main)', border: `1px solid ${borderColor}`, color: '#ff2d55', padding: '6px 10px', fontSize: 13, fontFamily: "'Space Grotesk'", borderRadius: 4, outline: 'none', width: '130px' }}
                      />
                      <button
                        type="button"
                        onClick={() => setHfReveal(r => !r)}
                        style={{ background: 'rgba(255,255,255,0.06)', border: `1px solid ${borderColor}`, color: mutedColor, borderRadius: 4, padding: '0 8px', fontSize: 11, cursor: 'pointer' }}
                      >
                        {hfReveal ? 'Hide' : 'Show'}
                      </button>
                    </div>
                  </div>
                ) : (
                  <div style={{ fontFamily: "'Space Grotesk'", fontSize: 11, color: mutedColor }}>
                    API tokens hidden (Receptionist only).
                  </div>
                )}
              </div>

              {/* Listen 24/7 Toggle */}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 16, paddingTop: 16, borderTop: `1px solid ${borderColor}` }}>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 2, paddingRight: 10 }}>
                  <span style={{ fontFamily: "'Space Grotesk'", fontSize: 15, color: textColor }}>Listen 24/7</span>
                  <span style={{ fontFamily: "'Space Grotesk'", fontSize: 11, color: mutedColor }}>
                    {listen247 ? 'Background wake phrase & face prompt active.' : 'Manual mic only (background wake disabled).'}
                  </span>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={listen247}
                  onClick={handleListen247Toggle}
                  style={{
                    background: listen247 ? 'rgba(0,230,118,0.16)' : 'none',
                    border: `1px solid ${listen247 ? '#00e676' : borderColor}`,
                    color: listen247 ? '#00e676' : mutedColor,
                    padding: '4px 12px', fontSize: 13, fontFamily: "'Space Grotesk'",
                    borderRadius: 4, cursor: 'pointer', fontWeight: 700
                  }}
                >
                  {listen247 ? 'ON' : 'OFF'}
                </button>
              </div>

              {/* Gestures */}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 16, paddingTop: 16, borderTop: `1px solid ${borderColor}` }}>
                <span style={{ fontFamily: "'Space Grotesk'", fontSize: 15, color: textColor }}>Gestures</span>
                <button 
                  onClick={() => { setGestureEnabled(!gestureEnabled); }}
                  style={{ 
                    background: gestureEnabled ? 'rgba(255,45,85,0.15)' : 'none', 
                    border: `1px solid ${gestureEnabled ? '#ff2d55' : borderColor}`, 
                    color: gestureEnabled ? '#ff2d55' : mutedColor, 
                    padding: '4px 12px', fontSize: 13, fontFamily: "'Space Grotesk'", 
                    borderRadius: 4, cursor: 'pointer', fontWeight: 600 
                  }}
                >
                  {gestureEnabled ? 'ON' : 'OFF'}
                </button>
              </div>

              <AdvanceGestureSettingsRow
                borderColor={borderColor}
                textColor={textColor}
                mutedColor={mutedColor}
                accentColor="#ff2d55"
              />
            </div>
          </div>
        </div>
      )}
    </>
  );
}
