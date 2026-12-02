'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { MediVERSENav } from '@/components/common/MediVERSENav';

export default function StatusPage() {
  const router = useRouter();
  const [inputVal, setInputVal] = useState('');
  const [result, setResult] = useState<any>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const handleLookup = async () => {
    if (!inputVal.trim()) return;

    // If it looks like a doctor ID, redirect to doctor login
    const upper = inputVal.trim().toUpperCase();
    if (upper.startsWith('DOC') || upper.startsWith('DR')) {
      router.push('/doctor-desk');
      return;
    }

    setLoading(true);
    setError('');
    setResult(null);

    try {
      const q = inputVal.trim();
      const res = await fetch(`/api/v1/queue/status/${encodeURIComponent(q)}`, {
        cache: 'no-store'
      });
      if (res.ok) {
        const data = await res.json();
        setResult(data);
        return;
      }

      // Secondary real lookup against receptionist tickets archive (ticket_id / token / patient name)
      const searchRes = await fetch(`/api/v1/receptionist/tickets/search?query=${encodeURIComponent(q)}`, {
        cache: 'no-store'
      });
      if (searchRes.ok) {
        const searchData = await searchRes.json();
        const tickets = Array.isArray(searchData) ? searchData : (searchData.tickets || []);
        if (tickets.length > 0) {
          const match = tickets[0];
          setResult({
            ...match,
            position: match.rss_rank && match.rss_rank > 0 ? match.rss_rank : 1,
            estimated_wait: match.estimated_call_time || 'Checked in',
          });
          return;
        }
      }

      // Check local browser ticket stored from recent self-service session if matching
      try {
        const saved = localStorage.getItem('current_ticket');
        if (saved) {
          const parsed = JSON.parse(saved);
          const upperQ = q.toUpperCase();
          if (
            (parsed.token_number && String(parsed.token_number).toUpperCase() === upperQ) ||
            (parsed.ticket_id && String(parsed.ticket_id).toUpperCase() === upperQ)
          ) {
            setResult({
              ...parsed,
              position: parsed.rss_rank || 1,
              estimated_wait: parsed.estimated_call_time || 'Saved locally',
            });
            return;
          }
        }
      } catch {}

      setError('Token or ticket not found in live queue.');
    } catch {
      setError('Unable to reach live queue server right now. Please try again or check with Reception.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <>
      <MediVERSENav currentModule="status" />

      <main style={{
        position: 'relative', zIndex: 10, height: '100vh',
        display: 'flex', flexDirection: 'column', justifyContent: 'center',
        alignItems: 'center', padding: '100px 24px 40px', textAlign: 'center'
      }}>
        <p style={{
          fontFamily: "'Space Grotesk', sans-serif", fontSize: 'clamp(13px, 1.3vw, 17px)',
          letterSpacing: '.3em', textTransform: 'uppercase',
          color: '#D91636', marginBottom: 16
        }}>&#9678; Status Check</p>

        <h1 style={{
          fontFamily: "'Bebas Neue', sans-serif",
          fontSize: 'clamp(36px, 6vw, 64px)',
          letterSpacing: '.06em', color: 'var(--text-primary)', marginBottom: 8
        }}>
          Track Your Queue
        </h1>

        <p style={{
          fontFamily: "'Space Grotesk', sans-serif", fontSize: 'clamp(15px, 1.6vw, 19px)',
          color: 'var(--text-secondary)', marginBottom: 36, maxWidth: 400
        }}>
          Enter your token number or reference ID. Enter a Doctor ID to access the clinical dashboard.
        </p>

        {/* Input */}
        <div style={{
          display: 'flex', gap: 8, width: '100%', maxWidth: 420, marginBottom: 24
        }}>
          <input
            type="text"
            value={inputVal}
            onChange={e => setInputVal(e.target.value)}
            onKeyDown={e => e.key === 'Enter' && handleLookup()}
            placeholder="GEN-101 or DOC_1"
            style={{
              flex: 1, padding: '14px 20px', background: 'var(--bg-card)',
              border: '1px solid var(--border-color)', color: 'var(--text-primary)',
              fontFamily: "'Space Grotesk', sans-serif", fontSize: 'clamp(16px, 1.7vw, 20px)',
              letterSpacing: '.05em', outline: 'none'
            }}
          />
          <button
            onClick={handleLookup}
            disabled={loading || !inputVal.trim()}
            style={{
              padding: '14px 28px', background: '#D91636', color: '#fff',
              border: 'none', fontFamily: "'Space Grotesk', sans-serif",
              fontSize: 'clamp(15px, 1.6vw, 19px)', fontWeight: 700, letterSpacing: '.1em',
              textTransform: 'uppercase', cursor: 'pointer',
              opacity: loading || !inputVal.trim() ? 0.5 : 1
            }}
          >
            {loading ? '...' : 'LOOK UP'}
          </button>
        </div>

        {/* Result Card */}
        {result && (
          <div style={{
            width: '100%', maxWidth: 420, background: 'var(--bg-card)',
            border: '1px solid var(--border-color)', padding: 28, textAlign: 'left'
          }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
              <span style={{
                fontFamily: "'Bebas Neue', sans-serif", fontSize: 28,
                letterSpacing: '.08em', color: 'var(--text-primary)'
              }}>{result.token_number}</span>
              <span style={{
                fontFamily: "'Space Grotesk', sans-serif", fontSize: 'clamp(13px, 1.3vw, 17px)',
                fontWeight: 700, letterSpacing: '.1em', textTransform: 'uppercase',
                padding: '4px 12px',
                background: result.status === 'WAITING' ? 'rgba(255,45,85,.15)' : 'var(--bg-hover)',
                color: result.status === 'WAITING' ? '#D91636' : 'var(--text-primary)',
                border: `1px solid ${result.status === 'WAITING' ? 'rgba(255,45,85,.3)' : 'var(--border-color)'}`
              }}>{result.status}</span>
            </div>
            <div style={{ display: 'grid', gap: 8 }}>
              {[
                ['Position in Queue', `#${result.position}`],
                ['Department', result.department_name],
                ['Doctor', result.doctor_name],
                ['Room', result.room_number],
                ['Estimated Wait', result.estimated_wait],
              ].map(([label, value]) => (
                <div key={label} style={{ display: 'flex', justifyContent: 'space-between', paddingBottom: 8, borderBottom: '1px solid var(--border-color)' }}>
                  <span style={{ fontFamily: "'Space Grotesk'", fontSize: 'clamp(14px, 1.4vw, 18px)', color: 'var(--text-secondary)' }}>{label}</span>
                  <span style={{ fontFamily: "'Space Grotesk'", fontSize: 'clamp(15px, 1.6vw, 19px)', fontWeight: 700, color: 'var(--text-primary)' }}>{value}</span>
                </div>
              ))}
            </div>
          </div>
        )}

        {error && (
          <p style={{ color: '#D91636', fontFamily: "'Space Grotesk'", fontSize: 'clamp(15px, 1.6vw, 19px)', marginTop: 16 }}>{error}</p>
        )}

        {/* Back link */}
        <a href="/" style={{
          marginTop: 32, fontFamily: "'Space Grotesk'", fontSize: 'clamp(14px, 1.4vw, 18px)',
          color: 'var(--text-secondary)', textDecoration: 'none', letterSpacing: '.1em'
        }}>&#8592; BACK TO HOME</a>
      </main>
    </>
  );
}
