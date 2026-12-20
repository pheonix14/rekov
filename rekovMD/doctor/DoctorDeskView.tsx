import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  Bot,
  Check,
  ChevronDown,
  ChevronUp,
  ClipboardList,
  Copy,
  FileSignature,
  QrCode,
  RefreshCw,
  User,
  UserCheck,
  UserX,
} from 'lucide-react';
import { AppShell, type RailNavItem } from '@/components/AppShell';
import { ActivityFeedCard } from '@/components/ActivityFeedCard';
import {
  BentoKpiThreeRow,
  CapacityGaugeAndBreakdown,
  DeskIdentityCard,
  FlowAnalyticsCard,
} from '@/components/BentoWidgets';
import { buildReceiptUrl } from '@/components/DigitalTicketCard';
import { Spinner } from '@/components/Spinner';
import {
  api,
  callNextPatient,
  fetchDepartments,
  fetchDoctors,
  fetchQueueBoard,
  fetchSyncStatus,
  getDoctorReceiptPdfUrl,
  triggerSync,
  updateTicketStatus,
} from '@/services/api';
import { clearStaffSession, readStaffSession } from '@/services/auth';
import { buildDeskBentoMetrics, getInitials } from '@/services/bento';
import { useCurrency } from '@/services/currency';
import { isImageDoc, resolveDocUrl } from '@/services/docs';
import { copyToClipboardWithToast, emitToast } from '@/services/toast';
import type { AttachedDocument, Department, Doctor, QueueBoardResponse, QueueTicket } from '@/types';
import { DoctorReceiptScannerPanel } from './DoctorReceiptScannerPanel';
import { DoctorPage2SignOffPanel } from './DoctorPage2SignOffPanel';
import { DoctorStarMenu } from './DoctorStarMenu';
import { DoctorProfileModal } from './DoctorProfileModal';
import DoctorAiChatModal from './DoctorAiChatModal';

interface DoctorDeskViewProps {
  onSignOut?: () => void;
  initialSection?: 'queue' | 'page2';
}

export function DoctorDeskView({ onSignOut, initialSection = 'queue' }: DoctorDeskViewProps) {
  const { formatPrice } = useCurrency();
  const [doctor, setDoctor] = useState<Doctor | null>(null);
  const [allDoctors, setAllDoctors] = useState<Doctor[]>([]);
  const [allDepartments, setAllDepartments] = useState<Department[]>([]);
  const [boardData, setBoardData] = useState<QueueBoardResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [isPresent, setIsPresent] = useState(true);
  const [timerSeconds, setTimerSeconds] = useState(300);
  const [timerActive, setTimerActive] = useState(false);
  const [notifyMsg, setNotifyMsg] = useState('');
  const [qrScannerOpen, setQrScannerOpen] = useState(false);
  const [aiChatOpen, setAiChatOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [activeSection, setActiveSection] = useState<'queue' | 'page2'>(initialSection);

  useEffect(() => {
    setActiveSection(initialSection);
  }, [initialSection]);

  const navigateDoctorSection = useCallback((sec: 'queue' | 'page2', ticketId?: string) => {
    setQrScannerOpen(false);
    setAiChatOpen(false);
    setProfileOpen(false);
    if (ticketId) setSelectedTicketId(ticketId);
    setActiveSection(sec);
    if (typeof window !== 'undefined') {
      const nextHash = sec === 'page2' ? '#/doctor-desk/page2' : '#/doctor-desk';
      if (window.location.hash !== nextHash) {
        window.location.hash = nextHash;
      }
    }
  }, []);
  const [queueCollapsed, setQueueCollapsed] = useState(false);
  const [selectedTicketId, setSelectedTicketId] = useState<string | null>(null);
  const [activeConsultId, setActiveConsultId] = useState<string | null>(null);
  const [showAllPatients, setShowAllPatients] = useState<boolean>(false);
  const showAllPatientsRef = useRef<boolean>(false);
  const [previewDoc, setPreviewDoc] = useState<{ name: string; src: string; meta?: AttachedDocument['scan_meta'] } | null>(null);
  const lastPresenceToggleAtRef = useRef<number>(0);
  const workspaceRef = useRef<HTMLDivElement | null>(null);

  const [syncStatus, setSyncStatus] = useState<any>({
    supabase_connected: true,
    offline_backups_count: 0,
  });
  const [isSyncing, setIsSyncing] = useState(false);
  const [syncFeedback, setSyncFeedback] = useState<string | null>(null);
  const syncTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (syncTimerRef.current !== null) window.clearTimeout(syncTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!previewDoc) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        setPreviewDoc(null);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [previewDoc]);

  const handleSignOut = () => {
    clearStaffSession();
    if (onSignOut) {
      onSignOut();
    } else if (typeof window !== 'undefined') {
      window.location.hash = '#/login';
    }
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
      const data = await fetchQueueBoard(useAll ? undefined : targetDocId || undefined);
      setBoardData(data);
    } catch {}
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
    } catch {}
  };

  const toggleShowAllPatients = (nextVal: boolean) => {
    setShowAllPatients(nextVal);
    showAllPatientsRef.current = nextVal;
    try {
      localStorage.setItem('dd_show_all_patients', nextVal ? 'true' : 'false');
    } catch {}
    void loadBoard(doctor?.id, nextVal);
  };

  const handleSwitchDoctor = (nextDoc: Doctor) => {
    const displayName = `${nextDoc.name}${nextDoc.specialty ? ` (${nextDoc.specialty})` : ''}`;
    try {
      localStorage.setItem('user_id', nextDoc.id);
      localStorage.setItem('user_name', displayName);
      if (nextDoc.department_id) localStorage.setItem('department_id', nextDoc.department_id);
    } catch {}
    setPreviewDoc(null);
    setAiChatOpen(false);
    setQrScannerOpen(false);
    setProfileOpen(false);
    setDoctor({ ...nextDoc, name: displayName });
    applyPresenceState(Boolean(nextDoc.is_available));
  };

  const loadSyncStatus = async () => {
    try {
      const status = await fetchSyncStatus();
      if (status) setSyncStatus(status);
    } catch {}
  };

  const handleManualSync = async () => {
    setIsSyncing(true);
    setSyncFeedback(null);
    try {
      const res = await triggerSync();
      setSyncFeedback(`Synced ${res.synced_in_run || 0} tickets & ${res.total_offline_backups || 0} backup CSV files.`);
      emitToast(`Queue synced (${res.total_offline_backups || 0} CSV files verified)`, 'ok');
      await loadSyncStatus();
      await loadBoard();
    } catch {
      setSyncFeedback('Cloud sync failed; using local CSV snapshot.');
      emitToast('Cloud sync failed; using local CSV snapshot', 'err');
    } finally {
      setIsSyncing(false);
      if (syncTimerRef.current !== null) window.clearTimeout(syncTimerRef.current);
      syncTimerRef.current = window.setTimeout(() => setSyncFeedback(null), 4500);
    }
  };

  useEffect(() => {
    const session = readStaffSession();
    const savedShowAll = typeof window !== 'undefined' && localStorage.getItem('dd_show_all_patients') === 'true';
    setShowAllPatients(savedShowAll);
    showAllPatientsRef.current = savedShowAll;

    if (!session || session.role !== 'DOCTOR' || !session.userId) {
      handleSignOut();
      return;
    }

    setDoctor({
      id: session.userId,
      name: session.userName || 'Doctor',
      department_id: '',
      specialty: '',
      room_number: '',
      is_available: true,
      estimated_wait_minutes: 0,
      consultation_fee: 0,
      rating: 0,
      experience_years: 0,
    });
    syncDoctorFromList(session.userId, session.userName);
    loadBoard(session.userId, savedShowAll);
  }, []);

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
    if (!timerActive || !isPresent) return;
    const interval = setInterval(() => {
      setTimerSeconds((s) => {
        if (s <= 1) {
          setTimerActive(false);
          return 0;
        }
        return s - 1;
      });
    }, 1000);
    return () => clearInterval(interval);
  }, [timerActive, isPresent]);

  const formatTimer = (secs: number) => {
    const m = Math.floor(secs / 60);
    const s = secs % 60;
    return `${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
  };

  const handleCloseScanner = useCallback(() => setQrScannerOpen(false), []);
  const handleCloseProfile = useCallback(() => setProfileOpen(false), []);
  const handleCloseAiChat = useCallback(() => setAiChatOpen(false), []);
  const handleInspectDoc = useCallback(
    (doc: { name: string; src: string; meta?: AttachedDocument['scan_meta'] }) => {
      if (isPresent) setPreviewDoc(doc);
    },
    [isPresent],
  );
  const handleTicketUpdated = useCallback(() => {
    if (doctor?.id) loadBoard(doctor.id);
  }, [doctor?.id]);

  const handleCallNext = async () => {
    if (!doctor || !isPresent) return;
    setLoading(true);
    try {
      const ownWait = (boardData?.waiting_queue || []).find((t) => ticketMatchesDoctor(t, doctor));
      const fallbackTop = showAllPatientsRef.current ? (boardData?.waiting_queue || [])[0] : undefined;
      const targetDocId = ownWait ? doctor.id : fallbackTop?.doctor_id || doctor.id;
      const targetRoom = ownWait ? doctor.room_number || '' : fallbackTop?.room_number || doctor.room_number || '';
      const called = await callNextPatient(targetDocId, targetRoom);
      if (!called) {
        setNotifyMsg('No waiting patient found for next call.');
        await loadBoard(doctor.id);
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
        setNotifyMsg(`${updated.token_number} marked in consultation.`);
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
      setSelectedTicketId(ticketId);
      setNotifyMsg('Consultation completed — add clinical notes & digital signature on Page 2.');
      await loadBoard();
      navigateDoctorSection('page2', ticketId);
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
      setNotifyMsg('Patient marked absent/skipped.');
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
      setNotifyMsg('Patient returned to waiting queue.');
      await loadBoard();
    } finally {
      setLoading(false);
    }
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
          : prev,
      );
      setSyncFeedback(newPresence ? 'Doctor marked PRESENT — desk unlocked.' : null);
      emitToast(newPresence ? 'Doctor marked PRESENT' : 'Doctor marked ABSENT — desk locked', 'info');
    } catch {
      setNotifyMsg('[ERR] Failed to update duty presence.');
    }
  };

  const doctorWaitingQueue = doctor && boardData
    ? showAllPatients
      ? boardData.waiting_queue || []
      : (boardData.waiting_queue || []).filter((t) => ticketMatchesDoctor(t, doctor))
    : [];

  const nowCallingPatient =
    doctor && boardData && (showAllPatients ? Boolean(boardData.now_calling) : ticketMatchesDoctor(boardData.now_calling, doctor))
      ? boardData.now_calling
      : null;

  const inConsultationPatient =
    doctor && boardData && !nowCallingPatient && activeConsultId
      ? (boardData.recently_called || []).find(
          (t) => t.ticket_id === activeConsultId && t.status === 'IN_CONSULTATION' && (showAllPatients || ticketMatchesDoctor(t, doctor)),
        ) || null
      : null;

  const currentPatient = nowCallingPatient || inConsultationPatient;

  const allBoardPool: QueueTicket[] = boardData
    ? [
        ...(boardData.now_calling ? [boardData.now_calling] : []),
        ...(boardData.active_calls || []),
        ...(boardData.recently_called || []),
        ...doctorWaitingQueue,
        ...(boardData.skipped_no_shows || []),
      ]
    : [];

  const uniqueAllPatients: QueueTicket[] = Array.from(new Map(allBoardPool.map((t) => [t.ticket_id, t])).values());
  const displayedQueueRows: QueueTicket[] = showAllPatients ? uniqueAllPatients : doctorWaitingQueue;

  const explicitSelectedPatient = selectedTicketId ? uniqueAllPatients.find((t) => t.ticket_id === selectedTicketId) || null : null;
  const inspectedPatient: QueueTicket | null =
    explicitSelectedPatient || currentPatient || doctorWaitingQueue[0] || uniqueAllPatients[0] || null;

  const bentoMetrics = buildDeskBentoMetrics(uniqueAllPatients, {
    ...syncStatus,
    total_tickets: uniqueAllPatients.length,
    synced_count: uniqueAllPatients.filter((t) => Boolean(t.synced)).length,
  });

  const navItems: RailNavItem[] = [
    { id: 'queue', label: 'Queue Workspace', shortLabel: 'Queue', icon: <ClipboardList size={18} strokeWidth={1.6} />, badge: doctorWaitingQueue.length },
    { id: 'page2', label: 'Page 2 · Sign-Off', shortLabel: 'Page 2', icon: <FileSignature size={18} strokeWidth={1.6} />, disabled: !isPresent },
    { id: 'scanner', label: 'QR Receipt Scanner', shortLabel: 'QR Scan', icon: <QrCode size={18} strokeWidth={1.6} />, disabled: !isPresent },
    { id: 'copilot', label: 'Ask Agent', shortLabel: 'Agent', icon: <Bot size={18} strokeWidth={1.6} />, disabled: !isPresent },
    { id: 'profile', label: 'Doctor Profile', shortLabel: 'Profile', icon: <User size={18} strokeWidth={1.6} />, disabled: !isPresent },
    { id: 'switch', label: 'Switch Account', shortLabel: 'Switch', icon: <ArrowLeftRight size={18} strokeWidth={1.6} /> },
  ];

  const activeNav = qrScannerOpen ? 'scanner' : aiChatOpen ? 'copilot' : profileOpen ? 'profile' : activeSection;

  const handleSelectNav = (id: string) => {
    if (id === 'queue') {
      navigateDoctorSection('queue');
    } else if (id === 'page2' && isPresent) {
      navigateDoctorSection('page2');
    } else if (id === 'scanner' && isPresent) {
      setQrScannerOpen(true);
    } else if (id === 'copilot' && isPresent) {
      setAiChatOpen(true);
    } else if (id === 'profile' && isPresent) {
      setProfileOpen(true);
    } else if (id === 'switch') {
      handleSignOut();
    }
  };

  if (!doctor || !boardData) {
    return (
      <div className="rmd-login-wrap">
        <div className="rmd-card" style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '22px 26px' }}>
          <Spinner size="md" label="Loading rekovMD Doctor Desk..." />
        </div>
      </div>
    );
  }

  return (
    <AppShell
      roleLabel="Doctor"
      title={doctor.name}
      subtitle={doctor.room_number ? `${doctor.room_number} · Fluid Graffiti · Clinical Consultation` : 'Fluid Graffiti · Clinical Consultation'}
      navItems={navItems}
      activeNav={activeNav}
      onSelectNav={handleSelectNav}
      promoActionLabel={isSyncing ? 'Syncing CSV...' : 'Sync CSV Engine'}
      promoActionLoading={isSyncing}
      onPromoAction={handleManualSync}
      engineOnline={Boolean(syncStatus.supabase_connected)}
      engineLabel={syncStatus.supabase_connected ? `FLUID GRAFFITI · ${doctor.id} · LIVE` : `FLUID GRAFFITI · ${doctor.id} · OFFLINE`}
      commandActions={[
        {
          id: 'doc:presence',
          label: isPresent ? 'Mark Doctor ABSENT' : 'Mark Doctor PRESENT',
          hint: 'Status',
          onRun: togglePresence,
        },
        {
          id: 'doc:sync',
          label: 'Manual Sync & CSV Refresh',
          hint: 'Sync',
          onRun: handleManualSync,
        },
      ]}
      onSignOut={handleSignOut}
      statusChips={
        <>
          <span className={`rmd-badge ${syncStatus.supabase_connected ? 'rmd-badge-green' : 'rmd-badge-muted'}`}>
            <span className={syncStatus.supabase_connected ? 'rmd-dot-live' : 'rmd-dot-offline'} aria-hidden="true" />
            <span>{syncStatus.supabase_connected ? 'Cloud Online' : 'Offline Mode'}</span>
          </span>
          <span className="rmd-badge rmd-badge-muted rmd-num">
            Backup: {syncStatus.offline_backups_count || 0} CSV
          </span>
        </>
      }
      headerActions={
        <>
          <DoctorStarMenu
            doctor={doctor}
            doctors={allDoctors}
            departments={allDepartments}
            showAllPatients={showAllPatients}
            onToggleShowAllPatients={toggleShowAllPatients}
            isSyncing={isSyncing}
            disabled={!isPresent}
            onSelectDoctor={handleSwitchDoctor}
            onOpenProfile={() => isPresent && setProfileOpen(true)}
            onManualSync={handleManualSync}
            onOpenQrScanner={() => isPresent && setQrScannerOpen(true)}
          />
          <button type="button" onClick={handleManualSync} disabled={isSyncing} className="rmd-btn rmd-btn-sm">
            {isSyncing ? <Spinner size="xs" /> : <RefreshCw size={13} strokeWidth={1.7} />}
            <span>{isSyncing ? 'Syncing...' : 'Sync'}</span>
          </button>
          <button
            type="button"
            data-testid="doctor-presence-toggle"
            onClick={togglePresence}
            className={`rmd-btn rmd-btn-sm ${isPresent ? 'rmd-btn-primary' : ''}`}
          >
            {isPresent ? <UserCheck size={14} strokeWidth={1.7} /> : <UserX size={14} strokeWidth={1.7} />}
            <span>{isPresent ? 'PRESENT' : 'ABSENT'}</span>
          </button>
        </>
      }
    >
      {!isPresent && (
        <div role="status" className="rmd-banner rmd-banner-err">
          <span>[STATUS: DOCTOR ABSENT] Consultation controls are locked. Toggle PRESENT in the top bar to resume.</span>
        </div>
      )}

      {syncFeedback && <div className="rmd-banner rmd-banner-ok">{syncFeedback}</div>}
      {notifyMsg && (
        <div className="rmd-banner rmd-banner-ok">
          <span>{notifyMsg}</span>
        </div>
      )}

      {activeSection === 'page2' ? (
        <DoctorPage2SignOffPanel
          doctor={doctor}
          ticket={inspectedPatient}
          availableTickets={uniqueAllPatients}
          onSelectTicket={(tid) => setSelectedTicketId(tid)}
          onCompleted={() => handleTicketUpdated()}
          onBackToQueue={() => navigateDoctorSection('queue')}
        />
      ) : (
        <>
      {/* MediVERSE / XTREME Bento Dashboard Overview */}
      <div className="rmd-bento-grid" aria-label="Doctor Dashboard Overview">
        <div className="rmd-bento-col">
          <BentoKpiThreeRow
            barCard={{
              title: 'Waiting Queue',
              value: doctorWaitingQueue.length,
              deltaLabel: `${bentoMetrics.completedCount} done`,
              subLabel: showAllPatients ? 'Hospital waiting' : 'Assigned lane',
              bars: bentoMetrics.miniBars,
              loading: loading || isSyncing,
            }}
            donutCard={{
              title: 'Queue Throughput',
              value: uniqueAllPatients.length,
              deltaLabel: `${bentoMetrics.syncPct}% synced`,
              primaryPct: bentoMetrics.completionOrActivePct,
              primaryLabel: 'Active',
              secondaryLabel: 'Skipped',
              loading: isSyncing,
            }}
            lineCard={{
              title: 'Billed Fees',
              value: formatPrice(bentoMetrics.totalFee),
              deltaLabel: `${syncStatus.offline_backups_count || 0} CSV`,
              subLabel: `${bentoMetrics.activeCount} active visits`,
              points: bentoMetrics.sparkPoints,
              loading,
            }}
          />

          <FlowAnalyticsCard
            title={showAllPatients ? 'Hospital Queue Analytics' : 'Clinical Lane Analytics'}
            headlineValue={uniqueAllPatients.length}
            headlineCaption={showAllPatients ? 'Hospital visits loaded across active CSVs' : `Assigned to ${doctor.name}`}
            buckets={bentoMetrics.buckets}
            primaryLegend="Active & Done"
            secondaryLegend="Waiting / Skip"
            rightStats={[
              {
                label: 'Waiting now',
                value: String(doctorWaitingQueue.length),
                delta: showAllPatients ? 'Hospital scope' : 'My lane',
              },
              {
                label: 'Completed',
                value: String(bentoMetrics.completedCount),
                delta: `${bentoMetrics.completionOrActivePct}% retention`,
              },
              {
                label: 'Visit revenue',
                value: formatPrice(bentoMetrics.totalFee),
                delta: syncStatus.supabase_connected ? 'Cloud live' : 'CSV local',
              },
            ]}
            scopeLabel={showAllPatients ? 'Hospital' : 'My Queue'}
            onToggleScope={() => toggleShowAllPatients(!showAllPatients)}
            loading={loading || isSyncing}
          />

          <CapacityGaugeAndBreakdown
            gauge={{
              title: 'Sync & Desk Health',
              subtitle: `${allDepartments.find((d) => d.id === doctor.department_id)?.name || doctor.specialty || 'OPD'} · ${isPresent ? 'Active Duty' : 'Desk Locked'}`,
              percent: bentoMetrics.syncPct,
              centerCaption: `${bentoMetrics.syncPct}% synced`,
              headlineValue: `${bentoMetrics.syncedCount}/${bentoMetrics.totalTickets || 0}`,
              subDelta: syncStatus.supabase_connected ? 'Cloud Online' : 'Offline Mode',
              footnote: 'Real-time Pure-CSV replication health across current consultation tickets.',
              filterLabel: showAllPatients ? 'Hospital' : 'Lane',
            }}
            breakdown={{
              title: 'Department Volume',
              subtitle: 'Queue distribution',
              headlineValue: `${uniqueAllPatients.length} visits`,
              segments: bentoMetrics.segments,
              onSelectSegment: () => {
                if (!showAllPatients) toggleShowAllPatients(true);
              },
            }}
          />
        </div>

        <div className="rmd-bento-col">
          <DeskIdentityCard
            cardTitle="Doctor Identity"
            roleTag={isPresent ? 'PRESENT' : 'ABSENT'}
            holderName={doctor.name}
            cardNumberLabel="DOCTOR ID"
            cardIdToCopy={doctor.id}
            metaRightLabel={doctor.room_number || 'OPD'}
            quickActions={[
              {
                id: 'call-next',
                label: 'Call Next',
                icon: <ClipboardList size={16} strokeWidth={1.7} />,
                disabled: loading || !isPresent,
                loading,
                onClick: handleCallNext,
              },
              {
                id: 'qr-scan',
                label: 'QR Scan',
                icon: <QrCode size={16} strokeWidth={1.7} />,
                disabled: !isPresent,
                onClick: () => setQrScannerOpen(true),
              },
              {
                id: 'ask-assistant',
                label: 'Ask Agent',
                icon: <Bot size={16} strokeWidth={1.7} />,
                disabled: !isPresent,
                onClick: () => setAiChatOpen(true),
              },
              {
                id: 'sync-csv',
                label: 'Sync CSV',
                icon: <RefreshCw size={16} strokeWidth={1.7} />,
                disabled: isSyncing,
                loading: isSyncing,
                onClick: handleManualSync,
              },
            ]}
            quickAvatarsTitle="Quick Select Patient"
            quickAvatars={(doctorWaitingQueue.length > 0 ? doctorWaitingQueue : uniqueAllPatients).slice(0, 6).map((t) => ({
              id: t.ticket_id,
              name: t.patient_name || t.token_number || 'Patient',
              initials: getInitials(t.patient_name || t.token_number || 'PT'),
              subtitle: t.token_number,
              active: inspectedPatient?.ticket_id === t.ticket_id,
              onClick: () => setSelectedTicketId(t.ticket_id),
            }))}
          />

          <ActivityFeedCard
            heading="Last Activity"
            actionLabel={showAllPatients ? 'My Queue' : 'See all'}
            onAction={() => toggleShowAllPatients(!showAllPatients)}
            loading={isSyncing}
            emptyText="No patient tickets active yet."
            items={uniqueAllPatients.slice(0, 5).map((t) => ({
              id: t.ticket_id,
              title: t.patient_name || 'Patient',
              subtitle: `${t.token_number} · ${t.status}`,
              amountLabel: formatPrice(Number(t.total_fee || 0)),
              active: inspectedPatient?.ticket_id === t.ticket_id,
              onClick: () => setSelectedTicketId(t.ticket_id),
            }))}
          />
        </div>
      </div>

      <div
        ref={workspaceRef}
        className="rmd-view-enter"
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))',
          gap: 16,
          alignItems: 'start',
          opacity: isPresent ? 1 : 0.48,
          pointerEvents: isPresent ? 'auto' : 'none',
        }}
      >
        {/* Left: Call Next & Patient Dossier */}
        <section className="rmd-card" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              disabled={loading || !isPresent}
              onClick={handleCallNext}
              className="rmd-btn rmd-btn-primary"
              style={{ flex: 1 }}
            >
              {loading && <Spinner size="xs" />}
              <span>{loading ? 'Calling Next...' : `Call Next Patient (${doctorWaitingQueue.length})`}</span>
            </button>
            <button
              type="button"
              disabled={!isPresent}
              onClick={() => setAiChatOpen(true)}
              className="rmd-btn"
            >
              <Bot size={15} strokeWidth={1.7} />
              <span>Ask Agent</span>
            </button>
          </div>

          {inspectedPatient ? (
            (() => {
              const p = inspectedPatient;
              const isActiveCall = Boolean(currentPatient && currentPatient.ticket_id === p.ticket_id);
              const docsList = Array.isArray(p.attached_docs) ? p.attached_docs : [];
              const firstMeta = docsList.find((d) => d?.scan_meta)?.scan_meta;
              const ocrSymptoms = Array.isArray(firstMeta?.symptoms) ? firstMeta.symptoms : [];
              const ocrMeds = Array.isArray(firstMeta?.medications) ? firstMeta.medications : [];
              const syncedOk = Boolean(p.synced) && Boolean(syncStatus.supabase_connected);

              return (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                  <div className="rmd-card-elevated" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                      <span className={`rmd-badge ${isActiveCall ? 'rmd-badge-green' : 'rmd-badge-muted'}`}>
                        {p.status}
                      </span>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        {(isActiveCall || p.status === 'NOW_CALLING' || p.status === 'IN_CONSULTATION') && (
                          <>
                            <button
                              type="button"
                              disabled={loading || !isPresent}
                              onClick={() => handleMarkAbsent(p.ticket_id)}
                              className="rmd-btn rmd-btn-sm"
                              title="Mark Absent / Skip"
                            >
                              A
                            </button>
                            <button
                              type="button"
                              disabled={loading || !isPresent || p.status === 'IN_CONSULTATION'}
                              onClick={() => handleMarkPresent(p.ticket_id)}
                              className={`rmd-btn rmd-btn-sm ${p.status === 'IN_CONSULTATION' ? 'rmd-btn-primary' : ''}`}
                              title="Mark Present / In Consultation"
                            >
                              P
                            </button>
                          </>
                        )}
                        {explicitSelectedPatient && currentPatient && explicitSelectedPatient.ticket_id !== currentPatient.ticket_id && (
                          <button type="button" onClick={() => setSelectedTicketId(null)} className="rmd-btn rmd-btn-sm">
                            Active Patient
                          </button>
                        )}
                      </div>
                    </div>

                    <h2 className="rmd-page-heading">{p.patient_name || 'Patient'}</h2>

                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                      <button
                        type="button"
                        onClick={() => copyToClipboardWithToast(p.token_number, 'Patient token')}
                        className="rmd-badge rmd-mono"
                        style={{ cursor: 'pointer' }}
                        title="Copy token number"
                      >
                        <span>{p.token_number}</span>
                        <Copy size={10} />
                      </button>
                      <span className="rmd-badge rmd-badge-muted">{p.priority_level}</span>
                      <span className={`rmd-badge ${syncedOk ? 'rmd-badge-green' : 'rmd-badge-muted'}`}>
                        {syncedOk ? 'Cloud Synced' : 'Local CSV'}
                      </span>
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, borderTop: '1px solid var(--md-outline)', paddingTop: 10 }}>
                      <div>
                        <div className="rmd-muted" style={{ fontSize: 11 }}>Age / Gender</div>
                        <div style={{ fontWeight: 500 }}>
                          {[p.patient_age ? `${p.patient_age} yrs` : null, p.patient_gender || null].filter(Boolean).join(' · ') || '—'}
                        </div>
                      </div>
                      <div>
                        <div className="rmd-muted" style={{ fontSize: 11 }}>Phone</div>
                        <div className="rmd-mono" style={{ fontWeight: 500 }}>{p.patient_phone || '—'}</div>
                      </div>
                      <div>
                        <div className="rmd-muted" style={{ fontSize: 11 }}>Department / Room</div>
                        <div style={{ fontWeight: 500 }}>{p.department_name || 'General'} · {p.room_number || 'OPD'}</div>
                      </div>
                      <div>
                        <div className="rmd-muted" style={{ fontSize: 11 }}>Fee / Est. Call</div>
                        <div className="rmd-mono" style={{ fontWeight: 500 }}>
                          {formatPrice(Number(p.total_fee || 0))} · {p.estimated_call_time || '—'}
                        </div>
                      </div>
                    </div>

                    {(p.extra_notes || p.promotion_note || p.diagnosis || p.prescription || p.doctor_notes || ocrSymptoms.length > 0 || ocrMeds.length > 0 || (p.combos_selected && p.combos_selected.length > 0)) && (
                      <div style={{ borderTop: '1px solid var(--md-outline)', paddingTop: 8, display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12.5 }}>
                        {p.extra_notes && <div><strong>Notes:</strong> {p.extra_notes}</div>}
                        {p.promotion_note && <div className="rmd-muted">{p.promotion_note}</div>}
                        {p.combos_selected && p.combos_selected.length > 0 && <div><strong>Packages:</strong> {p.combos_selected.join(', ')}</div>}
                        {ocrSymptoms.length > 0 && <div><strong>Symptoms:</strong> {ocrSymptoms.join(', ')}</div>}
                        {ocrMeds.length > 0 && <div><strong>Meds:</strong> {ocrMeds.join(', ')}</div>}
                        {p.diagnosis && <div><strong>Diagnosis:</strong> {p.diagnosis}</div>}
                        {p.prescription && <div><strong>Rx:</strong> {p.prescription}</div>}
                        {p.doctor_notes && <div><strong>Advice:</strong> {p.doctor_notes}</div>}
                      </div>
                    )}

                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', paddingTop: 4 }}>
                      {p.status === 'WAITING' && !isActiveCall && (
                        <button type="button" disabled={loading || !isPresent} onClick={() => handleCallSpecific(p.ticket_id)} className="rmd-btn rmd-btn-sm" style={{ flex: 1 }}>
                          Call Patient
                        </button>
                      )}
                      {(p.status === 'NOW_CALLING' || p.status === 'WAITING') && (
                        <button type="button" disabled={loading || !isPresent} onClick={() => handleMarkPresent(p.ticket_id)} className="rmd-btn rmd-btn-sm rmd-btn-primary" style={{ flex: 1 }}>
                          Start Consult
                        </button>
                      )}
                      {(p.status === 'IN_CONSULTATION' || p.status === 'NOW_CALLING') && (
                        <button type="button" disabled={loading || !isPresent} onClick={() => handleMarkCompleted(p.ticket_id)} className="rmd-btn rmd-btn-sm" style={{ flex: 1 }}>
                          Complete &amp; Sign Page 2
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={!isPresent}
                        onClick={() => navigateDoctorSection('page2', p.ticket_id)}
                        className="rmd-btn rmd-btn-sm"
                        style={{ flex: 1 }}
                      >
                        Page 2 · Sign
                      </button>
                      {(p.status === 'SKIPPED' || p.status === 'REJECTED' || p.status === 'IN_CONSULTATION') && (
                        <button type="button" disabled={loading || !isPresent} onClick={() => handleRequeueWaiting(p.ticket_id)} className="rmd-btn rmd-btn-sm" style={{ flex: 1 }}>
                          Requeue
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Documents */}
                  <div className="rmd-card-elevated" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                      <strong style={{ fontSize: 13 }}>Patient Documents ({docsList.length})</strong>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <a href={getDoctorReceiptPdfUrl(p.ticket_id)} target="_blank" rel="noopener noreferrer" className="rmd-btn rmd-btn-sm" style={{ textDecoration: 'none' }}>
                          Receipt PDF
                        </a>
                        <a href={buildReceiptUrl(p)} target="_blank" rel="noopener noreferrer" className="rmd-btn rmd-btn-sm" style={{ textDecoration: 'none' }}>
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
                          return (
                            <div key={`${doc.name}-${idx}`} className="rmd-card" style={{ padding: 10, display: 'flex', gap: 10, alignItems: 'center' }}>
                              {isImg && docUrl ? (
                                <button
                                  type="button"
                                  disabled={!isPresent}
                                  onClick={() => isPresent && setPreviewDoc({ name: doc.name, src: docUrl, meta })}
                                  style={{ width: 44, height: 44, padding: 0, borderRadius: 6, overflow: 'hidden', border: '1px solid var(--md-outline)', cursor: 'pointer', flexShrink: 0 }}
                                >
                                  <img src={docUrl} alt={doc.name} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                                </button>
                              ) : (
                                <span className="rmd-badge rmd-mono">{/\.pdf$/i.test(doc.name) ? 'PDF' : 'DOC'}</span>
                              )}
                              <div style={{ flex: 1, minWidth: 0 }}>
                                <div style={{ fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{doc.name}</div>
                                {meta?.document_type && <div className="rmd-muted" style={{ fontSize: 11 }}>{meta.document_type}</div>}
                              </div>
                              {docUrl && (
                                <button
                                  type="button"
                                  disabled={!isPresent}
                                  onClick={() => isPresent && setPreviewDoc({ name: doc.name, src: docUrl, meta })}
                                  className="rmd-btn rmd-btn-sm"
                                >
                                  Inspect
                                </button>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      <p className="rmd-muted">No uploaded medical files attached for this visit.</p>
                    )}
                  </div>

                    {(isActiveCall || p.status === 'NOW_CALLING' || p.status === 'IN_CONSULTATION') && (
                    <button
                      type="button"
                      disabled={loading || !isPresent}
                      onClick={() => handleMarkCompleted(p.ticket_id)}
                      className="rmd-btn rmd-btn-primary"
                      style={{ width: '100%' }}
                    >
                      {loading ? <Spinner size="xs" /> : <Check size={15} strokeWidth={2} />}
                      <span>{loading ? 'Completing...' : 'Complete Consultation'}</span>
                    </button>
                  )}
                </div>
              );
            })()
          ) : (
            <div className="rmd-card-elevated" style={{ textAlign: 'center', padding: 24 }}>
              <p className="rmd-muted">No patients waiting or in consultation right now.</p>
            </div>
          )}
        </section>

        {/* Right: Active Call Strip & Upcoming Queue */}
        <section style={{ display: 'flex', flexDirection: 'column', gap: 14, minWidth: 0 }}>
          <div className="rmd-card" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
            {currentPatient ? (
              <>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                  <span className="rmd-badge rmd-badge-green">{currentPatient.status}</span>
                  <strong style={{ fontSize: 16 }}>{currentPatient.patient_name}</strong>
                  <span className="rmd-badge rmd-mono">{currentPatient.token_number}</span>
                </div>
                {currentPatient.status === 'NOW_CALLING' && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span className="rmd-badge rmd-mono">
                      Call {currentPatient.call_attempts || 1}/{currentPatient.max_calls || 50}
                    </span>
                    <span className="rmd-badge rmd-badge-green rmd-mono">
                      {formatTimer(currentPatient.next_call_in_seconds ?? timerSeconds)}
                    </span>
                  </div>
                )}
              </>
            ) : (
              <p className="rmd-muted">No active consultation. Click any row below to inspect patient dossier.</p>
            )}
          </div>

          <div className="rmd-card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <h2 className="rmd-section-heading">
                  {showAllPatients ? 'All Hospital Patients' : 'Upcoming Queue'}
                </h2>
                <span className="rmd-badge rmd-num">
                  {showAllPatients ? `${displayedQueueRows.length} total` : `${doctorWaitingQueue.length} waiting`}
                </span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <select
                  data-testid="doctor-patient-scope-select"
                  aria-label="Patient view selector"
                  className="rmd-select"
                  style={{ width: 'auto', minWidth: 180 }}
                  value={showAllPatients ? 'all' : 'doctor'}
                  onChange={(e) => toggleShowAllPatients(e.target.value === 'all')}
                >
                  <option value="doctor">My Doctor Queue</option>
                  <option value="all">All Patients (Hospital)</option>
                </select>
                <button
                  type="button"
                  data-testid="doctor-queue-toggle-btn"
                  onClick={() => setQueueCollapsed((v) => !v)}
                  className="rmd-btn rmd-btn-sm"
                >
                  {queueCollapsed ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
                  <span>{queueCollapsed ? 'Expand' : 'Collapse'}</span>
                </button>
              </div>
            </div>

            {!queueCollapsed && (
              displayedQueueRows.length === 0 ? (
                <div className="rmd-empty" style={{ padding: 22 }}>
                  <span className="rmd-empty-icon" aria-hidden="true">
                    <ClipboardList size={16} strokeWidth={1.7} />
                  </span>
                  <div style={{ fontWeight: 600 }}>No patients waiting in queue</div>
                  <p className="rmd-muted">New registrations assigned to {doctor.name} will stream here automatically.</p>
                </div>
              ) : (
                <div className="rmd-table-wrap">
                  <table className="rmd-table">
                    <thead>
                      <tr>
                        <th>Token</th>
                        <th>Patient</th>
                        {showAllPatients && <th>Doctor / Dept</th>}
                        {showAllPatients && <th>Status</th>}
                        <th>Docs</th>
                        <th>Wait</th>
                        <th>Sync</th>
                      </tr>
                    </thead>
                    <tbody>
                      {displayedQueueRows.map((t) => {
                        const isSelected = inspectedPatient?.ticket_id === t.ticket_id;
                        const docCount = Array.isArray(t.attached_docs) ? t.attached_docs.length : 0;
                        const syncedOk = Boolean(t.synced) && Boolean(syncStatus.supabase_connected);
                        return (
                          <tr
                            key={t.ticket_id}
                            onClick={() => setSelectedTicketId(t.ticket_id)}
                            style={{
                              cursor: 'pointer',
                              background: isSelected ? 'var(--md-surface-hover)' : undefined,
                            }}
                          >
                            <td className="rmd-mono" style={{ fontWeight: 600 }}>{t.token_number}</td>
                            <td>
                              <div style={{ fontWeight: 500 }}>{t.patient_name}</div>
                              {t.extra_notes && <div className="rmd-muted" style={{ fontSize: 11 }}>{t.extra_notes}</div>}
                            </td>
                            {showAllPatients && (
                              <td>
                                <div>{t.doctor_name || 'Duty Specialist'}</div>
                                <div className="rmd-muted" style={{ fontSize: 11 }}>{t.department_name} · {t.room_number}</div>
                              </td>
                            )}
                            {showAllPatients && (
                              <td>
                                <span className={`rmd-badge ${t.status === 'IN_CONSULTATION' ? 'rmd-badge-green' : 'rmd-badge-muted'}`}>
                                  {t.status}
                                </span>
                              </td>
                            )}
                            <td className="rmd-num">{docCount > 0 ? `${docCount} file(s)` : '—'}</td>
                            <td className="rmd-num">{t.estimated_call_time}</td>
                            <td>
                              <span className={`rmd-badge ${syncedOk ? 'rmd-badge-green' : 'rmd-badge-muted'}`}>
                                {syncedOk ? 'Cloud' : 'Local'}
                              </span>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )
            )}
          </div>
        </section>
      </div>
        </>
      )}

      <DoctorReceiptScannerPanel
        isOpen={qrScannerOpen}
        disabled={!isPresent}
        onClose={handleCloseScanner}
        doctor={doctor}
        currentPatient={currentPatient}
        waitingQueue={doctorWaitingQueue}
        onTicketUpdated={handleTicketUpdated}
      />

      {previewDoc && (
        <div
          data-testid="doctor-doc-preview-modal"
          onClick={() => setPreviewDoc(null)}
          className="rmd-modal-backdrop rmd-modal-top"
        >
          <div onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label={previewDoc.name} className="rmd-modal-card" style={{ maxWidth: 920 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
              <div>
                <h3 className="rmd-section-heading">{previewDoc.name}</h3>
                {previewDoc.meta?.document_type && <div className="rmd-muted">{previewDoc.meta.document_type}</div>}
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <a href={previewDoc.src} target="_blank" rel="noopener noreferrer" className="rmd-btn rmd-btn-sm" style={{ textDecoration: 'none' }}>
                  Open new tab
                </a>
                <button type="button" onClick={() => setPreviewDoc(null)} className="rmd-btn rmd-btn-sm rmd-btn-primary">
                  Close
                </button>
              </div>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: previewDoc.meta ? '1fr 280px' : '1fr', gap: 14 }}>
              <div className="rmd-card-elevated" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: 340 }}>
                {/\.pdf(\?|$)/i.test(previewDoc.name) ? (
                  <iframe src={previewDoc.src} title={previewDoc.name} style={{ width: '100%', height: '60vh', border: 'none', borderRadius: 6 }} />
                ) : (
                  <img src={previewDoc.src} alt={previewDoc.name} style={{ maxWidth: '100%', maxHeight: '65vh', objectFit: 'contain' }} />
                )}
              </div>
              {previewDoc.meta && (
                <div className="rmd-card-elevated" style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12.5 }}>
                  <div style={{ fontWeight: 600, color: 'var(--md-on-primary-container)' }}>Extracted Scan Metadata</div>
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
                  {previewDoc.meta.ocr_excerpt && (
                    <div className="rmd-card rmd-mono" style={{ fontSize: 11, whiteSpace: 'pre-wrap', maxHeight: 180, overflowY: 'auto' }}>
                      {previewDoc.meta.ocr_excerpt}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      <DoctorProfileModal
        isOpen={profileOpen && isPresent}
        onClose={handleCloseProfile}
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
        onClose={handleCloseAiChat}
        doctor={doctor}
        currentPatient={inspectedPatient}
        resolveDocUrl={resolveDocUrl}
        onInspectDoc={handleInspectDoc}
        onTicketDocsUpdated={handleTicketUpdated}
      />
    </AppShell>
  );
}

export default DoctorDeskView;
