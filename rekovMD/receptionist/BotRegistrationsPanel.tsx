import { useCallback, useEffect, useState } from 'react';
import {
  Edit3,
  MessageSquare,
  PhoneCall,
  Printer,
  RefreshCw,
  Save,
  Search,
  Send,
  Smartphone,
  X,
} from 'lucide-react';
import { Spinner } from '@/components/Spinner';
import { useCurrency } from '@/services/currency';
import {
  FLUID_DATA_MUTATED_EVENT,
  dispatchFluidDataMutated,
  openPrintableFinalBill,
} from '@fluidai/fluidAiStore';
import {
  type RecordChannelFilter,
  type UnifiedChannelRecord,
  type UnifiedRecordsResponse,
  fetchDoctors,
  fetchUnifiedChannelRecords,
  getDoctorReceiptPdfUrl,
  resendBotRegistrationPdf,
  resetBotRegistration,
  sendTicketWhatsApp,
  updateChannelRecord,
  updateTicketStatus,
} from '@/services/api';
import type { Doctor } from '@/types';

const CHANNEL_FILTERS: Array<{ id: RecordChannelFilter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'whatsapp', label: 'WhatsApp' },
  { id: 'telegram', label: 'Telegram' },
  { id: 'kiosk', label: 'Kiosk' },
  { id: 'phone', label: 'Phone' },
];

export function BotRegistrationsPanel() {
  const { formatPrice } = useCurrency();
  const [channel, setChannel] = useState<RecordChannelFilter>('all');
  const [searchText, setSearchText] = useState('');
  const [doctors, setDoctors] = useState<Doctor[]>([]);
  const [data, setData] = useState<UnifiedRecordsResponse>({
    total: 0,
    filtered_count: 0,
    counts: {
      all: 0,
      whatsapp: 0,
      telegram: 0,
      kiosk: 0,
      phone: 0,
      completed: 0,
    },
    items: [],
  });
  const [loading, setLoading] = useState(false);
  const [busyKey, setBusyKey] = useState<string>('');
  const [banner, setBanner] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Edit record modal state
  const [editingRecord, setEditingRecord] = useState<UnifiedChannelRecord | null>(null);
  const [editName, setEditName] = useState('');
  const [editPhone, setEditPhone] = useState('');
  const [editAge, setEditAge] = useState('');
  const [editGender, setEditGender] = useState('');
  const [editDoctorId, setEditDoctorId] = useState('');
  const [editNotes, setEditNotes] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);

  const loadList = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetchUnifiedChannelRecords(channel, searchText);
      setData(res);
    } catch (e: any) {
      setBanner({ type: 'err', text: e?.message || 'Failed to load channel records' });
    } finally {
      setLoading(false);
    }
  }, [channel, searchText]);

  useEffect(() => {
    loadList();
    fetchDoctors().then(setDoctors).catch(() => {});
  }, [loadList]);

  useEffect(() => {
    const onMutated = () => loadList();
    window.addEventListener(FLUID_DATA_MUTATED_EVENT, onMutated);
    return () => window.removeEventListener(FLUID_DATA_MUTATED_EVENT, onMutated);
  }, [loadList]);

  const openEditRecord = (item: UnifiedChannelRecord) => {
    setEditingRecord(item);
    setEditName(item.patient_name || '');
    setEditPhone(String(item.patient_phone || '').replace(/\D/g, '').slice(-10));
    setEditAge(item.patient_age !== null && item.patient_age !== undefined ? String(item.patient_age) : '');
    setEditGender(item.patient_gender || '');
    setEditDoctorId(item.doctor_id || '');
    setEditNotes(item.extra_notes || '');
    setBanner(null);
  };

  const handleSaveRecord = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingRecord || savingEdit) return;
    const cleanPhone = editPhone.replace(/\D/g, '').slice(0, 10);
    if (cleanPhone && cleanPhone.length !== 10) {
      setBanner({ type: 'err', text: 'Phone number must be 10 digits.' });
      return;
    }
    const parsedAge = editAge.trim() ? parseInt(editAge.trim(), 10) : undefined;
    if (parsedAge !== undefined && (Number.isNaN(parsedAge) || parsedAge < 1 || parsedAge > 120)) {
      setBanner({ type: 'err', text: 'Age must be between 1 and 120.' });
      return;
    }
    setSavingEdit(true);
    try {
      await updateChannelRecord({
        ticket_id: editingRecord.ticket_id || undefined,
        session_id: editingRecord.session_id || undefined,
        channel: editingRecord.channel,
        chat_id: editingRecord.chat_id || undefined,
        patient_name: editName.trim(),
        ...(cleanPhone ? { patient_phone: cleanPhone } : {}),
        ...(parsedAge !== undefined ? { patient_age: parsedAge } : {}),
        patient_gender: editGender.trim() || undefined,
        extra_notes: editNotes.trim(),
        ...(editDoctorId ? { doctor_id: editDoctorId } : {}),
      });
      setBanner({
        type: 'ok',
        text: `Updated record for ${editName.trim() || editingRecord.managed_id}`,
      });
      setEditingRecord(null);
      dispatchFluidDataMutated();
      await loadList();
    } catch (err: any) {
      setBanner({ type: 'err', text: err?.message || 'Could not update record details.' });
    } finally {
      setSavingEdit(false);
    }
  };

  const handleResendPdf = async (item: UnifiedChannelRecord) => {
    const k = `pdf:${item.record_id}`;
    setBusyKey(k);
    setBanner(null);
    try {
      if (item.can_reset_bot && (item.channel === 'whatsapp' || item.channel === 'telegram')) {
        await resendBotRegistrationPdf(item.channel, item.chat_id, item.ticket_id || undefined);
        setBanner({
          type: 'ok',
          text: `PDF dispatched via ${item.channel.toUpperCase()} for ${item.managed_id} (${item.token_number || item.ticket_id})`,
        });
      } else if (item.ticket_id) {
        await sendTicketWhatsApp(item.ticket_id, item.patient_phone || undefined);
        setBanner({
          type: 'ok',
          text: `Receipt dispatched via WhatsApp for ${item.token_number || item.ticket_id}`,
        });
      }
      await loadList();
    } catch (e: any) {
      setBanner({ type: 'err', text: e?.message || 'Failed to dispatch receipt PDF' });
    } finally {
      setBusyKey('');
    }
  };

  const handleResetSession = async (item: UnifiedChannelRecord) => {
    if (!item.can_reset_bot) return;
    const k = `reset:${item.record_id}`;
    setBusyKey(k);
    setBanner(null);
    try {
      const res = await resetBotRegistration(item.channel, item.chat_id);
      setBanner({
        type: 'ok',
        text: `Issued fresh ${item.channel.toUpperCase()} registration ID: ${res.reg_id}`,
      });
      await loadList();
    } catch (e: any) {
      setBanner({ type: 'err', text: e?.message || 'Failed to reset chat session' });
    } finally {
      setBusyKey('');
    }
  };

  const handleCompleteTicket = async (item: UnifiedChannelRecord) => {
    if (!item.ticket_id) return;
    const k = `done:${item.record_id}`;
    setBusyKey(k);
    setBanner(null);
    try {
      await updateTicketStatus(item.ticket_id, 'SUCCESS');
      setBanner({
        type: 'ok',
        text: `Completed ${item.token_number || item.ticket_id} (${item.patient_name || 'Patient'})`,
      });
      dispatchFluidDataMutated();
      await loadList();
    } catch (e: any) {
      setBanner({ type: 'err', text: e?.message || 'Failed to update ticket status' });
    } finally {
      setBusyKey('');
    }
  };

  const renderChannelIcon = (ch: string) => {
    if (ch === 'whatsapp') return <MessageSquare size={11} />;
    if (ch === 'telegram') return <Send size={11} />;
    if (ch === 'phone') return <PhoneCall size={11} />;
    return <Smartphone size={11} />;
  };

  return (
    <section className="rmd-card" data-testid="receptionist-all-records" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
        <div>
          <h2 className="rmd-page-heading">All Records</h2>
          <p className="rmd-muted" style={{ marginTop: 4 }}>
            Editable registrations across WhatsApp, Telegram, Kiosk, and Phone ({data.counts.all} tracked).
          </p>
        </div>

        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          {CHANNEL_FILTERS.map((f) => {
            const active = channel === f.id;
            const countVal = data.counts[f.id] ?? 0;
            return (
              <button
                key={f.id}
                type="button"
                data-testid={`all-records-filter-${f.id}`}
                onClick={() => setChannel(f.id)}
                className={`rmd-btn rmd-btn-sm ${active ? 'rmd-btn-primary' : ''}`}
              >
                {f.label} ({countVal})
              </button>
            );
          })}
          <button type="button" onClick={loadList} disabled={loading} className="rmd-btn rmd-btn-sm">
            {loading ? <Spinner size="xs" label="Refreshing" /> : <RefreshCw size={13} strokeWidth={1.7} />}
            <span>{loading ? 'Refreshing...' : 'Refresh'}</span>
          </button>
        </div>
      </div>

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
        <div style={{ position: 'relative', width: 'min(360px, 100%)' }}>
          <Search
            size={14}
            style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: 'var(--md-text-muted)' }}
          />
          <input
            type="text"
            className="rmd-input"
            style={{ paddingLeft: 30 }}
            placeholder="Search patient, phone, token, doctor, or ID..."
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
          />
        </div>
        <span className="rmd-muted rmd-mono" style={{ fontSize: 11.5 }}>
          Showing {data.items.length} of {data.filtered_count} matching records · Completed: {data.counts.completed}
        </span>
      </div>

      {banner && (
        <div className={`rmd-banner ${banner.type === 'ok' ? 'rmd-banner-ok' : 'rmd-banner-err'}`}>
          {banner.type === 'err' ? `[ERR] ${banner.text}` : banner.text}
        </div>
      )}

      {loading && data.items.length === 0 ? (
        <div className="rmd-card-elevated" style={{ textAlign: 'center', padding: 28 }}>
          <Spinner size="md" label="Loading unified channel records..." />
        </div>
      ) : data.items.length === 0 ? (
        <div className="rmd-card-elevated" style={{ textAlign: 'center', padding: 28 }}>
          <p className="rmd-muted">
            No {channel === 'all' ? '' : `${channel.toUpperCase()} `}records matched this filter.
          </p>
        </div>
      ) : (
        <div className="rmd-table-wrap">
          <table className="rmd-table">
            <thead>
              <tr>
                <th>Channel</th>
                <th>Managed ID</th>
                <th>Patient</th>
                <th>Phone</th>
                <th>Token / Stage</th>
                <th>Doctor / Fee</th>
                <th>Receipt PDF</th>
                <th style={{ textAlign: 'right' }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((item) => {
                const isBot = item.channel === 'whatsapp' || item.channel === 'telegram';
                const canComplete = Boolean(item.ticket_id && (item.status === 'WAITING' || item.status === 'NOW_CALLING'));
                return (
                  <tr key={item.record_id}>
                    <td>
                      <span
                        className={`rmd-badge ${isBot ? 'rmd-badge-green' : 'rmd-badge-muted'}`}
                        style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}
                      >
                        {renderChannelIcon(item.channel)}
                        <span>{item.channel.toUpperCase()}</span>
                      </span>
                    </td>
                    <td>
                      <div className="rmd-mono" style={{ fontWeight: 600 }}>{item.managed_id || '—'}</div>
                      {(item.chat_id || item.username) && (
                        <div className="rmd-muted rmd-mono" style={{ fontSize: 11 }} title={item.session_id}>
                          {item.chat_id}
                          {item.username ? ` (@${item.username})` : ''}
                        </div>
                      )}
                    </td>
                    <td style={{ fontWeight: 500 }}>
                      {item.patient_name || <span className="rmd-muted">Pending name</span>}
                      {item.department_name && (
                        <div className="rmd-muted" style={{ fontSize: 11 }}>{item.department_name}</div>
                      )}
                    </td>
                    <td className="rmd-mono rmd-muted">{item.patient_phone || '—'}</td>
                    <td>
                      <span className={`rmd-badge ${item.token_number ? 'rmd-badge-green' : 'rmd-badge-muted'} rmd-mono`}>
                        {item.token_number || item.stage}
                      </span>
                      {item.token_number && item.stage && (
                        <div className="rmd-muted rmd-mono" style={{ fontSize: 10.5, marginTop: 2 }}>{item.stage}</div>
                      )}
                    </td>
                    <td>
                      <div>{item.doctor_name || <span className="rmd-muted">—</span>}</div>
                      {Number(item.total_fee || 0) > 0 && (
                        <div className="rmd-num rmd-muted" style={{ fontSize: 11 }}>
                          {formatPrice(Number(item.total_fee || 0))}
                        </div>
                      )}
                    </td>
                    <td>
                      <span className={`rmd-badge ${item.pdf_sent || item.pdf_exists ? 'rmd-badge-green' : 'rmd-badge-muted'}`}>
                        {item.pdf_sent ? 'Sent in chat' : item.pdf_exists ? 'PDF ready' : item.ticket_id ? 'Ticket live' : 'Not booked'}
                      </span>
                    </td>
                    <td style={{ textAlign: 'right' }}>
                      <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
                        <button
                          type="button"
                          data-testid={`edit-record-${item.record_id}`}
                          onClick={() => openEditRecord(item)}
                          className="rmd-btn rmd-btn-sm"
                          title="Edit patient name & details"
                        >
                          <Edit3 size={12} />
                          <span>Edit</span>
                        </button>
                        {item.ticket_id && (
                          <button
                            type="button"
                            onClick={() =>
                              openPrintableFinalBill({
                                ticket_id: item.ticket_id,
                                token_number: item.token_number,
                                patient_name: item.patient_name,
                                patient_phone: item.patient_phone,
                                patient_age: item.patient_age,
                                patient_gender: item.patient_gender,
                                doctor_name: item.doctor_name,
                                department_name: item.department_name,
                                total_fee: item.total_fee,
                                status: item.status,
                                extra_notes: item.extra_notes,
                                channel: item.channel,
                              })
                            }
                            className="rmd-btn rmd-btn-sm"
                            title="Open Final Bill Print Sheet"
                          >
                            <Printer size={12} />
                            <span>Bill</span>
                          </button>
                        )}
                        {item.ticket_id && (item.can_reset_bot || item.patient_phone) && (
                          <button
                            type="button"
                            onClick={() => handleResendPdf(item)}
                            disabled={busyKey === `pdf:${item.record_id}`}
                            className="rmd-btn rmd-btn-sm rmd-btn-primary"
                          >
                            {busyKey === `pdf:${item.record_id}` && <Spinner size="xs" />}
                            <span>
                              {busyKey === `pdf:${item.record_id}`
                                ? 'Sending...'
                                : item.channel === 'telegram'
                                ? 'Send PDF'
                                : 'WhatsApp PDF'}
                            </span>
                          </button>
                        )}
                        {item.ticket_id && (
                          <a
                            href={getDoctorReceiptPdfUrl(item.ticket_id)}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="rmd-btn rmd-btn-sm"
                            style={{ textDecoration: 'none' }}
                          >
                            Open PDF
                          </a>
                        )}
                        {canComplete && (
                          <button
                            type="button"
                            onClick={() => handleCompleteTicket(item)}
                            disabled={busyKey === `done:${item.record_id}`}
                            className="rmd-btn rmd-btn-sm rmd-btn-primary"
                          >
                            Complete
                          </button>
                        )}
                        {item.can_reset_bot && (
                          <button
                            type="button"
                            onClick={() => handleResetSession(item)}
                            disabled={busyKey === `reset:${item.record_id}`}
                            className="rmd-btn rmd-btn-sm"
                          >
                            New ID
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
      )}

      {editingRecord && (
        <div onClick={() => setEditingRecord(null)} className="rmd-modal-backdrop" style={{ zIndex: 82 }}>
          <form
            onClick={(e) => e.stopPropagation()}
            onSubmit={handleSaveRecord}
            role="dialog"
            aria-modal="true"
            aria-label="Edit Patient Record"
            data-testid="all-records-edit-modal"
            className="rmd-modal-card"
            style={{ maxWidth: 480 }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div>
                <h3 className="rmd-section-heading">Edit Record · {editingRecord.token_number || editingRecord.managed_id}</h3>
                <p className="rmd-muted rmd-mono" style={{ fontSize: 11 }}>{editingRecord.channel.toUpperCase()} · {editingRecord.record_id}</p>
              </div>
              <button type="button" onClick={() => setEditingRecord(null)} className="rmd-icon-btn" aria-label="Close edit modal">
                <X size={15} />
              </button>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <div style={{ gridColumn: '1 / -1' }}>
                <label className="rmd-label">Patient Full Name</label>
                <input
                  type="text"
                  className="rmd-input"
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  required
                />
              </div>

              <div>
                <label className="rmd-label">10-Digit Phone</label>
                <input
                  type="tel"
                  className="rmd-input rmd-mono"
                  maxLength={10}
                  value={editPhone}
                  onChange={(e) => setEditPhone(e.target.value.replace(/\D/g, '').slice(0, 10))}
                />
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '80px 1fr', gap: 8 }}>
                <div>
                  <label className="rmd-label">Age</label>
                  <input
                    type="text"
                    className="rmd-input rmd-mono"
                    maxLength={3}
                    value={editAge}
                    onChange={(e) => setEditAge(e.target.value.replace(/\D/g, '').slice(0, 3))}
                  />
                </div>
                <div>
                  <label className="rmd-label">Gender</label>
                  <select className="rmd-select" value={editGender} onChange={(e) => setEditGender(e.target.value)}>
                    <option value="">Select</option>
                    <option value="Male">Male</option>
                    <option value="Female">Female</option>
                    <option value="Other">Other</option>
                  </select>
                </div>
              </div>

              {editingRecord.ticket_id && doctors.length > 0 && (
                <div style={{ gridColumn: '1 / -1' }}>
                  <label className="rmd-label">Assigned Doctor</label>
                  <select className="rmd-select" value={editDoctorId} onChange={(e) => setEditDoctorId(e.target.value)}>
                    <option value="">Keep Current ({editingRecord.doctor_name || 'Duty Specialist'})</option>
                    {doctors.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.name} ({d.room_number})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div style={{ gridColumn: '1 / -1' }}>
                <label className="rmd-label">Clinical Notes / Symptoms</label>
                <input
                  type="text"
                  className="rmd-input"
                  value={editNotes}
                  onChange={(e) => setEditNotes(e.target.value)}
                  placeholder="Optional intake notes..."
                />
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 4 }}>
              <button type="button" onClick={() => setEditingRecord(null)} className="rmd-btn rmd-btn-sm">
                Cancel
              </button>
              <button type="submit" disabled={savingEdit} className="rmd-btn rmd-btn-sm rmd-btn-primary">
                {savingEdit ? <Spinner size="xs" /> : <Save size={13} />}
                <span>{savingEdit ? 'Saving...' : 'Save Record'}</span>
              </button>
            </div>
          </form>
        </div>
      )}
    </section>
  );
}

export const AllRecordsPanel = BotRegistrationsPanel;
