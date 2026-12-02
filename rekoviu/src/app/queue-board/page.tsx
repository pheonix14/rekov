'use client';

import React, { useEffect, useState, useRef, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { motion, AnimatePresence } from 'framer-motion';
import { MediVERSENav } from '@/components/common/MediVERSENav';
import { StatusBadge } from '@/components/common/StatusBadge';
import {
  fetchQueueBoard,
  getQueueStreamUrl,
  markPatientArrived,
  recallPatientNow,
  seedDemoQueue1234,
  skipAndPromoteTicket,
  api,
} from '@/services/api';
import { QueueBoardResponse, QueueTicket } from '@/types';

function formatCountdown(secs: number | null | undefined): string {
  const s = Math.max(0, Math.floor(secs ?? 0));
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  return `${mins.toString().padStart(2, '0')}:${rem.toString().padStart(2, '0')}`;
}

export default function QueueBoardPage() {
  const router = useRouter();
  const [boardData, setBoardData] = useState<QueueBoardResponse | null>(null);
  const [connStatus, setConnStatus] = useState<'LIVE' | 'SYNCING' | 'RECONNECTING'>('SYNCING');
  const [countdown, setCountdown] = useState<number>(90);
  const [busyAction, setBusyAction] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [searchedTicket, setSearchedTicket] = useState<QueueTicket | null>(null);
  const [searchError, setSearchError] = useState('');
  const [searching, setSearching] = useState(false);
  const [carouselIndex, setCarouselIndex] = useState(0);

  const prevCallKey = useRef<string | null>(null);
  const simAbortRef = useRef<boolean>(false);

  useEffect(() => {
    return () => {
      simAbortRef.current = true;
    };
  }, []);

  const refreshBoard = useCallback(async () => {
    try {
      const data = await fetchQueueBoard();
      setBoardData(data);
      setConnStatus('LIVE');
      if (data.now_calling && typeof data.now_calling.next_call_in_seconds === 'number') {
        setCountdown(data.now_calling.next_call_in_seconds);
      }
    } catch {
      setConnStatus('RECONNECTING');
    }
  }, []);

  // Real-time SSE stream + fallback polling
  useEffect(() => {
    refreshBoard();

    let es: EventSource | null = null;
    if (typeof window !== 'undefined' && 'EventSource' in window) {
      try {
        es = new EventSource(getQueueStreamUrl());
        es.addEventListener('board_update', (ev: MessageEvent) => {
          try {
            const parsed: QueueBoardResponse = JSON.parse(ev.data);
            setBoardData(parsed);
            setConnStatus('LIVE');
            if (parsed.now_calling && typeof parsed.now_calling.next_call_in_seconds === 'number') {
              setCountdown(parsed.now_calling.next_call_in_seconds);
            }
          } catch {
            refreshBoard();
          }
        });
        es.onerror = () => {
          setConnStatus('RECONNECTING');
        };
      } catch {
        // Fallback to interval below
      }
    }

    const fallbackInterval = setInterval(refreshBoard, 5000);
    return () => {
      if (es) es.close();
      clearInterval(fallbackInterval);
    };
  }, [refreshBoard]);

  // Smooth 1-second local countdown tick synced to server next_call_in_seconds
  useEffect(() => {
    const tick = setInterval(() => {
      setCountdown((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(tick);
  }, []);

  // Voice Speech Announcement on EVERY call attempt (1/5, 2/5, 3/5, 4/5, 5/5)
  useEffect(() => {
    if (!boardData?.now_calling) {
      prevCallKey.current = null;
      return;
    }
    const now = boardData.now_calling;
    const attempts = now.call_attempts || 1;
    const callKey = `${now.ticket_id}:${attempts}`;
    if (prevCallKey.current !== callKey) {
      prevCallKey.current = callKey;
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        const maxCalls = now.max_calls || 5;
        const text = `Call ${attempts} of ${maxCalls}. Attention please. Patient ${now.patient_name}, token number ${now.token_number}, please proceed to ${now.room_number} for Doctor ${now.doctor_name}.`;
        const utterance = new SpeechSynthesisUtterance(text);
        utterance.lang = 'en-IN';
        utterance.rate = 0.92;
        window.speechSynthesis.cancel();
        window.speechSynthesis.speak(utterance);
      }
    }
  }, [boardData?.now_calling]);

  // Carousel auto-rotate for multi-page queues (every 6s)
  useEffect(() => {
    const timer = setInterval(() => {
      setCarouselIndex((i) => i + 1);
    }, 6000);
    return () => clearInterval(timer);
  }, []);

  const handleArrived = async (ticketId: string) => {
    setBusyAction('arrived');
    await markPatientArrived(ticketId);
    await refreshBoard();
    setBusyAction(null);
  };

  const handleRecall = async (ticketId: string) => {
    setBusyAction('recall');
    await recallPatientNow(ticketId);
    await refreshBoard();
    setBusyAction(null);
  };

  const handleSkipPromote = async (ticketId: string) => {
    setBusyAction('skip');
    await skipAndPromoteTicket(ticketId);
    await refreshBoard();
    setBusyAction(null);
  };

  const handleSeedDemo1234 = async () => {
    setBusyAction('demo');
    await seedDemoQueue1234(true);
    await refreshBoard();
    setBusyAction(null);
  };

  const handleSimulate5Calls = async () => {
    setBusyAction('simulate');
    simAbortRef.current = false;
    try {
      let currentNow = boardData?.now_calling;
      let waitingCount = boardData?.waiting_queue?.length || 0;
      if (!currentNow || waitingCount === 0) {
        const seeded = await seedDemoQueue1234(true);
        currentNow = seeded?.board?.now_calling;
        await refreshBoard();
      }
      if (!currentNow) return;

      const targetId = currentNow.ticket_id;
      const startAttempts = currentNow.call_attempts || 1;
      const totalCalls = currentNow.max_calls || 5;
      // Step calls up to 5/5, then one final recall triggers #1 <-> #2 swap (1 2 3 4 -> 2 1 3 4)
      const stepsRemaining = Math.max(1, totalCalls - startAttempts + 1);
      for (let i = 0; i < stepsRemaining; i++) {
        if (simAbortRef.current) break;
        await new Promise((r) => setTimeout(r, 950));
        if (simAbortRef.current) break;
        await recallPatientNow(targetId);
        await refreshBoard();
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    setSearchError('');
    setSearchedTicket(null);
    if (!searchQuery.trim()) return;

    const query = searchQuery.trim().toLowerCase();
    setSearching(true);

    if (boardData) {
      const pool: QueueTicket[] = [
        ...(boardData.now_calling ? [boardData.now_calling] : []),
        ...boardData.recently_called,
        ...boardData.waiting_queue,
        ...(boardData.skipped_no_shows || []),
      ];
      const match = pool.find(
        (t) =>
          t.ticket_id.toLowerCase() === query ||
          t.token_number.toLowerCase() === query ||
          (t.patient_phone && t.patient_phone.toLowerCase().includes(query)) ||
          t.patient_name.toLowerCase().includes(query)
      );
      if (match) {
        setSearchedTicket(match);
        setSearching(false);
        return;
      }
    }

    try {
      const res = await api.get(`/queue/ticket/${encodeURIComponent(searchQuery.trim())}`);
      if (res && res.ticket_id) {
        setSearchedTicket(res);
      } else {
        setSearchError('Ticket or Phone number not found in queue system.');
      }
    } catch {
      setSearchError('No matching ticket found for Phone Number, Ticket ID, or Token.');
    } finally {
      setSearching(false);
    }
  };

  if (!boardData) {
    return (
      <div style={{
        position: 'relative', zIndex: 10, height: '100vh', background: 'var(--bg-main)',
        display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 14,
      }}>
        <div style={{
          width: 48, height: 48, border: '3px solid rgba(255,255,255,.1)',
          borderTopColor: '#D91636', borderRadius: '50%',
          animation: 'spin 1s linear infinite',
        }} />
        <span style={{ fontFamily: "'Space Grotesk'", fontSize: 13, color: 'rgba(255,255,255,0.6)', letterSpacing: '.12em' }}>
          CONNECTING TO REAL-TIME RSS QUEUE...
        </span>
        <style>{`@keyframes spin { to { transform: rotate(360deg) } }`}</style>
      </div>
    );
  }

  const now = boardData.now_calling;
  const maxCalls = now?.max_calls || boardData.rss_meta?.max_calls || 5;
  const currentCallNum = now?.call_attempts || 1;
  const skippedNoShows = boardData.skipped_no_shows || [];

  // Paginate waiting queue into slides of 5 patients
  const chunkSize = 5;
  const queueChunks: QueueTicket[][] = [];
  for (let i = 0; i < boardData.waiting_queue.length; i += chunkSize) {
    queueChunks.push(boardData.waiting_queue.slice(i, i + chunkSize));
  }
  if (queueChunks.length === 0) {
    queueChunks.push([]);
  }
  const activeSlideIdx = carouselIndex % queueChunks.length;
  const currentChunk = queueChunks[activeSlideIdx];

  return (
    <>
      <MediVERSENav currentModule="queue-board" />
      <main style={{
        position: 'relative', zIndex: 10, height: '100vh', width: '100vw',
        display: 'flex', flexDirection: 'column', paddingTop: 56, overflow: 'hidden',
        background: 'var(--bg-main)',
      }}>

        {/* Top Control Bar */}
        <div style={{
          display: 'flex', justifyContent: 'space-between', alignItems: 'center',
          padding: '10px 28px', borderBottom: '1px solid var(--border-color)',
          background: 'var(--bg-card)', flexWrap: 'wrap', gap: 12,
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
            <button
              onClick={() => router.push('/')}
              style={{
                display: 'flex', alignItems: 'center', gap: 8,
                padding: '8px 20px', background: '#D91636', color: '#fff',
                border: 'none', borderRadius: 4, fontFamily: "'Bebas Neue'",
                fontSize: 20, letterSpacing: '.06em', cursor: 'pointer',
                boxShadow: '0 4px 16px rgba(217,22,54,0.4)',
              }}
            >
              [ GO HOME ]
            </button>
            <span style={{
              fontFamily: "'Space Grotesk'", fontSize: 13, color: 'var(--text-secondary)',
              letterSpacing: '.1em', textTransform: 'uppercase', fontWeight: 700,
            }}>
              LIVE RSS QUEUE BOARD &bull; REAL-TIME
            </span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <button
              type="button"
              onClick={handleSeedDemo1234}
              disabled={busyAction !== null}
              style={{
                padding: '6px 12px', borderRadius: 4,
                border: '1px solid rgba(56, 151, 255, 0.45)',
                background: 'rgba(56, 151, 255, 0.14)', color: '#3897ff',
                fontFamily: "'Space Grotesk'", fontSize: 11, fontWeight: 800,
                letterSpacing: '.06em', textTransform: 'uppercase', cursor: 'pointer',
              }}
            >
              {busyAction === 'demo' ? 'LOADING 1-2-3-4...' : 'LOAD 1-2-3-4 DEMO'}
            </button>
            <button
              type="button"
              onClick={handleSimulate5Calls}
              disabled={busyAction !== null}
              style={{
                padding: '6px 12px', borderRadius: 4,
                border: '1px solid rgba(255, 159, 10, 0.5)',
                background: 'rgba(255, 159, 10, 0.16)', color: '#ff9f0a',
                fontFamily: "'Space Grotesk'", fontSize: 11, fontWeight: 800,
                letterSpacing: '.06em', textTransform: 'uppercase', cursor: 'pointer',
              }}
            >
              {busyAction === 'simulate' ? 'RUNNING 5 CALLS...' : 'LIVE 5-CALL SWAP DEMO'}
            </button>
            <span style={{
              fontFamily: "'Space Grotesk'", fontSize: 11, fontWeight: 700,
              padding: '4px 10px', borderRadius: 4,
              background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(255,255,255,0.14)',
              color: 'rgba(255,255,255,0.75)', letterSpacing: '.08em',
            }}>
              RSS MODEL: {maxCalls} CALLS &times; 1.5 MIN GAP
            </span>
            <span style={{
              display: 'inline-flex', alignItems: 'center', gap: 6,
              fontFamily: "'Space Grotesk'", fontSize: 12, fontWeight: 700,
              letterSpacing: '.08em',
              color: connStatus === 'LIVE' ? '#34c759' : '#ff9f0a',
            }}>
              <span style={{
                width: 8, height: 8, borderRadius: '50%',
                background: connStatus === 'LIVE' ? '#34c759' : '#ff9f0a',
                boxShadow: connStatus === 'LIVE' ? '0 0 8px #34c759' : 'none',
              }} />
              {connStatus === 'LIVE' ? 'REAL-TIME STREAM LIVE' : connStatus}
            </span>
          </div>
        </div>

        {/* Real-Time Animated Queue Sequence Strip (e.g. 1 2 3 4 -> 2 1 3 4) */}
        {(now || boardData.waiting_queue.length > 0) && (
          <div style={{
            display: 'flex', alignItems: 'center', gap: 10, padding: '8px 28px',
            borderBottom: '1px solid rgba(255,255,255,0.08)',
            background: 'rgba(255,255,255,0.02)', overflowX: 'auto', flexShrink: 0,
          }}>
            <span style={{
              fontFamily: "'Space Grotesk'", fontSize: 11, fontWeight: 800,
              color: 'rgba(255,255,255,0.55)', letterSpacing: '.1em', textTransform: 'uppercase', whiteSpace: 'nowrap',
            }}>
              LIVE SEQUENCE:
            </span>
            {[...(now ? [now] : []), ...boardData.waiting_queue].slice(0, 8).map((item, idx) => {
              const isCalling = idx === 0 && Boolean(now);
              const steppedBack = !isCalling && Boolean(item.promotion_note?.startsWith('Missed') || (item.no_show_count && item.no_show_count > 0));
              const wasPromoted = isCalling && Boolean(item.promotion_note?.includes('Promoted'));
              return (
                <React.Fragment key={item.ticket_id}>
                  {idx > 0 && (
                    <span style={{ color: 'rgba(255,255,255,0.35)', fontWeight: 800, fontSize: 14 }}>&rarr;</span>
                  )}
                  <motion.div
                    layout
                    transition={{ type: 'spring', stiffness: 360, damping: 28 }}
                    style={{
                      display: 'inline-flex', alignItems: 'center', gap: 8,
                      padding: '4px 10px', borderRadius: 6, whiteSpace: 'nowrap',
                      background: isCalling
                        ? 'rgba(217, 22, 54, 0.22)'
                        : steppedBack
                        ? 'rgba(255, 159, 10, 0.16)'
                        : 'rgba(255, 255, 255, 0.05)',
                      border: `1px solid ${
                        isCalling ? '#D91636' : steppedBack ? '#ff9f0a' : 'rgba(255,255,255,0.12)'
                      }`,
                    }}
                  >
                    <span style={{
                      fontFamily: "'Space Grotesk'", fontSize: 11, fontWeight: 800,
                      color: isCalling ? '#ff4d6d' : steppedBack ? '#ff9f0a' : 'rgba(255,255,255,0.65)',
                    }}>
                      #{idx + 1}
                    </span>
                    <span style={{ fontFamily: "'Bebas Neue'", fontSize: 17, color: '#fff', letterSpacing: '.04em' }}>
                      {item.token_number}
                    </span>
                    <span style={{ fontFamily: "'Space Grotesk'", fontSize: 11, color: 'rgba(255,255,255,0.7)' }}>
                      {isCalling
                        ? `CALL ${item.call_attempts || 1}/${maxCalls}${wasPromoted ? ' · PROMOTED' : ''}`
                        : steppedBack
                        ? 'STEPPED BACK (5 CALLS)'
                        : idx === 1 && now
                        ? 'NEXT'
                        : 'WAIT'}
                    </span>
                  </motion.div>
                </React.Fragment>
              );
            })}
          </div>
        )}

        {/* Split TV Layout */}
        <div style={{ flex: 1, display: 'flex', overflow: 'hidden' }}>

          {/* LEFT: NOW CALLING BANNER (RANK #1) */}
          <div style={{
            flex: 1.05, display: 'flex', flexDirection: 'column',
            alignItems: 'center', justifyContent: 'center',
            borderRight: '1px solid rgba(255,255,255,.08)', padding: '24px 36px', textAlign: 'center',
            background: 'linear-gradient(180deg, rgba(217,22,54,0.08) 0%, rgba(0,0,0,0.45) 100%)',
            overflowY: 'auto',
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 14 }}>
              <span style={{
                fontFamily: "'Space Grotesk'", fontSize: 12, fontWeight: 800,
                padding: '4px 10px', borderRadius: 4,
                background: '#D91636', color: '#fff', letterSpacing: '.12em',
              }}>
                RANK #1
              </span>
              <p style={{
                fontFamily: "'Space Grotesk'", fontSize: 'clamp(14px, 1.4vw, 17px)', letterSpacing: '.26em',
                textTransform: 'uppercase', color: '#D91636', margin: 0, fontWeight: 700,
              }}>
                &#9673; NOW CALLING PATIENT
              </p>
            </div>

            {now ? (
              <motion.div
                key={`${now.ticket_id}-${currentCallNum}`}
                initial={{ scale: 0.96, opacity: 0.6 }}
                animate={{ scale: 1, opacity: 1 }}
                transition={{ duration: 0.35 }}
                style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', width: '100%', maxWidth: 460 }}
              >
                {/* Token Box */}
                <div style={{
                  padding: '8px 28px', background: 'rgba(217,22,54,0.16)',
                  border: '2px solid #D91636', borderRadius: 10, marginBottom: 12,
                }}>
                  <h2 style={{
                    fontFamily: "'Bebas Neue'", fontSize: 'clamp(46px, 5.5vw, 68px)',
                    letterSpacing: '.06em', color: '#fff', lineHeight: 1, margin: 0,
                  }}>
                    {now.token_number}
                  </h2>
                </div>

                {/* Patient Name */}
                <p style={{
                  fontFamily: "'Space Grotesk'", fontSize: 'clamp(22px, 2.3vw, 30px)', fontWeight: 700,
                  color: '#fff', marginBottom: 10,
                }}>
                  {now.patient_name}
                </p>

                {/* Priority + Department */}
                <div style={{ display: 'flex', gap: 10, marginBottom: 14, flexWrap: 'wrap', justifyContent: 'center' }}>
                  <StatusBadge type={now.priority_level} />
                  <span style={{
                    fontFamily: "'Space Grotesk'", fontSize: 14, fontWeight: 700,
                    padding: '4px 12px', background: 'var(--bg-card)',
                    border: '1px solid var(--border-color)', color: 'var(--text-primary)',
                  }}>
                    {now.department_name}
                  </span>
                </div>

                {/* 5-Call Attempt Progress + 1.5 Min Countdown */}
                <div style={{
                  width: '100%',
                  background: 'rgba(0,0,0,0.45)',
                  border: '1px solid rgba(255,255,255,0.12)',
                  borderRadius: 10,
                  padding: '12px 18px',
                  marginBottom: 14,
                }}>
                  <div style={{
                    display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8,
                  }}>
                    <span style={{
                      fontFamily: "'Space Grotesk'", fontSize: 12, fontWeight: 700,
                      color: currentCallNum >= maxCalls ? '#ff9f0a' : '#fff',
                      letterSpacing: '.1em', textTransform: 'uppercase',
                    }}>
                      CALL ATTEMPT {currentCallNum} OF {maxCalls}
                    </span>
                    <span style={{
                      fontFamily: "'Space Grotesk'", fontSize: 12, fontWeight: 700,
                      color: countdown <= 15 ? '#ff3b30' : '#34c759',
                      letterSpacing: '.06em',
                    }}>
                      {currentCallNum < maxCalls
                        ? `NEXT CALL IN ${formatCountdown(countdown)}`
                        : `AUTO-PROMOTE #2 \u2192 #1 IN ${formatCountdown(countdown)}`}
                    </span>
                  </div>

                  {/* 5 Call Dots */}
                  <div style={{ display: 'flex', gap: 8, justifyContent: 'center' }}>
                    {Array.from({ length: maxCalls }).map((_, i) => {
                      const callIdx = i + 1;
                      const done = callIdx < currentCallNum;
                      const active = callIdx === currentCallNum;
                      return (
                        <div key={callIdx} style={{
                          flex: 1,
                          height: 8,
                          borderRadius: 4,
                          background: active
                            ? '#D91636'
                            : done
                            ? '#34c759'
                            : 'rgba(255,255,255,0.12)',
                          boxShadow: active ? '0 0 10px rgba(217,22,54,0.75)' : 'none',
                          transition: 'all 0.25s',
                        }} />
                      );
                    })}
                  </div>
                </div>

                {/* Room & Doctor Card */}
                <div style={{
                  display: 'flex', flexDirection: 'column', alignItems: 'center',
                  background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.1)',
                  padding: '12px 32px', borderRadius: 10, width: '100%', marginBottom: 14,
                }}>
                  <span style={{
                    fontFamily: "'Space Grotesk'", fontSize: 12, color: 'var(--text-secondary)',
                    letterSpacing: '.15em', textTransform: 'uppercase',
                  }}>
                    PROCEED TO ROOM
                  </span>
                  <div style={{
                    fontFamily: "'Bebas Neue'", fontSize: 40, color: '#D91636',
                    letterSpacing: '.08em', lineHeight: 1.05, marginTop: 2,
                  }}>
                    {now.room_number}
                  </div>
                  <p style={{
                    fontFamily: "'Space Grotesk'", fontSize: 15, color: 'rgba(255,255,255,0.75)', margin: 0,
                  }}>
                    {now.doctor_name}
                  </p>
                </div>

                {/* Staff / Kiosk Live Controls */}
                <div style={{ display: 'flex', gap: 8, width: '100%', flexWrap: 'wrap' }}>
                  <button
                    onClick={() => handleArrived(now.ticket_id)}
                    disabled={busyAction !== null}
                    style={{
                      flex: 1, padding: '9px 10px', borderRadius: 6, border: 'none',
                      background: '#34c759', color: '#05200e',
                      fontFamily: "'Space Grotesk'", fontSize: 11, fontWeight: 800,
                      letterSpacing: '.06em', textTransform: 'uppercase', cursor: 'pointer',
                    }}
                  >
                    PATIENT ARRIVED
                  </button>
                  <button
                    onClick={() => handleRecall(now.ticket_id)}
                    disabled={busyAction !== null}
                    style={{
                      flex: 1, padding: '9px 10px', borderRadius: 6,
                      border: '1px solid rgba(255,255,255,0.22)',
                      background: 'rgba(255,255,255,0.06)', color: '#fff',
                      fontFamily: "'Space Grotesk'", fontSize: 11, fontWeight: 700,
                      letterSpacing: '.06em', textTransform: 'uppercase', cursor: 'pointer',
                    }}
                  >
                    CALL AGAIN ({Math.min(currentCallNum + 1, maxCalls)}/{maxCalls})
                  </button>
                  <button
                    onClick={() => handleSkipPromote(now.ticket_id)}
                    disabled={busyAction !== null}
                    style={{
                      flex: 1, padding: '9px 10px', borderRadius: 6,
                      border: '1px solid rgba(255, 159, 10, 0.45)',
                      background: 'rgba(255, 159, 10, 0.14)', color: '#ff9f0a',
                      fontFamily: "'Space Grotesk'", fontSize: 11, fontWeight: 800,
                      letterSpacing: '.06em', textTransform: 'uppercase', cursor: 'pointer',
                    }}
                  >
                    NO-SHOW &rarr; PROMOTE #2
                  </button>
                </div>
              </motion.div>
            ) : (
              <div style={{ padding: 24 }}>
                <p style={{
                  fontFamily: "'Space Grotesk'", fontSize: 'clamp(18px, 2vw, 22px)',
                  color: 'rgba(255,255,255,.35)', marginBottom: 8,
                }}>
                  No active call right now
                </p>
                <p style={{ fontFamily: "'Space Grotesk'", fontSize: 13, color: 'rgba(255,255,255,0.45)' }}>
                  RSS Ranking Model automatically calls Rank #1 as soon as a patient checks in or doctor completes.
                </p>
              </div>
            )}
          </div>

          {/* RIGHT: REAL-TIME RSS RANKED QUEUE + SEARCH */}
          <div style={{ flex: 1.25, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>

            {/* Search Bar */}
            <form onSubmit={handleSearch} style={{
              display: 'flex', borderBottom: '1px solid var(--border-color)',
              padding: '14px 24px', gap: 10, background: 'var(--bg-card)',
            }}>
              <input
                type="text"
                placeholder="SEARCH WITH PHONE NUMBER / TICKET ID / TOKEN"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                style={{
                  flex: 1, background: 'var(--bg-main)', border: '1px solid var(--border-color)',
                  color: 'var(--text-primary)', fontSize: 14, padding: '10px 14px', borderRadius: 4,
                  outline: 'none', fontFamily: "'Space Grotesk'",
                }}
              />
              <button
                type="submit"
                disabled={searching}
                style={{
                  background: '#D91636', color: '#fff', border: 'none', padding: '10px 22px',
                  fontFamily: "'Space Grotesk'", fontSize: 13, fontWeight: 700, cursor: 'pointer', borderRadius: 4,
                }}
              >
                {searching ? 'SEARCHING...' : 'SEARCH YOURS'}
              </button>
            </form>

            {/* Promotion Banner */}
            {boardData.rss_meta?.last_promotion_event && (
              <div style={{
                padding: '8px 24px',
                background: 'rgba(52, 199, 89, 0.12)',
                borderBottom: '1px solid rgba(52, 199, 89, 0.35)',
                color: '#34c759',
                fontFamily: "'Space Grotesk'",
                fontSize: 12,
                fontWeight: 700,
                letterSpacing: '.04em',
              }}>
                RSS UPDATE: {boardData.rss_meta.last_promotion_event}
              </div>
            )}

            {/* Header for RSS Ranked Queue */}
            <div style={{
              display: 'flex', justifyContent: 'space-between', alignItems: 'center',
              padding: '12px 24px 8px', borderBottom: '1px solid rgba(255,255,255,0.06)',
            }}>
              <span style={{
                fontFamily: "'Space Grotesk'", fontSize: 14, fontWeight: 700,
                color: 'var(--text-primary)', letterSpacing: '.06em',
              }}>
                UPCOMING QUEUE &bull; RSS RANKING ({boardData.waiting_queue.length} WAITING)
              </span>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                {queueChunks.length > 1 && (
                  <div style={{ display: 'flex', gap: 6 }}>
                    {queueChunks.map((_, idx) => (
                      <button
                        key={idx}
                        onClick={() => setCarouselIndex(idx)}
                        style={{
                          width: 24, height: 22, borderRadius: 4, border: 'none', cursor: 'pointer',
                          fontFamily: "'Space Grotesk'", fontSize: 11, fontWeight: 700,
                          background: idx === activeSlideIdx ? '#D91636' : 'rgba(255,255,255,0.08)',
                          color: '#fff',
                        }}
                      >
                        {idx + 1}
                      </button>
                    ))}
                  </div>
                )}
                <span style={{ fontFamily: "'Space Grotesk'", fontSize: 12, color: 'var(--text-secondary)' }}>
                  SLIDE {activeSlideIdx + 1} OF {queueChunks.length}
                </span>
              </div>
            </div>

            {/* Waiting Patients List */}
            <div style={{
              flex: 1, padding: '16px 24px', display: 'flex',
              flexDirection: 'column', justifyContent: 'flex-start', overflowY: 'auto',
            }}>
              <AnimatePresence mode="wait">
                <motion.div
                  key={activeSlideIdx}
                  initial={{ opacity: 0, x: 24 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: -24 }}
                  transition={{ duration: 0.3 }}
                  style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
                >
                  {currentChunk.length === 0 ? (
                    <div style={{ padding: 48, textAlign: 'center' }}>
                      <p style={{ fontFamily: "'Space Grotesk'", fontSize: 17, color: 'rgba(255,255,255,.35)' }}>
                        No additional patients waiting in queue right now.
                      </p>
                    </div>
                  ) : (
                    currentChunk.map((ticket, idx) => {
                      const computedRank =
                        ticket.rss_rank && ticket.rss_rank > 0
                          ? ticket.rss_rank
                          : activeSlideIdx * chunkSize + idx + (now ? 2 : 1);
                      const isNextUp = idx === 0 && activeSlideIdx === 0;
                      const isSteppedBack = Boolean(
                        ticket.promotion_note?.startsWith('Missed') ||
                        (ticket.no_show_count && ticket.no_show_count > 0)
                      );

                      return (
                        <motion.div
                          layout
                          key={ticket.ticket_id}
                          style={{
                            display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                            padding: '13px 18px',
                            background: isSteppedBack
                              ? 'rgba(255, 159, 10, 0.10)'
                              : isNextUp
                              ? 'rgba(217, 22, 54, 0.08)'
                              : 'rgba(255,255,255,.03)',
                            border: `1px solid ${
                              isSteppedBack
                                ? 'rgba(255, 159, 10, 0.45)'
                                : isNextUp
                                ? 'rgba(217, 22, 54, 0.35)'
                                : 'rgba(255,255,255,.08)'
                            }`,
                            borderRadius: 8,
                          }}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
                            <div style={{
                              width: 42, height: 42, display: 'flex', flexDirection: 'column',
                              alignItems: 'center', justifyContent: 'center',
                              fontFamily: "'Space Grotesk'", fontSize: 17, fontWeight: 800,
                              background: isNextUp ? 'rgba(217,22,54,.24)' : 'rgba(255,255,255,.06)',
                              color: isNextUp ? '#ff4d6d' : 'rgba(255,255,255,.75)',
                              border: `1px solid ${isNextUp ? 'rgba(217,22,54,.5)' : 'rgba(255,255,255,.12)'}`,
                              borderRadius: 6,
                            }}>
                              #{computedRank}
                            </div>
                            <div>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                                <p style={{
                                  fontFamily: "'Bebas Neue'", fontSize: 25, color: '#fff',
                                  letterSpacing: '.04em', lineHeight: 1.05, margin: 0,
                                }}>
                                  {ticket.token_number}
                                </p>
                                <StatusBadge type={ticket.priority_level} />
                                {isSteppedBack && (
                                  <span style={{
                                    fontFamily: "'Space Grotesk'", fontSize: 10, fontWeight: 800,
                                    padding: '2px 7px', borderRadius: 4,
                                    background: 'rgba(255, 159, 10, 0.2)',
                                    border: '1px solid rgba(255, 159, 10, 0.45)',
                                    color: '#ff9f0a', letterSpacing: '.04em',
                                  }}>
                                    MISSED 5 CALLS &bull; STEPPED TO #2
                                  </span>
                                )}
                                {typeof ticket.rss_score === 'number' && (
                                  <span style={{
                                    fontFamily: "'Space Grotesk'", fontSize: 10, fontWeight: 700,
                                    padding: '2px 7px', borderRadius: 4,
                                    background: 'rgba(255,255,255,0.06)',
                                    color: 'rgba(255,255,255,0.65)',
                                  }}>
                                    RSS {ticket.rss_score.toFixed(1)}
                                  </span>
                                )}
                              </div>
                              <p style={{
                                fontFamily: "'Space Grotesk'", fontSize: 13,
                                color: 'var(--text-secondary)', margin: '2px 0 0',
                              }}>
                                {ticket.patient_name} &bull; {ticket.department_name}
                              </p>
                            </div>
                          </div>

                          <div style={{ textAlign: 'right' }}>
                            <p style={{
                              fontFamily: "'Bebas Neue'", fontSize: 21, color: '#D91636',
                              margin: 0, lineHeight: 1.1,
                            }}>
                              {ticket.room_number || 'PENDING'}
                            </p>
                            <p style={{
                              fontFamily: "'Space Grotesk'", fontSize: 12,
                              color: 'rgba(255,255,255,0.48)', margin: 0,
                            }}>
                              {ticket.doctor_name}
                            </p>
                          </div>
                        </motion.div>
                      );
                    })
                  )}
                </motion.div>
              </AnimatePresence>
            </div>

            {/* Bottom Strips: Recently Arrived + Skipped No-Shows */}
            {(boardData.recently_called.length > 0 || skippedNoShows.length > 0) && (
              <div style={{
                borderTop: '1px solid rgba(255,255,255,.08)', padding: '10px 24px',
                background: 'rgba(0,0,0,0.35)', display: 'flex', flexWrap: 'wrap', gap: 18,
              }}>
                {boardData.recently_called.length > 0 && (
                  <div>
                    <p style={{
                      fontFamily: "'Space Grotesk'", fontSize: 10, color: '#34c759',
                      letterSpacing: '.14em', textTransform: 'uppercase', marginBottom: 4, fontWeight: 700,
                    }}>
                      IN CONSULTATION / ARRIVED
                    </p>
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                      {boardData.recently_called.slice(0, 3).map((t) => (
                        <div key={t.ticket_id} style={{
                          padding: '4px 12px', background: 'rgba(52, 199, 89, 0.1)',
                          border: '1px solid rgba(52, 199, 89, 0.3)', borderRadius: 4,
                        }}>
                          <span style={{ fontFamily: "'Space Grotesk'", fontSize: 12, fontWeight: 700, color: '#fff' }}>
                            {t.token_number}
                          </span>
                          <span style={{ fontFamily: "'Space Grotesk'", fontSize: 11, color: '#34c759', marginLeft: 6 }}>
                            {t.patient_name}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {skippedNoShows.length > 0 && (
                  <div>
                    <p style={{
                      fontFamily: "'Space Grotesk'", fontSize: 10, color: '#ff9f0a',
                      letterSpacing: '.14em', textTransform: 'uppercase', marginBottom: 4, fontWeight: 700,
                    }}>
                      NO-SHOW / SKIPPED (MISSED 5 CALLS)
                    </p>
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                      {skippedNoShows.slice(0, 4).map((t) => (
                        <div key={t.ticket_id} style={{
                          padding: '4px 12px', background: 'rgba(255, 159, 10, 0.1)',
                          border: '1px solid rgba(255, 159, 10, 0.3)', borderRadius: 4,
                        }}>
                          <span style={{ fontFamily: "'Space Grotesk'", fontSize: 12, fontWeight: 700, color: '#ff9f0a' }}>
                            {t.token_number}
                          </span>
                          <span style={{ fontFamily: "'Space Grotesk'", fontSize: 11, color: 'rgba(255,255,255,0.6)', marginLeft: 6 }}>
                            {t.patient_name}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

          </div>
        </div>

        {/* Ticket Search Result Modal */}
        {(searchedTicket || searchError) && (
          <div style={{
            position: 'fixed', inset: 0, zIndex: 200, display: 'flex', alignItems: 'center', justifyContent: 'center',
            background: 'rgba(0,0,0,0.85)', backdropFilter: 'blur(10px)',
          }} onClick={() => { setSearchedTicket(null); setSearchError(''); }}>
            <div style={{
              background: 'var(--bg-main)', border: '1px solid var(--border-color)', padding: 36, maxWidth: 440, width: '90%',
              textAlign: 'center', borderRadius: 8,
            }} onClick={(e) => e.stopPropagation()}>
              {searchError ? (
                <>
                  <div style={{ fontSize: 40, color: '#ff3b30', marginBottom: 12, fontWeight: 700 }}>[ NOT FOUND ]</div>
                  <h3 style={{ fontFamily: "'Bebas Neue'", fontSize: 32, color: '#D91636', marginBottom: 8 }}>SEARCH RESULT</h3>
                  <p style={{ fontFamily: "'Space Grotesk'", fontSize: 16, color: 'rgba(255,255,255,.7)', marginBottom: 24 }}>{searchError}</p>
                </>
              ) : searchedTicket && (
                <>
                  <span style={{ fontFamily: "'Space Grotesk'", fontSize: 13, color: 'var(--text-secondary)', letterSpacing: '.15em' }}>
                    TICKET SEARCH MATCH
                  </span>
                  <h3 style={{ fontFamily: "'Bebas Neue'", fontSize: 44, color: '#fff', marginBottom: 4 }}>{searchedTicket.token_number}</h3>
                  <p style={{ fontFamily: "'Space Grotesk'", fontSize: 18, fontWeight: 700, color: '#D91636', marginBottom: 8 }}>
                    STATUS: {searchedTicket.status.replace('_', ' ')}
                    {searchedTicket.rss_rank && searchedTicket.rss_rank > 0 ? ` (RANK #${searchedTicket.rss_rank})` : ''}
                  </p>
                  <p style={{ fontFamily: "'Space Grotesk'", fontSize: 16, color: 'rgba(255,255,255,.8)', marginBottom: 4 }}>
                    PATIENT: {searchedTicket.patient_name}
                  </p>
                  {searchedTicket.patient_phone && (
                    <p style={{ fontFamily: "'Space Grotesk'", fontSize: 14, color: 'var(--text-secondary)', marginBottom: 16 }}>
                      PHONE: {searchedTicket.patient_phone}
                    </p>
                  )}
                  <div style={{
                    display: 'flex', flexDirection: 'column', alignItems: 'center',
                    background: 'var(--bg-card)', padding: '16px 24px', border: '1px solid var(--border-color)',
                    borderRadius: 6, marginBottom: 24,
                  }}>
                    <span style={{ fontFamily: "'Space Grotesk'", fontSize: 12, color: 'var(--text-secondary)', letterSpacing: '.1em' }}>
                      ASSIGNED ROOM &amp; DOCTOR
                    </span>
                    <span style={{ fontFamily: "'Bebas Neue'", fontSize: 32, color: '#fff', marginTop: 2 }}>
                      {searchedTicket.room_number || 'WAITING ASSIGNMENT'}
                    </span>
                    <span style={{ fontFamily: "'Space Grotesk'", fontSize: 14, color: 'rgba(255,255,255,0.6)' }}>
                      {searchedTicket.doctor_name}
                    </span>
                  </div>
                </>
              )}
              <button
                onClick={() => { setSearchedTicket(null); setSearchError(''); }}
                style={{
                  width: '100%', padding: '14px', background: '#D91636', color: '#fff', border: 'none',
                  fontFamily: "'Space Grotesk'", fontSize: 16, fontWeight: 700, cursor: 'pointer', borderRadius: 4,
                }}
              >
                CLOSE SEARCH
              </button>
            </div>
          </div>
        )}
      </main>
    </>
  );
}
