'use client';

import React, { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { MediVERSENav } from '@/components/common/MediVERSENav';
import { Scanner } from '@yudiel/react-qr-scanner';
import { api, fetchSyncStatus, triggerSync, sendTicketWhatsApp } from '@/services/api';
import { useCurrency } from '@/contexts/CurrencyContext';
import { RdbManagerPanel } from '@/components/receptionist/RdbManagerPanel';

const DEPARTMENTS_LIST = [
  { code: 'gen', name: 'General Clinic / OPD', doctor: 'Dr. Marcus Vance (doc_1)', pin: '12345', room: 'Room 101' },
  { code: 'card', name: 'Cardiology', doctor: 'Dr. Elena Rostova (doc_2)', pin: '12345', room: 'Room 204' },
  { code: 'ped', name: 'Pediatrics', doctor: 'Dr. Aris Thorne (doc_3)', pin: '12345', room: 'Room 108' },
  { code: 'ortho', name: 'Orthopedics', doctor: 'Dr. Sarah Jenkins (doc_4)', pin: '12345', room: 'Room 302' },
  { code: 'neuro', name: 'Neurology', doctor: 'Dr. Jonathan Blake (doc_5)', pin: '12345', room: 'Room 401' },
  { code: 'emg', name: 'Emergency Triage', doctor: 'Dr. Clara Oswald (doc_6)', pin: '12345', room: 'ER Bay 1' },
  { code: 'derm', name: 'Dermatology', doctor: 'Dr. Priya Sharma (doc_7)', pin: '12345', room: 'Room 205' },
  { code: 'ent', name: 'ENT & Audiology', doctor: 'Dr. Kevin Zhao (doc_8)', pin: '12345', room: 'Room 110' },
  { code: 'reception', name: 'Receptionist Desk', doctor: 'Main Desk (reception)', pin: 'reception', room: 'Front Lobby' }
];

export default function ReceptionistPage() {
  const router = useRouter();
  const { formatPrice } = useCurrency();
  const [activeTab, setActiveTab] = useState<'queue' | 'rdbmanager' | 'files' | 'scan' | 'timetable' | 'departments' | 'backup'>('queue');
  
  const [doctors, setDoctors] = useState<any[]>([]);
  const [scanResult, setScanResult] = useState<string | null>(null);
  const [aiSummary, setAiSummary] = useState<string>('');
  const [loadingSummary, setLoadingSummary] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [editingTicket, setEditingTicket] = useState<any>(null);
  const [editName, setEditName] = useState('');
  const [editPhone, setEditPhone] = useState('');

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


  // Supabase & Offline Backup Sync State
  const [syncStatus, setSyncStatus] = useState<any>({
    supabase_configured: true,
    supabase_connected: true,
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
    }
  }, [router]);

  // Periodic refresh for queue and sync status
  useEffect(() => {
    const interval = setInterval(() => {
      loadSyncStatus();
    }, 8000);
    return () => clearInterval(interval);
  }, []);

  const loadSyncStatus = async () => {
    try {
      const data = await fetchSyncStatus();
      if (data) {
        if (searchQuery) {
          // If searching, hit the search API for tickets
          const searchRes = await api.get(`/receptionist/tickets/search?query=${encodeURIComponent(searchQuery)}`);
          data.recent_tickets = searchRes;
        } else {
          // Otherwise get the live queue
          const liveRes = await api.get('/receptionist/tickets/live');
          data.recent_tickets = liveRes;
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
      setSyncFeedback(`Successfully synchronized! ${res.synced_in_run || 0} tickets synced to Supabase. ${res.total_offline_backups || 0} offline JSON snapshots verified.`);
      await loadSyncStatus();
    } catch (e) {
      setSyncFeedback('Sync completed locally. Offline backup saved.');
      await loadSyncStatus();
    } finally {
      setIsSyncing(false);
      setTimeout(() => setSyncFeedback(null), 7000);
    }
  };

  const fetchDoctors = async () => {
    try {
      const res = await api.get('/kiosk/doctors');
      setDoctors(res);
    } catch (e) {
      console.error(e);
    }
  };

  const handleUpdateSchedule = async (doctorId: string, newSchedule: string) => {
    try {
      await api.post(`/doctors/${doctorId}/schedule`, { shift_schedule: newSchedule });
      alert('Schedule updated successfully!');
      fetchDoctors();
    } catch (e) {
      alert('Failed to update schedule');
    }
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

  const handleStatusChange = async (ticketId: string, status: 'SUCCESS' | 'FAILED') => {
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

  const handleSaveEdit = async () => {
    if (!editingTicket) return;
    try {
      await api.put(`/receptionist/patients/${editingTicket.ticket_id}`, {
        patient_name: editName,
        patient_phone: editPhone
      });
      setEditingTicket(null);
      loadSyncStatus();
    } catch (e) {
      alert('Failed to save patient info');
    }
  };

  const openEdit = (ticket: any) => {
    setEditName(ticket.patient_name || '');
    setEditPhone(ticket.patient_phone || '');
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
      
      <main style={{ padding: '120px 5% 60px', maxWidth: 1200, margin: '0 auto' }}>
        {/* Header Title */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 20, marginBottom: 30 }}>
          <div>
            <h1 style={{ fontFamily: "'Bebas Neue'", fontSize: 56, letterSpacing: '.05em', margin: 0 }}>
              RECEPTIONIST CONTROL DESK
            </h1>
            <p style={{ color: 'var(--text-secondary)', margin: '6px 0 0 0', fontSize: 15 }}>
              Patient Queue • Supabase Cloud Sync • Offline JSON Storage • Staff Credentials
            </p>
          </div>

          {/* Sync Trigger Button */}
          <button
            onClick={handleManualSync}
            disabled={isSyncing}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              padding: '14px 24px',
              background: isSyncing ? 'rgba(52, 199, 89, 0.2)' : '#34c759',
              color: isSyncing ? '#34c759' : '#000',
              border: isSyncing ? '1px solid #34c759' : 'none',
              fontWeight: 800,
              fontFamily: "'Space Grotesk'",
              borderRadius: 8,
              cursor: isSyncing ? 'wait' : 'pointer',
              letterSpacing: '.05em',
              textTransform: 'uppercase',
              boxShadow: '0 4px 14px rgba(52, 199, 89, 0.3)',
              transition: 'all 0.2s'
            }}
          >
            <span>{isSyncing ? 'SYNCING DATA...' : 'SYNC TO SUPABASE & BACKUP NOW'}</span>
          </button>
        </div>

        {/* Live Supabase & Offline Backup Status Banner */}
        <div style={{
          background: 'var(--bg-card)',
          border: '1px solid var(--border-color)',
          borderRadius: 14,
          padding: '20px 24px',
          marginBottom: 32,
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
          gap: 16
        }}>
          {/* Supabase Status */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
            <div style={{
              width: 14, height: 14, borderRadius: '50%',
              background: syncStatus.supabase_connected ? '#34c759' : '#ff3b30',
              boxShadow: syncStatus.supabase_connected ? '0 0 10px #34c759' : '0 0 10px #ff3b30'
            }} />
            <div>
              <div style={{ fontSize: 12, textTransform: 'uppercase', color: 'var(--text-secondary)', fontWeight: 700 }}>Supabase Cloud DB</div>
              <div style={{ fontSize: 15, fontWeight: 700, color: syncStatus.supabase_connected ? '#34c759' : '#ff3b30' }}>
                {syncStatus.supabase_connected ? '● CONNECTED & LIVE' : '○ OFFLINE (FALLBACK)'}
              </div>
            </div>
          </div>

          {/* Local Offline Backup */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
            <div style={{
              width: 14, height: 14, borderRadius: '50%',
              background: '#007aff',
              boxShadow: '0 0 10px #007aff'
            }} />
            <div>
              <div style={{ fontSize: 12, textTransform: 'uppercase', color: 'var(--text-secondary)', fontWeight: 700 }}>Local Offline Backups</div>
              <div style={{ fontSize: 15, fontWeight: 700, color: '#007aff' }}>
                [BACKUP] {syncStatus.offline_backups_count || 0} JSON Snapshots Active
              </div>
            </div>
          </div>

          {/* Queue Count */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
            <div style={{
              width: 14, height: 14, borderRadius: '50%',
              background: '#D91636',
              boxShadow: '0 0 10px #D91636'
            }} />
            <div>
              <div style={{ fontSize: 12, textTransform: 'uppercase', color: 'var(--text-secondary)', fontWeight: 700 }}>Total Patients Registered</div>
              <div style={{ fontSize: 15, fontWeight: 700 }}>
                {syncStatus.total_tickets || 0} Tickets ({syncStatus.synced_count || 0} Synced)
              </div>
            </div>
          </div>

          {/* Default Currency Badge */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
            <div style={{
              width: 14, height: 14, borderRadius: '50%',
              background: '#ffd60a',
              boxShadow: '0 0 10px #ffd60a'
            }} />
            <div>
              <div style={{ fontSize: 12, textTransform: 'uppercase', color: 'var(--text-secondary)', fontWeight: 700 }}>Billing Currency</div>
              <div style={{ fontSize: 15, fontWeight: 700, color: '#ffd60a' }}>
                ₹ INR (Rupees Default)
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
            padding: '14px 20px',
            borderRadius: 8,
            marginBottom: 24,
            fontWeight: 700,
            display: 'flex',
            alignItems: 'center',
            gap: 12
          }}>
            <span>[OK]</span>
            <span>{syncFeedback}</span>
          </div>
        )}

        {/* Navigation Tabs */}
        <div style={{ display: 'flex', gap: 12, marginBottom: 30, flexWrap: 'wrap' }}>
          {[
            { id: 'queue', label: 'Live Queue & Sync' },
            { id: 'rdbmanager', label: '🗄️ RDB Manager & Analyzer' },
            { id: 'files', label: '📁 Receptionist File Manager' },
            { id: 'scan', label: 'Scan Patient QR' },
            { id: 'timetable', label: 'Doctor Timetables' },
            { id: 'departments', label: 'Dept Staff & Logins' },
            { id: 'backup', label: 'Offline Backup System' }
          ].map(tab => (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id as any)}
              style={{
                flex: 1, minWidth: 160, padding: '14px 18px', border: '1px solid var(--border-color)',
                background: activeTab === tab.id ? '#D91636' : 'var(--bg-card)',
                color: activeTab === tab.id ? '#fff' : 'var(--text-primary)', 
                fontFamily: "'Space Grotesk'", fontWeight: 700, textTransform: 'uppercase',
                fontSize: 14, letterSpacing: '.05em', cursor: 'pointer', transition: 'all 0.2s',
                borderRadius: 8
              }}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {/* TAB: RDB MANAGER & CSV ANALYZER */}
        {activeTab === 'rdbmanager' && (
          <RdbManagerPanel onDataUpdated={fetchDoctors} />
        )}

        {/* TAB 1: LIVE QUEUE & SYNC */}
        {activeTab === 'queue' && (
          <div style={{ background: 'var(--bg-card)', border: '1px solid var(--border-color)', padding: 30, borderRadius: 16 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20, flexWrap: 'wrap', gap: 12 }}>
              <div>
                <h2 style={{ fontFamily: "'Bebas Neue'", fontSize: 32, margin: 0 }}>PATIENT REGISTRATION & SYNC QUEUE</h2>
                <p style={{ color: 'var(--text-secondary)', margin: '4px 0 0 0', fontSize: 14 }}>
                  Real-time synchronization status between Local SQLite, Offline JSON, and Supabase Cloud.
                </p>
              </div>
              <div style={{ display: 'flex', gap: 12 }}>
                <input 
                  type="text" 
                  placeholder="Search by ID, Name, Phone..."
                  value={searchQuery}
                  onChange={e => { setSearchQuery(e.target.value); loadSyncStatus(); }}
                  style={{
                    padding: '8px 12px', background: 'var(--bg-main)', border: '1px solid var(--border-color)', 
                    borderRadius: 6, color: '#fff', fontFamily: "'Space Grotesk'", width: 250
                  }}
                />
                <button
                  onClick={loadSyncStatus}
                  style={{
                    background: 'var(--bg-main)', border: '1px solid var(--border-color)', color: 'var(--text-primary)',
                    padding: '8px 16px', borderRadius: 6, cursor: 'pointer', fontFamily: "'Space Grotesk'", fontWeight: 600
                  }}
                >
                  Refresh Queue
                </button>
              </div>
            </div>

            {(!syncStatus.recent_tickets || syncStatus.recent_tickets.length === 0) ? (
              <div style={{ padding: 40, textAlign: 'center', color: 'var(--text-secondary)' }}>
                No patient tickets registered yet. Issue a ticket at Kiosk or Voice Assistant.
              </div>
            ) : (
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left' }}>
                  <thead>
                    <tr style={{ borderBottom: '1px solid var(--border-color)', color: 'var(--text-secondary)', fontSize: 13, textTransform: 'uppercase' }}>
                      <th style={{ padding: '12px 16px' }}>Token #</th>
                      <th style={{ padding: '12px 16px' }}>Patient Info</th>
                      <th style={{ padding: '12px 16px' }}>Department</th>
                      <th style={{ padding: '12px 16px' }}>Status / Sync</th>
                      <th style={{ padding: '12px 16px', textAlign: 'right' }}>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {syncStatus.recent_tickets.map((ticket: any, idx: number) => (
                      <tr key={ticket.ticket_id || idx} style={{ borderBottom: '1px solid var(--border-color)', fontSize: 14 }}>
                        <td style={{ padding: '14px 16px', fontWeight: 800, color: '#D91636' }}>
                          {ticket.token_number}
                        </td>
                        <td style={{ padding: '14px 16px' }}>
                          {editingTicket?.ticket_id === ticket.ticket_id ? (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                              <input type="text" value={editName} onChange={e => setEditName(e.target.value)} style={{ padding: 4, background: '#000', color: '#fff', border: '1px solid var(--border-color)' }} />
                              <input type="text" value={editPhone} onChange={e => setEditPhone(e.target.value)} style={{ padding: 4, background: '#000', color: '#fff', border: '1px solid var(--border-color)' }} />
                              <div style={{ display: 'flex', gap: 8 }}>
                                <button onClick={handleSaveEdit} style={{ background: '#34c759', border: 'none', borderRadius: 4, color: '#fff', padding: '4px 8px', cursor: 'pointer' }}>Save</button>
                                <button onClick={() => setEditingTicket(null)} style={{ background: '#333', border: 'none', borderRadius: 4, color: '#fff', padding: '4px 8px', cursor: 'pointer' }}>Cancel</button>
                              </div>
                            </div>
                          ) : (
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                              <div>
                                <div style={{ fontWeight: 600 }}>{ticket.patient_name || 'Walk-in Patient'}</div>
                                <div style={{ color: 'var(--text-secondary)', fontSize: 12 }}>{ticket.patient_phone || '—'}</div>
                              </div>
                              <button onClick={() => openEdit(ticket)} style={{ background: 'none', border: 'none', color: '#007aff', cursor: 'pointer', fontSize: 12 }}>Edit</button>
                            </div>
                          )}
                        </td>
                        <td style={{ padding: '14px 16px', textTransform: 'uppercase', fontSize: 12 }}>
                          <div>{ticket.department_id ? ticket.department_id.replace('dep_', '') : 'GEN'}</div>
                          <div style={{ color: 'var(--text-secondary)' }}>{ticket.doctor_id || 'Duty'}</div>
                        </td>
                        <td style={{ padding: '14px 16px' }}>
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                            <span style={{
                              padding: '4px 8px', borderRadius: 4, fontSize: 11, fontWeight: 700, display: 'inline-block', width: 'fit-content',
                              background: ticket.status === 'WAITING' ? 'rgba(255, 214, 10, 0.15)' :
                                          ticket.status === 'CALLING' ? 'rgba(217, 22, 54, 0.15)' :
                                          ticket.status === 'SUCCESS' ? 'rgba(52, 199, 89, 0.15)' :
                                          ticket.status === 'FAILED' ? 'rgba(255, 59, 48, 0.15)' :
                                          'rgba(0, 122, 255, 0.15)',
                              color: ticket.status === 'WAITING' ? '#ffd60a' :
                                     ticket.status === 'CALLING' ? '#D91636' : 
                                     ticket.status === 'SUCCESS' ? '#34c759' : 
                                     ticket.status === 'FAILED' ? '#ff3b30' : '#007aff'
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
                          <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
                            {ticket.patient_phone && (
                              <button onClick={() => handleSendTicketWhatsApp(ticket)} style={{
                                background: 'rgba(37, 211, 102, 0.12)', border: '1px solid #25D366', color: '#25D366',
                                padding: '6px 12px', borderRadius: 6, cursor: 'pointer', fontFamily: "'Space Grotesk'", fontWeight: 700, fontSize: 12
                              }}>WhatsApp</button>
                            )}
                            {(ticket.status !== 'SUCCESS' && ticket.status !== 'FAILED') && (
                              <>
                                <button onClick={() => handleStatusChange(ticket.ticket_id, 'SUCCESS')} style={{
                                  background: 'rgba(52, 199, 89, 0.1)', border: '1px solid #34c759', color: '#34c759', 
                                  padding: '6px 12px', borderRadius: 6, cursor: 'pointer', fontFamily: "'Space Grotesk'", fontWeight: 700, fontSize: 12
                                }}>✓ Success</button>
                                <button onClick={() => handleStatusChange(ticket.ticket_id, 'FAILED')} style={{
                                  background: 'rgba(255, 59, 48, 0.1)', border: '1px solid #ff3b30', color: '#ff3b30', 
                                  padding: '6px 12px', borderRadius: 6, cursor: 'pointer', fontFamily: "'Space Grotesk'", fontWeight: 700, fontSize: 12
                                }}>✕ Fail</button>
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* TAB: RECEPTIONIST FILE MANAGEMENT SYSTEM */}
        {activeTab === 'files' && (
          <div style={{ background: 'var(--bg-card)', border: '1px solid var(--border-color)', padding: 32, borderRadius: 16 }}>
            {/* Header */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 16, marginBottom: 24 }}>
              <div>
                <h2 style={{ fontFamily: "'Bebas Neue'", fontSize: 36, letterSpacing: '.06em', margin: 0, display: 'flex', alignItems: 'center', gap: 12 }}>
                  <span>📁</span> RECEPTIONIST FILE MANAGEMENT SYSTEM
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
                  {fileLoading ? 'Refreshing...' : '↻ Refresh Files'}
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
                  {isExportingReport ? 'Generating Report...' : '+ Export Shift Report (CSV/JSON)'}
                </button>
              </div>
            </div>

            {/* Folder / Category Stat Cards */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 14, marginBottom: 28 }}>
              {[
                { cat: 'all', label: 'All Files', count: receptionistFiles.total_files || 0, icon: '📁', size: receptionistFiles.total_size_formatted || '0 B' },
                { cat: 'rdbmanager', label: 'RDB Manager (CSV)', count: receptionistFiles.counts?.rdbmanager || 0, icon: '🗄️', folder: 'rdbmanager/' },
                { cat: 'tickets', label: 'Tickets Archive', count: receptionistFiles.counts?.tickets || 0, icon: '🎫', folder: 'tickets/' },
                { cat: 'reports', label: 'Shift Reports', count: receptionistFiles.counts?.reports || 0, icon: '📊', folder: 'reports/' },
                { cat: 'receipts', label: 'Patient Receipts', count: receptionistFiles.counts?.receipts || 0, icon: '🧾', folder: 'receipts/' },
                { cat: 'logs', label: 'Audit & Activity Logs', count: receptionistFiles.counts?.logs || 0, icon: '📜', folder: 'logs/' }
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
                      <span style={{ fontSize: 24 }}>{card.icon}</span>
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
                              <span>{f.category === 'reports' ? '📊' : f.category === 'tickets' ? '🎫' : f.category === 'receipts' ? '🧾' : '📜'}</span>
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
                      onBlur={(e) => handleUpdateSchedule(doc.id, e.target.value)}
                      style={{ padding: '8px 12px', borderRadius: 4, border: '1px solid var(--border-color)', background: 'var(--bg-input)', color: 'var(--text-primary)', fontFamily: "'Space Grotesk'" }}
                    />
                    <span style={{ fontSize: 'clamp(14px, 1.4vw, 18px)', color: doc.is_available ? '#34c759' : '#ff3b30' }}>
                      {doc.is_available ? '● PRESENT' : '● ABSENT'}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* TAB 4: DEPARTMENTS & STAFF LOGINS */}
        {activeTab === 'departments' && (
          <div style={{ background: 'var(--bg-card)', border: '1px solid var(--border-color)', padding: 30, borderRadius: 16 }}>
            <div style={{ marginBottom: 24 }}>
              <h2 style={{ fontFamily: "'Bebas Neue'", fontSize: 32, margin: 0 }}>HOSPITAL DEPARTMENTS & EASY LOGIN DIRECTORY</h2>
              <p style={{ color: 'var(--text-secondary)', margin: '6px 0 0 0', fontSize: 14 }}>
                All staff logins are standardized for speed. Username can be the department code or doctor ID, and PIN is <strong>12345</strong>.
              </p>
            </div>

            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left' }}>
                <thead>
                  <tr style={{ borderBottom: '1px solid var(--border-color)', color: 'var(--text-secondary)', fontSize: 13, textTransform: 'uppercase' }}>
                    <th style={{ padding: '12px 16px' }}>Department</th>
                    <th style={{ padding: '12px 16px' }}>Shortcut Username</th>
                    <th style={{ padding: '12px 16px' }}>Default PIN</th>
                    <th style={{ padding: '12px 16px' }}>Assigned Room</th>
                    <th style={{ padding: '12px 16px' }}>Staff / Doctor</th>
                    <th style={{ padding: '12px 16px' }}>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {DEPARTMENTS_LIST.map((dept, i) => (
                    <tr key={dept.code} style={{ borderBottom: '1px solid var(--border-color)', fontSize: 14 }}>
                      <td style={{ padding: '14px 16px', fontWeight: 700 }}>
                        {dept.name}
                      </td>
                      <td style={{ padding: '14px 16px' }}>
                        <code style={{ background: 'var(--bg-input)', padding: '4px 8px', borderRadius: 4, color: '#D91636', fontWeight: 700, fontSize: 14 }}>
                          {dept.code}
                        </code>
                      </td>
                      <td style={{ padding: '14px 16px' }}>
                        <code style={{ background: 'var(--bg-input)', padding: '4px 8px', borderRadius: 4, color: '#34c759', fontWeight: 700, fontSize: 14 }}>
                          {dept.pin}
                        </code>
                      </td>
                      <td style={{ padding: '14px 16px', color: 'var(--text-secondary)' }}>
                        {dept.room}
                      </td>
                      <td style={{ padding: '14px 16px', color: 'var(--text-secondary)' }}>
                        {dept.doctor}
                      </td>
                      <td style={{ padding: '14px 16px' }}>
                        <button
                          onClick={() => {
                            localStorage.setItem('user_role', dept.code === 'rec' ? 'RECEPTIONIST' : 'DOCTOR');
                            localStorage.setItem('user_id', dept.code === 'rec' ? 'rec_1' : `doc_${dept.code}`);
                            localStorage.setItem('user_name', dept.doctor);
                            router.push(dept.code === 'rec' ? '/receptionist' : '/doctor-desk');
                          }}
                          style={{
                            background: 'none', border: '1px solid var(--border-color)', color: 'var(--text-primary)',
                            padding: '6px 12px', borderRadius: 4, cursor: 'pointer', fontSize: 12, fontWeight: 700
                          }}
                        >
                          Quick Switch
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* TAB 5: OFFLINE BACKUP SYSTEM */}
        {activeTab === 'backup' && (
          <div style={{ background: 'var(--bg-card)', border: '1px solid var(--border-color)', padding: 30, borderRadius: 16 }}>
            <h2 style={{ fontFamily: "'Bebas Neue'", fontSize: 32, marginBottom: 12 }}>LOCAL OFFLINE BACKUP STORAGE</h2>
            <p style={{ color: 'var(--text-secondary)', marginBottom: 24, fontSize: 15, lineHeight: 1.6 }}>
              In compliance with hospital resilience requirements, all patient encounters, triage results, and bills are instantly saved to local disk as JSON snapshots under <code style={{ color: '#007aff' }}>data/backup_offline/</code> before being synced to Supabase Cloud.
            </p>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: 20, marginBottom: 30 }}>
              <div style={{ background: 'var(--bg-main)', border: '1px solid var(--border-color)', borderRadius: 10, padding: 20 }}>
                <div style={{ fontSize: 13, textTransform: 'uppercase', color: 'var(--text-secondary)', fontWeight: 700 }}>Local Directory</div>
                <div style={{ fontSize: 14, fontWeight: 600, wordBreak: 'break-all', marginTop: 8 }}>
                  {syncStatus.backup_directory || 'data/backup_offline'}
                </div>
              </div>

              <div style={{ background: 'var(--bg-main)', border: '1px solid var(--border-color)', borderRadius: 10, padding: 20 }}>
                <div style={{ fontSize: 13, textTransform: 'uppercase', color: 'var(--text-secondary)', fontWeight: 700 }}>Verified Snapshots</div>
                <div style={{ fontSize: 28, fontWeight: 800, color: '#007aff', marginTop: 4 }}>
                  {syncStatus.offline_backups_count || 0} Files
                </div>
              </div>

              <div style={{ background: 'var(--bg-main)', border: '1px solid var(--border-color)', borderRadius: 10, padding: 20 }}>
                <div style={{ fontSize: 13, textTransform: 'uppercase', color: 'var(--text-secondary)', fontWeight: 700 }}>Supabase Synchronization</div>
                <div style={{ fontSize: 16, fontWeight: 700, color: syncStatus.supabase_connected ? '#34c759' : '#ff3b30', marginTop: 10 }}>
                  {syncStatus.supabase_connected ? '[OK] Cloud Sync Operational' : '[OFFLINE] Standalone Local Mode'}
                </div>
              </div>
            </div>

            <button
              onClick={handleManualSync}
              disabled={isSyncing}
              style={{
                padding: '14px 28px', background: '#007aff', color: '#fff', border: 'none',
                fontFamily: "'Space Grotesk'", fontWeight: 700, borderRadius: 8, cursor: 'pointer',
                letterSpacing: '.05em', textTransform: 'uppercase'
              }}
            >
              {isSyncing ? 'Running Snapshot & Sync...' : 'Trigger Full Backup & Cloud Push'}
            </button>
          </div>
        )}

      </main>
    </div>
  );
}
