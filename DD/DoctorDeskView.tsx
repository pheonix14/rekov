'use client';

import React, { useEffect, useRef, useState } from 'react';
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
import { DoctorStarMenu } from './DoctorStarMenu';
import { DoctorProfileModal } from './DoctorProfileModal';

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
  const [qrScannerOpen, setQrScannerOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [previewDoc, setPreviewDoc] = useState<{ name: string; src: string; meta?: AttachedDocument['scan_meta'] } | null>(null);
  const lastPresenceToggleAtRef = useRef<number>(0);
  const workspaceRef = useRef<HTMLDivElement | null>(null);

  const applyPresenceState = (present: boolean) => {
    setIsPresent(present);
    if (!present) {
      setQrScannerOpen(false);
      setPreviewDoc(null);
      setProfileOpen(false);
    }
  };

  const syncDoctorFromList = async (docId: string, preferredName?: string | null) => {
    try {
      const docs = await fetchDoctors();
      const matched = docs.find((d) => d.id === docId) || docs[0];
      if (!matched) return;
      setDoctor({
        ...matched,
        name: preferredName || `${matched.name}${matched.specialty ? ` (${matched.specialty})` : ''}`,
      });
      if (Date.now() - lastPresenceToggleAtRef.current > 2500) {
        applyPresenceState(Boolean(matched.is_available));
      }
    } catch {
      // Non-fatal: keep existing doctor profile state when offline
    }
  };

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
      syncDoctorFromList(docId, docName);
      loadBoard(docId);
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

  const ticketMatchesDoctor = (t: QueueTicket | null | undefined, doc: Doctor | null): boolean => {
    if (!t || !doc?.id) return false;
    const tDocId = (t.doctor_id || '').trim();
    if (tDocId) return tDocId === doc.id;
    const norm = (s: string) =>
      s
        .toLowerCase()
        .replace(/^(?:dr\.?\s+)/i, '')
        .split('(')[0]
        .trim();
    return norm(t.doctor_name || '') === norm(doc.name || '');
  };

  const loadBoard = async (explicitDocId?: string) => {
    try {
      const targetDocId =
        explicitDocId ||
        doctor?.id ||
        (typeof window !== 'undefined' ? localStorage.getItem('user_id') || '' : '');
      const data = await fetchQueueBoard(targetDocId || undefined);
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
    if (!doctor?.id) return;
    const activeDocId = doctor.id;
    loadBoard(activeDocId);
    loadSyncStatus();
    const interval = setInterval(() => {
      loadBoard(activeDocId);
      loadSyncStatus();
      const docName = typeof window !== 'undefined' ? localStorage.getItem('user_name') : null;
      syncDoctorFromList(activeDocId, docName);
    }, 5000);
    return () => clearInterval(interval);
  }, [doctor?.id]);

  useEffect(() => {
    if (workspaceRef.current) {
      (workspaceRef.current as HTMLElement & { inert?: boolean }).inert = !isPresent;
    }
  }, [isPresent]);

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
    if (timerActive && isPresent && timerSeconds > 0) {
      interval = setInterval(() => {
        setTimerSeconds((s: number) => s - 1);
      }, 1000);
    } else if (timerSeconds === 0) {
      setTimerActive(false);
    }
    return () => clearInterval(interval);
  }, [timerActive, timerSeconds, isPresent]);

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
    if (!doctor || !isPresent) return;
    setLoading(true);
    await callNextPatient(doctor.id, doctor.room_number || '');
    await loadBoard();
    setLoading(false);
  };

  const handleMarkPresent = async (ticketId: string) => {
    if (!isPresent) return;
    setLoading(true);
    await updateTicketStatus(ticketId, 'IN_CONSULTATION');
    await loadBoard();
    setLoading(false);
  };

  const handleMarkCompleted = async (ticketId: string) => {
    if (!isPresent) return;
    setLoading(true);
    await updateTicketStatus(ticketId, 'COMPLETED');
    setNotifyMsg('Consultation completed — RSS queue updated.');
    await loadBoard();
    setLoading(false);
  };

  const handleMarkAbsent = async (ticketId: string) => {
    if (!isPresent) return;
    setLoading(true);
    await updateTicketStatus(ticketId, 'SKIPPED');
    setNotifyMsg('Patient marked ABSENT / SKIPPED — #2 promoted');
    await loadBoard();
    setLoading(false);
  };

  const handleSendNotification = async (ticketId: string) => {
    if (!isPresent) return;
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
    lastPresenceToggleAtRef.current = Date.now();
    try {
      const newPresence = !isPresent;
      const updatedDoc = await api.post(`/doctors/${doctor.id}/presence`, { is_present: newPresence });
      applyPresenceState(newPresence);
      setDoctor((prev) =>
        prev
          ? {
              ...prev,
              is_available: Boolean(updatedDoc?.is_available ?? newPresence),
              arrival_time: updatedDoc?.arrival_time ?? null,
            }
          : prev
      );
      if (newPresence) {
        setSyncFeedback('Marked PRESENT — desk controls unlocked and active.');
        setTimeout(() => setSyncFeedback(null), 4000);
      } else {
        setSyncFeedback(null);
      }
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

  const doctorWaitingQueue = (boardData.waiting_queue || []).filter((t: QueueTicket) =>
    ticketMatchesDoctor(t, doctor)
  );
  const currentPatient = ticketMatchesDoctor(boardData.now_calling, doctor)
    ? boardData.now_calling
    : null;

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
        type="button"
        data-testid="doctor-presence-toggle"
        onClick={togglePresence}
        title={isPresent ? 'Currently PRESENT — click to mark ABSENT' : 'Marked ABSENT — click to mark PRESENT and unlock desk'}
        style={{
          padding: '6px 13px',
          background: isPresent ? '#34c759' : '#ff3b30',
          border: isPresent ? 'none' : '1px solid #ff857d',
          boxShadow: isPresent ? 'none' : '0 0 14px rgba(255, 59, 48, 0.45)',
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

        {/* Absent Mode Status Banner (Top bar remains active to toggle back to PRESENT) */}
        {!isPresent && (
          <div
            data-testid="doctor-absent-banner"
            style={{
              background: 'rgba(28, 28, 34, 0.96)',
              borderBottom: '1px solid rgba(255, 59, 48, 0.45)',
              color: '#d4d4d8',
              padding: '9px 28px',
              fontFamily: "'Space Grotesk'",
              fontSize: 12.5,
              fontWeight: 700,
              letterSpacing: '.04em',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
              flexWrap: 'wrap',
              zIndex: 20,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <span
                style={{
                  padding: '2px 8px',
                  borderRadius: 4,
                  background: 'rgba(255, 59, 48, 0.18)',
                  border: '1px solid rgba(255, 59, 48, 0.6)',
                  color: '#ff6b63',
                  fontSize: 11,
                  fontWeight: 800,
                  letterSpacing: '.08em',
                }}
              >
                DOCTOR ABSENT
              </span>
              <span>
                All desk controls &amp; queue operations are greyed out and paused.
              </span>
            </div>
            <span style={{ color: '#a1a1aa', fontSize: 12 }}>
              Toggle <strong style={{ color: '#ff6b63' }}>ABSENT</strong> in the top navbar to resume <strong style={{ color: '#34c759' }}>PRESENT</strong>.
            </span>
          </div>
        )}

        {/* Split Layout Workspace (Greyed out & non-interactive while Doctor is Absent) */}
        <div
          ref={workspaceRef}
          data-testid="doctor-desk-workspace"
          data-absent={!isPresent ? 'true' : 'false'}
          aria-disabled={!isPresent}
          style={{
            display: 'flex',
            flex: 1,
            minHeight: 0,
            overflow: 'hidden',
            ...(isPresent
              ? {}
              : {
                  filter: 'grayscale(1) contrast(0.9) brightness(0.72)',
                  opacity: 0.42,
                  pointerEvents: 'none',
                  userSelect: 'none',
                }),
            transition: 'filter 0.22s ease, opacity 0.22s ease',
          }}
        >
          {/* Left: Call Actions */}
          <div style={{
            width: 360, borderRight: '1px solid var(--border-color)',
            display: 'flex', flexDirection: 'column', alignItems: 'center',
            justifyContent: 'center', padding: 32, textAlign: 'center',
            background: 'var(--bg-card)',
            position: 'relative',
          }}>
            <DoctorStarMenu
              doctor={doctor}
              isSyncing={isSyncing}
              disabled={!isPresent}
              onOpenProfile={() => {
                if (isPresent) setProfileOpen(true);
              }}
              onOpenHistory={() => {
                if (isPresent) router.push('/history');
              }}
              onManualSync={handleManualSync}
              onOpenQrScanner={() => {
                if (isPresent) setQrScannerOpen(true);
              }}
            />
            <div style={{
              width: 80, height: 80, borderRadius: '50%',
              background: 'rgba(255,45,85,.1)', border: '2px solid rgba(255,45,85,.2)',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              fontSize: 32, color: '#D91636', marginBottom: 24,
            }}>&#9673;</div>

            <h2 style={{ fontFamily: "'Bebas Neue'", fontSize: 28, letterSpacing: '.06em', marginBottom: 8 }}>CALL NEXT PATIENT</h2>
            <p style={{ fontFamily: "'Space Grotesk'", fontSize: 'clamp(14px, 1.4vw, 18px)', color: 'var(--text-secondary)', marginBottom: 24 }}>
              {doctorWaitingQueue.length} patient(s) waiting
            </p>

            <button
              onClick={handleCallNext}
              disabled={loading || !isPresent || doctorWaitingQueue.length === 0}
              style={{
                width: '100%', maxWidth: 260, padding: '18px', background: '#D91636',
                color: '#fff', border: 'none', fontFamily: "'Space Grotesk'", borderRadius: 8,
                fontSize: 'clamp(16px, 1.7vw, 20px)', fontWeight: 700, letterSpacing: '.1em',
                cursor: !isPresent || doctorWaitingQueue.length === 0 ? 'not-allowed' : 'pointer',
                opacity: loading || !isPresent || doctorWaitingQueue.length === 0 ? 0.4 : 1,
              }}
            >
              {loading ? 'CALLING...' : 'CALL NEXT'}
            </button>
          </div>

          {/* Right: Current + Queue */}
          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
            {/* Current Patient */}
            <div style={{ padding: 28, borderBottom: '1px solid var(--border-color)', background: 'var(--bg-card)', maxHeight: '60%', overflowY: 'auto' }}>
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
                        disabled={loading || !isPresent}
                        onClick={() => handleMarkPresent(currentPatient.ticket_id)}
                        style={{
                          padding: '10px 16px', background: '#34c759', border: 'none',
                          fontFamily: "'Space Grotesk'", fontSize: 13, fontWeight: 700, borderRadius: 4, color: '#fff',
                          letterSpacing: '.05em', textTransform: 'uppercase', cursor: !isPresent ? 'not-allowed' : 'pointer',
                        }}
                      >
                        MARK PRESENT
                      </button>

                      <button
                        disabled={loading || !isPresent}
                        onClick={() => handleMarkAbsent(currentPatient.ticket_id)}
                        style={{
                          padding: '10px 16px', background: 'rgba(255,59,48,0.2)', border: '1px solid #ff3b30',
                          fontFamily: "'Space Grotesk'", fontSize: 13, fontWeight: 700, borderRadius: 4, color: '#ff3b30',
                          letterSpacing: '.05em', textTransform: 'uppercase', cursor: !isPresent ? 'not-allowed' : 'pointer',
                        }}
                      >
                        MARK ABSENT / SKIP
                      </button>

                      <button
                        disabled={loading || !isPresent}
                        onClick={() => handleSendNotification(currentPatient.ticket_id)}
                        style={{
                          padding: '10px 16px', background: 'var(--bg-input)', border: '1px solid var(--border-color)',
                          fontFamily: "'Space Grotesk'", fontSize: 13, fontWeight: 700, borderRadius: 4, color: 'var(--text-primary)',
                          letterSpacing: '.05em', textTransform: 'uppercase', cursor: !isPresent ? 'not-allowed' : 'pointer',
                        }}
                      >
                        SEND WHATSAPP ALERT
                      </button>

                      <button
                        disabled={loading || !isPresent}
                        onClick={() => handleMarkCompleted(currentPatient.ticket_id)}
                        style={{
                          padding: '10px 16px', background: '#D91636', border: 'none',
                          fontFamily: "'Space Grotesk'", fontSize: 13, fontWeight: 700, borderRadius: 4, color: '#fff',
                          letterSpacing: '.05em', textTransform: 'uppercase', cursor: !isPresent ? 'not-allowed' : 'pointer',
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
                      <p style={{ fontFamily: "'Space Grotesk'", fontSize: 'clamp(16px, 1.7vw, 20px)', color: 'var(--text-secondary)' }}>Analyzing patient clinical context...</p>
                    ) : (
                      <p style={{ fontFamily: "'Space Grotesk'", fontSize: 'clamp(18px, 1.9vw, 22px)', lineHeight: 1.5 }}>{aiSummary}</p>
                    )}
                  </div>

                  {/* Attached Patient Documents */}
                  {Array.isArray(currentPatient.attached_docs) && currentPatient.attached_docs.length > 0 && (
                    <div style={{ marginTop: 16, padding: 14, background: 'var(--bg-main)', border: '1px solid var(--border-color)', borderRadius: 8 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                        <h4 style={{ fontFamily: "'Space Grotesk'", fontSize: 13, color: '#7cc4ff', textTransform: 'uppercase', letterSpacing: '.1em' }}>
                          Attached Patient Documents ({currentPatient.attached_docs.length})
                        </h4>
                        <span style={{ fontFamily: "'Space Grotesk'", fontSize: 11, color: 'var(--text-secondary)' }}>
                          Click any file to inspect scanned clinical details
                        </span>
                      </div>
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: 10 }}>
                        {currentPatient.attached_docs.map((doc, idx) => {
                          const docUrl = resolveDocUrl(doc);
                          const isImg = isImageDoc(doc);
                          const meta = doc.scan_meta;
                          const vitalsPairs = meta?.vitals
                            ? Object.entries(meta.vitals).filter(([, v]) => v !== null && v !== undefined && String(v).trim() !== '').slice(0, 4)
                            : [];
                          return (
                            <div
                              key={`${doc.name}-${idx}`}
                              style={{
                                display: 'flex',
                                gap: 10,
                                padding: 10,
                                background: 'var(--bg-card)',
                                border: '1px solid var(--border-color)',
                                borderRadius: 6,
                                alignItems: 'flex-start',
                              }}
                            >
                              {isImg && docUrl ? (
                                <button
                                  type="button"
                                  onClick={() => setPreviewDoc({ name: doc.name, src: docUrl, meta })}
                                  style={{
                                    width: 60,
                                    height: 60,
                                    flexShrink: 0,
                                    padding: 0,
                                    borderRadius: 4,
                                    overflow: 'hidden',
                                    border: '1px solid var(--border-color)',
                                    background: '#000',
                                    cursor: 'pointer',
                                  }}
                                  title="Inspect uploaded document"
                                >
                                  <img
                                    src={docUrl}
                                    alt={doc.name}
                                    style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                                  />
                                </button>
                              ) : (
                                <div style={{
                                  width: 60,
                                  height: 60,
                                  flexShrink: 0,
                                  borderRadius: 4,
                                  border: '1px solid var(--border-color)',
                                  background: 'rgba(56, 151, 255, 0.12)',
                                  color: '#7cc4ff',
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                  fontFamily: "'Space Grotesk'",
                                  fontSize: 11,
                                  fontWeight: 700,
                                  textTransform: 'uppercase',
                                }}>
                                  {/\.pdf$/i.test(doc.name) ? 'PDF' : 'DOC'}
                                </div>
                              )}
                              <div style={{ flex: 1, minWidth: 0 }}>
                                <p style={{
                                  fontFamily: "'Space Grotesk'",
                                  fontSize: 13,
                                  fontWeight: 700,
                                  color: 'var(--text-primary)',
                                  overflow: 'hidden',
                                  textOverflow: 'ellipsis',
                                  whiteSpace: 'nowrap',
                                }}>
                                  {doc.name}
                                </p>
                                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 4 }}>
                                  {meta?.document_type && (
                                    <span style={{ fontSize: 10, padding: '1px 6px', borderRadius: 4, background: 'rgba(255,255,255,0.08)', color: '#e5e7eb' }}>
                                      {meta.document_type}
                                    </span>
                                  )}
                                  {meta?.doctor_name && (
                                    <span style={{ fontSize: 10, padding: '1px 6px', borderRadius: 4, background: 'rgba(52,199,89,0.14)', color: '#34c759' }}>
                                      {meta.doctor_name}
                                    </span>
                                  )}
                                  {meta?.department_name && (
                                    <span style={{ fontSize: 10, padding: '1px 6px', borderRadius: 4, background: 'rgba(56,151,255,0.14)', color: '#7cc4ff' }}>
                                      {meta.department_name}
                                    </span>
                                  )}
                                  {vitalsPairs.map(([vk, vv]) => (
                                    <span key={vk} style={{ fontSize: 10, padding: '1px 6px', borderRadius: 4, background: 'rgba(251,191,36,0.14)', color: '#fbbf24' }}>
                                      {vk.toUpperCase()}: {String(vv)}
                                    </span>
                                  ))}
                                  {meta?.needs_review && (
                                    <span style={{ fontSize: 10, padding: '1px 6px', borderRadius: 4, background: 'rgba(255,159,10,0.18)', color: '#ff9f0a' }}>
                                      Needs Review
                                    </span>
                                  )}
                                </div>
                                {meta?.symptoms && meta.symptoms.length > 0 && (
                                  <p style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 4, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                    Symptoms: {meta.symptoms.slice(0, 3).join(', ')}
                                  </p>
                                )}
                                <div style={{ display: 'flex', gap: 8, marginTop: 6 }}>
                                  {docUrl && (
                                    <button
                                      type="button"
                                      disabled={!isPresent}
                                      onClick={() => {
                                        if (isPresent) setPreviewDoc({ name: doc.name, src: docUrl, meta });
                                      }}
                                      style={{
                                        padding: '3px 8px',
                                        borderRadius: 4,
                                        border: '1px solid rgba(56,151,255,0.5)',
                                        background: 'rgba(56,151,255,0.14)',
                                        color: '#7cc4ff',
                                        fontSize: 11,
                                        fontWeight: 700,
                                        cursor: !isPresent ? 'not-allowed' : 'pointer',
                                      }}
                                    >
                                      INSPECT
                                    </button>
                                  )}
                                  {docUrl && (
                                    <a
                                      href={docUrl}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      style={{
                                        padding: '3px 8px',
                                        borderRadius: 4,
                                        border: '1px solid var(--border-color)',
                                        background: 'var(--bg-input)',
                                        color: 'var(--text-primary)',
                                        fontSize: 11,
                                        fontWeight: 700,
                                        textDecoration: 'none',
                                      }}
                                    >
                                      OPEN FILE
                                    </a>
                                  )}
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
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
                  {doctorWaitingQueue.length} waiting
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
                  {doctorWaitingQueue.map((t: QueueTicket) => (
                    <tr key={t.ticket_id} style={{ borderBottom: '1px solid var(--border-color)' }}>
                      <td style={{ padding: '12px', fontFamily: "'Space Grotesk'", fontSize: 'clamp(15px, 1.6vw, 19px)', fontWeight: 700 }}>{t.token_number}</td>
                      <td style={{ padding: '12px', fontFamily: "'Space Grotesk'", fontSize: 'clamp(15px, 1.6vw, 19px)', color: 'var(--text-secondary)' }}>{t.patient_name}</td>
                      <td style={{ padding: '12px', fontFamily: "'Space Grotesk'", fontSize: 'clamp(14px, 1.4vw, 18px)', color: 'var(--text-secondary)' }}>{t.estimated_call_time}</td>
                      <td style={{ padding: '12px' }}>
                        {(() => {
                          const syncedOk = Boolean(t.synced) && Boolean(syncStatus.supabase_connected);
                          const label = !syncStatus.supabase_connected
                            ? '[LOCAL] Offline'
                            : syncedOk
                            ? '[CLOUD] Synced'
                            : '[SYNC] Pending';
                          const color = syncedOk ? '#34c759' : '#ff9f0a';
                          const bg = syncedOk ? 'rgba(52, 199, 89, 0.15)' : 'rgba(255, 159, 10, 0.15)';
                          return (
                            <span style={{
                              display: 'inline-flex', alignItems: 'center', gap: 4,
                              padding: '2px 8px', borderRadius: 4, fontSize: 11, fontWeight: 700,
                              background: bg, color, border: `1px solid ${color}`,
                            }}>
                              {label}
                            </span>
                          );
                        })()}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </main>

      <DoctorReceiptScannerPanel
        isOpen={qrScannerOpen}
        disabled={!isPresent}
        onClose={() => setQrScannerOpen(false)}
        doctor={doctor}
        currentPatient={currentPatient}
        waitingQueue={doctorWaitingQueue}
        onTicketUpdated={() => {
          loadBoard(doctor.id);
        }}
      />

      {previewDoc && (
        <div
          onClick={() => setPreviewDoc(null)}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 9999,
            background: 'rgba(0, 0, 0, 0.82)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 24,
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              width: 'min(960px, 95vw)',
              maxHeight: '90vh',
              background: 'var(--bg-card)',
              border: '1px solid var(--border-color)',
              borderRadius: 10,
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden',
              color: 'var(--text-primary)',
            }}
          >
            <div style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              padding: '12px 18px',
              borderBottom: '1px solid var(--border-color)',
              gap: 12,
            }}>
              <div style={{ minWidth: 0 }}>
                <h3 style={{ fontFamily: "'Space Grotesk'", fontSize: 16, fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {previewDoc.name}
                </h3>
                {previewDoc.meta?.document_type && (
                  <p style={{ fontSize: 12, color: '#7cc4ff' }}>{previewDoc.meta.document_type}</p>
                )}
              </div>
              <div style={{ display: 'flex', gap: 8, flexShrink: 0 }}>
                <a
                  href={previewDoc.src}
                  target="_blank"
                  rel="noopener noreferrer"
                  style={{
                    padding: '6px 12px',
                    borderRadius: 6,
                    background: 'rgba(56,151,255,0.16)',
                    border: '1px solid rgba(56,151,255,0.5)',
                    color: '#7cc4ff',
                    fontSize: 12,
                    fontWeight: 700,
                    textDecoration: 'none',
                  }}
                >
                  OPEN NEW TAB
                </a>
                <button
                  type="button"
                  onClick={() => setPreviewDoc(null)}
                  style={{
                    padding: '6px 12px',
                    borderRadius: 6,
                    background: '#D91636',
                    border: 'none',
                    color: '#fff',
                    fontSize: 12,
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  CLOSE
                </button>
              </div>
            </div>

            <div style={{ display: 'flex', flex: 1, minHeight: 0, overflow: 'auto', flexWrap: 'wrap' }}>
              <div style={{ flex: '1 1 520px', minHeight: 360, background: '#0b0b0f', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 12 }}>
                {/\.pdf(\?|$)/i.test(previewDoc.name) ? (
                  <iframe
                    src={previewDoc.src}
                    title={previewDoc.name}
                    style={{ width: '100%', height: '65vh', border: 'none', borderRadius: 6, background: '#fff' }}
                  />
                ) : (
                  <img
                    src={previewDoc.src}
                    alt={previewDoc.name}
                    style={{ maxWidth: '100%', maxHeight: '70vh', objectFit: 'contain', borderRadius: 6 }}
                  />
                )}
              </div>
              {previewDoc.meta && (
                <div style={{ width: 300, maxWidth: '100%', padding: 16, borderLeft: '1px solid var(--border-color)', fontFamily: "'Space Grotesk'", fontSize: 13 }}>
                  <h4 style={{ fontSize: 12, textTransform: 'uppercase', letterSpacing: '.08em', color: '#D91636', marginBottom: 10 }}>
                    Extracted Scan Metadata
                  </h4>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {previewDoc.meta.clinic_name && <p><strong>Clinic:</strong> {previewDoc.meta.clinic_name}</p>}
                    {previewDoc.meta.doctor_name && <p><strong>Doctor:</strong> {previewDoc.meta.doctor_name}</p>}
                    {previewDoc.meta.department_name && <p><strong>Department:</strong> {previewDoc.meta.department_name}</p>}
                    {previewDoc.meta.doc_patient_name && <p><strong>Doc Patient:</strong> {previewDoc.meta.doc_patient_name}</p>}
                    {previewDoc.meta.symptoms && previewDoc.meta.symptoms.length > 0 && (
                      <p><strong>Symptoms:</strong> {previewDoc.meta.symptoms.join(', ')}</p>
                    )}
                    {previewDoc.meta.medications && previewDoc.meta.medications.length > 0 && (
                      <p><strong>Medications:</strong> {previewDoc.meta.medications.join(', ')}</p>
                    )}
                    {previewDoc.meta.vitals && Object.keys(previewDoc.meta.vitals).length > 0 && (
                      <p><strong>Vitals:</strong> {Object.entries(previewDoc.meta.vitals).map(([k, v]) => `${k}=${v}`).join(', ')}</p>
                    )}
                    {previewDoc.meta.ocr_engine && <p style={{ fontSize: 11, color: 'var(--text-secondary)' }}>OCR Engine: {previewDoc.meta.ocr_engine}</p>}
                    {previewDoc.meta.ocr_excerpt && (
                      <div style={{ marginTop: 6, padding: 8, borderRadius: 6, background: 'var(--bg-main)', border: '1px solid var(--border-color)', fontSize: 11, whiteSpace: 'pre-wrap', maxHeight: 200, overflowY: 'auto' }}>
                        {previewDoc.meta.ocr_excerpt}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      <DoctorProfileModal
        isOpen={profileOpen && isPresent}
        onClose={() => setProfileOpen(false)}
        doctor={doctor}
        isPresent={isPresent}
        waitingCount={doctorWaitingQueue.length}
        nowCallingToken={currentPatient?.token_number || null}
        supabaseConnected={Boolean(syncStatus.supabase_connected)}
        offlineBackupsCount={Number(syncStatus.offline_backups_count || 0)}
      />
    </>
  );
}

export default DoctorDeskView;
