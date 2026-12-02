'use client';

import Link from 'next/link';
import { useEffect, useState, useRef } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { useLanguage, SUPPORTED_LANGUAGES, Language } from '@/contexts/LanguageContext';
import { useGesture } from '@/contexts/GestureContext';
import { AdvanceGestureSettingsRow } from './AdvanceGestureSettingsRow';
import { useCurrency, Currency } from '@/contexts/CurrencyContext';
import { readStaffRole, clearStaffSession, StaffRole } from '@/services/staffAuth';

const NAV_ITEMS = [
  { href: '/', label: 'Home', symbol: '⌂' },
  { href: '/kiosk', label: 'Kiosk', symbol: '◈' },
  { href: '/kiosk/map', label: 'Floor Map', symbol: '❖' },
  { href: '/queue-board', label: 'Queue', symbol: '◉' },
  { href: '/doctor-desk', label: 'Desk', symbol: '◍' },
  { href: '/receptionist', label: 'Receptionist', symbol: '▣' },
  { href: '/history', label: 'History', symbol: '▶' },
];

export function MediVERSENav({
  currentModule,
  leftSlot,
  rightSlot,
  hideDefaultSignOut = false,
}: {
  currentModule: string;
  leftSlot?: React.ReactNode;
  rightSlot?: React.ReactNode;
  hideDefaultSignOut?: boolean;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const [scrolled, setScrolled] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [staffRole, setStaffRole] = useState<StaffRole>(null);
  const isReceptionist = staffRole === 'RECEPTIONIST';
  const isDoctor = staffRole === 'DOCTOR';
  
  // Global contexts
  const { lang, setLang, t } = useLanguage();
  const { currency, setCurrency } = useCurrency();
  const { enabled: gestureEnabled, setEnabled: setGestureEnabled } = useGesture();

  const [theme, setTheme] = useState('DARK');
  const [aiMode, setAiMode] = useState<'local' | 'huggingface' | 'simple'>('local');
  const [listen247, setListen247] = useState<boolean>(false);
  const [hfToken, setHfToken] = useState('');
  const [hfReveal, setHfReveal] = useState(false);
  const [hfStatus, setHfStatus] = useState<'idle' | 'checking' | 'valid' | 'invalid' | 'empty'>('idle');
  const [hfUsername, setHfUsername] = useState<string>('');
  const verifyTimerRef = useRef<any>(null);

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

  const checkHfToken = (tokenToTest: string) => {
    const trimmed = (tokenToTest || '').trim();
    if (!trimmed) {
      setHfStatus('empty');
      setHfUsername('');
      return;
    }
    setHfStatus('checking');
    const apiUrl = getApiUrl();
    fetch(`${apiUrl}/settings/hf_token/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: trimmed })
    })
      .then(r => r.json())
      .then(d => {
        if (d.status === 'valid') {
          setHfStatus('valid');
          setHfUsername(d.username || '');
        } else if (d.status === 'invalid') {
          setHfStatus('invalid');
          setHfUsername('');
        } else {
          setHfStatus('invalid');
          setHfUsername('');
        }
      })
      .catch(() => {
        setHfStatus('invalid');
      });
  };

  // Load AI Mode & HF token and run initial verification
  useEffect(() => {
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
  }, []);

  // Only load / display HuggingFace token when authenticated as Receptionist
  useEffect(() => {
    if (!isReceptionist) {
      setHfToken('');
      setHfReveal(false);
      setHfStatus('idle');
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
          checkHfToken(d.token);
        } else {
          setHfStatus('empty');
        }
      })
      .catch(() => {
        setHfStatus('empty');
      });
  }, [isReceptionist]);

  // Load theme from localStorage
  useEffect(() => {
    const savedTheme = localStorage.getItem('MediVERSE_theme');
    if (savedTheme) {
      setTheme(savedTheme);
      document.body.classList.toggle('light-mode', savedTheme === 'LIGHT');
    }
  }, []);

  const handleThemeToggle = () => {
    const newTheme = theme === 'DARK' ? 'LIGHT' : 'DARK';
    setTheme(newTheme);
    localStorage.setItem('MediVERSE_theme', newTheme);
    document.body.classList.toggle('light-mode', newTheme === 'LIGHT');
  };

  const handleCurrencyChange = (newCurrency: string) => {
    setCurrency(newCurrency as Currency);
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
    setHfStatus('checking');

    // Debounce save & verify
    if (verifyTimerRef.current) clearTimeout(verifyTimerRef.current);
    verifyTimerRef.current = setTimeout(() => {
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

      checkHfToken(newToken);
    }, 400);
  };

  const isLight = theme === 'LIGHT';
  const overlayBg = isLight ? 'rgba(255,255,255,0.95)' : 'rgba(0,0,0,0.95)';
  const textColor = 'var(--text-primary)';
  const mutedColor = 'var(--text-secondary)';
  const borderColor = 'var(--border-color)';

  return (
    <>
      <nav className={`MediVERSE-nav ${scrolled ? 'scrolled' : ''}`} style={{ zIndex: 9999, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 14 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, flex: leftSlot ? '1 1 auto' : '0 0 auto', minWidth: 0 }}>
          <Link href="/" className="MediVERSE-logo" onClick={() => setMobileOpen(false)} style={{ flexShrink: 0 }}>MediVERSE</Link>
          {leftSlot && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, overflow: 'hidden' }}>
              {leftSlot}
            </div>
          )}
        </div>

        {/* Navbar-Centered Burger Menu Button */}
        <button 
          type="button"
          aria-label="Menu"
          onClick={() => { setMobileOpen(!mobileOpen); setSettingsOpen(false); }}
          style={{
            position: 'relative', zIndex: 10000, flexShrink: 0,
            background: 'rgba(255,45,85,0.9)', border: '1px solid rgba(255,255,255,0.2)', 
            color: '#fff', fontSize: 'clamp(20px, 2vw, 24px)', cursor: 'pointer',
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
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flex: '0 0 auto', minWidth: rightSlot ? 'auto' : 100, justifyContent: 'flex-end' }}>
          {rightSlot}
          {!hideDefaultSignOut && (isReceptionist || isDoctor) && (
            <button
              type="button"
              onClick={handleSignOutStaff}
              title={isDoctor ? 'Sign out Doctor Desk session' : 'Sign out Receptionist and restore normal user Voice AI chat'}
              style={{
                padding: '6px 13px',
                borderRadius: 999,
                border: '1px solid rgba(217, 22, 54, 0.7)',
                background: 'rgba(217, 22, 54, 0.16)',
                color: '#ff5c77',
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
                fontFamily: "'Bebas Neue'", fontSize: 24, letterSpacing: '.12em', color: '#D91636',
                marginBottom: 16, borderBottom: `1px solid ${borderColor}`, paddingBottom: 8, textTransform: 'uppercase'
              }}>
                {t('nav_title')}
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 12 }}>
                {NAV_ITEMS.map(item => {
                  const isItemActive = item.href === '/'
                    ? (currentModule === '' || currentModule === 'home')
                    : currentModule === item.href.slice(1);
                  const labelKeyMap: Record<string, string> = {
                    '/': 'nav_home',
                    '/kiosk': 'nav_kiosk',
                    '/kiosk/map': 'nav_map',
                    '/queue-board': 'nav_queue',
                    '/doctor-desk': 'nav_desk',
                    '/receptionist': 'nav_receptionist',
                    '/history': 'nav_history',
                  };
                  const labelText = t(labelKeyMap[item.href] || item.label);
                  return (
                    <Link 
                      key={item.href}
                      href={item.href} 
                      onClick={() => setMobileOpen(false)}
                      style={{ 
                        background: isItemActive ? 'rgba(217,22,54,0.18)' : 'rgba(255,255,255,0.03)',
                        border: `1px solid ${isItemActive ? '#D91636' : borderColor}`,
                        padding: '16px 12px', borderRadius: 12, textDecoration: 'none',
                        color: isItemActive ? '#D91636' : textColor,
                        fontFamily: "'Bebas Neue'", fontSize: 24, letterSpacing: '.08em',
                        display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8,
                        transition: 'all 0.2s', textAlign: 'center'
                      }}
                    >
                      <span>{item.symbol}</span>
                      <span>{labelText}</span>
                    </Link>
                  );
                })}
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
                    border: '1px solid #D91636',
                    background: 'rgba(217, 22, 54, 0.16)',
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
                fontFamily: "'Bebas Neue'", fontSize: 24, letterSpacing: '.12em', color: '#D91636',
                marginBottom: 20, borderBottom: `1px solid ${borderColor}`, paddingBottom: 8, textTransform: 'uppercase'
              }}>
                {t('settings_title')}
              </div>

              {/* Theme */}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
                <span style={{ fontFamily: "'Space Grotesk'", fontSize: 15, color: textColor }}>{t('theme_label')}</span>
                <button 
                  onClick={handleThemeToggle}
                  style={{ background: 'none', border: `1px solid ${borderColor}`, color: '#D91636', padding: '4px 12px', fontSize: 13, fontFamily: "'Space Grotesk'", borderRadius: 4, cursor: 'pointer', fontWeight: 600 }}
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
                  style={{ background: 'var(--bg-main)', border: `1px solid ${borderColor}`, color: '#D91636', padding: '4px 8px', fontSize: 13, fontFamily: "'Space Grotesk'", borderRadius: 4, cursor: 'pointer', outline: 'none' }}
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
                  style={{ background: 'var(--bg-main)', border: `1px solid ${borderColor}`, color: '#D91636', padding: '4px 8px', fontSize: 13, fontFamily: "'Space Grotesk'", borderRadius: 4, cursor: 'pointer', outline: 'none' }}
                >
                  <option value="INR">INR (&#8377; - Rupees)</option>
                  <option value="USD">USD ($)</option>
                  <option value="EUR">EUR (&euro;)</option>
                  <option value="GBP">GBP (&pound;)</option>
                  <option value="JPY">JPY (&yen;)</option>
                </select>
              </div>

              {/* AI Mode: Local / HuggingFace / Simple Mode + HF API Token */}
              <div style={{ marginTop: 16, paddingTop: 16, borderTop: `1px solid ${borderColor}` }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                  <span style={{ fontFamily: "'Space Grotesk'", fontSize: 14, color: textColor, fontWeight: 600 }}>AI Mode</span>
                  <span
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 5,
                      background:
                        aiMode === 'local'
                          ? 'rgba(0,230,118,0.12)'
                          : aiMode === 'simple'
                          ? 'rgba(255,193,7,0.14)'
                          : 'rgba(100,210,255,0.12)',
                      border: `1px solid ${
                        aiMode === 'local'
                          ? 'rgba(0,230,118,0.45)'
                          : aiMode === 'simple'
                          ? 'rgba(255,193,7,0.45)'
                          : 'rgba(100,210,255,0.45)'
                      }`,
                      color: aiMode === 'local' ? '#00e676' : aiMode === 'simple' ? '#ffc107' : '#64d2ff',
                      padding: '2px 8px',
                      borderRadius: 12,
                      fontSize: 10,
                      fontWeight: 700,
                      fontFamily: "'Space Grotesk'",
                      textTransform: 'uppercase',
                    }}
                  >
                    {aiMode === 'local' ? 'LOCAL ONNX' : aiMode === 'huggingface' ? 'HUGGINGFACE' : 'SIMPLE MODE'}
                  </span>
                </div>

                {/* 3-Mode Selector Pills: Local | HuggingFace | Simple Mode */}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 6, marginBottom: 12 }}>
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
                          padding: '7px 6px',
                          borderRadius: 8,
                          background: active ? 'rgba(217,22,54,0.2)' : 'rgba(255,255,255,0.04)',
                          border: `1px solid ${active ? '#D91636' : borderColor}`,
                          color: active ? '#ffffff' : mutedColor,
                          fontFamily: "'Space Grotesk'",
                          fontSize: 11,
                          fontWeight: 700,
                          cursor: 'pointer',
                          textAlign: 'center',
                          transition: 'all 0.15s ease',
                        }}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>

                {aiMode === 'local' && (
                  <div
                    style={{
                      padding: '8px 10px',
                      borderRadius: 8,
                      background: 'rgba(0,230,118,0.08)',
                      border: '1px solid rgba(0,230,118,0.28)',
                      fontFamily: "'Space Grotesk'",
                      fontSize: 11,
                      color: '#a7f3d0',
                      marginBottom: 10,
                    }}
                  >
                    Running local offline clinical + ONNX mode (no HF API token needed).
                  </div>
                )}

                {aiMode === 'simple' && (
                  <div
                    style={{
                      padding: '8px 10px',
                      borderRadius: 8,
                      background: 'rgba(255,193,7,0.1)',
                      border: '1px solid rgba(255,193,7,0.35)',
                      fontFamily: "'Space Grotesk'",
                      fontSize: 11,
                      color: '#ffd54f',
                      marginBottom: 10,
                    }}
                  >
                    Simple Mode active: runs fast scripted flow &amp; activates Qwen with anonymized hospital DB only when you click Ask to Qwen (local-first, HuggingFace fallback; never leaks personal data).
                  </div>
                )}

                {isReceptionist ? (
                  <>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                      <span style={{ fontFamily: "'Space Grotesk'", fontSize: 13, color: textColor, fontWeight: 600 }}>
                        HF API Token {aiMode !== 'huggingface' ? <span style={{ fontSize: 10, color: mutedColor }}>(optional)</span> : null}
                      </span>
                      
                      {/* Status Indicator Pill */}
                      {hfStatus === 'valid' && (
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, background: 'rgba(0,230,118,0.15)', border: '1px solid #00e676', color: '#00e676', padding: '2px 8px', borderRadius: 12, fontSize: 11, fontWeight: 700, fontFamily: "'Space Grotesk'" }}>
                          <span style={{ width: 6, height: 6, borderRadius: '50%', background: '#00e676', boxShadow: '0 0 6px #00e676' }} />
                          CONNECTED {hfUsername ? `(${hfUsername})` : ''}
                        </span>
                      )}
                      {hfStatus === 'checking' && (
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, background: 'rgba(255,193,7,0.15)', border: '1px solid #ffc107', color: '#ffc107', padding: '2px 8px', borderRadius: 12, fontSize: 11, fontWeight: 700, fontFamily: "'Space Grotesk'" }}>
                          <span style={{ width: 6, height: 6, borderRadius: '50%', background: '#ffc107' }} />
                          CHECKING...
                        </span>
                      )}
                      {hfStatus === 'invalid' && (
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, background: 'rgba(217,22,54,0.15)', border: '1px solid #D91636', color: '#ff4757', padding: '2px 8px', borderRadius: 12, fontSize: 11, fontWeight: 700, fontFamily: "'Space Grotesk'" }}>
                          <span style={{ width: 6, height: 6, borderRadius: '50%', background: '#D91636', boxShadow: '0 0 6px #D91636' }} />
                          INVALID / ERROR
                        </span>
                      )}
                      {hfStatus === 'empty' && (
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, background: 'rgba(255,255,255,0.06)', border: `1px solid ${borderColor}`, color: mutedColor, padding: '2px 8px', borderRadius: 12, fontSize: 11, fontWeight: 600, fontFamily: "'Space Grotesk'" }}>
                          NO TOKEN
                        </span>
                      )}
                    </div>

                    <div style={{ display: 'flex', gap: 6 }}>
                      <input 
                        type={hfReveal ? 'text' : 'password'}
                        value={hfToken}
                        onChange={(e) => handleHfTokenChange(e.target.value)}
                        placeholder="hf_..."
                        style={{ 
                          flex: 1,
                          minWidth: 0,
                          background: 'var(--bg-main)', 
                          border: `1px solid ${hfStatus === 'valid' ? 'rgba(0,230,118,0.6)' : hfStatus === 'invalid' ? 'rgba(217,22,54,0.6)' : borderColor}`, 
                          color: '#D91636', padding: '6px 10px', fontSize: 13, fontFamily: "'Space Grotesk'", borderRadius: 4, outline: 'none' 
                        }}
                      />
                      <button
                        type="button"
                        onClick={() => setHfReveal(r => !r)}
                        title={hfReveal ? 'Hide Token' : 'Show Token'}
                        style={{
                          background: 'rgba(255,255,255,0.06)',
                          border: `1px solid ${borderColor}`,
                          color: mutedColor,
                          borderRadius: 4,
                          padding: '0 8px',
                          fontSize: 11,
                          fontFamily: "'Space Grotesk'",
                          cursor: 'pointer'
                        }}
                      >
                        {hfReveal ? 'Hide' : 'Show'}
                      </button>
                      <button
                        type="button"
                        onClick={() => checkHfToken(hfToken)}
                        title="Test Token with Hugging Face API"
                        style={{
                          background: 'rgba(255,255,255,0.06)',
                          border: `1px solid ${borderColor}`,
                          color: textColor,
                          borderRadius: 4,
                          padding: '0 10px',
                          fontSize: 12,
                          fontFamily: "'Space Grotesk'",
                          cursor: 'pointer'
                        }}
                      >
                        Test
                      </button>
                    </div>
                  </>
                ) : (
                  <div style={{ fontFamily: "'Space Grotesk'", fontSize: 11, color: mutedColor }}>
                    API tokens are hidden — restricted to Receptionist desk only.
                  </div>
                )}
              </div>

              {/* Listen 24/7 (Always-On Wake Mic & Face Prompt Toggle) */}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 16, paddingTop: 16, borderTop: `1px solid ${borderColor}` }}>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 2, paddingRight: 10 }}>
                  <span style={{ fontFamily: "'Space Grotesk'", fontSize: 15, color: textColor }}>Listen 24/7</span>
                  <span style={{ fontFamily: "'Space Grotesk'", fontSize: 11, color: mutedColor }}>
                    {listen247
                      ? 'Always-on wake listening & camera auto-prompt enabled.'
                      : 'Manual mic only (disables background "yes yes yes" / "stop stop stop" wakeups).'}
                  </span>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={listen247}
                  onClick={handleListen247Toggle}
                  style={{
                    background: listen247 ? 'rgba(0,230,118,0.16)' : 'rgba(255,255,255,0.04)',
                    border: `1px solid ${listen247 ? '#00e676' : borderColor}`,
                    color: listen247 ? '#00e676' : mutedColor,
                    padding: '4px 12px',
                    fontSize: 13,
                    fontFamily: "'Space Grotesk'",
                    borderRadius: 4,
                    cursor: 'pointer',
                    fontWeight: 700,
                    minWidth: 56,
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
                    background: gestureEnabled ? 'rgba(217,22,54,0.15)' : 'none', 
                    border: `1px solid ${gestureEnabled ? '#D91636' : borderColor}`, 
                    color: gestureEnabled ? '#D91636' : mutedColor, 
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
                accentColor="#D91636"
              />
            </div>
          </div>
        </div>
      )}
    </>
  );
}
