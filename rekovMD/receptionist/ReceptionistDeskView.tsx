import { useEffect, useRef, useState } from 'react';
import {
  Bot,
  Building2,
  CalendarClock,
  ClipboardList,
  Copy,
  Database,
  FolderOpen,
  HardDrive,
  History,
  KeyRound,
  MessageSquare,
  Plus,
  QrCode,
  RefreshCw,
  Users,
} from 'lucide-react';
import { AppShell, type RailNavItem } from '@/components/AppShell';
import { ActivityFeedCard } from '@/components/ActivityFeedCard';
import {
  BentoKpiThreeRow,
  CapacityGaugeAndBreakdown,
  DeskIdentityCard,
  FlowAnalyticsCard,
} from '@/components/BentoWidgets';
import { QrScannerBox } from '@/components/QrScannerBox';
import { Spinner } from '@/components/Spinner';
import {
  api,
  fetchRmdStaffDirectory,
  fetchSyncStatus,
  getApiBase,
  sendTicketWhatsApp,
  triggerSync,
} from '@/services/api';
import { clearStaffSession, readStaffSession } from '@/services/auth';
import { buildDeskBentoMetrics, getInitials } from '@/services/bento';
import { useCurrency } from '@/services/currency';
import { copyToClipboardWithToast, emitToast } from '@/services/toast';
import type { RmdDoctorAccount, RmdReceptionistAccount } from '@/types';
import { RdbManagerPanel } from './RdbManagerPanel';
import { CloudApiKeysPanel } from './CloudApiKeysPanel';
import { ReceptionistHistoryAudit } from './ReceptionistHistoryAudit';
import { ReceptionistTicketDocsModal } from './ReceptionistTicketDocsModal';
import { BotRegistrationsPanel } from './BotRegistrationsPanel';
import { ReceptionistMiniQwenChat } from './ReceptionistMiniQwenChat';

type ReceptionistTabId =
  | 'queue'
  | 'botchats'
  | 'rdb'
  | 'apikeys'
  | 'files'
  | 'scanner'
  | 'schedule'
  | 'departments'
  | 'backup'
  | 'history'
  | 'ai';

interface ReceptionistDeskViewProps {
  onSignOut?: () => void;
}

export function ReceptionistDeskView({ onSignOut }: ReceptionistDeskViewProps) {
  const { formatPrice } = useCurrency();
  const [activeTab, setActiveTab] = useState<ReceptionistTabId>('queue');
  const [autosaveEnabled, setAutosaveEnabled] = useState(true);
  const [autosaveLabel, setAutosaveLabel] = useState('Autosave ready');
  const editSaveTimerRef = useRef<any>(null);
  const scheduleSaveTimersRef = useRef<Record<string, any>>({});

  const [queueScope, setQueueScope] = useState<'live' | 'all'>('all');
  const [selectedDoctorFilter, setSelectedDoctorFilter] = useState<string>('ALL');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [dataSourceTag, setDataSourceTag] = useState<string>('LIVE CSV');

  const [doctors, setDoctors] = useState<any[]>([]);
  const [departments, setDepartments] = useState<any[]>([]);
  const [rmdDoctors, setRmdDoctors] = useState<RmdDoctorAccount[]>([]);
  const [rmdReceptionists, setRmdReceptionists] = useState<RmdReceptionistAccount[]>([]);
  const [scanResult, setScanResult] = useState<string | null>(null);
  const [aiSummary, setAiSummary] = useState<string>('');
  const [loadingSummary, setLoadingSummary] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');

  const [editingTicket, setEditingTicket] = useState<any>(null);
  const [editName, setEditName] = useState('');
  const [editPhone, setEditPhone] = useState('');
  const [editAge, setEditAge] = useState('');
  const [editGender, setEditGender] = useState('');
  const [editExtraNotes, setEditExtraNotes] = useState('');
  const [editDoctorId, setEditDoctorId] = useState('');
  const [docsModalTicket, setDocsModalTicket] = useState<any>(null);

  const [receptionistFiles, setReceptionistFiles] = useState<any>({
    directory: 'data/receptionist',
    total_files: 0,
    total_size_formatted: '0 B',
    counts: { tickets: 0, reports: 0, receipts: 0, logs: 0, rdbmanager: 0 },
    files: [],
  });
  const [fileCategory, setFileCategory] = useState<'all' | 'tickets' | 'reports' | 'receipts' | 'logs' | 'rdbmanager'>('all');
  const [fileSearch, setFileSearch] = useState('');
  const [filePreview, setFilePreview] = useState<{ path: string; name: string; content: string } | null>(null);
  const [isExportingReport, setIsExportingReport] = useState(false);
  const [fileLoading, setFileLoading] = useState(false);

  const [syncStatus, setSyncStatus] = useState<any>({
    supabase_configured: false,
    supabase_connected: false,
    total_tickets: 0,
    synced_count: 0,
    unsynced_count: 0,
    offline_backups_count: 0,
    backup_directory: '',
    recent_tickets: [],
  });
  const [isSyncing, setIsSyncing] = useState(false);
  const [initialLoading, setInitialLoading] = useState(true);
  const [syncFeedback, setSyncFeedback] = useState<string | null>(null);
  const [staffSessionName, setStaffSessionName] = useState('Receptionist Desk');
  const feedbackTimerRef = useRef<number | null>(null);
  const searchTimerRef = useRef<number | null>(null);
  const syncReqSeqRef = useRef<number>(0);

  const showSyncFeedback = (text: string, ms = 5000) => {
    setSyncFeedback(text);
    if (feedbackTimerRef.current !== null) window.clearTimeout(feedbackTimerRef.current);
    feedbackTimerRef.current = window.setTimeout(() => setSyncFeedback(null), ms);
  };

  useEffect(() => {
    return () => {
      if (feedbackTimerRef.current !== null) window.clearTimeout(feedbackTimerRef.current);
      if (searchTimerRef.current !== null) window.clearTimeout(searchTimerRef.current);
      if (editSaveTimerRef.current) clearTimeout(editSaveTimerRef.current);
      Object.values(scheduleSaveTimersRef.current).forEach((t) => clearTimeout(t));
    };
  }, []);

  const handleSignOut = () => {
    clearStaffSession();
    if (onSignOut) {
      onSignOut();
    } else if (typeof window !== 'undefined') {
      window.location.hash = '#/login';
    }
  };

  const loadDoctorsAndStaff = async () => {
    try {
      const [docsRes, deptsRes, rmdStaff] = await Promise.all([
        api.get('/kiosk/doctors').catch(() => []),
        api.get('/kiosk/departments').catch(() => []),
        fetchRmdStaffDirectory().catch(() => ({ doctors: [], receptionists: [] })),
      ]);
      if (Array.isArray(docsRes)) setDoctors(docsRes);
      if (Array.isArray(deptsRes)) setDepartments(deptsRes);
      setRmdDoctors(Array.isArray(rmdStaff?.doctors) ? rmdStaff.doctors : []);
      setRmdReceptionists(Array.isArray(rmdStaff?.receptionists) ? rmdStaff.receptionists : []);
    } catch {}
  };

  const loadSyncStatus = async (queryOverride?: string, scopeOverride?: 'live' | 'all') => {
    const activeQ = (queryOverride !== undefined ? queryOverride : searchQuery).trim();
    const activeScope = scopeOverride || queueScope;
    const reqSeq = ++syncReqSeqRef.current;
    try {
      const data = await fetchSyncStatus();
      if (reqSeq !== syncReqSeqRef.current) return;
      if (data) {
        if (activeQ) {
          try {
            data.recent_tickets = await api.get(`/receptionist/tickets/search?query=${encodeURIComponent(activeQ)}`);
            if (reqSeq !== syncReqSeqRef.current) return;
            setDataSourceTag('LIVE SEARCH');
          } catch {
            try {
              const allRes = await api.get('/receptionist/tickets/all');
              if (reqSeq !== syncReqSeqRef.current) return;
              const qLow = activeQ.toLowerCase();
              data.recent_tickets = (allRes.tickets || []).filter((t: any) =>
                `${t.ticket_id || ''} ${t.token_number || ''} ${t.patient_name || ''} ${t.patient_phone || ''}`
                  .toLowerCase()
                  .includes(qLow),
              );
              setDataSourceTag(`FALLBACK (${String(allRes.source || 'ARCHIVE').toUpperCase()})`);
            } catch {
              const qLow = activeQ.toLowerCase();
              data.recent_tickets = (syncStatus.recent_tickets || []).filter((t: any) =>
                `${t.ticket_id || ''} ${t.token_number || ''} ${t.patient_name || ''} ${t.patient_phone || ''}`
                  .toLowerCase()
                  .includes(qLow),
              );
              setDataSourceTag('CACHE FALLBACK');
            }
          }
        } else if (activeScope === 'all') {
          try {
            const allRes = await api.get('/receptionist/tickets/all');
            if (reqSeq !== syncReqSeqRef.current) return;
            data.recent_tickets = allRes.tickets || [];
            setDataSourceTag(`ALL RECORDS (${String(allRes.source || 'CSV').toUpperCase()})`);
          } catch {
            data.recent_tickets = await api.get('/receptionist/tickets/live').catch(() => []);
            if (reqSeq !== syncReqSeqRef.current) return;
            setDataSourceTag('LIVE QUEUE FALLBACK');
          }
        } else {
          try {
            data.recent_tickets = await api.get('/receptionist/tickets/live');
            if (reqSeq !== syncReqSeqRef.current) return;
            setDataSourceTag('LIVE CSV');
          } catch {
            const allRes = await api.get('/receptionist/tickets/all').catch(() => ({ tickets: syncStatus.recent_tickets || [] }));
            if (reqSeq !== syncReqSeqRef.current) return;
            data.recent_tickets = allRes.tickets || [];
            setDataSourceTag('ARCHIVE FALLBACK');
          }
        }
        if (reqSeq === syncReqSeqRef.current) {
          setSyncStatus(data);
        }
      }
    } catch {} finally {
      if (reqSeq === syncReqSeqRef.current) {
        setInitialLoading(false);
      }
    }
  };

  useEffect(() => {
    const session = readStaffSession();
    if (!session || session.role !== 'RECEPTIONIST') {
      handleSignOut();
      return;
    }
    if (session.userName) setStaffSessionName(session.userName);
    loadDoctorsAndStaff();
    loadSyncStatus();

    const onDbMutated = () => {
      loadDoctorsAndStaff();
      loadSyncStatus();
    };
    window.addEventListener('receptionist-db-mutated', onDbMutated);
    return () => window.removeEventListener('receptionist-db-mutated', onDbMutated);
  }, []);

  useEffect(() => {
    const interval = setInterval(() => {
      loadSyncStatus();
    }, 8000);
    return () => clearInterval(interval);
  }, [searchQuery, queueScope]);

  useEffect(() => {
    if (!filePreview) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        setFilePreview(null);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [filePreview]);

  const handleManualSync = async () => {
    setIsSyncing(true);
    setSyncFeedback(null);
    if (feedbackTimerRef.current !== null) window.clearTimeout(feedbackTimerRef.current);
    try {
      const res = await triggerSync();
      const summary = `Synced ${res.synced_in_run || 0} tickets to cloud (${res.pulled_from_supabase || 0} pulled). ${res.total_offline_backups || 0} CSV backup tables verified.`;
      showSyncFeedback(summary, 6000);
      emitToast(`Sync complete: ${res.total_offline_backups || 0} CSV tables verified`, 'ok');
      await loadSyncStatus();
    } catch {
      showSyncFeedback('[ERR] Cloud sync failed; local CSV snapshot retained.', 6000);
      emitToast('Cloud sync failed; using local CSV snapshot', 'err');
      await loadSyncStatus();
    } finally {
      setIsSyncing(false);
    }
  };

  const handleUpdateSchedule = async (doctorId: string, newSchedule: string, silent = false) => {
    if (scheduleSaveTimersRef.current[doctorId]) {
      clearTimeout(scheduleSaveTimersRef.current[doctorId]);
      delete scheduleSaveTimersRef.current[doctorId];
    }
    setAutosaveLabel('Autosaving roster...');
    try {
      await api.post(`/doctors/${doctorId}/schedule`, { shift_schedule: newSchedule });
      await api.post('/receptionist/audit-logs', {
        action: 'DOCTOR_SCHEDULE_AUTOSAVE',
        entity: doctorId,
        after: newSchedule,
        details: `Updated shift schedule for ${doctorId} to "${newSchedule}"`,
      }).catch(() => {});
      const ts = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      setAutosaveLabel(`Autosaved ${ts}`);
      if (!silent) {
        showSyncFeedback(`Saved roster schedule for ${doctorId}`, 3500);
      }
      loadDoctorsAndStaff();
    } catch {
      setAutosaveLabel('Roster save failed');
    }
  };

  const handleScheduleChangeDebounced = (doctorId: string, val: string) => {
    if (!autosaveEnabled) return;
    setAutosaveLabel('Editing...');
    if (scheduleSaveTimersRef.current[doctorId]) clearTimeout(scheduleSaveTimersRef.current[doctorId]);
    scheduleSaveTimersRef.current[doctorId] = setTimeout(() => {
      handleUpdateSchedule(doctorId, val, true);
    }, 750);
  };

  const onScan = async (result: any) => {
    if (result && result.length > 0) {
      const ticketId = result[0].rawValue;
      setScanResult(ticketId);
      setAiSummary('');
      setLoadingSummary(true);
      try {
        const res = await api.get(`/ai/summary/${ticketId}`);
        setAiSummary(res.summary);
      } catch {
        setAiSummary('Unable to generate AI summary for this ticket.');
      } finally {
        setLoadingSummary(false);
      }
    }
  };

  const handleStatusChange = async (
    ticketId: string,
    status: 'SUCCESS' | 'FAILED' | 'WAITING' | 'NOW_CALLING' | 'IN_CONSULTATION' | 'COMPLETED' | 'SKIPPED' | 'REJECTED',
  ) => {
    try {
      await api.put(`/receptionist/tickets/${ticketId}/status`, { status });
      loadSyncStatus();
    } catch {
      showSyncFeedback('[ERR] Failed to update ticket status.', 5000);
    }
  };

  const handleSendTicketWhatsApp = async (ticket: any) => {
    try {
      const res = await sendTicketWhatsApp(ticket.ticket_id, ticket.patient_phone);
      showSyncFeedback(`WhatsApp receipt sent to ${res.chat_id || ticket.patient_phone}`, 5000);
      emitToast(`WhatsApp receipt sent for ${ticket.token_number || ticket.ticket_id}`, 'ok');
    } catch (e: any) {
      showSyncFeedback(`[ERR] ${e?.message || 'Failed to send WhatsApp message'}`, 5000);
    }
  };

  const persistPatientEdit = async (
    ticket: any,
    name: string,
    phone: string,
    ageStr: string,
    genderStr: string,
    extraNotesStr: string,
    doctorIdStr: string,
    closeAfter = false,
  ) => {
    if (!ticket) return;
    const cleanPhone = phone.replace(/\D/g, '').slice(0, 10);
    if (cleanPhone.length !== 10) {
      setAutosaveLabel('Phone must be 10 digits');
      return;
    }
    const parsedAge = ageStr.trim() ? parseInt(ageStr.trim(), 10) : null;
    if (parsedAge !== null && (Number.isNaN(parsedAge) || parsedAge < 1 || parsedAge > 120)) {
      setAutosaveLabel('Age must be 1–120');
      return;
    }
    const cleanGender = genderStr.trim() || undefined;
    const cleanNotes = extraNotesStr.trim();
    setAutosaveLabel('Autosaving...');
    try {
      await api.put(`/receptionist/patients/${ticket.ticket_id}`, {
        patient_name: name,
        patient_phone: cleanPhone,
        ...(parsedAge !== null ? { patient_age: parsedAge } : {}),
        ...(cleanGender ? { patient_gender: cleanGender } : {}),
        extra_notes: cleanNotes,
        ...(doctorIdStr ? { doctor_id: doctorIdStr } : {}),
      });
      const ts = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      setAutosaveLabel(`Autosaved ${ts}`);
      if (closeAfter) setEditingTicket(null);
      loadSyncStatus();
    } catch {
      setAutosaveLabel('Saved locally');
    }
  };

  const handleSaveEdit = async () => {
    await persistPatientEdit(editingTicket, editName, editPhone, editAge, editGender, editExtraNotes, editDoctorId, true);
  };

  const handleInlinePatientChange = (
    field: 'name' | 'phone' | 'age' | 'gender' | 'extra_notes' | 'doctor_id',
    val: string,
  ) => {
    const cleanVal =
      field === 'phone'
        ? val.replace(/\D/g, '').slice(0, 10)
        : field === 'age'
        ? val.replace(/\D/g, '').slice(0, 3)
        : val;
    const nextName = field === 'name' ? cleanVal : editName;
    const nextPhone = field === 'phone' ? cleanVal : editPhone;
    const nextAge = field === 'age' ? cleanVal : editAge;
    const nextGender = field === 'gender' ? cleanVal : editGender;
    const nextNotes = field === 'extra_notes' ? cleanVal : editExtraNotes;
    const nextDocId = field === 'doctor_id' ? cleanVal : editDoctorId;
    if (field === 'name') setEditName(cleanVal);
    else if (field === 'phone') setEditPhone(cleanVal);
    else if (field === 'age') setEditAge(cleanVal);
    else if (field === 'gender') setEditGender(cleanVal);
    else if (field === 'extra_notes') setEditExtraNotes(cleanVal);
    else setEditDoctorId(cleanVal);
    if (!autosaveEnabled || !editingTicket) return;
    setAutosaveLabel('Editing...');
    if (editSaveTimerRef.current) clearTimeout(editSaveTimerRef.current);
    editSaveTimerRef.current = setTimeout(() => {
      persistPatientEdit(editingTicket, nextName, nextPhone, nextAge, nextGender, nextNotes, nextDocId, false);
    }, 650);
  };

  const openEdit = (ticket: any) => {
    setEditName(ticket.patient_name || '');
    setEditPhone(String(ticket.patient_phone || '').replace(/\D/g, '').slice(-10));
    setEditAge(ticket.patient_age !== null && ticket.patient_age !== undefined ? String(ticket.patient_age) : '');
    setEditGender(ticket.patient_gender || '');
    setEditExtraNotes(ticket.extra_notes || '');
    setEditDoctorId(ticket.doctor_id || '');
    setEditingTicket(ticket);
  };

  const loadReceptionistFiles = async () => {
    setFileLoading(true);
    try {
      const res = await api.get('/receptionist/files');
      if (res && res.files) setReceptionistFiles(res);
    } catch {} finally {
      setFileLoading(false);
    }
  };

  useEffect(() => {
    if (activeTab === 'files') loadReceptionistFiles();
    if (activeTab === 'departments') loadDoctorsAndStaff();
  }, [activeTab]);

  const handleExportReport = async () => {
    setIsExportingReport(true);
    try {
      const res = await api.post('/receptionist/files/export', {});
      setSyncFeedback(`Shift report exported to data/receptionist/${res.csv_file}`);
      loadReceptionistFiles();
    } catch {
      showSyncFeedback('[ERR] Failed to generate shift report', 5000);
    } finally {
      setIsExportingReport(false);
    }
  };

  const handleViewFile = async (relPath: string, fileName: string) => {
    try {
      const res = await api.get(`/receptionist/files/content?path=${encodeURIComponent(relPath)}`);
      setFilePreview({ path: relPath, name: fileName, content: res.content });
    } catch {
      showSyncFeedback('[ERR] Could not load file preview', 5000);
    }
  };

  const handleDownload = (relPath: string) => {
    window.open(`${getApiBase()}/receptionist/files/download?path=${encodeURIComponent(relPath)}`, '_blank');
  };

  const navItems: RailNavItem[] = [
    {
      id: 'queue',
      label: 'Live Queue',
      shortLabel: 'Queue',
      icon: <ClipboardList size={18} strokeWidth={1.6} />,
      badge: syncStatus.total_tickets || undefined,
      subItems: [
        { id: 'queue:all', label: 'All Records' },
        { id: 'queue:live', label: 'Active Queue' },
      ],
    },
    { id: 'botchats', label: 'Chat Bots', shortLabel: 'Bots', icon: <MessageSquare size={18} strokeWidth={1.6} /> },
    { id: 'rdb', label: 'RDB Manager', shortLabel: 'RDB', icon: <Database size={18} strokeWidth={1.6} /> },
    { id: 'apikeys', label: 'API Vault', shortLabel: 'Keys', icon: <KeyRound size={18} strokeWidth={1.6} /> },
    { id: 'files', label: 'File Manager', shortLabel: 'Files', icon: <FolderOpen size={18} strokeWidth={1.6} /> },
    { id: 'scanner', label: 'QR Scanner', shortLabel: 'QR Scan', icon: <QrCode size={18} strokeWidth={1.6} /> },
    { id: 'schedule', label: 'Timetables', shortLabel: 'Roster', icon: <CalendarClock size={18} strokeWidth={1.6} /> },
    { id: 'departments', label: 'Dept Staff', shortLabel: 'Staff', icon: <Building2 size={18} strokeWidth={1.6} /> },
    { id: 'backup', label: 'Offline Backup', shortLabel: 'Backup', icon: <HardDrive size={18} strokeWidth={1.6} /> },
    { id: 'history', label: 'Audit & History', shortLabel: 'Audit', icon: <History size={18} strokeWidth={1.6} /> },
    { id: 'ai', label: 'Ask Assistant', shortLabel: 'Assistant', icon: <Bot size={18} strokeWidth={1.6} /> },
  ];

  const activeNavTitle = navItems.find((n) => n.id === activeTab)?.label || 'Control Desk';
  const recentTicketsList: any[] = Array.isArray(syncStatus.recent_tickets) ? syncStatus.recent_tickets : [];
  const bentoMetrics = buildDeskBentoMetrics(recentTicketsList, syncStatus);

  const handleSelectNav = (id: string) => {
    if (id === 'queue:all') {
      setActiveTab('queue');
      setQueueScope('all');
      setStatusFilter('ALL');
      loadSyncStatus(searchQuery, 'all');
    } else if (id === 'queue:live') {
      setActiveTab('queue');
      setQueueScope('live');
      loadSyncStatus(searchQuery, 'live');
    } else {
      setActiveTab(id as ReceptionistTabId);
    }
  };

  return (
    <AppShell
      roleLabel="Receptionist"
      title={`Receptionist Control Desk · ${activeNavTitle}`}
      subtitle={`${staffSessionName} · ${autosaveLabel}`}
      navItems={navItems}
      activeNav={activeTab}
      activeSubNav={activeTab === 'queue' ? `queue:${queueScope}` : undefined}
      onSelectNav={handleSelectNav}
      topPills={[
        { id: 'queue', label: 'Overview & Queue', badge: syncStatus.total_tickets || 0 },
        { id: 'botchats', label: 'Chat Bots' },
        { id: 'rdb', label: 'RDB Manager' },
        { id: 'apikeys', label: 'API Vault' },
        { id: 'files', label: 'Files', badge: receptionistFiles.total_files || undefined },
        { id: 'departments', label: 'Dept Staff' },
        { id: 'ai', label: 'Ask Assistant' },
      ]}
      promoActionLabel={isSyncing ? 'Syncing CSV...' : 'Sync & Backup'}
      promoActionLoading={isSyncing}
      onPromoAction={handleManualSync}
      onSignOut={handleSignOut}
      engineOnline={Boolean(syncStatus.supabase_connected)}
      engineLabel={syncStatus.supabase_connected ? 'PURE-CSV · SUPABASE SYNCED' : 'PURE-CSV · LOCAL ENGINE'}
      commandActions={[
        {
          id: 'action:sync',
          label: 'Trigger Full Sync & CSV Backup',
          hint: 'Sync',
          onRun: handleManualSync,
        },
        {
          id: 'action:autosave',
          label: `Turn Autosave ${autosaveEnabled ? 'OFF' : 'ON'}`,
          hint: 'Setting',
          onRun: () => setAutosaveEnabled((prev) => !prev),
        },
      ]}
      statusChips={
        <>
          <span className={`rmd-badge ${syncStatus.supabase_connected ? 'rmd-badge-green' : 'rmd-badge-muted'}`}>
            <span className={syncStatus.supabase_connected ? 'rmd-dot-live' : 'rmd-dot-offline'} aria-hidden="true" />
            <span>{syncStatus.supabase_connected ? 'Cloud Online' : 'Offline Mode'}</span>
          </span>
          <span className="rmd-badge rmd-badge-muted rmd-num">
            {syncStatus.total_tickets || 0} Tickets · {syncStatus.offline_backups_count || 0} CSV
          </span>
        </>
      }
      headerActions={
        <>
          <button
            type="button"
            onClick={() => setAutosaveEnabled((prev) => !prev)}
            className={`rmd-btn rmd-btn-sm ${autosaveEnabled ? 'rmd-btn-primary' : ''}`}
            title="Toggle patient & roster autosave"
          >
            Autosave: {autosaveEnabled ? 'ON' : 'OFF'}
          </button>
          <button type="button" onClick={handleManualSync} disabled={isSyncing} className="rmd-btn rmd-btn-sm rmd-btn-primary">
            {isSyncing ? <Spinner size="xs" /> : <RefreshCw size={13} strokeWidth={1.7} />}
            <span>{isSyncing ? 'Syncing...' : 'Sync & Backup'}</span>
          </button>
        </>
      }
    >
      {syncFeedback && (
        <div className={`rmd-banner ${syncFeedback.startsWith('[ERR]') ? 'rmd-banner-err' : 'rmd-banner-ok'}`}>
          {syncFeedback}
        </div>
      )}

      {activeTab === 'queue' && (
        <div className="rmd-bento-grid" aria-label="Receptionist Dashboard Overview">
          <div className="rmd-bento-col">
            <BentoKpiThreeRow
              barCard={{
                title: 'Local CSV Backups',
                value: `${syncStatus.offline_backups_count || 0} tables`,
                deltaLabel: syncStatus.supabase_connected ? 'Cloud Online' : 'Local Mode',
                subLabel: 'Snapshot CSV store verified',
                bars: bentoMetrics.miniBars,
                loading: initialLoading || isSyncing,
              }}
              donutCard={{
                title: 'Queue Active Rate',
                value: bentoMetrics.totalTickets,
                deltaLabel: `${bentoMetrics.syncPct}% synced`,
                primaryPct: bentoMetrics.completionOrActivePct,
                primaryLabel: 'Active/Done',
                secondaryLabel: 'Skipped',
                loading: initialLoading || isSyncing,
              }}
              lineCard={{
                title: 'Total Billed Fees',
                value: formatPrice(bentoMetrics.totalFee),
                deltaLabel: `${bentoMetrics.syncedCount} synced`,
                subLabel: `${bentoMetrics.activeCount} active in queue`,
                points: bentoMetrics.sparkPoints,
                loading: initialLoading,
              }}
            />

            <FlowAnalyticsCard
              title="Hospital Registration Analytics"
              headlineValue={bentoMetrics.totalTickets}
              headlineCaption="Tickets synchronized across Pure-CSV tables"
              buckets={bentoMetrics.buckets}
              primaryLegend="Active & Done"
              secondaryLegend="Pending / Skip"
              rightStats={[
                {
                  label: 'Active queue',
                  value: String(bentoMetrics.activeCount),
                  delta: queueScope === 'all' ? 'All CSV' : 'Live scope',
                },
                {
                  label: 'Synced cloud',
                  value: `${bentoMetrics.syncedCount}/${bentoMetrics.totalTickets}`,
                  delta: `${bentoMetrics.syncPct}% coverage`,
                },
                {
                  label: 'Total billed',
                  value: formatPrice(bentoMetrics.totalFee),
                  delta: autosaveEnabled ? 'Autosave ON' : 'Manual',
                },
              ]}
              scopeLabel={queueScope === 'all' ? 'All Records' : 'Live Queue'}
              onToggleScope={() => {
                const nextScope = queueScope === 'all' ? 'live' : 'all';
                setQueueScope(nextScope);
                loadSyncStatus(searchQuery, nextScope);
              }}
              loading={initialLoading || isSyncing}
            />

            <CapacityGaugeAndBreakdown
              gauge={{
                title: 'Sync & Backup Health',
                subtitle: `${syncStatus.offline_backups_count || 0} CSV backup tables`,
                percent: bentoMetrics.syncPct,
                centerCaption: `${bentoMetrics.syncPct}% synced · ${bentoMetrics.activeCount} live`,
                headlineValue: `${bentoMetrics.syncedCount}/${bentoMetrics.totalTickets || 0}`,
                subDelta: syncStatus.supabase_connected ? 'pgrest:healthy' : 'csv-local',
                footnote: 'Computed from live ticket sync ledger and offline CSV snapshot directory.',
                filterLabel: queueScope === 'all' ? 'All' : 'Live',
              }}
              breakdown={{
                title: 'Department Traffic',
                subtitle: 'Volume across hospital',
                headlineValue: `${recentTicketsList.length} records`,
                segments: bentoMetrics.segments,
                onSelectSegment: () => setActiveTab('departments'),
              }}
            />
          </div>

          <div className="rmd-bento-col">
            <DeskIdentityCard
              cardTitle="Receptionist Desk"
              roleTag={syncStatus.supabase_connected ? 'CLOUD LIVE' : 'PURE-CSV'}
              holderName={staffSessionName}
              cardNumberLabel="ENGINE ID"
              cardIdToCopy="REKOVMD-REC-01"
              metaRightLabel={autosaveEnabled ? 'Autosave ON' : 'Manual'}
              quickActions={[
                {
                  id: 'sync-csv',
                  label: 'Sync CSV',
                  icon: <RefreshCw size={16} strokeWidth={1.7} />,
                  disabled: isSyncing,
                  loading: isSyncing,
                  onClick: handleManualSync,
                },
                {
                  id: 'ask-assistant',
                  label: 'Ask Assistant',
                  icon: <Bot size={16} strokeWidth={1.7} />,
                  onClick: () => setActiveTab('ai'),
                },
                {
                  id: 'qr-scan',
                  label: 'QR Scan',
                  icon: <QrCode size={16} strokeWidth={1.7} />,
                  onClick: () => setActiveTab('scanner'),
                },
                {
                  id: 'dept-staff',
                  label: 'Dept Staff',
                  icon: <Users size={16} strokeWidth={1.7} />,
                  onClick: () => setActiveTab('departments'),
                },
              ]}
              quickAvatarsTitle="Quick Filter Doctor"
              quickAvatars={doctors.slice(0, 6).map((d: any) => ({
                id: String(d.id || d.name),
                name: d.name || 'Doctor',
                initials: getInitials(d.name || 'DR'),
                subtitle: d.room_number,
                active: selectedDoctorFilter === d.id,
                onClick: () => setSelectedDoctorFilter((prev) => (prev === d.id ? 'ALL' : d.id)),
              }))}
            />

            <ActivityFeedCard
              heading="Latest Queue Activity"
              actionLabel="Audit log"
              onAction={() => setActiveTab('history')}
              loading={initialLoading}
              loadingLabel="Loading queue telemetry..."
              emptyText="No registration tickets loaded yet."
              items={recentTicketsList.slice(0, 5).map((t: any) => ({
                id: t.ticket_id,
                title: t.patient_name || 'Patient',
                subtitle: `${t.token_number} · ${t.status}`,
                amountLabel: formatPrice(Number(t.total_fee || 0)),
                onClick: () => setDocsModalTicket(t),
              }))}
            />
          </div>
        </div>
      )}

      <div key={activeTab} className="rmd-view-enter" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {activeTab === 'botchats' && <BotRegistrationsPanel />}
      {activeTab === 'history' && (
        <ReceptionistHistoryAudit
          autosaveEnabled={autosaveEnabled}
          onAutosaveStatus={setAutosaveLabel}
          onStatusChange={handleStatusChange}
          onSendWhatsApp={handleSendTicketWhatsApp}
        />
      )}
      {activeTab === 'apikeys' && <CloudApiKeysPanel />}
      {activeTab === 'rdb' && <RdbManagerPanel onDataUpdated={loadDoctorsAndStaff} />}
      {activeTab === 'ai' && (
        <ReceptionistMiniQwenChat inline={true} backupTables={syncStatus.backup_tables} onMutated={loadSyncStatus} />
      )}

      {activeTab === 'queue' && (
        <section className="rmd-card" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <h2 className="rmd-page-heading">Patient Registration &amp; Sync Queue</h2>
                <span className="rmd-badge rmd-badge-green rmd-mono">{dataSourceTag}</span>
              </div>
              <p className="rmd-muted" style={{ marginTop: 4 }}>
                Synchronized across Pure-CSV storage, offline backups, and cloud sync.
              </p>
            </div>

            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <button
                type="button"
                data-testid="receptionist-scope-all"
                onClick={() => {
                  setQueueScope('all');
                  setStatusFilter('ALL');
                  loadSyncStatus(searchQuery, 'all');
                }}
                className={`rmd-btn rmd-btn-sm ${queueScope === 'all' ? 'rmd-btn-primary' : ''}`}
              >
                All Patients
              </button>
              <button
                type="button"
                data-testid="receptionist-scope-live"
                onClick={() => {
                  setQueueScope('live');
                  loadSyncStatus(searchQuery, 'live');
                }}
                className={`rmd-btn rmd-btn-sm ${queueScope === 'live' ? 'rmd-btn-primary' : ''}`}
              >
                Active Queue
              </button>

              <select
                data-testid="receptionist-doctor-filter"
                aria-label="Filter by Doctor"
                className="rmd-select"
                style={{ width: 'auto', minWidth: 165 }}
                value={selectedDoctorFilter}
                onChange={(e) => setSelectedDoctorFilter(e.target.value)}
              >
                <option value="ALL">All Doctors</option>
                {[...doctors]
                  .sort((a, b) => (a.name || '').localeCompare(b.name || ''))
                  .map((doc: any) => (
                    <option key={doc.id} value={doc.id}>
                      {doc.name}
                    </option>
                  ))}
              </select>

              <select
                data-testid="receptionist-status-filter"
                aria-label="Filter by Status"
                className="rmd-select"
                style={{ width: 'auto' }}
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
              >
                <option value="ALL">All Statuses</option>
                <option value="WAITING">WAITING</option>
                <option value="NOW_CALLING">NOW_CALLING</option>
                <option value="IN_CONSULTATION">IN_CONSULTATION</option>
                <option value="COMPLETED">COMPLETED</option>
                <option value="SKIPPED">SKIPPED</option>
                <option value="REJECTED">REJECTED</option>
              </select>

              <input
                type="text"
                className="rmd-input"
                style={{ width: 200 }}
                placeholder="Search ID, name, phone..."
                value={searchQuery}
                onChange={(e) => {
                  const val = e.target.value;
                  setSearchQuery(val);
                  if (searchTimerRef.current !== null) window.clearTimeout(searchTimerRef.current);
                  searchTimerRef.current = window.setTimeout(() => {
                    loadSyncStatus(val);
                  }, 220);
                }}
              />
              <button type="button" onClick={() => loadSyncStatus()} className="rmd-btn rmd-btn-sm">
                <RefreshCw size={13} strokeWidth={1.7} />
                <span>Refresh</span>
              </button>
            </div>
          </div>

          {(() => {
            const visibleTickets = (syncStatus.recent_tickets || []).filter((t: any) => {
              if (selectedDoctorFilter !== 'ALL' && t.doctor_id !== selectedDoctorFilter) return false;
              if (statusFilter !== 'ALL' && t.status !== statusFilter) return false;
              return true;
            });
            if (visibleTickets.length === 0) {
              return (
                <div className="rmd-empty">
                  <span className="rmd-empty-icon" aria-hidden="true">
                    <ClipboardList size={17} strokeWidth={1.7} />
                  </span>
                  <div style={{ fontWeight: 600 }}>No matching queue records</div>
                  <p className="rmd-muted">Try switching scope to All Patients or clearing the active doctor/status filter.</p>
                  <button
                    type="button"
                    className="rmd-btn rmd-btn-sm"
                    onClick={() => {
                      setSearchQuery('');
                      setSelectedDoctorFilter('ALL');
                      setStatusFilter('ALL');
                      setQueueScope('all');
                      loadSyncStatus('', 'all');
                    }}
                  >
                    Reset Filters
                  </button>
                </div>
              );
            }
            return (
              <div className="rmd-table-wrap">
                <table className="rmd-table">
                  <thead>
                    <tr>
                      <th>Token #</th>
                      <th>Patient &amp; Notes</th>
                      <th>Age</th>
                      <th>Gender</th>
                      <th>Doctor / Dept</th>
                      <th>Docs</th>
                      <th>Status / Sync</th>
                      <th style={{ textAlign: 'right' }}>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleTickets.map((ticket: any, idx: number) => {
                      const docList = Array.isArray(ticket.attached_docs) ? ticket.attached_docs : [];
                      const isGreenStatus =
                        ticket.status === 'IN_CONSULTATION' || ticket.status === 'COMPLETED' || ticket.status === 'SUCCESS';
                      return (
                        <tr key={ticket.ticket_id || idx}>
                          <td className="rmd-mono" style={{ fontWeight: 600, color: 'var(--md-on-primary-container)' }}>
                            <button
                              type="button"
                              className="rmd-copy-pill"
                              onClick={() => copyToClipboardWithToast(ticket.token_number || ticket.ticket_id, 'Token')}
                              title="Copy token number"
                            >
                              <span>{ticket.token_number}</span>
                              <Copy size={11} style={{ opacity: 0.7 }} />
                            </button>
                          </td>
                          <td>
                            {editingTicket?.ticket_id === ticket.ticket_id ? (
                              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                                <input type="text" className="rmd-input" style={{ padding: '5px 8px' }} value={editName} onChange={(e) => handleInlinePatientChange('name', e.target.value)} />
                                <input type="tel" maxLength={10} className="rmd-input rmd-mono" style={{ padding: '5px 8px' }} value={editPhone} onChange={(e) => handleInlinePatientChange('phone', e.target.value)} />
                                <input type="text" className="rmd-input" style={{ padding: '5px 8px' }} placeholder="Extra notes..." value={editExtraNotes} onChange={(e) => handleInlinePatientChange('extra_notes', e.target.value)} />
                                <div style={{ display: 'flex', gap: 6 }}>
                                  <button type="button" onClick={handleSaveEdit} className="rmd-btn rmd-btn-sm rmd-btn-primary">Save</button>
                                  <button type="button" onClick={() => setEditingTicket(null)} className="rmd-btn rmd-btn-sm">Close</button>
                                </div>
                              </div>
                            ) : (
                              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                <div>
                                  <div style={{ fontWeight: 500 }}>{ticket.patient_name || 'Walk-in Patient'}</div>
                                  <div className="rmd-mono rmd-muted" style={{ fontSize: 11.5 }}>{ticket.patient_phone || '—'}</div>
                                  {ticket.extra_notes && <div className="rmd-muted" style={{ fontSize: 11 }}>Note: {ticket.extra_notes}</div>}
                                </div>
                                <button type="button" onClick={() => openEdit(ticket)} className="rmd-btn rmd-btn-sm rmd-btn-subtle">
                                  Edit
                                </button>
                              </div>
                            )}
                          </td>
                          <td className="rmd-num">
                            {editingTicket?.ticket_id === ticket.ticket_id ? (
                              <input type="number" min={1} max={120} className="rmd-input rmd-mono" style={{ width: 62, padding: '5px 8px' }} value={editAge} onChange={(e) => handleInlinePatientChange('age', e.target.value)} />
                            ) : (
                              ticket.patient_age != null ? `${ticket.patient_age} yrs` : '—'
                            )}
                          </td>
                          <td>
                            {editingTicket?.ticket_id === ticket.ticket_id ? (
                              <select className="rmd-select" style={{ width: 90, padding: '5px 8px' }} value={editGender} onChange={(e) => handleInlinePatientChange('gender', e.target.value)}>
                                <option value="">—</option>
                                <option value="Male">Male</option>
                                <option value="Female">Female</option>
                                <option value="Other">Other</option>
                              </select>
                            ) : (
                              ticket.patient_gender || '—'
                            )}
                          </td>
                          <td>
                            {editingTicket?.ticket_id === ticket.ticket_id ? (
                              <select className="rmd-select" style={{ maxWidth: 180, padding: '5px 8px' }} value={editDoctorId} onChange={(e) => handleInlinePatientChange('doctor_id', e.target.value)}>
                                <option value="">Duty Doctor</option>
                                {[...doctors]
                                  .sort((a, b) => (a.name || '').localeCompare(b.name || ''))
                                  .map((doc: any) => (
                                    <option key={doc.id} value={doc.id}>
                                      {doc.name} ({doc.room_number})
                                    </option>
                                  ))}
                              </select>
                            ) : (
                              <>
                                <div style={{ fontSize: 12 }}>{ticket.department_name || 'General'}</div>
                                <div className="rmd-muted" style={{ fontSize: 11.5 }}>{ticket.doctor_name || ticket.doctor_id || 'Duty'}</div>
                              </>
                            )}
                          </td>
                          <td>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                              {docList.length > 0 && (
                                <button type="button" onClick={() => setDocsModalTicket(ticket)} className="rmd-btn rmd-btn-sm">
                                  {docList.length} Doc{docList.length > 1 ? 's' : ''}
                                </button>
                              )}
                              <button type="button" onClick={() => setDocsModalTicket(ticket)} className="rmd-btn rmd-btn-sm" aria-label="Open documents popup">
                                <Plus size={13} strokeWidth={1.8} />
                              </button>
                            </div>
                          </td>
                          <td>
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                              <span className={`rmd-badge ${isGreenStatus ? 'rmd-badge-green' : 'rmd-badge-muted'}`}>
                                {ticket.status}
                              </span>
                              <span className={`rmd-badge ${ticket.synced ? 'rmd-badge-green' : 'rmd-badge-muted'}`}>
                                {ticket.synced ? 'Cloud' : 'Local'}
                              </span>
                            </div>
                          </td>
                          <td style={{ textAlign: 'right' }}>
                            <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
                              {ticket.patient_phone && (
                                <button type="button" onClick={() => handleSendTicketWhatsApp(ticket)} className="rmd-btn rmd-btn-sm">
                                  WhatsApp
                                </button>
                              )}
                              {ticket.status === 'WAITING' && (
                                <button type="button" onClick={() => handleStatusChange(ticket.ticket_id, 'NOW_CALLING')} className="rmd-btn rmd-btn-sm rmd-btn-primary">
                                  Call
                                </button>
                              )}
                              {(ticket.status === 'WAITING' || ticket.status === 'NOW_CALLING') && (
                                <button type="button" onClick={() => handleStatusChange(ticket.ticket_id, 'IN_CONSULTATION')} className="rmd-btn rmd-btn-sm">
                                  Consult
                                </button>
                              )}
                              {ticket.status !== 'COMPLETED' && ticket.status !== 'SUCCESS' && ticket.status !== 'FAILED' && (
                                <button type="button" onClick={() => handleStatusChange(ticket.ticket_id, 'COMPLETED')} className="rmd-btn rmd-btn-sm">
                                  Complete
                                </button>
                              )}
                              {(ticket.status === 'SKIPPED' || ticket.status === 'REJECTED' || ticket.status === 'COMPLETED' || ticket.status === 'IN_CONSULTATION') && (
                                <button type="button" onClick={() => handleStatusChange(ticket.ticket_id, 'WAITING')} className="rmd-btn rmd-btn-sm">
                                  Requeue
                                </button>
                              )}
                              {(ticket.status === 'WAITING' || ticket.status === 'NOW_CALLING') && (
                                <button type="button" onClick={() => handleStatusChange(ticket.ticket_id, 'SKIPPED')} className="rmd-btn rmd-btn-sm">
                                  Skip
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            );
          })()}
        </section>
      )}

      {activeTab === 'files' && (
        <section className="rmd-card" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
            <div>
              <h2 className="rmd-page-heading">Receptionist File Management</h2>
              <p className="rmd-muted" style={{ marginTop: 4 }}>
                Repository <span className="rmd-mono">data/receptionist/</span> ({receptionistFiles.total_files || 0} files)
              </p>
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" onClick={loadReceptionistFiles} disabled={fileLoading} className="rmd-btn rmd-btn-sm">
                {fileLoading ? <Spinner size="xs" /> : <RefreshCw size={13} strokeWidth={1.7} />}
                <span>{fileLoading ? 'Refreshing...' : 'Refresh'}</span>
              </button>
              <button type="button" onClick={handleExportReport} disabled={isExportingReport} className="rmd-btn rmd-btn-sm rmd-btn-primary">
                {isExportingReport && <Spinner size="xs" />}
                <span>{isExportingReport ? 'Generating...' : '+ Export Shift Report CSV'}</span>
              </button>
            </div>
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {(['all', 'rdbmanager', 'tickets', 'reports', 'receipts', 'logs'] as const).map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => setFileCategory(c)}
                  className={`rmd-btn rmd-btn-sm ${fileCategory === c ? 'rmd-btn-primary' : ''}`}
                >
                  {c.toUpperCase()} ({c === 'all' ? receptionistFiles.total_files : receptionistFiles.counts?.[c] || 0})
                </button>
              ))}
            </div>
            <input
              type="text"
              className="rmd-input"
              style={{ width: 220 }}
              placeholder="Search files..."
              value={fileSearch}
              onChange={(e) => setFileSearch(e.target.value)}
            />
          </div>

          {(() => {
            const filtered = (receptionistFiles.files || []).filter((f: any) => {
              const matchesCat = fileCategory === 'all' || f.category === fileCategory;
              const matchesSearch =
                !fileSearch ||
                f.name.toLowerCase().includes(fileSearch.toLowerCase()) ||
                f.rel_path.toLowerCase().includes(fileSearch.toLowerCase());
              return matchesCat && matchesSearch;
            });
            if (filtered.length === 0) {
              return (
                <div className="rmd-card-elevated" style={{ textAlign: 'center', padding: 24 }}>
                  {fileLoading ? (
                    <Spinner size="md" label="Loading receptionist repository files..." />
                  ) : (
                    <p className="rmd-muted">No files found in this category.</p>
                  )}
                </div>
              );
            }
            return (
              <div className="rmd-table-wrap">
                <table className="rmd-table">
                  <thead>
                    <tr>
                      <th>File Name</th>
                      <th>Category</th>
                      <th>Size</th>
                      <th>Modified</th>
                      <th style={{ textAlign: 'right' }}>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filtered.map((f: any) => (
                      <tr key={f.rel_path}>
                        <td className="rmd-mono" style={{ fontWeight: 500 }}>{f.name}</td>
                        <td><span className="rmd-badge">{f.category}</span></td>
                        <td className="rmd-num rmd-muted">{f.size_formatted}</td>
                        <td className="rmd-mono rmd-muted">{f.modified_at}</td>
                        <td style={{ textAlign: 'right' }}>
                          <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
                            {!f.name.endsWith('.pdf') && (
                              <button type="button" onClick={() => handleViewFile(f.rel_path, f.name)} className="rmd-btn rmd-btn-sm">
                                View
                              </button>
                            )}
                            <button type="button" onClick={() => handleDownload(f.rel_path)} className="rmd-btn rmd-btn-sm rmd-btn-primary">
                              Download
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          })()}

          {filePreview && (
            <div onClick={() => setFilePreview(null)} className="rmd-modal-backdrop">
              <div onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label={filePreview.name} className="rmd-modal-card" style={{ maxWidth: 740 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <div>
                    <h3 className="rmd-section-heading">{filePreview.name}</h3>
                    <p className="rmd-muted rmd-mono">data/receptionist/{filePreview.path}</p>
                  </div>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button type="button" onClick={() => handleDownload(filePreview.path)} className="rmd-btn rmd-btn-sm rmd-btn-primary">
                      Download
                    </button>
                    <button type="button" onClick={() => setFilePreview(null)} className="rmd-btn rmd-btn-sm">
                      Close
                    </button>
                  </div>
                </div>
                <pre className="rmd-card-elevated rmd-mono" style={{ maxHeight: '58vh', overflowY: 'auto', fontSize: 12, whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}>
                  {filePreview.content}
                </pre>
              </div>
            </div>
          )}
        </section>
      )}

      {activeTab === 'scanner' && (
        <section className="rmd-card" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <h2 className="rmd-page-heading">Scan Patient QR</h2>
          <div style={{ maxWidth: 380, margin: '0 auto', width: '100%', overflow: 'hidden', borderRadius: 12, border: '1px solid var(--md-primary)' }}>
            <QrScannerBox onScan={onScan} />
          </div>
          {scanResult && (
            <div className="rmd-card-elevated" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span className="rmd-badge rmd-badge-green rmd-mono">Token: {scanResult}</span>
                <button type="button" onClick={() => window.print()} className="rmd-btn rmd-btn-sm rmd-btn-primary">
                  Print Final Bill
                </button>
              </div>
              <div>
                <div className="rmd-label">AI Patient Summary</div>
                {loadingSummary ? (
                  <div style={{ padding: '6px 0' }}>
                    <Spinner size="sm" label="Generating clinical summary..." />
                  </div>
                ) : (
                  <p>{aiSummary}</p>
                )}
              </div>
            </div>
          )}
        </section>
      )}

      {activeTab === 'schedule' && (
        <section className="rmd-card" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <h2 className="rmd-page-heading">Doctor Timetables &amp; Roster</h2>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {doctors.map((doc, idx) => (
              <div key={doc.id || idx} className="rmd-card-elevated" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
                <div>
                  <div style={{ fontWeight: 600, fontSize: 15 }}>{doc.name}</div>
                  <div className="rmd-muted">{doc.specialty} · {doc.room_number}</div>
                  <div className="rmd-mono" style={{ fontSize: 12, color: 'var(--md-on-primary-container)', marginTop: 2 }}>
                    Fee: {formatPrice(doc.consultation_fee || 500)}
                  </div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <input
                    type="text"
                    className="rmd-input"
                    style={{ width: 210 }}
                    defaultValue={doc.shift_schedule || ''}
                    placeholder="09:00 AM - 05:00 PM"
                    onChange={(e) => handleScheduleChangeDebounced(doc.id, e.target.value)}
                    onBlur={(e) => {
                      if (autosaveEnabled) handleUpdateSchedule(doc.id, e.target.value, true);
                    }}
                  />
                  <span className={`rmd-badge ${doc.is_available ? 'rmd-badge-green' : 'rmd-badge-muted'}`}>
                    {doc.is_available ? 'PRESENT' : 'ABSENT'}
                  </span>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {activeTab === 'departments' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <section className="rmd-card" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
              <div>
                <h2 className="rmd-page-heading">Hospital Departments Directory</h2>
                <p className="rmd-muted" style={{ marginTop: 4 }}>
                  Synced with departments.csv &amp; doctors.csv.
                </p>
              </div>
              <button type="button" onClick={() => setActiveTab('rdb')} className="rmd-btn rmd-btn-sm rmd-btn-primary">
                Manage in RDB Manager
              </button>
            </div>

            <div className="rmd-table-wrap">
              <table className="rmd-table">
                <thead>
                  <tr>
                    <th>Department</th>
                    <th>Code</th>
                    <th>Wait Time</th>
                    <th>Assigned Doctors</th>
                    <th>Rooms &amp; Fees</th>
                  </tr>
                </thead>
                <tbody>
                  {departments.length === 0 ? (
                    <tr>
                      <td colSpan={5} style={{ textAlign: 'center', padding: 20 }}>
                        <span className="rmd-muted">No departments loaded yet.</span>
                      </td>
                    </tr>
                  ) : (
                    departments.map((dept: any) => {
                      const deptDocs = doctors.filter((d: any) => d.department_id === dept.id);
                      const leadSummary =
                        deptDocs.length > 0
                          ? deptDocs.slice(0, 2).map((d: any) => d.name).join(', ') +
                            (deptDocs.length > 2 ? ` (+${deptDocs.length - 2})` : '')
                          : 'No doctors assigned';
                      const roomsFees =
                        deptDocs.length > 0
                          ? deptDocs.slice(0, 2).map((d: any) => `${d.room_number} (${formatPrice(d.consultation_fee || 0)})`).join(' · ')
                          : dept.description || '—';
                      return (
                        <tr key={dept.id}>
                          <td>
                            <div style={{ fontWeight: 600 }}>{dept.name}</div>
                            <div className="rmd-mono rmd-muted" style={{ fontSize: 11 }}>{dept.id}</div>
                          </td>
                          <td><span className="rmd-badge rmd-badge-green rmd-mono">{dept.code}</span></td>
                          <td className="rmd-num">~{dept.wait_time_minutes} min</td>
                          <td>
                            <strong className="rmd-num" style={{ color: 'var(--md-on-primary-container)' }}>{deptDocs.length}</strong>{' '}
                            <span className="rmd-muted">{leadSummary}</span>
                          </td>
                          <td className="rmd-muted">{roomsFees}</td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </section>

          <section className="rmd-card" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div>
              <h3 className="rmd-section-heading">rekovMD Staff Login Accounts (Read-Only)</h3>
              <p className="rmd-muted" style={{ marginTop: 2 }}>
                Non-sensitive directory fetched from <span className="rmd-mono">GET /api/v1/auth/rmd-staff</span> (<span className="rmd-mono">rmd_doctor</span> &amp; <span className="rmd-mono">rmd_receptionist</span>).
              </p>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 14 }}>
              <div className="rmd-table-wrap">
                <table className="rmd-table">
                  <thead>
                    <tr>
                      <th>Doctor ID</th>
                      <th>Name</th>
                      <th>Username</th>
                      <th>Room</th>
                      <th>Active</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rmdDoctors.length === 0 ? (
                      <tr>
                        <td colSpan={5} style={{ textAlign: 'center', padding: 20 }}>
                          <span className="rmd-muted">No doctor accounts returned from rmd_doctor.</span>
                        </td>
                      </tr>
                    ) : (
                      rmdDoctors.map((d) => (
                        <tr key={d.doctor_id}>
                          <td className="rmd-mono">{d.doctor_id}</td>
                          <td>{d.name}</td>
                          <td className="rmd-mono" style={{ color: 'var(--md-on-primary-container)' }}>
                            <button
                              type="button"
                              className="rmd-copy-pill"
                              onClick={() => copyToClipboardWithToast(d.username, 'Doctor username')}
                              title="Copy username"
                            >
                              <span>{d.username}</span>
                              <Copy size={11} style={{ opacity: 0.7 }} />
                            </button>
                          </td>
                          <td>{d.room_number || '—'}</td>
                          <td>
                            <span className={`rmd-badge ${d.is_active ? 'rmd-badge-green' : 'rmd-badge-muted'}`}>
                              {d.is_active ? 'Active' : 'Inactive'}
                            </span>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>

              <div className="rmd-table-wrap">
                <table className="rmd-table">
                  <thead>
                    <tr>
                      <th>Staff ID</th>
                      <th>Name</th>
                      <th>Username</th>
                      <th>Desk</th>
                      <th>Active</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rmdReceptionists.length === 0 ? (
                      <tr>
                        <td colSpan={5} style={{ textAlign: 'center', padding: 20 }}>
                          <span className="rmd-muted">No receptionist accounts returned from rmd_receptionist.</span>
                        </td>
                      </tr>
                    ) : (
                      rmdReceptionists.map((r) => (
                        <tr key={r.receptionist_id}>
                          <td className="rmd-mono">{r.receptionist_id}</td>
                          <td>{r.name}</td>
                          <td className="rmd-mono" style={{ color: 'var(--md-on-primary-container)' }}>
                            <button
                              type="button"
                              className="rmd-copy-pill"
                              onClick={() => copyToClipboardWithToast(r.username, 'Receptionist username')}
                              title="Copy username"
                            >
                              <span>{r.username}</span>
                              <Copy size={11} style={{ opacity: 0.7 }} />
                            </button>
                          </td>
                          <td>{r.desk_label || '—'}</td>
                          <td>
                            <span className={`rmd-badge ${r.is_active ? 'rmd-badge-green' : 'rmd-badge-muted'}`}>
                              {r.is_active ? 'Active' : 'Inactive'}
                            </span>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </section>
        </div>
      )}

      {activeTab === 'backup' && (
        <section className="rmd-card" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div>
            <h2 className="rmd-page-heading">Pure-CSV Offline Backup &amp; Cloud Sync</h2>
            <p className="rmd-muted" style={{ marginTop: 4 }}>
              All hospital records are backed up locally under <span className="rmd-mono">data/backup_offline/</span> and synced when cloud is reachable.
            </p>
          </div>

          <div className="rmd-kpi-grid">
            <div className="rmd-kpi-card">
              <span className="rmd-kpi-label">Backup Folder</span>
              <span className="rmd-mono" style={{ fontSize: 13 }}>{syncStatus.backup_directory || 'data/backup_offline'}</span>
            </div>
            <div className="rmd-kpi-card">
              <span className="rmd-kpi-label">Consolidated CSV Tables</span>
              <span className="rmd-kpi-value">{syncStatus.offline_backups_count || 0}</span>
            </div>
            <div className="rmd-kpi-card">
              <span className="rmd-kpi-label">Cloud Sync Status</span>
              <span className="rmd-kpi-value" style={{ fontSize: 15 }}>
                {syncStatus.supabase_connected ? 'Cloud Operational' : 'Offline Local Mode'}
              </span>
            </div>
          </div>

          {Array.isArray(syncStatus.backup_tables) && syncStatus.backup_tables.length > 0 && (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(210px, 1fr))', gap: 10 }}>
              {syncStatus.backup_tables.map((tbl: any) => (
                <div key={tbl.name} className="rmd-card-elevated">
                  <div className="rmd-mono" style={{ fontWeight: 600 }}>{tbl.name}</div>
                  <div className="rmd-muted rmd-num" style={{ fontSize: 12, marginTop: 4 }}>
                    {tbl.rows || 0} rows · {(Number(tbl.size_bytes || 0) / 1024).toFixed(1)} KB
                  </div>
                </div>
              ))}
            </div>
          )}

          <div>
            <button type="button" onClick={handleManualSync} disabled={isSyncing} className="rmd-btn rmd-btn-primary">
              {isSyncing ? <Spinner size="xs" /> : <RefreshCw size={14} strokeWidth={1.7} />}
              <span>{isSyncing ? 'Running CSV Backup & Sync...' : 'Trigger Full CSV Backup & Sync'}</span>
            </button>
          </div>
        </section>
      )}
      </div>

      <ReceptionistTicketDocsModal
        ticket={docsModalTicket}
        onClose={() => setDocsModalTicket(null)}
        onDocsUpdated={(tid, nextDocs, sid) => {
          setSyncStatus((prev: any) => ({
            ...prev,
            recent_tickets: (prev.recent_tickets || []).map((t: any) =>
              t.ticket_id === tid ? { ...t, attached_docs: nextDocs, session_id: sid } : t,
            ),
          }));
        }}
      />
    </AppShell>
  );
}

export default ReceptionistDeskView;
