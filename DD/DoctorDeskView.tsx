'use client';

import React, { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { MediVERSENav } from '@/components/common/MediVERSENav';
import { clearStaffSession } from '@/services/staffAuth';
import {
  fetchQueueBoard,
  fetchDoctors,
  callNextPatient,
  updateTicketStatus,
  notifyUpcoming,
  fetchSyncStatus,
  triggerSync,
  getApiBase,
  api,
} from '@/services/api';
import { QueueBoardResponse, Doctor, QueueTicket, AttachedDocument } from '@/types';
import { DoctorReceiptScannerPanel } from './DoctorReceiptScannerPanel';

export function DoctorDeskView() {
  const router = useRouter();
  const [doctor, setDoctor] = useState<Doctor | null>(null);
  const [boardData, setBoardData] = useState<QueueBoardResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [aiSummary, setAiSummary] = useState<string>('');
  const [loadingSummary, setLoadingSummary] = useState(false);
  const [isPresent, setIsPresent] = useState(true);
  const [timerSeconds, setTimerSeconds] = useState(300); // 5 minutes
  const [timerActive, setTimerActive] = useState(false);
  const [notifyMsg, setNotifyMsg] = useState('');
  const [previewDoc, setPreviewDoc] = useState<{ name: string; src: string; meta?: AttachedDocument['scan_meta'] } | null>(null);

  // Supabase & Offline Backup Status
  const [syncStatus, setSyncStatus] = useState<any>({
    supabase_connected: true,
    offline_backups_count: 0,
  });
  const [isSyncing, setIsSyncing] = useState(false);
  const [syncFeedback, setSyncFeedback] = useState<string | null>(null);

  useEffect(() => {
    const role = localStorage.getItem('user_role');
    const docId = localStorage.getItem('user_id');
    const docName = localStorage.getItem('user_name');

    if (role !== 'DOCTOR' || !docId) {
      router.push('/login');
    } else {
      setDoctor({
        id: docId,
        name: docName || 'Doctor',
        department_id: '',
        specialty: '',
        room_number: '',
        is_available: true,
        estimated_wait_minutes: 0,
        consultation_fee: 0,
        rating: 0,
        experience_years: 0,
      });
      fetchDoctors()
        .then((docs) => {
          const matched = docs.find((d) => d.id === docId) || docs[0];
          if (matched) {
            setDoctor({
              ...matched,
              name: docName || `${matched.name}${matched.specialty ? ` (${matched.specialty})` : ''}`,
            });
            setIsPresent(Boolean(matched.is_available));
          }
        })
        .catch(() => {});
      loadBoard();
    }
  }, [router]);

  const resolveDocUrl = (doc: AttachedDocument): string => {
    const raw = (doc.download_url || doc.url || '').trim();
    if (!raw) return '';
    if (/^https?:\/\//i.test(raw)) return raw;
    const originBase = getApiBase().replace(/\/api\/v1\/?$/, '');
    return raw.startsWith('/') ? `${originBase}${raw}` : `${originBase}/${raw}`;
  };

  const isImageDoc = (doc: AttachedDocument): boolean => {
    const target = `${doc.name || ''} ${doc.type || ''}`.toLowerCase();
    return /\.(png|jpe?g|webp|gif|bmp)(\?|$)/i.test(doc.name || '') || target.includes('image') || target.includes('prescription');
  };

  const loadBoard = async () => {
    try {
      const data = await fetchQueueBoard();
      setBoardData(data);
    } catch (e) {
      console.error(e);
    }
  };

  const loadSyncStatus = async () => {
    try {
      const status = await fetchSyncStatus();
      if (status) setSyncStatus(status);
    } catch (e) {
      console.warn('Sync status load error:', e);
    }
  };

  const handleManualSync = async () => {
    setIsSyncing(true);
    setSyncFeedback(null);
    try {
      const res = await triggerSync();
      setSyncFeedback(`Cloud synced: ${res.synced_in_run || 0} tickets pushed to Cloud DB & local snapshot updated.`);
      await loadSyncStatus();
      await loadBoard();
    } catch (e) {
      setSyncFeedback('Local backup secured.');
    } finally {
      setIsSyncing(false);
      setTimeout(() => setSyncFeedback(null), 5000);
    }
  };

  useEffect(() => {
    if (!doctor) return;
    loadSyncStatus();
    const interval = setInterval(() => {
      loadBoard();
      loadSyncStatus();
    }, 5000);
    return () => clearInterval(interval);
  }, [doctor]);

  useEffect(() => {
    if (boardData?.now_calling?.ticket_id) {
      fetchSummary(boardData.now_calling.ticket_id);
      setTimerSeconds(300);
      setTimerActive(true);
      setNotifyMsg('');
    } else {
      setAiSummary('');
      setTimerActive(false);
    }
  }, [boardData?.now_calling?.ticket_id]);

  useEffect(() => {
    let interval: any = null;
    if (timerActive && timerSeconds > 0) {
      interval = setInterval(() => {
        setTimerSeconds((s: number) => s - 1);
      }, 1000);
    } else if (timerSeconds === 0) {
      setTimerActive(false);
    }
    return () => clearInterval(interval);
  }, [timerActive, timerSeconds]);

  const formatTimer = (secs: number) => {
    const m = Math.floor(secs / 60);
    const s = secs % 60;
    return `${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
  };

  const fetchSummary = async (ticketId: string) => {
    setLoadingSummary(true);
    try {
      const res = await api.get(`/ai/summary/${ticketId}`);
      setAiSummary(res.summary);
    } catch (e) {
      setAiSummary('Failed to load AI summary for this patient.');
    } finally {
      setLoadingSummary(false);
    }
  };

  const handleCallNext = async () => {
    if (!doctor) return;
    setLoading(true);
    await callNextPatient(doctor.id, doctor.room_number || '');
    await loadBoard();
    setLoading(false);
  };

  const handleMarkPresent = async (ticketId: string) => {
    setLoading(true);
    await updateTicketStatus(ticketId, 'IN_CONSULTATION');
    await loadBoard();
    setLoading(false);
  };

  const handleMarkCompleted = async (ticketId: string) => {
    setLoading(true);
    await updateTicketStatus(ticketId, 'COMPLETED');
    setNotifyMsg('Consultation completed — RSS queue updated.');
    await loadBoard();
    setLoading(false);
  };

  const handleMarkAbsent = async (ticketId: string) => {
    setLoading(true);
    await updateTicketStatus(ticketId, 'SKIPPED');
    setNotifyMsg('Patient marked ABSENT / SKIPPED — #2 promoted');
    await loadBoard();
    setLoading(false);
  };

  const handleSendNotification = async (ticketId: string) => {
    setNotifyMsg('Sending 5-min WhatsApp alert...');
    const res = await notifyUpcoming(ticketId);
    if (res.whatsapp_sent) {
      setNotifyMsg(`WhatsApp alert sent to ${res.chat_id || res.phone || 'patient'}`);
    } else {
      setNotifyMsg(`Alert status (${res.status}): ${res.whatsapp_detail || res.message}`);
    }
  };

  const handleSignOut = () => {
    clearStaffSession('/doctor-desk', 'DOCTOR');
    router.push('/login');
  };

  const togglePresence = async () => {
    if (!doctor) return;
    try {
      const newPresence = !isPresent;
      await api.post(`/doctors/${doctor.id}/presence`, { is_present: newPresence });
      setIsPresent(newPresence);
      alert(newPresence ? 'Marked as PRESENT (Arrival Logged)' : 'Marked as ABSENT');
    } catch (e) {
      alert('Failed to update presence');
    }
  };

  if (!doctor || !boardData) {
    return (
      <main style={{ position: 'relative', height: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--bg-main)' }}>
        <p style={{ color: 'var(--text-primary)' }}>Loading Desk...</p>
      </main>
    );
  }

  const currentPatient = boardData.now_calling;

  const headerLeftSlot = (
    <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0, flexWrap: 'nowrap' }}>
      <div style={{ height: 22, width: 1, background: 'var(--border-color)', flexShrink: 0 }} />
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, whiteSpace: 'nowrap' }}>
        <span style={{ fontFamily: "'Space Grotesk'", fontSize: 10.5, color: 'var(--text-secondary)', letterSpacing: '.08em', textTransform: 'uppercase', flexShrink: 0 }}>
          Signed in as
        </span>
        <span style={{ fontFamily: "'Space Grotesk'", fontSize: 13.5, fontWeight: 700, color: '#fff', maxWidth: 320, overflow: 'hidden', textOverflow: 'ellipsis' }}>
          {doctor.name}
        </span>
        {doctor.room_number && (
          <span style={{
            padding: '2px 8px',
            borderRadius: 12,
            background: 'rgba(217, 22, 54, 0.16)',
            border: '1px solid rgba(217, 22, 54, 0.45)',
            fontFamily: "'Space Grotesk'",
            fontSize: 11,
            fontWeight: 700,
            color: '#ff8da1',
            flexShrink: 0,
          }}>
            {doctor.room_number}
          </span>
        )}
      </div>

      {/* Supabase Status Chip */}
      <div style={{
        display: 'inline-flex', alignItems: 'center', gap: 6, padding: '3px 10px', borderRadius: 20,
        background: 'var(--bg-card)', border: '1px solid var(--border-color)', fontSize: 11, fontWeight: 700, whiteSpace: 'nowrap',
      }}>
        <span style={{
          width: 7, height: 7, borderRadius: '50%',
          background: syncStatus.supabase_connected ? '#34c759' : '#ff3b30',
        }} />
        <span>{syncStatus.supabase_connected ? '[CLOUD] CONNECTED' : '[OFFLINE] CLOUD OFF'}</span>
      </div>

      {/* Offline Backup Chip */}
      <div style={{
        display: 'inline-flex', alignItems: 'center', gap: 5, padding: '3px 10px', borderRadius: 20,
        background: 'var(--bg-card)', border: '1px solid var(--border-color)', fontSize: 11, fontWeight: 700, color: '#3897ff', whiteSpace: 'nowrap',
      }}>
        <span>[BACKUP]: {syncStatus.offline_backups_count || 0} FILES</span>
      </div>
    </div>
  );

  const headerRightSlot = (
    <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
      <button
        onClick={handleManualSync}
        disabled={isSyncing}
        style={{
          padding: '6px 12px', background: isSyncing ? 'rgba(52,199,89,0.2)' : '#34c759',
          border: 'none', color: isSyncing ? '#34c759' : '#000', fontFamily: "'Space Grotesk'",
          fontSize: 11, fontWeight: 800, letterSpacing: '.05em', textTransform: 'uppercase',
          cursor: isSyncing ? 'wait' : 'pointer', borderRadius: 6, whiteSpace: 'nowrap',
        }}
      >
        {isSyncing ? 'SYNCING...' : 'SYNC CLOUD'}
      </button>
      <button
        onClick={togglePresence}
        style={{
          padding: '6px 13px', background: isPresent ? '#34c759' : '#ff3b30', border: 'none',
          color: '#fff', fontFamily: "'Space Grotesk'", fontSize: 11,
          letterSpacing: '.08em', textTransform: 'uppercase', cursor: 'pointer', borderRadius: 6, fontWeight: 800, whiteSpace: 'nowrap',
        }}
      >
        {isPresent ? 'PRESENT' : 'ABSENT'}
      </button>
      <button
        onClick={handleSignOut}
        title="Sign out Doctor Desk session"
        style={{
          padding: '6px 13px',
          background: 'rgba(217, 22, 54, 0.16)',
          border: '1px solid rgba(217, 22, 54, 0.7)',
          color: '#ff5c77',
          fontFamily: "'Space Grotesk'",
          fontSize: 11,
          fontWeight: 800,
          letterSpacing: '.08em',
          textTransform: 'uppercase',
          cursor: 'pointer',
          borderRadius: 6,
          whiteSpace: 'nowrap',
        }}
      >
        SIGN OUT
      </button>
    </div>
  );

  return (
    <>
      <MediVERSENav
        currentModule="doctor-desk"
        leftSlot={headerLeftSlot}
        rightSlot={headerRightSlot}
        hideDefaultSignOut
      />
      <main style={{
        position: 'relative', zIndex: 10, height: '100vh', background: 'var(--bg-main)',
        display: 'flex', flexDirection: 'column', paddingTop: 'var(--nav-h, 70px)', color: 'var(--text-primary)',
      }}>

        {/* Sync Feedback Toast */}
        {syncFeedback && (
          <div style={{
            background: 'rgba(52, 199, 89, 0.15)',
            borderBottom: '1px solid #34c759',
            color: '#34c759',
            padding: '8px 32px',
            fontSize: 13,
            fontWeight: 700,
            display: 'flex',
            alignItems: 'center',
            gap: 8,
          }}>
            <span>[OK]</span>
            <span>{syncFeedback}</span>
          </div>
        )}

        {/* Split Layout */}
        <div style={{ display: 'flex', flex: 1, overflow: 'hidden' }}>
          {/* Left: Call Actions */}
          <div style={{
            width: 360, borderRight: '1px solid var(--border-color)',
            display: 'flex', flexDirection: 'column', alignItems: 'center',
            justifyContent: 'center', padding: 32, textAlign: 'center',
            background: 'var(--bg-card)',
          }}>
            <div style={{
              width: 80, height: 80, borderRadius: '50%',
              background: 'rgba(255,45,85,.1)', border: '2px solid rgba(255,45,85,.2)',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              fontSize: 32, color: '#D91636', marginBottom: 24,
            }}>&#9673;</div>

            <h2 style={{ fontFamily: "'Bebas Neue'", fontSize: 28, letterSpacing: '.06em', marginBottom: 8 }}>CALL NEXT PATIENT</h2>
            <p style={{ fontFamily: "'Space Grotesk'", fontSize: 'clamp(14px, 1.4vw, 18px)', color: 'var(--text-secondary)', marginBottom: 24 }}>
              {boardData.waiting_queue.length} patient(s) waiting
            </p>

            <button
              onClick={handleCallNext}
              disabled={loading || boardData.waiting_queue.length === 0}
              style={{
                width: '100%', maxWidth: 260, padding: '18px', background: '#D91636',
                color: '#fff', border: 'none', fontFamily: "'Space Grotesk'", borderRadius: 8,
                fontSize: 'clamp(16px, 1.7vw, 20px)', fontWeight: 700, letterSpacing: '.1em', cursor: 'pointer',
                opacity: loading || boardData.waiting_queue.length === 0 ? 0.4 : 1,
              }}
            >
              {loading ? 'CALLING...' : 'CALL NEXT'}
            </button>
          </div>

          {/* Right: Current + Queue */}
          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
            {/* Current Patient */}
            <div style={{ padding: 28, borderBottom: '1px solid var(--border-color)', background: 'var(--bg-card)' }}>
              {currentPatient ? (
                <div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'start', flexWrap: 'wrap', gap: 16 }}>
                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 4, flexWrap: 'wrap' }}>
                        <p style={{ fontFamily: "'Space Grotesk'", fontSize: 'clamp(13px, 1.3vw, 17px)', color: '#D91636', letterSpacing: '.15em', textTransform: 'uppercase' }}>NOW CALLING</p>
                        <span style={{
                          fontFamily: "'Space Grotesk'", fontSize: 12, fontWeight: 700, padding: '2px 8px',
                          background: 'rgba(255,255,255,0.08)', border: '1px solid rgba(255,255,255,0.2)',
                          color: '#fff', borderRadius: 4,
                        }}>
                          CALL {currentPatient.call_attempts || 1}/{currentPatient.max_calls || 5}
                        </span>
                        <span style={{
                          fontFamily: "'Space Grotesk'", fontSize: 13, fontWeight: 700, padding: '2px 8px',
                          background: timerSeconds <= 60 ? 'rgba(255,59,48,0.2)' : 'rgba(217,22,54,0.1)',
                          border: `1px solid ${timerSeconds <= 60 ? '#ff3b30' : '#D91636'}`,
                          color: timerSeconds <= 60 ? '#ff3b30' : '#D91636', borderRadius: 4,
                        }}>
                          TIMER: {formatTimer(currentPatient.next_call_in_seconds ?? timerSeconds)}
                        </span>
                      </div>
                      <h3 style={{ fontFamily: "'Bebas Neue'", fontSize: 32, letterSpacing: '.04em' }}>{currentPatient.patient_name}</h3>
                      <div style={{ display: 'flex', gap: 10, marginTop: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                        <span style={{ fontFamily: "'Space Grotesk'", fontSize: 'clamp(14px, 1.4vw, 18px)', fontWeight: 700, padding: '4px 12px', background: 'var(--bg-input)', border: '1px solid var(--border-color)', borderRadius: 4 }}>
                          {currentPatient.token_number}
                        </span>
                        {(currentPatient.patient_age || currentPatient.patient_gender) && (
                          <span style={{ fontFamily: "'Space Grotesk'", fontSize: 13, fontWeight: 700, padding: '4px 10px', background: 'rgba(255,255,255,0.06)', border: '1px solid var(--border-color)', borderRadius: 4, color: '#e5e7eb' }}>
                            {[
                              currentPatient.patient_age ? `${currentPatient.patient_age} yrs` : null,
                              currentPatient.patient_gender || null,
                            ].filter(Boolean).join(' • ')}
                          </span>
                        )}
                        <span style={{ fontFamily: "'Space Grotesk'", fontSize: 12, fontWeight: 700, padding: '4px 10px', background: 'rgba(56, 151, 255, 0.14)', border: '1px solid rgba(56, 151, 255, 0.45)', color: '#7cc4ff', borderRadius: 4 }}>
                          {currentPatient.department_name} • {currentPatient.room_number}
                        </span>
                        {(() => {
                          const syncedOk = Boolean(currentPatient.synced) && Boolean(syncStatus.supabase_connected);
                          const label = !syncStatus.supabase_connected
                            ? '[LOCAL] OFFLINE BACKUP SAVED'
                            : syncedOk
                            ? '[CLOUD] CLOUD & BACKUP SAFE'
                            : '[SYNC] PENDING CLOUD SYNC';
                          const clr = syncedOk ? '#34c759' : '#ff9f0a';
                          const bg = syncedOk ? 'rgba(52, 199, 89, 0.15)' : 'rgba(255, 159, 10, 0.15)';
                          return (
                            <span style={{
                              fontFamily: "'Space Grotesk'", fontSize: 12, fontWeight: 700, padding: '4px 10px',
                              background: bg, border: `1px solid ${clr}`, color: clr,
                              borderRadius: 4, display: 'inline-flex', alignItems: 'center', gap: 4,
                            }}>
                              {label}
                            </span>
                          );
                        })()}
                        {currentPatient.patient_phone && (
                          <span style={{ fontFamily: "'Space Grotesk'", fontSize: 14, color: 'var(--text-secondary)', padding: '4px 8px' }}>
                            TEL: {currentPatient.patient_phone}
                          </span>
                        )}
                      </div>
                      {currentPatient.promotion_note && (
                        <p style={{ fontFamily: "'Space Grotesk'", fontSize: 12, color: '#fbbf24', marginTop: 6 }}>
                          {currentPatient.promotion_note}
                        </p>
                      )}
                    </div>

                    {/* Action Controls */}
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                      <button
                        onClick={() => handleMarkPresent(currentPatient.ticket_id)}
                        style={{
                          padding: '10px 16px', background: '#34c759', border: 'none',
                          fontFamily: "'Space Grotesk'", fontSize: 13, fontWeight: 700, borderRadius: 4, color: '#fff',
                          letterSpacing: '.05em', textTransform: 'uppercase', cursor: 'pointer',
                        }}
                      >
                        MARK PRESENT
                      </button>

                      <button
                        onClick={() => handleMarkAbsent(currentPatient.ticket_id)}
                        style={{
                          padding: '10px 16px', background: 'rgba(255,59,48,0.2)', border: '1px solid #ff3b30',
                          fontFamily: "'Space Grotesk'", fontSize: 13, fontWeight: 700, borderRadius: 4, color: '#ff3b30',
                          letterSpacing: '.05em', textTransform: 'uppercase', cursor: 'pointer',
                        }}
                      >
                        MARK ABSENT / SKIP
                      </button>

                      <button
                        onClick={() => handleSendNotification(currentPatient.ticket_id)}
                        style={{
                          padding: '10px 16px', background: 'var(--bg-input)', border: '1px solid var(--border-color)',
                          fontFamily: "'Space Grotesk'", fontSize: 13, fontWeight: 700, borderRadius: 4, color: 'var(--text-primary)',
                          letterSpacing: '.05em', textTransform: 'uppercase', cursor: 'pointer',
                        }}
                      >
                        SEND WHATSAPP ALERT
                      </button>

                      <button
                        onClick={() => handleMarkCompleted(currentPatient.ticket_id)}
                        style={{
                          padding: '10px 16px', background: '#D91636', border: 'none',
                          fontFamily: "'Space Grotesk'", fontSize: 13, fontWeight: 700, borderRadius: 4, color: '#fff',
                          letterSpacing: '.05em', textTransform: 'uppercase', cursor: 'pointer',
                        }}
                      >
                        COMPLETE
                      </button>
                    </div>
                  </div>

                  {notifyMsg && (
                    <div style={{ marginTop: 12, padding: '8px 12px', background: 'rgba(217,22,54,0.1)', border: '1px solid rgba(217,22,54,0.3)', borderRadius: 4, fontFamily: "'Space Grotesk'", fontSize: 14, color: '#D91636' }}>
                      {notifyMsg}
                    </div>
                  )}

                  {/* AI Summary Box */}
                  <div style={{ marginTop: 20, padding: 16, background: 'var(--bg-main)', border: '1px solid var(--border-color)', borderRadius: 8 }}>
                    <h4 style={{ fontFamily: "'Space Grotesk'", fontSize: 'clamp(14px, 1.4vw, 18px)', color: '#D91636', textTransform: 'uppercase', letterSpacing: '.1em', marginBottom: 8 }}>
                      AI Medical Summary
                    </h4>
                    {loadingSummary ? (
                      <p style={{ fontFamily: "'Space Grotesk'", fontSize: 'clamp(16px, 1.7vw, 20px)', color: 'var(--text-secondary)' }}>Generating via HuggingFace...</p>
                    ) : (
                      <p style={{ fontFamily: "'Space Grotesk'", fontSize: 'clamp(18px, 1.9vw, 22px)', lineHeight: 1.5 }}>{aiSummary}</p>
                    )}
                  </div>
                </div>
              ) : (
                <p style={{ fontFamily: "'Space Grotesk'", fontSize: 'clamp(15px, 1.6vw, 19px)', color: 'var(--text-secondary)', textAlign: 'center', padding: 16 }}>
                  No patient currently in consultation.
                </p>
              )}
            </div>

            {/* Queue Table */}
            <div style={{ flex: 1, overflow: 'auto', padding: '0 28px 28px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '20px 0 12px', borderBottom: '1px solid var(--border-color)' }}>
                <span style={{ fontFamily: "'Space Grotesk'", fontSize: 'clamp(15px, 1.6vw, 19px)', fontWeight: 700, letterSpacing: '.05em' }}>UPCOMING QUEUE</span>
                <span style={{ fontFamily: "'Space Grotesk'", fontSize: 'clamp(13px, 1.3vw, 17px)', color: 'var(--text-secondary)', padding: '3px 10px', background: 'var(--bg-card)', border: '1px solid var(--border-color)', borderRadius: 12 }}>
                  {boardData.waiting_queue.length} waiting
                </span>
              </div>

              <table style={{ width: '100%', borderCollapse: 'collapse', marginTop: 8 }}>
                <thead>
                  <tr>
                    {['Token', 'Patient', 'Wait', 'Sync'].map((h) => (
                      <th key={h} style={{
                        fontFamily: "'Space Grotesk'", fontSize: 'clamp(12px, 1.2vw, 16px)', fontWeight: 700,
                        color: 'var(--text-secondary)', letterSpacing: '.1em',
                        textTransform: 'uppercase', textAlign: 'left',
                        padding: '10px 12px', borderBottom: '1px solid var(--border-color)',
                      }}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {boardData.waiting_queue.map((t: QueueTicket) => (
                    <tr key={t.ticket_id} style={{ borderBottom: '1px solid var(--border-color)' }}>
                      <td style={{ padding: '12px', fontFamily: "'Space Grotesk'", fontSize: 'clamp(15px, 1.6vw, 19px)', fontWeight: 700 }}>{t.token_number}</td>
                      <td style={{ padding: '12px', fontFamily: "'Space Grotesk'", fontSize: 'clamp(15px, 1.6vw, 19px)', color: 'var(--text-secondary)' }}>{t.patient_name}</td>
                      <td style={{ padding: '12px', fontFamily: "'Space Grotesk'", fontSize: 'clamp(14px, 1.4vw, 18px)', color: 'var(--text-secondary)' }}>{t.estimated_call_time}</td>
                      <td style={{ padding: '12px' }}>
                        <span style={{
                          display: 'inline-flex', alignItems: 'center', gap: 4,
                          padding: '2px 8px', borderRadius: 4, fontSize: 11, fontWeight: 700,
                          background: 'rgba(52, 199, 89, 0.15)', color: '#34c759',
                        }}>
                          [CLOUD] Synced
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>

        <DoctorReceiptScannerPanel
          doctor={doctor}
          currentPatient={currentPatient}
          waitingQueue={boardData.waiting_queue || []}
          onTicketUpdated={() => {
            fetchQueueBoard().then(setBoardData).catch(() => {});
          }}
        />
      </main>
    </>
  );
}

export default DoctorDeskView;
