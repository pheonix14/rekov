'use client';

import React, { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { MediVERSENav } from '@/components/common/MediVERSENav';
import { clearStaffSession } from '@/services/staffAuth';
import {
  fetchQueueBoard,
  fetchDoctors,
  fetchDepartments,
  callNextPatient,
  updateTicketStatus,
  notifyUpcoming,
  fetchSyncStatus,
  triggerSync,
  getApiBase,
  api,
} from '@/services/api';
import { QueueBoardResponse, Doctor, Department, QueueTicket, AttachedDocument } from '@/types';
import { DoctorReceiptScannerPanel } from './DoctorReceiptScannerPanel';
import { DoctorStarMenu } from './DoctorStarMenu';
import { DoctorProfileModal } from './DoctorProfileModal';
import DoctorAiChatModal from './DoctorAiChatModal';

export function DoctorDeskView() {
  const router = useRouter();
  const [doctor, setDoctor] = useState<Doctor | null>(null);
  const [allDoctors, setAllDoctors] = useState<Doctor[]>([]);
  const [allDepartments, setAllDepartments] = useState<Department[]>([]);
  const [boardData, setBoardData] = useState<QueueBoardResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [isPresent, setIsPresent] = useState(true);
  const [timerSeconds, setTimerSeconds] = useState(300); // 5 minutes
  const [timerActive, setTimerActive] = useState(false);
  const [notifyMsg, setNotifyMsg] = useState('');
  const [qrScannerOpen, setQrScannerOpen] = useState(false);
  const [aiChatOpen, setAiChatOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [callPanelCollapsed, setCallPanelCollapsed] = useState(false);
  const [queueCollapsed, setQueueCollapsed] = useState(false);
  const [selectedTicketId, setSelectedTicketId] = useState<string | null>(null);
  const [activeConsultId, setActiveConsultId] = useState<string | null>(null);
  const [showAllPatients, setShowAllPatients] = useState<boolean>(false);
  const showAllPatientsRef = useRef<boolean>(false);
  const [previewDoc, setPreviewDoc] = useState<{ name: string; src: string; meta?: AttachedDocument['scan_meta'] } | null>(null);
  const lastPresenceToggleAtRef = useRef<number>(0);
  const workspaceRef = useRef<HTMLDivElement | null>(null);

  const toggleShowAllPatients = (nextVal: boolean) => {
    setShowAllPatients(nextVal);
    showAllPatientsRef.current = nextVal;
    if (typeof window !== 'undefined') {
      localStorage.setItem('dd_show_all_patients', nextVal ? 'true' : 'false');
    }
    void loadBoard(doctor?.id, nextVal);
  };

  const applyPresenceState = (present: boolean) => {
    setIsPresent(present);
    if (!present) {
      setQrScannerOpen(false);
      setAiChatOpen(false);
      setPreviewDoc(null);
      setProfileOpen(false);
    }
  };

  const syncDoctorFromList = async (docId: string, preferredName?: string | null) => {
    try {
      const [docs, depts] = await Promise.all([
        fetchDoctors(),
        fetchDepartments().catch(() => [] as Department[]),
      ]);
      setAllDoctors(docs);
      if (depts.length > 0) setAllDepartments(depts);
      const matched = docs.find((d) => d.id === docId) || docs[0];
      if (!matched) return;
      setDoctor({
        ...matched,
        name: preferredName || `${matched.name}${matched.specialty ? ` (${matched.specialty})` : ''}`,
      });
      if (Date.now() - lastPresenceToggleAtRef.current > 8000) {
        applyPresenceState(Boolean(matched.is_available));
      }
    } catch {
      // Non-fatal: keep existing doctor profile state when offline
    }
  };

  const handleSwitchDoctor = (nextDoc: Doctor) => {
    const displayName = `${nextDoc.name}${nextDoc.specialty ? ` (${nextDoc.specialty})` : ''}`;
    if (typeof window !== 'undefined') {
      localStorage.setItem('user_id', nextDoc.id);
      localStorage.setItem('user_name', displayName);
      if (nextDoc.department_id) {
        localStorage.setItem('department_id', nextDoc.department_id);
      }
    }
    setPreviewDoc(null);
    setAiChatOpen(false);
    setQrScannerOpen(false);
    setProfileOpen(false);
    setDoctor({
      ...nextDoc,
      name: displayName,
    });
    applyPresenceState(Boolean(nextDoc.is_available));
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
    const savedShowAll = localStorage.getItem('dd_show_all_patients') === 'true';
    setShowAllPatients(savedShowAll);
    showAllPatientsRef.current = savedShowAll;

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
      loadBoard(docId, savedShowAll);
    }
  }, [router]);

  const resolveDocUrl = (doc: { url?: string; download_url?: string }): string => {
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

  const loadBoard = async (explicitDocId?: string, explicitShowAll?: boolean) => {
    try {
      const useAll = explicitShowAll !== undefined ? explicitShowAll : showAllPatientsRef.current;
      const targetDocId =
        explicitDocId ||
        doctor?.id ||
        (typeof window !== 'undefined' ? localStorage.getItem('user_id') || '' : '');
      const data = await fetchQueueBoard(useAll ? undefined : (targetDocId || undefined));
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
      setSyncFeedback(`Cloud synced: ${res.synced_in_run || 0} tickets pushed to Cloud DB & ${res.total_offline_backups || 0} CSV backup tables updated.`);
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
    loadBoard(activeDocId, showAllPatients);
    loadSyncStatus();
    const interval = setInterval(() => {
      loadBoard(activeDocId, showAllPatientsRef.current);
      loadSyncStatus();
      const docName = typeof window !== 'undefined' ? localStorage.getItem('user_name') : null;
      syncDoctorFromList(activeDocId, docName);
    }, 5000);
    return () => clearInterval(interval);
  }, [doctor?.id, showAllPatients]);

  useEffect(() => {
    if (workspaceRef.current) {
      (workspaceRef.current as HTMLElement & { inert?: boolean }).inert = !isPresent;
    }
  }, [isPresent]);

  useEffect(() => {
    if (boardData?.now_calling?.ticket_id) {
      setTimerSeconds(300);
      setTimerActive(true);
      setNotifyMsg('');
    } else {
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

  const handleCallNext = async () => {
    if (!doctor || !isPresent) return;
    setLoading(true);
    try {
      const ownWait = (boardData?.waiting_queue || []).find((t) => ticketMatchesDoctor(t, doctor));
      const fallbackTop = showAllPatientsRef.current ? (boardData?.waiting_queue || [])[0] : undefined;
      const targetDocId = ownWait ? doctor.id : (fallbackTop?.doctor_id || doctor.id);
      const targetRoom = ownWait ? (doctor.room_number || '') : (fallbackTop?.room_number || doctor.room_number || '');
      const called = await callNextPatient(targetDocId, targetRoom);
      if (!called) {
        setNotifyMsg('Could not call next patient — verify waiting queue or server connection.');
        await loadBoard(doctor.id);
        return;
      }
      setActiveConsultId(null);
      setSelectedTicketId(null);
      setNotifyMsg(`Calling ${called.token_number} — ${called.patient_name}`);
      setBoardData((prev) =>
        prev
          ? {
              ...prev,
              now_calling: called,
              waiting_queue: (prev.waiting_queue || []).filter((t) => t.ticket_id !== called.ticket_id),
            }
          : prev
      );
      await loadBoard(doctor.id);
    } finally {
      setLoading(false);
    }
  };

  const handleCallSpecific = async (ticketId: string) => {
    if (!doctor || !isPresent || !ticketId) return;
    setLoading(true);
    try {
      const called = await updateTicketStatus(ticketId, 'NOW_CALLING');
      if (!called) {
        setNotifyMsg('Failed to call selected patient.');
        return;
      }
      setActiveConsultId(null);
      setSelectedTicketId(null);
      setNotifyMsg(`Calling ${called.token_number} — ${called.patient_name}`);
      await loadBoard(doctor.id);
    } finally {
      setLoading(false);
    }
  };

  const handleMarkPresent = async (ticketId: string) => {
    if (!isPresent) return;
    setLoading(true);
    try {
      const updated = await updateTicketStatus(ticketId, 'IN_CONSULTATION');
      if (updated) {
        setActiveConsultId(updated.ticket_id);
        setNotifyMsg(`${updated.token_number} marked IN CONSULTATION.`);
      }
      await loadBoard();
    } finally {
      setLoading(false);
    }
  };

  const handleMarkCompleted = async (ticketId: string) => {
    if (!isPresent) return;
    setLoading(true);
    try {
      await updateTicketStatus(ticketId, 'COMPLETED');
      setActiveConsultId((prev) => (prev === ticketId ? null : prev));
      setSelectedTicketId((prev) => (prev === ticketId ? null : prev));
      setNotifyMsg('Consultation completed — RSS queue updated.');
      await loadBoard();
    } finally {
      setLoading(false);
    }
  };

  const handleMarkAbsent = async (ticketId: string) => {
    if (!isPresent) return;
    setLoading(true);
    try {
      await updateTicketStatus(ticketId, 'SKIPPED');
      setActiveConsultId((prev) => (prev === ticketId ? null : prev));
      setSelectedTicketId((prev) => (prev === ticketId ? null : prev));
      setNotifyMsg('Patient marked ABSENT / SKIPPED — #2 promoted');
      await loadBoard();
    } finally {
      setLoading(false);
    }
  };

  const handleRequeueWaiting = async (ticketId: string) => {
    if (!isPresent) return;
    setLoading(true);
    try {
      await updateTicketStatus(ticketId, 'WAITING');
      setActiveConsultId((prev) => (prev === ticketId ? null : prev));
      setNotifyMsg('Patient moved back to WAITING queue.');
      await loadBoard();
    } finally {
      setLoading(false);
    }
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

  const doctorWaitingQueue = showAllPatients
    ? (boardData.waiting_queue || [])
    : (boardData.waiting_queue || []).filter((t: QueueTicket) => ticketMatchesDoctor(t, doctor));
  const nowCallingPatient = (
    showAllPatients
      ? Boolean(boardData.now_calling)
      : ticketMatchesDoctor(boardData.now_calling, doctor)
  )
    ? boardData.now_calling
    : null;
  const inConsultationPatient = !nowCallingPatient && activeConsultId
    ? (boardData.recently_called || []).find(
        (t: QueueTicket) =>
          t.ticket_id === activeConsultId &&
          t.status === 'IN_CONSULTATION' &&
          (showAllPatients || ticketMatchesDoctor(t, doctor))
      ) || null
    : null;
  const currentPatient = nowCallingPatient || inConsultationPatient;

  const allBoardPool: QueueTicket[] = [
    ...(boardData.now_calling ? [boardData.now_calling] : []),
    ...(boardData.active_calls || []),
    ...(boardData.recently_called || []),
    ...doctorWaitingQueue,
    ...(boardData.skipped_no_shows || []),
  ];
  const uniqueAllPatients: QueueTicket[] = Array.from(
    new Map(allBoardPool.map((t) => [t.ticket_id, t])).values()
  );
  const displayedQueueRows: QueueTicket[] = showAllPatients
    ? uniqueAllPatients
    : doctorWaitingQueue;

  const explicitSelectedPatient = selectedTicketId
    ? (uniqueAllPatients.find((t) => t.ticket_id === selectedTicketId) || null)
    : null;
  const inspectedPatient: QueueTicket | null =
    explicitSelectedPatient || currentPatient || doctorWaitingQueue[0] || uniqueAllPatients[0] || null;

  const getSyncBadge = (t: QueueTicket) => {
    const syncedOk = Boolean(t.synced) && Boolean(syncStatus.supabase_connected);
    const label = !syncStatus.supabase_connected
      ? '[LOCAL] Offline'
      : syncedOk
      ? '[CLOUD] Synced'
      : '[SYNC] Pending';
    const color = syncedOk ? '#34c759' : '#ff9f0a';
    const bg = syncedOk ? 'rgba(52, 199, 89, 0.15)' : 'rgba(255, 159, 10, 0.15)';
    return { label, color, bg };
  };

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
          {/* Left: Patient Profile, Clinical Data & Uploaded Documents Drawer */}
          <div
            data-testid="doctor-call-sidebar"
            data-collapsed={callPanelCollapsed ? 'true' : 'false'}
            style={{
              width: callPanelCollapsed ? 58 : 390,
              minWidth: callPanelCollapsed ? 58 : 390,
              borderRight: '1px solid var(--border-color)',
              background: 'var(--bg-card)',
              position: 'relative',
              flexShrink: 0,
              zIndex: 25,
              transition: 'width 0.34s cubic-bezier(0.22, 1, 0.36, 1), min-width 0.34s cubic-bezier(0.22, 1, 0.36, 1)',
            }}
          >
            <DoctorStarMenu
              doctor={doctor}
              doctors={allDoctors}
              departments={allDepartments}
              showAllPatients={showAllPatients}
              onToggleShowAllPatients={toggleShowAllPatients}
              isSyncing={isSyncing}
              disabled={!isPresent}
              compact={callPanelCollapsed}
              onSelectDoctor={handleSwitchDoctor}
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

            {/* Expand / Contract Seam Button (Left-Side Slide Control) */}
            <button
              type="button"
              data-testid="doctor-sidebar-toggle-btn"
              aria-expanded={!callPanelCollapsed}
              aria-label={callPanelCollapsed ? 'Expand Call Panel' : 'Contract Call Panel'}
              title={callPanelCollapsed ? 'Expand Call Next Panel' : 'Contract Call Next Panel (slide left)'}
              onClick={() => setCallPanelCollapsed((v) => !v)}
              style={{
                position: 'absolute',
                top: '50%',
                right: -16,
                transform: 'translateY(-50%)',
                zIndex: 50,
                width: 32,
                height: 64,
                borderRadius: 999,
                background: '#16161d',
                border: '1px solid rgba(217, 22, 54, 0.65)',
                color: '#fff',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
                boxShadow: '0 6px 20px rgba(0,0,0,0.65)',
                transition: 'background 0.2s, border-color 0.2s, transform 0.2s',
              }}
            >
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="#ff6b81"
                strokeWidth="2.6"
                strokeLinecap="round"
                strokeLinejoin="round"
                style={{
                  transform: callPanelCollapsed ? 'rotate(180deg)' : 'rotate(0deg)',
                  transition: 'transform 0.32s cubic-bezier(0.22, 1, 0.36, 1)',
                }}
              >
                <polyline points="15 18 9 12 15 6" />
              </svg>
            </button>

            {/* Compact Dock Quick Controls when Slid Shut */}
            <div
              style={{
                position: 'absolute',
                inset: '66px 0 16px 0',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 14,
                opacity: callPanelCollapsed ? 1 : 0,
                transform: callPanelCollapsed ? 'translateX(0)' : 'translateX(-20px)',
                pointerEvents: callPanelCollapsed ? 'auto' : 'none',
                transition: 'opacity 0.24s ease, transform 0.3s cubic-bezier(0.22, 1, 0.36, 1)',
              }}
            >
              <button
                type="button"
                title={`Call Next (${doctorWaitingQueue.length} waiting)`}
                disabled={loading || !isPresent || doctorWaitingQueue.length === 0}
                onClick={handleCallNext}
                style={{
                  width: 38,
                  height: 38,
                  borderRadius: '50%',
                  background: '#D91636',
                  border: 'none',
                  color: '#fff',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  cursor: !isPresent || doctorWaitingQueue.length === 0 ? 'not-allowed' : 'pointer',
                  opacity: loading || !isPresent || doctorWaitingQueue.length === 0 ? 0.4 : 1,
                }}
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
                  <polygon points="5 3 19 12 5 21 5 3" />
                </svg>
              </button>
              <span
                style={{
                  fontFamily: "'Space Grotesk'",
                  fontSize: 11,
                  fontWeight: 800,
                  color: '#bbb',
                  background: 'rgba(255,255,255,0.06)',
                  padding: '3px 7px',
                  borderRadius: 999,
                }}
              >
                {doctorWaitingQueue.length}
              </span>
            </div>

            {/* Full Patient Profile & Documents Panel */}
            <div style={{ position: 'absolute', inset: 0, overflow: 'hidden', pointerEvents: callPanelCollapsed ? 'none' : 'auto' }}>
              <div
                style={{
                  width: 390,
                  height: '100%',
                  display: 'flex',
                  flexDirection: 'column',
                  padding: '58px 18px 18px',
                  overflowY: 'auto',
                  textAlign: 'left',
                  gap: 14,
                  transform: callPanelCollapsed ? 'translateX(-100%)' : 'translateX(0)',
                  opacity: callPanelCollapsed ? 0 : 1,
                  transition: 'transform 0.34s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.24s ease',
                }}
              >
                {/* Compact Action Row */}
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <button
                    onClick={handleCallNext}
                    disabled={loading || !isPresent || doctorWaitingQueue.length === 0}
                    style={{
                      flex: 1,
                      padding: '11px 14px',
                      background: '#D91636',
                      color: '#fff',
                      border: 'none',
                      fontFamily: "'Space Grotesk'",
                      borderRadius: 8,
                      fontSize: 13,
                      fontWeight: 800,
                      letterSpacing: '.08em',
                      cursor: !isPresent || doctorWaitingQueue.length === 0 ? 'not-allowed' : 'pointer',
                      opacity: loading || !isPresent || doctorWaitingQueue.length === 0 ? 0.45 : 1,
                    }}
                  >
                    {loading ? 'CALLING...' : `CALL NEXT (${doctorWaitingQueue.length})`}
                  </button>
                  <button
                    type="button"
                    data-testid="doctor-ai-chat-trigger"
                    disabled={!isPresent}
                    onClick={() => {
                      if (isPresent) setAiChatOpen(true);
                    }}
                    title="Open Qwen AI Chat with patient docs & live DB"
                    style={{
                      padding: '11px 12px',
                      background: 'rgba(56, 151, 255, 0.14)',
                      border: '1px solid rgba(56, 151, 255, 0.55)',
                      borderRadius: 8,
                      color: '#9ad3ff',
                      fontFamily: "'Space Grotesk'",
                      fontSize: 12,
                      fontWeight: 800,
                      letterSpacing: '.06em',
                      cursor: !isPresent ? 'not-allowed' : 'pointer',
                      opacity: !isPresent ? 0.4 : 1,
                      whiteSpace: 'nowrap',
                    }}
                  >
                    QWEN
                  </button>
                </div>

                {/* Patient Profile, Data & Uploaded Documents */}
                {inspectedPatient ? (() => {
                  const p = inspectedPatient;
                  const docsList = Array.isArray(p.attached_docs) ? p.attached_docs : [];
                  const syncBadge = getSyncBadge(p);
                  const isActiveCall = currentPatient?.ticket_id === p.ticket_id;
                  const statusLabel = p.status === 'NOW_CALLING'
                    ? 'NOW CALLING'
                    : p.status === 'IN_CONSULTATION'
                    ? 'IN CONSULTATION'
                    : explicitSelectedPatient
                    ? 'SELECTED PATIENT'
                    : 'NEXT IN QUEUE';
                  const statusColor = p.status === 'NOW_CALLING'
                    ? '#D91636'
                    : p.status === 'IN_CONSULTATION'
                    ? '#34c759'
                    : '#7cc4ff';
                  const apiOrigin = getApiBase().replace(/\/api\/v1\/?$/, '');
                  const receiptPdfUrl = `${apiOrigin}/api/v1/doctors/receipt/${encodeURIComponent(p.ticket_id)}/pdf`;
                  const receiptQrUrl = `${apiOrigin}/api/v1/queue/ticket/${encodeURIComponent(p.ticket_id)}/receipt-image`;
                  const ocrSymptoms = Array.from(new Set(docsList.flatMap((d) => d.scan_meta?.symptoms || []))).filter(Boolean);
                  const ocrMeds = Array.from(new Set(docsList.flatMap((d) => d.scan_meta?.medications || []))).filter(Boolean);

                  return (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                      <div style={{
                        padding: 14,
                        borderRadius: 10,
                        background: 'var(--bg-main)',
                        border: '1px solid var(--border-color)',
                      }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 6 }}>
                          <span style={{
                            fontFamily: "'Space Grotesk'",
                            fontSize: 10.5,
                            fontWeight: 800,
                            letterSpacing: '.1em',
                            color: statusColor,
                            textTransform: 'uppercase',
                          }}>
                            {statusLabel}
                          </span>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                            {(isActiveCall || p.status === 'NOW_CALLING' || p.status === 'IN_CONSULTATION') && (
                              <div
                                style={{
                                  display: 'inline-flex',
                                  borderRadius: 7,
                                  overflow: 'hidden',
                                  border: '1px solid rgba(255,255,255,0.16)',
                                  background: 'var(--bg-input)',
                                }}
                              >
                                <button
                                  type="button"
                                  disabled={loading || !isPresent}
                                  onClick={() => handleMarkAbsent(p.ticket_id)}
                                  title="Mark Absent / Skip"
                                  style={{
                                    padding: '4px 12px',
                                    border: 'none',
                                    borderRight: '1px solid rgba(255,255,255,0.14)',
                                    background: 'rgba(255,59,48,0.18)',
                                    color: '#ff6b63',
                                    fontFamily: "'Space Grotesk'",
                                    fontSize: 11.5,
                                    fontWeight: 800,
                                    cursor: loading || !isPresent ? 'not-allowed' : 'pointer',
                                  }}
                                >
                                  A
                                </button>
                                <button
                                  type="button"
                                  disabled={loading || !isPresent || p.status === 'IN_CONSULTATION'}
                                  onClick={() => handleMarkPresent(p.ticket_id)}
                                  title={p.status === 'IN_CONSULTATION' ? 'Patient Present (In Consultation)' : 'Mark Present'}
                                  style={{
                                    padding: '4px 12px',
                                    border: 'none',
                                    background: p.status === 'IN_CONSULTATION' ? '#34c759' : 'rgba(52,199,89,0.18)',
                                    color: p.status === 'IN_CONSULTATION' ? '#041b0b' : '#34c759',
                                    fontFamily: "'Space Grotesk'",
                                    fontSize: 11.5,
                                    fontWeight: 800,
                                    cursor: loading || !isPresent || p.status === 'IN_CONSULTATION' ? 'not-allowed' : 'pointer',
                                  }}
                                >
                                  P
                                </button>
                              </div>
                            )}
                            {explicitSelectedPatient && currentPatient && explicitSelectedPatient.ticket_id !== currentPatient.ticket_id && (
                              <button
                                type="button"
                                onClick={() => setSelectedTicketId(null)}
                                style={{
                                  padding: '3px 8px',
                                  borderRadius: 6,
                                  background: 'rgba(255,255,255,0.06)',
                                  border: '1px solid rgba(255,255,255,0.16)',
                                  color: '#ddd',
                                  fontSize: 10.5,
                                  fontWeight: 700,
                                  cursor: 'pointer',
                                }}
                              >
                                Back to Active
                              </button>
                            )}
                          </div>
                        </div>

                        <h2 style={{ fontFamily: "'Bebas Neue'", fontSize: 28, letterSpacing: '.04em', lineHeight: 1.05, color: '#fff' }}>
                          {p.patient_name || 'Patient'}
                        </h2>

                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 8 }}>
                          <span style={{ fontSize: 12, fontWeight: 800, padding: '3px 8px', borderRadius: 5, background: 'var(--bg-input)', border: '1px solid var(--border-color)' }}>
                            {p.token_number}
                          </span>
                          <span style={{
                            fontSize: 11, fontWeight: 800, padding: '3px 8px', borderRadius: 5,
                            background: p.priority_level === 'EMERGENCY' ? 'rgba(255,59,48,0.18)' : 'rgba(255,255,255,0.06)',
                            color: p.priority_level === 'EMERGENCY' ? '#ff6b63' : '#d4d4d8',
                            border: '1px solid var(--border-color)',
                          }}>
                            {p.priority_level}
                          </span>
                          <span style={{
                            fontSize: 11, fontWeight: 700, padding: '3px 8px', borderRadius: 5,
                            background: syncBadge.bg, color: syncBadge.color, border: `1px solid ${syncBadge.color}`,
                          }}>
                            {syncBadge.label}
                          </span>
                        </div>

                        {/* Patient Data Grid */}
                        <div style={{
                          display: 'grid',
                          gridTemplateColumns: '1fr 1fr',
                          gap: 8,
                          marginTop: 12,
                          paddingTop: 10,
                          borderTop: '1px solid var(--border-color)',
                          fontFamily: "'Space Grotesk'",
                          fontSize: 12,
                        }}>
                          <div>
                            <div style={{ fontSize: 10, color: 'var(--text-secondary)', textTransform: 'uppercase' }}>Age / Gender</div>
                            <div style={{ fontWeight: 700, color: '#f1f5f9', marginTop: 2 }}>
                              {[p.patient_age ? `${p.patient_age} yrs` : null, p.patient_gender || null].filter(Boolean).join(' • ') || '—'}
                            </div>
                          </div>
                          <div>
                            <div style={{ fontSize: 10, color: 'var(--text-secondary)', textTransform: 'uppercase' }}>Phone</div>
                            <div style={{ fontWeight: 700, color: '#f1f5f9', marginTop: 2 }}>{p.patient_phone || '—'}</div>
                          </div>
                          <div>
                            <div style={{ fontSize: 10, color: 'var(--text-secondary)', textTransform: 'uppercase' }}>Dept / Room</div>
                            <div style={{ fontWeight: 700, color: '#7cc4ff', marginTop: 2 }}>
                              {p.department_name || 'General'} • {p.room_number || 'Room'}
                            </div>
                          </div>
                          <div>
                            <div style={{ fontSize: 10, color: 'var(--text-secondary)', textTransform: 'uppercase' }}>Fee / Wait</div>
                            <div style={{ fontWeight: 700, color: '#f1f5f9', marginTop: 2 }}>
                              Rs. {Number(p.total_fee || 0)} • {p.estimated_call_time || '—'}
                            </div>
                          </div>
                        </div>

                        {(p.extra_notes || p.promotion_note || p.diagnosis || p.prescription || p.doctor_notes || ocrSymptoms.length > 0 || ocrMeds.length > 0 || (p.combos_selected && p.combos_selected.length > 0)) && (
                          <div style={{
                            marginTop: 10,
                            paddingTop: 10,
                            borderTop: '1px solid var(--border-color)',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 5,
                            fontFamily: "'Space Grotesk'",
                            fontSize: 12,
                          }}>
                            {p.extra_notes && (
                              <div style={{ color: '#7dd3fc' }}>
                                <strong>Extra Notes:</strong> {p.extra_notes}
                              </div>
                            )}
                            {p.promotion_note && <div style={{ color: '#fbbf24' }}>{p.promotion_note}</div>}
                            {p.combos_selected && p.combos_selected.length > 0 && (
                              <div style={{ color: '#cbd5e1' }}><strong>Packages:</strong> {p.combos_selected.join(', ')}</div>
                            )}
                            {ocrSymptoms.length > 0 && (
                              <div style={{ color: '#cbd5e1' }}><strong>Symptoms:</strong> {ocrSymptoms.join(', ')}</div>
                            )}
                            {ocrMeds.length > 0 && (
                              <div style={{ color: '#cbd5e1' }}><strong>Meds:</strong> {ocrMeds.join(', ')}</div>
                            )}
                            {p.diagnosis && <div style={{ color: '#cbd5e1' }}><strong>Diagnosis:</strong> {p.diagnosis}</div>}
                            {p.prescription && <div style={{ color: '#cbd5e1' }}><strong>Rx:</strong> {p.prescription}</div>}
                            {p.doctor_notes && <div style={{ color: '#cbd5e1' }}><strong>Notes:</strong> {p.doctor_notes}</div>}
                          </div>
                        )}

                        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 12 }}>
                          {p.status === 'WAITING' && !isActiveCall && (
                            <button
                              type="button"
                              disabled={loading || !isPresent}
                              onClick={() => handleCallSpecific(p.ticket_id)}
                              style={{
                                flex: 1,
                                minWidth: 120,
                                padding: '8px 10px',
                                borderRadius: 6,
                                background: 'rgba(217, 22, 54, 0.16)',
                                border: '1px solid rgba(217, 22, 54, 0.55)',
                                color: '#ff8da1',
                                fontFamily: "'Space Grotesk'",
                                fontSize: 11.5,
                                fontWeight: 800,
                                letterSpacing: '.06em',
                                cursor: !isPresent || loading ? 'not-allowed' : 'pointer',
                              }}
                            >
                              CALL THIS PATIENT
                            </button>
                          )}
                          {(p.status === 'NOW_CALLING' || p.status === 'WAITING') && (
                            <button
                              type="button"
                              disabled={loading || !isPresent}
                              onClick={() => handleMarkPresent(p.ticket_id)}
                              style={{
                                flex: 1,
                                minWidth: 100,
                                padding: '8px 10px',
                                borderRadius: 6,
                                background: 'rgba(52, 199, 89, 0.16)',
                                border: '1px solid rgba(52, 199, 89, 0.5)',
                                color: '#34c759',
                                fontFamily: "'Space Grotesk'",
                                fontSize: 11.5,
                                fontWeight: 800,
                                cursor: !isPresent || loading ? 'not-allowed' : 'pointer',
                              }}
                            >
                              IN CONSULT
                            </button>
                          )}
                          {(p.status === 'IN_CONSULTATION' || p.status === 'NOW_CALLING') && (
                            <button
                              type="button"
                              disabled={loading || !isPresent}
                              onClick={() => handleMarkCompleted(p.ticket_id)}
                              style={{
                                flex: 1,
                                minWidth: 100,
                                padding: '8px 10px',
                                borderRadius: 6,
                                background: 'rgba(56, 151, 255, 0.16)',
                                border: '1px solid rgba(56, 151, 255, 0.5)',
                                color: '#7dd3fc',
                                fontFamily: "'Space Grotesk'",
                                fontSize: 11.5,
                                fontWeight: 800,
                                cursor: !isPresent || loading ? 'not-allowed' : 'pointer',
                              }}
                            >
                              COMPLETE
                            </button>
                          )}
                          {(p.status === 'SKIPPED' || p.status === 'REJECTED' || p.status === 'IN_CONSULTATION') && (
                            <button
                              type="button"
                              disabled={loading || !isPresent}
                              onClick={() => handleRequeueWaiting(p.ticket_id)}
                              style={{
                                flex: 1,
                                minWidth: 100,
                                padding: '8px 10px',
                                borderRadius: 6,
                                background: 'rgba(255, 214, 10, 0.14)',
                                border: '1px solid rgba(255, 214, 10, 0.45)',
                                color: '#ffd60a',
                                fontFamily: "'Space Grotesk'",
                                fontSize: 11.5,
                                fontWeight: 800,
                                cursor: !isPresent || loading ? 'not-allowed' : 'pointer',
                              }}
                            >
                              REQUEUE
                            </button>
                          )}
                        </div>
                      </div>

                      {/* Documents & Receipts Section in Left Panel */}
                      <div style={{
                        padding: 14,
                        borderRadius: 10,
                        background: 'var(--bg-main)',
                        border: '1px solid var(--border-color)',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 10,
                      }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                          <span style={{ fontFamily: "'Space Grotesk'", fontSize: 11.5, fontWeight: 800, color: '#7cc4ff', letterSpacing: '.08em', textTransform: 'uppercase' }}>
                            Patient Documents ({docsList.length})
                          </span>
                          <div style={{ display: 'flex', gap: 6 }}>
                            <a
                              href={receiptPdfUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              style={{ fontSize: 10.5, fontWeight: 700, padding: '2px 7px', borderRadius: 4, background: 'var(--bg-card)', border: '1px solid var(--border-color)', color: '#e2e8f0', textDecoration: 'none' }}
                            >
                              Receipt PDF
                            </a>
                            <a
                              href={receiptQrUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              style={{ fontSize: 10.5, fontWeight: 700, padding: '2px 7px', borderRadius: 4, background: 'var(--bg-card)', border: '1px solid var(--border-color)', color: '#e2e8f0', textDecoration: 'none' }}
                            >
                              QR Card
                            </a>
                          </div>
                        </div>

                        {docsList.length > 0 ? (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                            {docsList.map((doc, idx) => {
                              const docUrl = resolveDocUrl(doc);
                              const isImg = isImageDoc(doc);
                              const meta = doc.scan_meta;
                              const vitalsPairs = meta?.vitals
                                ? Object.entries(meta.vitals).filter(([, v]) => v !== null && v !== undefined && String(v).trim() !== '').slice(0, 3)
                                : [];
                              return (
                                <div
                                  key={`${doc.name}-${idx}`}
                                  style={{
                                    display: 'flex',
                                    gap: 10,
                                    padding: 9,
                                    borderRadius: 8,
                                    background: 'var(--bg-card)',
                                    border: '1px solid var(--border-color)',
                                    alignItems: 'flex-start',
                                  }}
                                >
                                  {isImg && docUrl ? (
                                    <button
                                      type="button"
                                      onClick={() => isPresent && setPreviewDoc({ name: doc.name, src: docUrl, meta })}
                                      style={{
                                        width: 48,
                                        height: 48,
                                        flexShrink: 0,
                                        padding: 0,
                                        borderRadius: 5,
                                        overflow: 'hidden',
                                        border: '1px solid var(--border-color)',
                                        background: '#000',
                                        cursor: !isPresent ? 'not-allowed' : 'pointer',
                                      }}
                                    >
                                      <img src={docUrl} alt={doc.name} style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }} />
                                    </button>
                                  ) : (
                                    <div style={{
                                      width: 48,
                                      height: 48,
                                      flexShrink: 0,
                                      borderRadius: 5,
                                      border: '1px solid var(--border-color)',
                                      background: 'rgba(56, 151, 255, 0.12)',
                                      color: '#7cc4ff',
                                      display: 'flex',
                                      alignItems: 'center',
                                      justifyContent: 'center',
                                      fontSize: 10.5,
                                      fontWeight: 800,
                                    }}>
                                      {/\.pdf$/i.test(doc.name) ? 'PDF' : 'DOC'}
                                    </div>
                                  )}
                                  <div style={{ flex: 1, minWidth: 0 }}>
                                    <div style={{ fontSize: 12.5, fontWeight: 700, color: '#fff', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                      {doc.name}
                                    </div>
                                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 4 }}>
                                      {meta?.document_type && (
                                        <span style={{ fontSize: 10, padding: '1px 5px', borderRadius: 4, background: 'rgba(255,255,255,0.08)', color: '#e5e7eb' }}>
                                          {meta.document_type}
                                        </span>
                                      )}
                                      {vitalsPairs.map(([vk, vv]) => (
                                        <span key={vk} style={{ fontSize: 10, padding: '1px 5px', borderRadius: 4, background: 'rgba(251,191,36,0.14)', color: '#fbbf24' }}>
                                          {vk.toUpperCase()}: {String(vv)}
                                        </span>
                                      ))}
                                    </div>
                                    <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
                                      {docUrl && (
                                        <button
                                          type="button"
                                          disabled={!isPresent}
                                          onClick={() => isPresent && setPreviewDoc({ name: doc.name, src: docUrl, meta })}
                                          style={{
                                            padding: '2px 7px',
                                            borderRadius: 4,
                                            border: '1px solid rgba(56,151,255,0.5)',
                                            background: 'rgba(56,151,255,0.14)',
                                            color: '#7cc4ff',
                                            fontSize: 10.5,
                                            fontWeight: 700,
                                            cursor: !isPresent ? 'not-allowed' : 'pointer',
                                          }}
                                        >
                                          Inspect
                                        </button>
                                      )}
                                      {docUrl && (
                                        <a
                                          href={docUrl}
                                          target="_blank"
                                          rel="noopener noreferrer"
                                          style={{
                                            padding: '2px 7px',
                                            borderRadius: 4,
                                            border: '1px solid var(--border-color)',
                                            background: 'var(--bg-input)',
                                            color: 'var(--text-primary)',
                                            fontSize: 10.5,
                                            fontWeight: 700,
                                            textDecoration: 'none',
                                          }}
                                        >
                                          Open
                                        </a>
                                      )}
                                    </div>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        ) : (
                          <p style={{ fontSize: 12, color: 'var(--text-secondary)', margin: 0 }}>
                            No uploaded medical files attached for this visit.
                          </p>
                        )}
                      </div>

                      {(isActiveCall || p.status === 'NOW_CALLING' || p.status === 'IN_CONSULTATION') && (
                        <button
                          type="button"
                          disabled={loading || !isPresent}
                          onClick={() => handleMarkCompleted(p.ticket_id)}
                          style={{
                            width: '100%',
                            padding: '13px 16px',
                            borderRadius: 10,
                            border: 'none',
                            background: '#34c759',
                            color: '#041b0b',
                            fontFamily: "'Space Grotesk'",
                            fontSize: 13.5,
                            fontWeight: 800,
                            letterSpacing: '.1em',
                            textTransform: 'uppercase',
                            cursor: loading || !isPresent ? 'not-allowed' : 'pointer',
                            boxShadow: '0 6px 20px rgba(52, 199, 89, 0.25)',
                          }}
                        >
                          COMPLETE ✓
                        </button>
                      )}

                      {notifyMsg && (
                        <div style={{ padding: '8px 12px', background: 'rgba(217,22,54,0.1)', border: '1px solid rgba(217,22,54,0.3)', borderRadius: 6, fontFamily: "'Space Grotesk'", fontSize: 12, color: '#ff8da1' }}>
                          {notifyMsg}
                        </div>
                      )}
                    </div>
                  );
                })() : (
                  <div style={{
                    padding: 20,
                    borderRadius: 10,
                    background: 'var(--bg-main)',
                    border: '1px solid var(--border-color)',
                    color: 'var(--text-secondary)',
                    fontFamily: "'Space Grotesk'",
                    fontSize: 13,
                    textAlign: 'center',
                  }}>
                    No patients waiting or in consultation right now.
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Right: Upcoming Queue (actions live on left sidebar) */}
          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
            {/* Compact Top Status Strip */}
            <div style={{ padding: '14px 28px', borderBottom: '1px solid var(--border-color)', background: 'var(--bg-card)' }}>
              {currentPatient ? (
                <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                  <span style={{
                    fontFamily: "'Space Grotesk'",
                    fontSize: 11.5,
                    fontWeight: 800,
                    letterSpacing: '.12em',
                    color: currentPatient.status === 'IN_CONSULTATION' ? '#34c759' : '#D91636',
                    textTransform: 'uppercase',
                  }}>
                    {currentPatient.status === 'IN_CONSULTATION' ? 'IN CONSULTATION' : 'NOW CALLING'}
                  </span>
                  <span style={{ fontFamily: "'Bebas Neue'", fontSize: 26, letterSpacing: '.04em', lineHeight: 1 }}>
                    {currentPatient.patient_name}
                  </span>
                  <span style={{ fontFamily: "'Space Grotesk'", fontSize: 13, fontWeight: 700, padding: '3px 9px', background: 'var(--bg-input)', border: '1px solid var(--border-color)', borderRadius: 4 }}>
                    {currentPatient.token_number}
                  </span>
                  {currentPatient.status === 'NOW_CALLING' && (
                    <>
                      <span style={{
                        fontFamily: "'Space Grotesk'", fontSize: 12, fontWeight: 700, padding: '3px 8px',
                        background: 'rgba(255,255,255,0.08)', border: '1px solid rgba(255,255,255,0.2)',
                        color: '#fff', borderRadius: 4,
                      }}>
                        CALL {currentPatient.call_attempts || 1}/{currentPatient.max_calls || 50}
                      </span>
                      <span style={{
                        fontFamily: "'Space Grotesk'", fontSize: 12, fontWeight: 700, padding: '3px 8px',
                        background: timerSeconds <= 60 ? 'rgba(255,59,48,0.2)' : 'rgba(217,22,54,0.1)',
                        border: `1px solid ${timerSeconds <= 60 ? '#ff3b30' : '#D91636'}`,
                        color: timerSeconds <= 60 ? '#ff3b30' : '#D91636', borderRadius: 4,
                      }}>
                        {formatTimer(currentPatient.next_call_in_seconds ?? timerSeconds)}
                      </span>
                    </>
                  )}
                </div>
              ) : (
                <p style={{ fontFamily: "'Space Grotesk'", fontSize: 14, color: 'var(--text-secondary)', margin: 0 }}>
                  No patient currently in consultation. Click any row below to inspect their profile &amp; documents on the left.
                </p>
              )}
            </div>

            {/* Queue Table */}
            <div style={{ flex: queueCollapsed ? '0 0 auto' : 1, overflow: 'auto', padding: '0 28px 28px', transition: 'flex 0.25s ease' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '20px 0 12px', borderBottom: '1px solid var(--border-color)', gap: 12, flexWrap: 'wrap' }}>
                <span style={{ fontFamily: "'Space Grotesk'", fontSize: 'clamp(15px, 1.6vw, 19px)', fontWeight: 700, letterSpacing: '.05em' }}>
                  {showAllPatients ? 'ALL HOSPITAL PATIENTS' : 'UPCOMING QUEUE'}
                </span>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <select
                    data-testid="doctor-patient-scope-select"
                    aria-label="Patient View Selector"
                    value={showAllPatients ? 'all' : 'doctor'}
                    onChange={(e) => toggleShowAllPatients(e.target.value === 'all')}
                    style={{
                      padding: '5px 10px',
                      borderRadius: 8,
                      background: showAllPatients ? 'rgba(56, 151, 255, 0.16)' : 'var(--bg-card)',
                      border: `1px solid ${showAllPatients ? 'rgba(100, 210, 255, 0.55)' : 'var(--border-color)'}`,
                      color: showAllPatients ? '#7dd3fc' : 'var(--text-primary)',
                      fontFamily: "'Space Grotesk'",
                      fontSize: 12,
                      fontWeight: 700,
                      cursor: 'pointer',
                      outline: 'none',
                    }}
                  >
                    <option value="doctor">My Doctor Queue</option>
                    <option value="all">Show All Patients (All Doctors)</option>
                  </select>
                  <span style={{ fontFamily: "'Space Grotesk'", fontSize: 'clamp(13px, 1.3vw, 17px)', color: 'var(--text-secondary)', padding: '3px 10px', background: 'var(--bg-card)', border: '1px solid var(--border-color)', borderRadius: 12 }}>
                    {showAllPatients ? `${displayedQueueRows.length} total` : `${doctorWaitingQueue.length} waiting`}
                  </span>
                  <button
                    type="button"
                    data-testid="doctor-queue-toggle-btn"
                    onClick={() => setQueueCollapsed((v) => !v)}
                    aria-expanded={!queueCollapsed}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 5,
                      padding: '4px 10px',
                      borderRadius: 8,
                      background: 'rgba(255,255,255,0.05)',
                      border: '1px solid rgba(255,255,255,0.14)',
                      color: '#ddd',
                      fontFamily: "'Space Grotesk'",
                      fontSize: 11,
                      fontWeight: 700,
                      letterSpacing: '.05em',
                      cursor: 'pointer',
                    }}
                  >
                    <svg
                      width="13"
                      height="13"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2.4"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      style={{
                        transform: queueCollapsed ? 'rotate(180deg)' : 'rotate(0deg)',
                        transition: 'transform 0.25s ease',
                      }}
                    >
                      <polyline points="18 15 12 9 6 15" />
                    </svg>
                    <span>{queueCollapsed ? 'EXPAND QUEUE' : 'CONTRACT QUEUE'}</span>
                  </button>
                </div>
              </div>

              <div
                style={{
                  maxHeight: queueCollapsed ? 0 : 2400,
                  opacity: queueCollapsed ? 0 : 1,
                  overflow: 'hidden',
                  transition: 'max-height 0.34s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.22s ease',
                }}
              >
              <table style={{ width: '100%', borderCollapse: 'collapse', marginTop: 8 }}>
                <thead>
                  <tr>
                    {(showAllPatients
                      ? ['Token', 'Patient', 'Doctor / Dept', 'Status', 'Docs', 'Wait', 'Sync']
                      : ['Token', 'Patient', 'Docs', 'Wait', 'Sync']
                    ).map((h) => (
                      <th key={h} style={{
                        fontFamily: "'Space Grotesk'", fontSize: 'clamp(12px, 1.2vw, 15px)', fontWeight: 700,
                        color: 'var(--text-secondary)', letterSpacing: '.1em',
                        textTransform: 'uppercase', textAlign: 'left',
                        padding: '10px 12px', borderBottom: '1px solid var(--border-color)',
                      }}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {displayedQueueRows.map((t: QueueTicket) => {
                    const isSelectedRow = inspectedPatient?.ticket_id === t.ticket_id;
                    const docCount = Array.isArray(t.attached_docs) ? t.attached_docs.length : 0;
                    const syncBadge = getSyncBadge(t);
                    return (
                      <tr
                        key={t.ticket_id}
                        onClick={() => setSelectedTicketId(t.ticket_id)}
                        title="Click to view patient profile & documents on the left"
                        style={{
                          borderBottom: '1px solid var(--border-color)',
                          cursor: 'pointer',
                          background: isSelectedRow ? 'rgba(56, 151, 255, 0.10)' : 'transparent',
                        }}
                      >
                        <td style={{ padding: '12px', fontFamily: "'Space Grotesk'", fontSize: 'clamp(14px, 1.4vw, 17px)', fontWeight: 700 }}>{t.token_number}</td>
                        <td style={{ padding: '12px', fontFamily: "'Space Grotesk'", fontSize: 'clamp(14px, 1.4vw, 17px)', color: isSelectedRow ? '#fff' : 'var(--text-secondary)' }}>
                          <div>{t.patient_name}</div>
                          {t.extra_notes && (
                            <div style={{ fontSize: 11, color: '#7dd3fc', marginTop: 2 }}>
                              Note: {t.extra_notes}
                            </div>
                          )}
                        </td>
                        {showAllPatients && (
                          <td style={{ padding: '12px', fontFamily: "'Space Grotesk'", fontSize: 12, color: '#cbd5e1' }}>
                            <div style={{ fontWeight: 700 }}>{t.doctor_name || 'Duty Specialist'}</div>
                            <div style={{ fontSize: 11, color: 'var(--text-secondary)' }}>{t.department_name} • {t.room_number}</div>
                          </td>
                        )}
                        {showAllPatients && (
                          <td style={{ padding: '12px', fontFamily: "'Space Grotesk'", fontSize: 11, fontWeight: 800 }}>
                            <span style={{
                              padding: '2px 7px',
                              borderRadius: 5,
                              background: t.status === 'NOW_CALLING' ? 'rgba(217,22,54,0.2)' : t.status === 'IN_CONSULTATION' ? 'rgba(52,199,89,0.2)' : 'rgba(255,255,255,0.08)',
                              color: t.status === 'NOW_CALLING' ? '#ff8da1' : t.status === 'IN_CONSULTATION' ? '#34c759' : '#ffd60a',
                            }}>
                              {t.status}
                            </span>
                          </td>
                        )}
                        <td style={{ padding: '12px', fontFamily: "'Space Grotesk'", fontSize: 12, color: docCount > 0 ? '#7cc4ff' : 'var(--text-secondary)' }}>
                          {docCount > 0 ? `${docCount} file(s)` : '—'}
                        </td>
                        <td style={{ padding: '12px', fontFamily: "'Space Grotesk'", fontSize: 'clamp(13px, 1.3vw, 16px)', color: 'var(--text-secondary)' }}>{t.estimated_call_time}</td>
                        <td style={{ padding: '12px' }}>
                          <span style={{
                            display: 'inline-flex', alignItems: 'center', gap: 4,
                            padding: '2px 8px', borderRadius: 4, fontSize: 11, fontWeight: 700,
                            background: syncBadge.bg, color: syncBadge.color, border: `1px solid ${syncBadge.color}`,
                          }}>
                            {syncBadge.label}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              </div>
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

      <DoctorAiChatModal
        isOpen={aiChatOpen && isPresent}
        disabled={!isPresent}
        onClose={() => setAiChatOpen(false)}
        doctor={doctor}
        currentPatient={inspectedPatient}
        resolveDocUrl={resolveDocUrl}
        onInspectDoc={(doc) => {
          if (isPresent) setPreviewDoc(doc);
        }}
        onTicketDocsUpdated={() => {
          loadBoard(doctor.id);
        }}
      />
    </>
  );
}

export default DoctorDeskView;
