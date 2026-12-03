'use client';

import React, { useState, useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { MediVERSENav } from '@/components/common/MediVERSENav';
import { Scanner } from '@yudiel/react-qr-scanner';
import { api, fetchSyncStatus, triggerSync, sendTicketWhatsApp } from '@/services/api';
import { useCurrency } from '@/contexts/CurrencyContext';
import { RdbManagerPanel } from '@/components/receptionist/RdbManagerPanel';
import { CloudApiKeysPanel } from '@/components/receptionist/CloudApiKeysPanel';
import {
  ReceptionistMenuItem,
  DEFAULT_RECEPTIONIST_MENU,
} from '@/components/receptionist/ReceptionistBurgerMenu';
import { ReceptionistHistoryAudit } from '@/components/receptionist/ReceptionistHistoryAudit';
import { ReceptionistTicketDocsModal } from '@/components/receptionist/ReceptionistTicketDocsModal';
import { BotRegistrationsPanel } from '@/components/receptionist/BotRegistrationsPanel';

export default function ReceptionistPage() {
  const router = useRouter();
  const { formatPrice } = useCurrency();
  const [activeTab, setActiveTab] = useState<'queue' | 'botchats' | 'history' | 'rdbmanager' | 'apikeys' | 'files' | 'scan' | 'timetable' | 'departments' | 'backup'>('queue');
  const [burgerOpen, setBurgerOpen] = useState(false);
  const [menuItems, setMenuItems] = useState<ReceptionistMenuItem[]>(DEFAULT_RECEPTIONIST_MENU);
  const [autosaveEnabled, setAutosaveEnabled] = useState(true);
  const [autosaveLabel, setAutosaveLabel] = useState('AUTOSAVE READY');
  const menuSaveTimerRef = useRef<any>(null);
  const editSaveTimerRef = useRef<any>(null);
  const scheduleSaveTimersRef = useRef<Record<string, any>>({});
  const [queueScope, setQueueScope] = useState<'live' | 'all'>('all');
  const [selectedDoctorFilter, setSelectedDoctorFilter] = useState<string>('ALL');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [dataSourceTag, setDataSourceTag] = useState<string>('LIVE CSV');
  
  const [doctors, setDoctors] = useState<any[]>([]);
  const [departments, setDepartments] = useState<any[]>([]);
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

  // Receptionist Dedicated File Management System State
  const [receptionistFiles, setReceptionistFiles] = useState<any>({
    directory: 'data/receptionist',
    total_files: 0,
    total_size_formatted: '0 B',
    counts: { tickets: 0, reports: 0, receipts: 0, logs: 0, rdbmanager: 0 },
    files: []
  });
  const [fileCategory, setFileCategory] = useState<'all' | 'tickets' | 'reports' | 'receipts' | 'logs' | 'rdbmanager'>('all');
  const [fileSearch, setFileSearch] = useState('');
  const [filePreview, setFilePreview] = useState<{ path: string; name: string; content: string } | null>(null);
  const [isExportingReport, setIsExportingReport] = useState(false);
  const [fileLoading, setFileLoading] = useState(false);


  // Supabase & Offline Backup Sync State (hydrated strictly from live API)
  const [syncStatus, setSyncStatus] = useState<any>({
    supabase_configured: false,
    supabase_connected: false,
    total_tickets: 0,
    synced_count: 0,
    unsynced_count: 0,
    offline_backups_count: 0,
    backup_directory: '',
    recent_tickets: []
  });
  const [isSyncing, setIsSyncing] = useState(false);
  const [syncFeedback, setSyncFeedback] = useState<string | null>(null);

  useEffect(() => {
    const role = localStorage.getItem('user_role');
    if (role !== 'RECEPTIONIST') {
      router.push('/login');
    } else {
      fetchDoctors();
      loadSyncStatus();
      loadMenuConfig();
    }
    const onDbMutated = () => {
      fetchDoctors();
      loadSyncStatus();
    };
    window.addEventListener('receptionist-db-mutated', onDbMutated);
    return () => window.removeEventListener('receptionist-db-mutated', onDbMutated);
  }, [router]);

  const loadMenuConfig = async () => {
    const stripRemovedItems = (items: ReceptionistMenuItem[]) =>
      items.filter((it) => it.id !== 'ai' && it.target_tab !== 'ai');
    try {
      const cfg = await api.get('/receptionist/menu-config');
      if (cfg && Array.isArray(cfg.items) && cfg.items.length > 0) {
        setMenuItems(stripRemovedItems(cfg.items));
        if (typeof cfg.autosave_enabled === 'boolean') {
          setAutosaveEnabled(cfg.autosave_enabled);
        }
        return;
      }
    } catch {}
    try {
      const cached = localStorage.getItem('rec_burger_menu_cfg');
      if (cached) {
        const parsed = JSON.parse(cached);
        if (Array.isArray(parsed.items) && parsed.items.length > 0) {
          setMenuItems(stripRemovedItems(parsed.items));
        }
      }
    } catch {}
  };

  const persistMenuConfig = (nextItems: ReceptionistMenuItem[], nextAutosave: boolean) => {
    setMenuItems(nextItems);
    setAutosaveEnabled(nextAutosave);
    try {
      localStorage.setItem('rec_burger_menu_cfg', JSON.stringify({ items: nextItems, autosave_enabled: nextAutosave }));
    } catch {}
    if (!nextAutosave) return;
    if (menuSaveTimerRef.current) clearTimeout(menuSaveTimerRef.current);
    setAutosaveLabel('AUTOSAVING MENU...');
    menuSaveTimerRef.current = setTimeout(async () => {
      try {
        await api.put('/receptionist/menu-config', { items: nextItems, autosave_enabled: nextAutosave });
        const ts = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        setAutosaveLabel(`AUTOSAVED ${ts}`);
      } catch {
        setAutosaveLabel('SAVED LOCALLY (FALLBACK)');
      }
    }, 650);
  };

  // Periodic refresh for queue and sync status
  useEffect(() => {
    const interval = setInterval(() => {
      loadSyncStatus();
    }, 8000);
    return () => clearInterval(interval);
  }, [searchQuery, queueScope]);

  const loadSyncStatus = async (queryOverride?: string, scopeOverride?: 'live' | 'all') => {
    const activeQ = (queryOverride !== undefined ? queryOverride : searchQuery).trim();
    const activeScope = scopeOverride || queueScope;
    try {
      const data = await fetchSyncStatus();
      if (data) {
        if (activeQ) {
          try {
            const searchRes = await api.get(`/receptionist/tickets/search?query=${encodeURIComponent(activeQ)}`);
            data.recent_tickets = searchRes;
            setDataSourceTag('LIVE SEARCH');
          } catch {
            // Fallback 1: resilient merged archive search
            try {
              const allRes = await api.get('/receptionist/tickets/all');
              const qLow = activeQ.toLowerCase();
              data.recent_tickets = (allRes.tickets || []).filter((t: any) =>
                `${t.ticket_id || ''} ${t.token_number || ''} ${t.patient_name || ''} ${t.patient_phone || ''}`
                  .toLowerCase()
                  .includes(qLow)
              );
              setDataSourceTag(`FALLBACK (${String(allRes.source || 'ARCHIVE').toUpperCase()})`);
            } catch {
              // Fallback 2: filter current in-memory tickets
              const qLow = activeQ.toLowerCase();
              data.recent_tickets = (syncStatus.recent_tickets || []).filter((t: any) =>
                `${t.ticket_id || ''} ${t.token_number || ''} ${t.patient_name || ''} ${t.patient_phone || ''}`
                  .toLowerCase()
                  .includes(qLow)
              );
              setDataSourceTag('CLIENT CACHE FALLBACK');
            }
          }
        } else if (activeScope === 'all') {
          try {
            const allRes = await api.get('/receptionist/tickets/all');
            data.recent_tickets = allRes.tickets || [];
            setDataSourceTag(`ALL RECORDS (${String(allRes.source || 'CSV').toUpperCase()})`);
          } catch {
            const liveRes = await api.get('/receptionist/tickets/live').catch(() => []);
            data.recent_tickets = liveRes;
            setDataSourceTag('LIVE QUEUE FALLBACK');
          }
        } else {
          try {
            const liveRes = await api.get('/receptionist/tickets/live');
            data.recent_tickets = liveRes;
            setDataSourceTag('LIVE CSV');
          } catch {
            const allRes = await api.get('/receptionist/tickets/all').catch(() => ({ tickets: syncStatus.recent_tickets || [] }));
            data.recent_tickets = allRes.tickets || [];
            setDataSourceTag('ARCHIVE FALLBACK');
          }
        }
        setSyncStatus(data);
      }
    } catch (e) {
      console.error('Failed to load sync status:', e);
    }
  };

  const handleManualSync = async () => {
    setIsSyncing(true);
    setSyncFeedback(null);
    try {
      const res = await triggerSync();
      setSyncFeedback(`Successfully synchronized! ${res.synced_in_run || 0} tickets pushed to Cloud DB (${res.pulled_from_supabase || 0} pulled). ${res.total_offline_backups || 0} consolidated CSV backup tables verified.`);
      await loadSyncStatus();
    } catch (e) {
      setSyncFeedback('Sync completed locally. Consolidated CSV backup saved.');
      await loadSyncStatus();
    } finally {
      setIsSyncing(false);
      setTimeout(() => setSyncFeedback(null), 7000);
    }
  };

  const fetchDoctors = async () => {
    try {
      const [docsRes, deptsRes] = await Promise.all([
        api.get('/kiosk/doctors').catch(() => []),
        api.get('/kiosk/departments').catch(() => []),
      ]);
      if (Array.isArray(docsRes)) setDoctors(docsRes);
      if (Array.isArray(deptsRes)) setDepartments(deptsRes);
    } catch (e) {
      console.error(e);
    }
  };

  const handleUpdateSchedule = async (doctorId: string, newSchedule: string, silent = false) => {
    setAutosaveLabel('AUTOSAVING ROSTER...');
    try {
      await api.post(`/doctors/${doctorId}/schedule`, { shift_schedule: newSchedule });
      await api.post('/receptionist/audit-logs', {
        action: 'DOCTOR_SCHEDULE_AUTOSAVE',
        entity: doctorId,
        after: newSchedule,
        details: `Updated shift schedule for ${doctorId} to "${newSchedule}"`,
      }).catch(() => {});
      const ts = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      setAutosaveLabel(`AUTOSAVED ${ts}`);
      if (!silent) {
        setSyncFeedback(`Saved roster schedule for ${doctorId}`);
        setTimeout(() => setSyncFeedback(null), 3500);
      }
      fetchDoctors();
    } catch {
      setAutosaveLabel('ROSTER SAVE FAILED');
    }
  };

  const handleScheduleChangeDebounced = (doctorId: string, val: string) => {
    if (!autosaveEnabled) return;
    setAutosaveLabel('EDITING...');
    if (scheduleSaveTimersRef.current[doctorId]) {
      clearTimeout(scheduleSaveTimersRef.current[doctorId]);
    }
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
      } catch (e) {
        setAiSummary('Unable to generate summary for this patient/ticket.');
      } finally {
        setLoadingSummary(false);
      }
    }
  };

  const handleStatusChange = async (
    ticketId: string,
    status: 'SUCCESS' | 'FAILED' | 'WAITING' | 'NOW_CALLING' | 'IN_CONSULTATION' | 'COMPLETED' | 'SKIPPED' | 'REJECTED'
  ) => {
    try {
      await api.put(`/receptionist/tickets/${ticketId}/status`, { status });
      loadSyncStatus();
    } catch (e) {
      alert('Failed to update status');
    }
  };

  const handleSendTicketWhatsApp = async (ticket: any) => {
    try {
      const res = await sendTicketWhatsApp(ticket.ticket_id, ticket.patient_phone);
      setSyncFeedback(`WhatsApp receipt sent to ${res.chat_id || ticket.patient_phone}`);
      setTimeout(() => setSyncFeedback(null), 5000);
    } catch (e: any) {
      alert(e?.message || 'Failed to send WhatsApp message via WAHA');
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
    closeAfter = false
  ) => {
    if (!ticket) return;
    const cleanPhone = phone.replace(/\D/g, '').slice(0, 10);
    if (cleanPhone.length !== 10) {
      setAutosaveLabel('PHONE MUST BE 10 DIGITS');
      return;
    }
    const parsedAge = ageStr.trim() ? parseInt(ageStr.trim(), 10) : null;
    if (parsedAge !== null && (Number.isNaN(parsedAge) || parsedAge < 1 || parsedAge > 120)) {
      setAutosaveLabel('AGE MUST BE 1–120');
      return;
    }
    const cleanGender = genderStr.trim() || undefined;
    const cleanNotes = extraNotesStr.trim();
    setAutosaveLabel('AUTOSAVING...');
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
      setAutosaveLabel(`AUTOSAVED ${ts}`);
      const matchedDoc = doctors.find((d: any) => d.id === doctorIdStr);
      setSyncStatus((prev: any) => ({
        ...prev,
        recent_tickets: (prev.recent_tickets || []).map((t: any) =>
          t.ticket_id === ticket.ticket_id
            ? {
                ...t,
                patient_name: name,
                patient_phone: cleanPhone,
                patient_age: parsedAge ?? t.patient_age,
                patient_gender: cleanGender ?? t.patient_gender,
                extra_notes: cleanNotes,
                ...(matchedDoc ? { doctor_id: matchedDoc.id, doctor_name: matchedDoc.name, department_id: matchedDoc.department_id, room_number: matchedDoc.room_number } : {}),
              }
            : t
        ),
      }));
      if (closeAfter) setEditingTicket(null);
      loadSyncStatus();
    } catch {
      try {
        localStorage.setItem(
          `rec_draft_${ticket.ticket_id}`,
          JSON.stringify({ patient_name: name, patient_phone: cleanPhone, patient_age: parsedAge, patient_gender: cleanGender, extra_notes: cleanNotes, doctor_id: doctorIdStr })
        );
      } catch {}
      setAutosaveLabel('SAVED LOCALLY (FALLBACK)');
    }
  };

  const handleSaveEdit = async () => {
    await persistPatientEdit(editingTicket, editName, editPhone, editAge, editGender, editExtraNotes, editDoctorId, true);
  };

  const handleInlinePatientChange = (field: 'name' | 'phone' | 'age' | 'gender' | 'extra_notes' | 'doctor_id', val: string) => {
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
    setAutosaveLabel('EDITING...');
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
      if (res && res.files) {
        setReceptionistFiles(res);
      }
    } catch (e) {
      console.error('Failed to load receptionist files:', e);
    } finally {
      setFileLoading(false);
    }
  };

  useEffect(() => {
    if (activeTab === 'files') {
      loadReceptionistFiles();
    }
  }, [activeTab]);

  const handleExportReport = async () => {
    setIsExportingReport(true);
    try {
      const res = await api.post('/receptionist/files/export', {});
      alert(`Shift report successfully generated!\nSaved in: data/receptionist/${res.csv_file}`);
      loadReceptionistFiles();
    } catch (e) {
      alert('Failed to generate shift report');
    } finally {
      setIsExportingReport(false);
    }
  };

  const handleViewFile = async (relPath: string, fileName: string) => {
    try {
      const res = await api.get(`/receptionist/files/content?path=${encodeURIComponent(relPath)}`);
      setFilePreview({ path: relPath, name: fileName, content: res.content });
    } catch (e) {
      alert('Could not load file preview');
    }
  };

  const handleDownload = (relPath: string) => {
    const host = typeof window !== 'undefined' ? window.location.hostname : 'localhost';
    const port = typeof window !== 'undefined' ? window.location.port || '3000' : '3000';
    window.open(`http://${host}:${port}/api/v1/receptionist/files/download?path=${encodeURIComponent(relPath)}`, '_blank');
  };

  return (
    <div style={{ minHeight: '100vh', background: 'var(--bg-main)', color: 'var(--text-primary)', fontFamily: "'Space Grotesk'" }}>
      <MediVERSENav currentModule="receptionist" />

      <main style={{ padding: '86px 24px 48px', maxWidth: 1660, width: '100%', margin: '0 auto' }}>
        {/* Clean Original Header Row */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 16, marginBottom: 20 }}>
          <div>
            <h1 style={{ fontFamily: "'Bebas Neue'", fontSize: 44, letterSpacing: '.04em', margin: 0, lineHeight: 1.05 }}>
              RECEPTIONIST CONTROL DESK
            </h1>
            <p style={{ color: 'var(--text-secondary)', margin: '4px 0 0 0', fontSize: 13 }}>
              Patient Queue | Cloud DB Sync | Offline JSON Storage | RDB &amp; API Keys Vault
            </p>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>

            {/* Sync Trigger Button */}
            <button
              onClick={handleManualSync}
              disabled={isSyncing}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                padding: '11px 20px',
                background: isSyncing ? 'rgba(52, 199, 89, 0.2)' : '#34c759',
                color: isSyncing ? '#34c759' : '#000',
                border: isSyncing ? '1px solid #34c759' : 'none',
                fontWeight: 800,
                fontFamily: "'Space Grotesk'",
                fontSize: 12,
                borderRadius: 8,
                cursor: isSyncing ? 'wait' : 'pointer',
                letterSpacing: '.05em',
                textTransform: 'uppercase',
                boxShadow: '0 4px 12px rgba(52, 199, 89, 0.25)',
                transition: 'all 0.2s'
              }}
            >
              <span>{isSyncing ? 'SYNCING DATA...' : 'SYNC TO CLOUD & BACKUP NOW'}</span>
            </button>

            {/* Receptionist Sign Out Button -> Restores Normal User AI Chat */}
            <button
              type="button"
              onClick={() => {
                try {
                  localStorage.removeItem('auth_token');
                  localStorage.removeItem('user_role');
                  localStorage.removeItem('user_id');
                  localStorage.removeItem('user_name');
                } catch {}
                window.dispatchEvent(new Event('mediverse-role-change'));
                router.push('/');
              }}
              title="Sign out Receptionist and restore normal user AI voice chat"
              style={{
                padding: '11px 18px',
                background: 'rgba(217, 22, 54, 0.16)',
                color: '#ff5c77',
                border: '1px solid rgba(217, 22, 54, 0.7)',
                fontWeight: 800,
                fontFamily: "'Space Grotesk'",
                fontSize: 12,
                borderRadius: 8,
                cursor: 'pointer',
                letterSpacing: '.05em',
                textTransform: 'uppercase',
              }}
            >
              SIGN OUT (NORMAL AI)
            </button>
          </div>
        </div>

        {/* Live Cloud DB & Offline Backup Status Banner */}
        <div style={{
          background: 'var(--bg-card)',
          border: '1px solid var(--border-color)',
          borderRadius: 12,
          padding: '14px 20px',
          marginBottom: 18,
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
          gap: 14
        }}>
          {/* Cloud DB Status */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <div style={{
              width: 10, height: 10, borderRadius: '50%',
              background: syncStatus.supabase_connected ? '#34c759' : '#ff3b30',
              boxShadow: syncStatus.supabase_connected ? '0 0 8px #34c759' : '0 0 8px #ff3b30',
              flexShrink: 0,
            }} />
            <div>
              <div style={{ fontSize: 11, textTransform: 'uppercase', color: 'var(--text-secondary)', fontWeight: 700 }}>Cloud Database</div>
              <div style={{ fontSize: 14, fontWeight: 700, color: syncStatus.supabase_connected ? '#34c759' : '#ff3b30' }}>
                {syncStatus.supabase_connected ? 'CONNECTED & LIVE' : 'OFFLINE (FALLBACK)'}
              </div>
            </div>
          </div>

          {/* Local Offline Backup */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <div style={{
              width: 10, height: 10, borderRadius: '50%',
              background: '#007aff',
              boxShadow: '0 0 8px #007aff',
              flexShrink: 0,
            }} />
            <div>
              <div style={{ fontSize: 11, textTransform: 'uppercase', color: 'var(--text-secondary)', fontWeight: 700 }}>Local CSV Backups</div>
              <div style={{ fontSize: 14, fontWeight: 700, color: '#3897ff' }}>
                [BACKUP] {syncStatus.offline_backups_count || 0} CSV Backup Tables Active
              </div>
            </div>
          </div>

          {/* Queue Count */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <div style={{
              width: 10, height: 10, borderRadius: '50%',
              background: '#D91636',
              boxShadow: '0 0 8px #D91636',
              flexShrink: 0,
            }} />
            <div>
              <div style={{ fontSize: 11, textTransform: 'uppercase', color: 'var(--text-secondary)', fontWeight: 700 }}>Total Patients Registered</div>
              <div style={{ fontSize: 14, fontWeight: 700 }}>
                {syncStatus.total_tickets || 0} Tickets ({syncStatus.synced_count || 0} Synced)
              </div>
            </div>
          </div>

          {/* Default Currency Badge */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <div style={{
              width: 10, height: 10, borderRadius: '50%',
              background: '#ffd60a',
              boxShadow: '0 0 8px #ffd60a',
              flexShrink: 0,
            }} />
            <div>
              <div style={{ fontSize: 11, textTransform: 'uppercase', color: 'var(--text-secondary)', fontWeight: 700 }}>Billing Currency</div>
              <div style={{ fontSize: 14, fontWeight: 700, color: '#ffd60a' }}>
                INR (Rupees Default)
              </div>
            </div>
          </div>
        </div>

        {/* Sync Feedback Toast */}
        {syncFeedback && (
          <div style={{
            background: 'rgba(52, 199, 89, 0.15)',
            border: '1px solid #34c759',
            color: '#34c759',
            padding: '12px 18px',
            borderRadius: 8,
            marginBottom: 18,
            fontWeight: 700,
            display: 'flex',
            alignItems: 'center',
            gap: 12
          }}>
            <span>[OK]</span>
            <span>{syncFeedback}</span>
          </div>
        )}

        {/* Full-Width Control Desk Navigation Tabs (Qwen DB runs as a global Receptionist-only floating popup) */}
        <div style={{ display: 'flex', gap: 8, marginBottom: 22, flexWrap: 'wrap' }}>
          {[
            { id: 'queue', label: 'Live Queue & Sync' },
            { id: 'botchats', label: 'Chat Bots (WA & TG)' },
            { id: 'rdbmanager', label: 'RDB Manager & Analyzer' },
            { id: 'apikeys', label: 'API & Keys' },
            { id: 'files', label: 'File Manager' },
            { id: 'scan', label: 'Scan Patient QR' },
            { id: 'timetable', label: 'Doctor Timetables' },
            { id: 'departments', label: 'Dept Staff & Logins' },
            { id: 'backup', label: 'Offline Backup' },
            { id: 'history', label: 'History & Audit' },
          ].map((tab) => {
            const isCurr = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                onClick={() => setActiveTab(tab.id as any)}
                style={{
                  flex: '1 1 130px',
                  padding: '11px 12px',
                  border: `1px solid ${isCurr ? '#D91636' : 'var(--border-color)'}`,
                  background: isCurr ? '#D91636' : 'var(--bg-card)',
                  color: isCurr ? '#fff' : 'var(--text-primary)',
                  fontFamily: "'Space Grotesk'", fontWeight: 700, textTransform: 'uppercase',
                  fontSize: 11.5, letterSpacing: '.04em', cursor: 'pointer', transition: 'all 0.2s',
                  borderRadius: 8
                }}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        {/* TAB: CHAT BOTS (WHATSAPP & TELEGRAM) */}
        {activeTab === 'botchats' && (
          <BotRegistrationsPanel />
        )}

        {/* TAB: HISTORY & AUDIT LOGGER */}
        {activeTab === 'history' && (
          <ReceptionistHistoryAudit
            autosaveEnabled={autosaveEnabled}
            onAutosaveStatus={setAutosaveLabel}
            onStatusChange={handleStatusChange}
            onSendWhatsApp={handleSendTicketWhatsApp}
          />
        )}

        {/* TAB: CLOUD API KEYS & SECRET VAULT */}
        {activeTab === 'apikeys' && (
          <CloudApiKeysPanel />
        )}

        {/* TAB: RDB MANAGER & CSV ANALYZER */}
        {activeTab === 'rdbmanager' && (
          <RdbManagerPanel onDataUpdated={fetchDoctors} />
        )}

        {/* TAB 1: LIVE QUEUE & SYNC */}
        {activeTab === 'queue' && (
          <div style={{ background: 'var(--bg-card)', border: '1px solid var(--border-color)', padding: 26, borderRadius: 14 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 18, flexWrap: 'wrap', gap: 12 }}>
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <h2 style={{ fontFamily: "'Bebas Neue'", fontSize: 30, margin: 0 }}>PATIENT REGISTRATION &amp; SYNC QUEUE</h2>
                  <span style={{ fontSize: 10, fontWeight: 800, padding: '3px 8px', borderRadius: 4, background: 'rgba(52, 199, 89, 0.14)', color: '#34c759', border: '1px solid rgba(52, 199, 89, 0.35)' }}>
                    {dataSourceTag}
                  </span>
                </div>
                <p style={{ color: 'var(--text-secondary)', margin: '4px 0 0 0', fontSize: 13 }}>
                  Real-time synchronization across Pure-CSV Storage, Consolidated CSV Backups, and Supabase Cloud DB.
                </p>
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                <div style={{ display: 'flex', border: '1px solid var(--border-color)', borderRadius: 6, overflow: 'hidden' }}>
                  <button
                    type="button"
                    data-testid="receptionist-scope-all"
                    onClick={() => { setQueueScope('all'); setStatusFilter('ALL'); loadSyncStatus(searchQuery, 'all'); }}
                    style={{
                      padding: '8px 12px', border: 'none', cursor: 'pointer', fontSize: 12, fontWeight: 700,
                      background: queueScope === 'all' ? '#D91636' : 'var(--bg-main)',
                      color: queueScope === 'all' ? '#fff' : 'var(--text-secondary)',
                    }}
                  >
                    Show All Patients
                  </button>
                  <button
                    type="button"
                    data-testid="receptionist-scope-live"
                    onClick={() => { setQueueScope('live'); loadSyncStatus(searchQuery, 'live'); }}
                    style={{
                      padding: '8px 12px', border: 'none', cursor: 'pointer', fontSize: 12, fontWeight: 700,
                      background: queueScope === 'live' ? '#D91636' : 'var(--bg-main)',
                      color: queueScope === 'live' ? '#fff' : 'var(--text-secondary)',
                    }}
                  >
                    Active Queue
                  </button>
                </div>
                <select
                  data-testid="receptionist-doctor-filter"
                  aria-label="Filter by Doctor"
                  value={selectedDoctorFilter}
                  onChange={e => setSelectedDoctorFilter(e.target.value)}
                  style={{
                    padding: '8px 12px', background: 'var(--bg-main)', border: '1px solid var(--border-color)',
                    borderRadius: 6, color: '#fff', fontFamily: "'Space Grotesk'", fontSize: 12.5, fontWeight: 700, cursor: 'pointer'
                  }}
                >
                  <option value="ALL">All Doctors (All Patients)</option>
                  {[...doctors].sort((a, b) => (a.name || '').localeCompare(b.name || '')).map((doc: any) => (
                    <option key={doc.id} value={doc.id}>
                      {doc.name}{doc.room_number ? ` • ${doc.room_number}` : ''}
                    </option>
                  ))}
                </select>
                <select
                  data-testid="receptionist-status-filter"
                  aria-label="Filter by Status"
                  value={statusFilter}
                  onChange={e => setStatusFilter(e.target.value)}
                  style={{
                    padding: '8px 12px', background: 'var(--bg-main)', border: '1px solid var(--border-color)',
                    borderRadius: 6, color: '#fff', fontFamily: "'Space Grotesk'", fontSize: 12.5, fontWeight: 700, cursor: 'pointer'
                  }}
                >
                  <option value="ALL">All Statuses</option>
                  <option value="WAITING">WAITING</option>
                  <option value="NOW_CALLING">NOW CALLING</option>
                  <option value="IN_CONSULTATION">IN CONSULTATION</option>
                  <option value="COMPLETED">COMPLETED</option>
                  <option value="SKIPPED">SKIPPED</option>
                  <option value="REJECTED">REJECTED</option>
                </select>
                <input
                  type="text"
                  placeholder="Search by ID, Name, Phone..."
                  value={searchQuery}
                  onChange={e => {
                    const val = e.target.value;
                    setSearchQuery(val);
                    loadSyncStatus(val);
                  }}
                  style={{
                    padding: '8px 12px', background: 'var(--bg-main)', border: '1px solid var(--border-color)',
                    borderRadius: 6, color: '#fff', fontFamily: "'Space Grotesk'", width: 220, fontSize: 13
                  }}
                />
                <button
                  onClick={() => loadSyncStatus()}
                  style={{
                    background: 'var(--bg-main)', border: '1px solid var(--border-color)', color: 'var(--text-primary)',
                    padding: '8px 14px', borderRadius: 6, cursor: 'pointer', fontFamily: "'Space Grotesk'", fontWeight: 700, fontSize: 12
                  }}
                >
                  Refresh Queue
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
                  <div style={{ padding: 40, textAlign: 'center', color: 'var(--text-secondary)' }}>
                    No patient tickets found for this filter. Issue a ticket at Kiosk or Voice Assistant.
                  </div>
                );
              }
              return (
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left' }}>
                  <thead>
                    <tr style={{ borderBottom: '1px solid var(--border-color)', color: 'var(--text-secondary)', fontSize: 13, textTransform: 'uppercase' }}>
                      <th style={{ padding: '12px 16px' }}>Token #</th>
                      <th style={{ padding: '12px 16px' }}>Patient &amp; Extra Notes</th>
                      <th style={{ padding: '12px 16px' }}>Age</th>
                      <th style={{ padding: '12px 16px' }}>Gender</th>
                      <th style={{ padding: '12px 16px' }}>Doctor / Dept</th>
                      <th style={{ padding: '12px 16px' }}>Documents</th>
                      <th style={{ padding: '12px 16px' }}>Status / Sync</th>
                      <th style={{ padding: '12px 16px', textAlign: 'right' }}>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleTickets.map((ticket: any, idx: number) => {
                      const docList = Array.isArray(ticket.attached_docs) ? ticket.attached_docs : [];
                      return (
                      <tr key={ticket.ticket_id || idx} style={{ borderBottom: '1px solid var(--border-color)', fontSize: 14 }}>
                        <td style={{ padding: '14px 16px', fontWeight: 800, color: '#D91636' }}>
                          {ticket.token_number}
                        </td>
                        <td style={{ padding: '14px 16px' }}>
                          {editingTicket?.ticket_id === ticket.ticket_id ? (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                              <input type="text" value={editName} onChange={e => handleInlinePatientChange('name', e.target.value)} style={{ padding: 5, background: '#000', color: '#fff', border: '1px solid var(--border-color)', borderRadius: 4 }} />
                              <input type="tel" inputMode="numeric" pattern="[0-9]{10}" maxLength={10} placeholder="10-digit phone" value={editPhone} onChange={e => handleInlinePatientChange('phone', e.target.value)} style={{ padding: 5, background: '#000', color: '#fff', border: '1px solid var(--border-color)', borderRadius: 4 }} />
                              <input type="text" placeholder="Extra Notes..." value={editExtraNotes} onChange={e => handleInlinePatientChange('extra_notes', e.target.value)} style={{ padding: 5, background: '#000', color: '#7dd3fc', border: '1px solid rgba(100,210,255,0.35)', borderRadius: 4, fontSize: 12 }} />
                              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                                <button onClick={handleSaveEdit} style={{ background: '#34c759', border: 'none', borderRadius: 4, color: '#000', fontWeight: 700, padding: '4px 10px', cursor: 'pointer' }}>Save &amp; Done</button>
                                <button onClick={() => setEditingTicket(null)} style={{ background: '#333', border: 'none', borderRadius: 4, color: '#fff', padding: '4px 8px', cursor: 'pointer' }}>Close</button>
                              </div>
                            </div>
                          ) : (
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                              <div>
                                <div style={{ fontWeight: 600 }}>{ticket.patient_name || 'Walk-in Patient'}</div>
                                <div style={{ color: 'var(--text-secondary)', fontSize: 12 }}>{ticket.patient_phone || '—'}</div>
                                {ticket.extra_notes && (
                                  <div style={{ color: '#7dd3fc', fontSize: 11.5, marginTop: 2 }}>
                                    Extra Notes: {ticket.extra_notes}
                                  </div>
                                )}
                              </div>
                              <button onClick={() => openEdit(ticket)} style={{ background: 'none', border: 'none', color: '#007aff', cursor: 'pointer', fontSize: 12 }}>Edit</button>
                            </div>
                          )}
                        </td>
                        <td style={{ padding: '14px 16px', fontSize: 13 }}>
                          {editingTicket?.ticket_id === ticket.ticket_id ? (
                            <input
                              type="number"
                              min={1}
                              max={120}
                              placeholder="Age"
                              value={editAge}
                              onChange={e => handleInlinePatientChange('age', e.target.value)}
                              style={{ width: 64, padding: 5, background: '#000', color: '#fff', border: '1px solid var(--border-color)', borderRadius: 4 }}
                            />
                          ) : (
                            <span style={{ fontWeight: 600 }}>
                              {ticket.patient_age !== null && ticket.patient_age !== undefined ? `${ticket.patient_age} yrs` : '—'}
                            </span>
                          )}
                        </td>
                        <td style={{ padding: '14px 16px', fontSize: 13 }}>
                          {editingTicket?.ticket_id === ticket.ticket_id ? (
                            <select
                              value={editGender}
                              onChange={e => handleInlinePatientChange('gender', e.target.value)}
                              style={{ padding: 5, background: '#000', color: '#fff', border: '1px solid var(--border-color)', borderRadius: 4 }}
                            >
                              <option value="">Select</option>
                              <option value="Male">Male</option>
                              <option value="Female">Female</option>
                              <option value="Other">Other</option>
                            </select>
                          ) : (
                            <span>{ticket.patient_gender || '—'}</span>
                          )}
                        </td>
                        <td style={{ padding: '14px 16px', fontSize: 12 }}>
                          {editingTicket?.ticket_id === ticket.ticket_id ? (
                            <select
                              value={editDoctorId}
                              onChange={e => handleInlinePatientChange('doctor_id', e.target.value)}
                              style={{ padding: 5, background: '#000', color: '#fff', border: '1px solid var(--border-color)', borderRadius: 4, maxWidth: 180 }}
                            >
                              <option value="">Unassigned / Duty</option>
                              {[...doctors].sort((a, b) => (a.name || '').localeCompare(b.name || '')).map((doc: any) => (
                                <option key={doc.id} value={doc.id}>{doc.name} ({doc.room_number})</option>
                              ))}
                            </select>
                          ) : (
                            <>
                              <div style={{ textTransform: 'uppercase' }}>{ticket.department_name || (ticket.department_id ? ticket.department_id.replace('dep_', '') : 'GEN')}</div>
                              <div style={{ color: 'var(--text-secondary)' }}>{ticket.doctor_name || ticket.doctor_id || 'Duty'}</div>
                            </>
                          )}
                        </td>
                        <td style={{ padding: '14px 16px' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                            {docList.length > 0 && (
                              <button
                                type="button"
                                onClick={() => setDocsModalTicket(ticket)}
                                style={{
                                  padding: '4px 9px',
                                  borderRadius: 6,
                                  border: '1px solid rgba(100,210,255,0.45)',
                                  background: 'rgba(100,210,255,0.14)',
                                  color: '#7dd3fc',
                                  fontSize: 11.5,
                                  fontWeight: 700,
                                  cursor: 'pointer',
                                }}
                              >
                                {docList.length} Doc{docList.length > 1 ? 's' : ''}
                              </button>
                            )}
                            <button
                              type="button"
                              title="Show Documents or QR Upload with Phone"
                              aria-label="Open documents popup"
                              onClick={() => setDocsModalTicket(ticket)}
                              style={{
                                width: 28,
                                height: 28,
                                borderRadius: 8,
                                border: '1px solid rgba(48,209,88,0.55)',
                                background: 'rgba(48,209,88,0.16)',
                                color: '#63e6be',
                                fontSize: 16,
                                fontWeight: 800,
                                lineHeight: 1,
                                cursor: 'pointer',
                                display: 'inline-flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                              }}
                            >
                              +
                            </button>
                          </div>
                        </td>
                        <td style={{ padding: '14px 16px' }}>
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                            <span style={{
                              padding: '4px 8px', borderRadius: 4, fontSize: 11, fontWeight: 700, display: 'inline-block', width: 'fit-content',
                              background: ticket.status === 'WAITING' ? 'rgba(255, 214, 10, 0.15)' :
                                          ticket.status === 'NOW_CALLING' || ticket.status === 'CALLING' ? 'rgba(217, 22, 54, 0.15)' :
                                          ticket.status === 'IN_CONSULTATION' || ticket.status === 'COMPLETED' || ticket.status === 'SUCCESS' ? 'rgba(52, 199, 89, 0.15)' :
                                          ticket.status === 'FAILED' || ticket.status === 'REJECTED' || ticket.status === 'SKIPPED' ? 'rgba(255, 59, 48, 0.15)' :
                                          'rgba(0, 122, 255, 0.15)',
                              color: ticket.status === 'WAITING' ? '#ffd60a' :
                                     ticket.status === 'NOW_CALLING' || ticket.status === 'CALLING' ? '#D91636' : 
                                     ticket.status === 'IN_CONSULTATION' || ticket.status === 'COMPLETED' || ticket.status === 'SUCCESS' ? '#34c759' : 
                                     ticket.status === 'FAILED' || ticket.status === 'REJECTED' || ticket.status === 'SKIPPED' ? '#ff3b30' : '#007aff'
                            }}>
                              {ticket.status}
                            </span>
                            <span style={{
                              display: 'inline-flex', alignItems: 'center', gap: 6,
                              padding: '2px 6px', borderRadius: 6, fontSize: 10, fontWeight: 700, width: 'fit-content',
                              background: ticket.synced ? 'rgba(52, 199, 89, 0.15)' : 'rgba(0, 122, 255, 0.15)',
                              border: `1px solid ${ticket.synced ? '#34c759' : '#007aff'}`,
                              color: ticket.synced ? '#34c759' : '#007aff'
                            }}>
                              {ticket.synced ? 'CLOUD' : 'LOCAL'}
                            </span>
                          </div>
                        </td>
                        <td style={{ padding: '14px 16px', textAlign: 'right' }}>
                          <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
                            {ticket.patient_phone && (
                              <button onClick={() => handleSendTicketWhatsApp(ticket)} style={{
                                background: 'rgba(37, 211, 102, 0.12)', border: '1px solid #25D366', color: '#25D366',
                                padding: '5px 10px', borderRadius: 6, cursor: 'pointer', fontFamily: "'Space Grotesk'", fontWeight: 700, fontSize: 11.5
                              }}>WhatsApp</button>
                            )}
                            {ticket.status === 'WAITING' && (
                              <button onClick={() => handleStatusChange(ticket.ticket_id, 'NOW_CALLING')} style={{
                                background: 'rgba(217, 22, 54, 0.14)', border: '1px solid #D91636', color: '#ff8da1',
                                padding: '5px 10px', borderRadius: 6, cursor: 'pointer', fontFamily: "'Space Grotesk'", fontWeight: 700, fontSize: 11.5
                              }}>Call</button>
                            )}
                            {(ticket.status === 'WAITING' || ticket.status === 'NOW_CALLING') && (
                              <button onClick={() => handleStatusChange(ticket.ticket_id, 'IN_CONSULTATION')} style={{
                                background: 'rgba(52, 199, 89, 0.12)', border: '1px solid #34c759', color: '#34c759',
                                padding: '5px 10px', borderRadius: 6, cursor: 'pointer', fontFamily: "'Space Grotesk'", fontWeight: 700, fontSize: 11.5
                              }}>Consult</button>
                            )}
                            {(ticket.status !== 'COMPLETED' && ticket.status !== 'SUCCESS' && ticket.status !== 'FAILED') && (
                              <button onClick={() => handleStatusChange(ticket.ticket_id, 'COMPLETED')} style={{
                                background: 'rgba(56, 151, 255, 0.14)', border: '1px solid #3897ff', color: '#7dd3fc',
                                padding: '5px 10px', borderRadius: 6, cursor: 'pointer', fontFamily: "'Space Grotesk'", fontWeight: 700, fontSize: 11.5
                              }}>Complete</button>
                            )}
                            {(ticket.status === 'SKIPPED' || ticket.status === 'REJECTED' || ticket.status === 'COMPLETED' || ticket.status === 'IN_CONSULTATION') && (
                              <button onClick={() => handleStatusChange(ticket.ticket_id, 'WAITING')} style={{
                                background: 'rgba(255, 214, 10, 0.14)', border: '1px solid #ffd60a', color: '#ffd60a',
                                padding: '5px 10px', borderRadius: 6, cursor: 'pointer', fontFamily: "'Space Grotesk'", fontWeight: 700, fontSize: 11.5
                              }}>Requeue</button>
                            )}
                            {(ticket.status === 'WAITING' || ticket.status === 'NOW_CALLING') && (
                              <button onClick={() => handleStatusChange(ticket.ticket_id, 'SKIPPED')} style={{
                                background: 'rgba(255, 59, 48, 0.1)', border: '1px solid #ff3b30', color: '#ff3b30',
                                padding: '5px 10px', borderRadius: 6, cursor: 'pointer', fontFamily: "'Space Grotesk'", fontWeight: 700, fontSize: 11.5
                              }}>Skip</button>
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
          </div>
        )}

        {/* TAB: RECEPTIONIST FILE MANAGEMENT SYSTEM */}
        {activeTab === 'files' && (
          <div style={{ background: 'var(--bg-card)', border: '1px solid var(--border-color)', padding: 32, borderRadius: 16 }}>
            {/* Header */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 16, marginBottom: 24 }}>
              <div>
                <h2 style={{ fontFamily: "'Bebas Neue'", fontSize: 34, letterSpacing: '.06em', margin: 0 }}>
                  RECEPTIONIST FILE MANAGEMENT SYSTEM
                </h2>
                <p style={{ color: 'var(--text-secondary)', fontSize: 14, marginTop: 4 }}>
                  Dedicated repository: <code style={{ color: '#007aff', background: 'rgba(0,122,255,0.1)', padding: '2px 8px', borderRadius: 4 }}>data/receptionist/</code>
                </p>
              </div>

              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                <button
                  onClick={loadReceptionistFiles}
                  disabled={fileLoading}
                  style={{
                    padding: '10px 16px', background: 'var(--bg-input)', border: '1px solid var(--border-color)',
                    color: 'var(--text-primary)', borderRadius: 8, cursor: 'pointer', fontFamily: "'Space Grotesk'", fontWeight: 700, fontSize: 13
                  }}
                >
                  {fileLoading ? 'Refreshing...' : 'Refresh Files'}
                </button>

                <button
                  onClick={handleExportReport}
                  disabled={isExportingReport}
                  style={{
                    padding: '10px 20px', background: '#D91636', border: 'none',
                    color: '#fff', borderRadius: 8, cursor: isExportingReport ? 'wait' : 'pointer',
                    fontFamily: "'Space Grotesk'", fontWeight: 700, fontSize: 13,
                    boxShadow: '0 4px 14px rgba(217, 22, 54, 0.4)'
                  }}
                >
                  {isExportingReport ? 'Generating CSV Report...' : '+ Export Shift Report (CSV)'}
                </button>
              </div>
            </div>

            {/* Folder / Category Stat Cards (0 emojis) */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 14, marginBottom: 28 }}>
              {[
                { cat: 'all', label: 'All Files', count: receptionistFiles.total_files || 0, tag: 'ALL', size: receptionistFiles.total_size_formatted || '0 B' },
                { cat: 'rdbmanager', label: 'RDB Manager (CSV)', count: receptionistFiles.counts?.rdbmanager || 0, tag: 'RDB', folder: 'rdbmanager/' },
                { cat: 'tickets', label: 'Tickets Archive', count: receptionistFiles.counts?.tickets || 0, tag: 'TCK', folder: 'tickets/' },
                { cat: 'reports', label: 'Shift Reports', count: receptionistFiles.counts?.reports || 0, tag: 'RPT', folder: 'reports/' },
                { cat: 'receipts', label: 'Patient Receipts', count: receptionistFiles.counts?.receipts || 0, tag: 'RCP', folder: 'receipts/' },
                { cat: 'logs', label: 'Audit & Activity Logs', count: receptionistFiles.counts?.logs || 0, tag: 'LOG', folder: 'logs/' }
              ].map(card => {
                const isActive = fileCategory === card.cat;
                return (
                  <div
                    key={card.cat}
                    onClick={() => setFileCategory(card.cat as any)}
                    style={{
                      background: isActive ? 'rgba(217, 22, 54, 0.12)' : 'var(--bg-main)',
                      border: `1.5px solid ${isActive ? '#D91636' : 'var(--border-color)'}`,
                      borderRadius: 12, padding: 18, cursor: 'pointer',
                      transition: 'all 0.2s ease',
                      boxShadow: isActive ? '0 4px 18px rgba(217, 22, 54, 0.25)' : 'none'
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                      <span style={{
                        fontSize: 11, fontWeight: 800, padding: '3px 8px', borderRadius: 4,
                        background: isActive ? '#D91636' : 'rgba(255,255,255,0.08)',
                        color: isActive ? '#fff' : 'var(--text-secondary)',
                        letterSpacing: '0.06em',
                      }}>{card.tag}</span>
                      <span style={{ fontSize: 18, fontWeight: 800, color: isActive ? '#D91636' : 'var(--text-primary)' }}>
                        {card.count}
                      </span>
                    </div>
                    <div style={{ fontWeight: 700, fontSize: 14, color: isActive ? '#fff' : 'var(--text-primary)' }}>
                      {card.label}
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 2 }}>
                      {card.size || card.folder}
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Filter and Search Bar */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12, marginBottom: 20 }}>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {(['all', 'rdbmanager', 'tickets', 'reports', 'receipts', 'logs'] as const).map(c => (
                  <button
                    key={c}
                    onClick={() => setFileCategory(c)}
                    style={{
                      padding: '6px 14px', borderRadius: 20,
                      background: fileCategory === c ? '#D91636' : 'var(--bg-input)',
                      border: `1px solid ${fileCategory === c ? '#D91636' : 'var(--border-color)'}`,
                      color: fileCategory === c ? '#fff' : 'var(--text-secondary)',
                      fontSize: 12, fontWeight: 700, textTransform: 'uppercase', cursor: 'pointer'
                    }}
                  >
                    {c} ({c === 'all' ? receptionistFiles.total_files : (receptionistFiles.counts?.[c] || 0)})
                  </button>
                ))}
              </div>

              <input
                type="text"
                placeholder="Search files by name..."
                value={fileSearch}
                onChange={e => setFileSearch(e.target.value)}
                style={{
                  padding: '8px 16px', background: 'var(--bg-input)', border: '1px solid var(--border-color)',
                  color: 'var(--text-primary)', borderRadius: 8, fontSize: 13, width: 260, outline: 'none'
                }}
              />
            </div>

            {/* Files List Table */}
            {(() => {
              const filtered = (receptionistFiles.files || []).filter((f: any) => {
                const matchesCat = fileCategory === 'all' || f.category === fileCategory;
                const matchesSearch = !fileSearch || f.name.toLowerCase().includes(fileSearch.toLowerCase()) || f.rel_path.toLowerCase().includes(fileSearch.toLowerCase());
                return matchesCat && matchesSearch;
              });

              if (filtered.length === 0) {
                return (
                  <div style={{ textAlign: 'center', padding: '48px 20px', background: 'var(--bg-main)', borderRadius: 12, border: '1px dashed var(--border-color)' }}>
                    <p style={{ color: 'var(--text-secondary)', margin: 0, fontSize: 15 }}>No files found in this category.</p>
                    <p style={{ color: 'var(--text-muted)', fontSize: 13, marginTop: 6 }}>Generate tickets or export shift reports to populate this folder.</p>
                  </div>
                );
              }

              return (
                <div style={{ overflowX: 'auto', borderRadius: 10, border: '1px solid var(--border-color)' }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', background: 'var(--bg-main)' }}>
                    <thead>
                      <tr style={{ borderBottom: '1px solid var(--border-color)', background: 'var(--bg-card)' }}>
                        <th style={{ padding: '14px 16px', fontSize: 12, textTransform: 'uppercase', color: 'var(--text-secondary)' }}>File Name</th>
                        <th style={{ padding: '14px 16px', fontSize: 12, textTransform: 'uppercase', color: 'var(--text-secondary)' }}>Category</th>
                        <th style={{ padding: '14px 16px', fontSize: 12, textTransform: 'uppercase', color: 'var(--text-secondary)' }}>Size</th>
                        <th style={{ padding: '14px 16px', fontSize: 12, textTransform: 'uppercase', color: 'var(--text-secondary)' }}>Last Modified</th>
                        <th style={{ padding: '14px 16px', fontSize: 12, textTransform: 'uppercase', color: 'var(--text-secondary)', textAlign: 'right' }}>Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filtered.map((f: any) => (
                        <tr key={f.rel_path} style={{ borderBottom: '1px solid var(--border-color)', transition: 'background 0.15s' }}>
                          <td style={{ padding: '12px 16px', fontWeight: 600 }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                              <span style={{ fontSize: 10, fontWeight: 800, padding: '2px 6px', borderRadius: 4, background: 'rgba(255,255,255,0.08)', color: 'var(--text-secondary)' }}>
                                {f.category === 'reports' ? 'RPT' : f.category === 'tickets' ? 'TCK' : f.category === 'receipts' ? 'RCP' : f.category === 'rdbmanager' ? 'CSV' : 'LOG'}
                              </span>
                              <span style={{ wordBreak: 'break-all' }}>{f.name}</span>
                            </div>
                          </td>
                          <td style={{ padding: '12px 16px' }}>
                            <span style={{
                              padding: '3px 8px', borderRadius: 4, fontSize: 11, fontWeight: 700, textTransform: 'uppercase',
                              background: f.category === 'reports' ? 'rgba(52, 199, 89, 0.15)' :
                                          f.category === 'tickets' ? 'rgba(0, 122, 255, 0.15)' :
                                          f.category === 'receipts' ? 'rgba(255, 214, 10, 0.15)' : 'rgba(217, 22, 54, 0.15)',
                              color: f.category === 'reports' ? '#34c759' :
                                     f.category === 'tickets' ? '#007aff' :
                                     f.category === 'receipts' ? '#ffd60a' : '#D91636'
                            }}>
                              {f.category}
                            </span>
                          </td>
                          <td style={{ padding: '12px 16px', color: 'var(--text-secondary)', fontSize: 13 }}>
                            {f.size_formatted}
                          </td>
                          <td style={{ padding: '12px 16px', color: 'var(--text-secondary)', fontSize: 13 }}>
                            {f.modified_at}
                          </td>
                          <td style={{ padding: '12px 16px', textAlign: 'right' }}>
                            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
                              {!f.name.endsWith('.pdf') && (
                                <button
                                  onClick={() => handleViewFile(f.rel_path, f.name)}
                                  style={{
                                    padding: '5px 10px', background: 'rgba(0,122,255,0.15)', border: '1px solid #007aff',
                                    color: '#007aff', borderRadius: 4, cursor: 'pointer', fontSize: 12, fontWeight: 700
                                  }}
                                >
                                  View
                                </button>
                              )}
                              <button
                                onClick={() => handleDownload(f.rel_path)}
                                style={{
                                  padding: '5px 10px', background: 'rgba(255,255,255,0.08)', border: '1px solid var(--border-color)',
                                  color: 'var(--text-primary)', borderRadius: 4, cursor: 'pointer', fontSize: 12, fontWeight: 700
                                }}
                              >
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

            {/* In-Modal File Preview */}
            {filePreview && (
              <div style={{
                position: 'fixed', inset: 0, zIndex: 1000,
                background: 'rgba(0,0,0,0.85)', backdropFilter: 'blur(8px)',
                display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20
              }}>
                <div style={{
                  background: 'var(--bg-card)', border: '1px solid var(--border-color)',
                  borderRadius: 16, width: '100%', maxWidth: 750, maxHeight: '80vh',
                  display: 'flex', flexDirection: 'column', overflow: 'hidden', boxShadow: '0 16px 40px rgba(0,0,0,0.8)'
                }}>
                  <div style={{ padding: '16px 20px', borderBottom: '1px solid var(--border-color)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <div>
                      <div style={{ fontWeight: 700, fontSize: 16, color: '#fff' }}>{filePreview.name}</div>
                      <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>data/receptionist/{filePreview.path}</div>
                    </div>
                    <button
                      onClick={() => setFilePreview(null)}
                      style={{ background: 'none', border: 'none', color: '#fff', fontSize: 22, cursor: 'pointer' }}
                    >
                      &times;
                    </button>
                  </div>
                  <div style={{ flex: 1, overflowY: 'auto', padding: 20, background: '#0a0a0f' }}>
                    <pre style={{ margin: 0, color: '#34c759', fontFamily: 'monospace', fontSize: 13, whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}>
                      {filePreview.content}
                    </pre>
                  </div>
                  <div style={{ padding: '12px 20px', borderTop: '1px solid var(--border-color)', display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
                    <button
                      onClick={() => handleDownload(filePreview.path)}
                      style={{ padding: '8px 16px', background: '#D91636', color: '#fff', border: 'none', borderRadius: 6, fontWeight: 700, cursor: 'pointer', fontSize: 13 }}
                    >
                      Download File
                    </button>
                    <button
                      onClick={() => setFilePreview(null)}
                      style={{ padding: '8px 16px', background: 'var(--bg-input)', color: '#fff', border: '1px solid var(--border-color)', borderRadius: 6, fontWeight: 700, cursor: 'pointer', fontSize: 13 }}
                    >
                      Close
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* TAB 2: SCAN PATIENT QR */}
        {activeTab === 'scan' && (
          <div style={{ background: 'var(--bg-card)', border: '1px solid var(--border-color)', padding: 40, borderRadius: 16 }}>
            <h2 style={{ fontFamily: "'Bebas Neue'", fontSize: 32, marginBottom: 20 }}>SCAN PATIENT QR</h2>
            <div style={{ maxWidth: 400, margin: '0 auto', overflow: 'hidden', borderRadius: 12, border: '2px solid var(--border-color)' }}>
              <Scanner onScan={onScan} />
            </div>
            
            {scanResult && (
              <div style={{ marginTop: 24, textAlign: 'center' }}>
                <p style={{ color: '#D91636', fontSize: 'clamp(26px, 2.9vw, 30px)', fontWeight: 700 }}>Scanned Token: {scanResult}</p>
                
                <div style={{ marginTop: 20, background: 'var(--bg-main)', padding: 20, borderRadius: 12, border: '1px solid var(--border-color)', textAlign: 'left' }}>
                  <h3 style={{ fontSize: 'clamp(18px, 1.9vw, 22px)', marginBottom: 12, color: 'var(--text-secondary)' }}>AI PATIENT SUMMARY</h3>
                  {loadingSummary ? (
                    <p style={{ color: '#D91636' }}>Generating summary via HuggingFace...</p>
                  ) : (
                    <p style={{ fontSize: 'clamp(20px, 2.2vw, 24px)', lineHeight: 1.5 }}>{aiSummary}</p>
                  )}
                </div>

                <button 
                  onClick={() => window.print()}
                  style={{ marginTop: 24, background: '#D91636', color: '#fff', padding: '16px 32px', fontWeight: 700, border: 'none', cursor: 'pointer', borderRadius: 8 }}
                >
                  PRINT FINAL BILL (INR ₹)
                </button>
              </div>
            )}
          </div>
        )}

        {/* TAB 3: DOCTOR TIMETABLES */}
        {activeTab === 'timetable' && (
          <div style={{ background: 'var(--bg-card)', border: '1px solid var(--border-color)', padding: 40, borderRadius: 16 }}>
            <h2 style={{ fontFamily: "'Bebas Neue'", fontSize: 32, marginBottom: 20 }}>DOCTOR TIMETABLES & ROSTER</h2>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              {doctors.map((doc, idx) => (
                <div key={idx} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: 'var(--bg-main)', padding: 16, borderRadius: 8, border: '1px solid var(--border-color)', flexWrap: 'wrap', gap: 12 }}>
                  <div>
                    <h3 style={{ fontSize: 'clamp(18px, 2vw, 22px)', margin: 0 }}>{doc.name}</h3>
                    <p style={{ fontSize: 'clamp(14px, 1.5vw, 17px)', color: 'var(--text-secondary)', margin: 0 }}>{doc.specialty} • {doc.room_number}</p>
                    <p style={{ fontSize: 13, color: '#34c759', margin: '4px 0 0 0', fontWeight: 600 }}>Fee: {formatPrice(doc.consultation_fee || 500)}</p>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                    <input
                      type="text"
                      defaultValue={doc.shift_schedule || ''}
                      placeholder="e.g. 09:00 AM - 05:00 PM"
                      onChange={(e) => handleScheduleChangeDebounced(doc.id, e.target.value)}
                      onBlur={(e) => handleUpdateSchedule(doc.id, e.target.value, true)}
                      style={{ padding: '8px 12px', borderRadius: 4, border: '1px solid var(--border-color)', background: 'var(--bg-input)', color: 'var(--text-primary)', fontFamily: "'Space Grotesk'" }}
                    />
                    <span style={{ fontSize: 'clamp(14px, 1.4vw, 18px)', fontWeight: 700, color: doc.is_available ? '#34c759' : '#ff3b30' }}>
                      {doc.is_available ? 'PRESENT' : 'ABSENT'}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* TAB 4: LIVE DEPARTMENTS & DIRECTORY (Synced from CSV & RDB Manager) */}
        {activeTab === 'departments' && (
          <div style={{ background: 'var(--bg-card)', border: '1px solid var(--border-color)', padding: 30, borderRadius: 16 }}>
            <div style={{ marginBottom: 24, display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
              <div>
                <h2 style={{ fontFamily: "'Bebas Neue'", fontSize: 32, margin: 0 }}>HOSPITAL DEPARTMENTS &amp; LIVE DIRECTORY</h2>
                <p style={{ color: 'var(--text-secondary)', margin: '6px 0 0 0', fontSize: 14 }}>
                  Synced live with <code>departments.csv</code> &amp; <code>doctors.csv</code>. Manage categories anytime in the <strong>RDB Manager</strong> tab.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setActiveTab('rdbmanager')}
                style={{
                  background: '#D91636', border: 'none', color: '#fff', padding: '10px 16px',
                  borderRadius: 8, cursor: 'pointer', fontSize: 13, fontWeight: 700
                }}
              >
                + Manage Categories in RDB Manager
              </button>
            </div>

            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left' }}>
                <thead>
                  <tr style={{ borderBottom: '1px solid var(--border-color)', color: 'var(--text-secondary)', fontSize: 13, textTransform: 'uppercase' }}>
                    <th style={{ padding: '12px 16px' }}>Category / Department</th>
                    <th style={{ padding: '12px 16px' }}>Code</th>
                    <th style={{ padding: '12px 16px' }}>Wait Time</th>
                    <th style={{ padding: '12px 16px' }}>Assigned Doctors</th>
                    <th style={{ padding: '12px 16px' }}>Rooms &amp; Fees</th>
                  </tr>
                </thead>
                <tbody>
                  {departments.length === 0 ? (
                    <tr>
                      <td colSpan={5} style={{ padding: '24px 16px', textAlign: 'center', color: 'var(--text-secondary)' }}>
                        No departments loaded yet. Click Refresh or add one in RDB Manager.
                      </td>
                    </tr>
                  ) : departments.map((dept: any) => {
                    const deptDocs = doctors.filter((d: any) => d.department_id === dept.id);
                    const leadSummary = deptDocs.length > 0
                      ? deptDocs.slice(0, 2).map((d: any) => d.name).join(', ') + (deptDocs.length > 2 ? ` (+${deptDocs.length - 2})` : '')
                      : 'No doctors assigned yet';
                    const roomsFees = deptDocs.length > 0
                      ? deptDocs.slice(0, 2).map((d: any) => `${d.room_number} (${formatPrice(d.consultation_fee || 0)})`).join(' • ')
                      : dept.description || '--';
                    return (
                      <tr key={dept.id} style={{ borderBottom: '1px solid var(--border-color)', fontSize: 14 }}>
                        <td style={{ padding: '14px 16px', fontWeight: 700 }}>
                          {dept.name}
                          <div style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 400 }}>{dept.id}</div>
                        </td>
                        <td style={{ padding: '14px 16px' }}>
                          <code style={{ background: 'var(--bg-input)', padding: '4px 8px', borderRadius: 4, color: '#D91636', fontWeight: 700, fontSize: 14 }}>
                            {dept.code}
                          </code>
                        </td>
                        <td style={{ padding: '14px 16px', color: 'var(--text-primary)', fontWeight: 600 }}>
                          ~{dept.wait_time_minutes} min
                        </td>
                        <td style={{ padding: '14px 16px', color: 'var(--text-secondary)' }}>
                          <span style={{ color: '#34c759', fontWeight: 700, marginRight: 6 }}>{deptDocs.length}</span>
                          {leadSummary}
                        </td>
                        <td style={{ padding: '14px 16px', color: 'var(--text-secondary)', fontSize: 13 }}>
                          {roomsFees}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* TAB 5: OFFLINE BACKUP SYSTEM */}
        {activeTab === 'backup' && (
          <div style={{ background: 'var(--bg-card)', border: '1px solid var(--border-color)', padding: 30, borderRadius: 16 }}>
            <h2 style={{ fontFamily: "'Bebas Neue'", fontSize: 32, marginBottom: 12 }}>PURE-CSV OFFLINE BACKUP &amp; SUPABASE SYNC</h2>
            <p style={{ color: 'var(--text-secondary)', marginBottom: 24, fontSize: 15, lineHeight: 1.6 }}>
              All hospital tickets, receipts, upgraded visit notes, sessions, doctors, departments, and combos are stored exclusively in consolidated <code style={{ color: '#007aff' }}>.csv</code> tables and automatically backed up under <code style={{ color: '#007aff' }}>data/backup_offline/</code> with bidirectional Supabase Push &amp; Pull.
            </p>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 20, marginBottom: 24 }}>
              <div style={{ background: 'var(--bg-main)', border: '1px solid var(--border-color)', borderRadius: 10, padding: 20 }}>
                <div style={{ fontSize: 13, textTransform: 'uppercase', color: 'var(--text-secondary)', fontWeight: 700 }}>Local CSV Backup Folder</div>
                <div style={{ fontSize: 14, fontWeight: 600, wordBreak: 'break-all', marginTop: 8 }}>
                  {syncStatus.backup_directory || 'data/backup_offline'}
                </div>
              </div>

              <div style={{ background: 'var(--bg-main)', border: '1px solid var(--border-color)', borderRadius: 10, padding: 20 }}>
                <div style={{ fontSize: 13, textTransform: 'uppercase', color: 'var(--text-secondary)', fontWeight: 700 }}>Consolidated CSV Tables</div>
                <div style={{ fontSize: 28, fontWeight: 800, color: '#007aff', marginTop: 4 }}>
                  {syncStatus.offline_backups_count || 0} CSV Files
                </div>
              </div>

              <div style={{ background: 'var(--bg-main)', border: '1px solid var(--border-color)', borderRadius: 10, padding: 20 }}>
                <div style={{ fontSize: 13, textTransform: 'uppercase', color: 'var(--text-secondary)', fontWeight: 700 }}>Supabase Bidirectional Sync</div>
                <div style={{ fontSize: 16, fontWeight: 700, color: syncStatus.supabase_connected ? '#34c759' : '#ff3b30', marginTop: 10 }}>
                  {syncStatus.supabase_connected ? '[OK] Cloud Push & Pull Operational' : '[OFFLINE] Pure-CSV Local Mode'}
                </div>
              </div>
            </div>

            {Array.isArray(syncStatus.backup_tables) && syncStatus.backup_tables.length > 0 && (
              <div style={{ marginBottom: 24, background: 'var(--bg-main)', border: '1px solid var(--border-color)', borderRadius: 10, padding: 16 }}>
                <div style={{ fontSize: 12, textTransform: 'uppercase', color: '#7cc4ff', fontWeight: 700, marginBottom: 10 }}>
                  Active Consolidated Backup CSVs
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 10 }}>
                  {syncStatus.backup_tables.map((tbl: any) => (
                    <div key={tbl.name} style={{ padding: '10px 12px', borderRadius: 8, background: 'var(--bg-card)', border: '1px solid var(--border-color)' }}>
                      <div style={{ fontSize: 13, fontWeight: 700 }}>{tbl.name}</div>
                      <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 4 }}>
                        {tbl.rows || 0} rows • {(Number(tbl.size_bytes || 0) / 1024).toFixed(1)} KB
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <button
              onClick={handleManualSync}
              disabled={isSyncing}
              style={{
                padding: '14px 28px', background: '#007aff', color: '#fff', border: 'none',
                fontFamily: "'Space Grotesk'", fontWeight: 700, borderRadius: 8, cursor: 'pointer',
                letterSpacing: '.05em', textTransform: 'uppercase'
              }}
            >
              {isSyncing ? 'Running CSV Backup & Sync...' : 'Trigger Full CSV Backup & Supabase Sync'}
            </button>
          </div>
        )}
      </main>

      <ReceptionistTicketDocsModal
        ticket={docsModalTicket}
        onClose={() => setDocsModalTicket(null)}
        onDocsUpdated={(tid, nextDocs, sid) => {
          setSyncStatus((prev: any) => ({
            ...prev,
            recent_tickets: (prev.recent_tickets || []).map((t: any) =>
              t.ticket_id === tid ? { ...t, attached_docs: nextDocs, session_id: sid } : t
            ),
          }));
        }}
      />
    </div>
  );
}
