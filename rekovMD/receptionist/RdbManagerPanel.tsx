import { type FC, useEffect, useRef, useState } from 'react';
import { Database, Download, Plus, RefreshCw, Upload } from 'lucide-react';
import { Spinner } from '@/components/Spinner';
import { api, getApiBase } from '@/services/api';
import { useCurrency } from '@/services/currency';
import { emitToast } from '@/services/toast';

interface RdbManagerPanelProps {
  onDataUpdated?: () => void;
}

type RdbSubTab = 'analyzer' | 'doctors' | 'categories' | 'pricing' | 'csv_table';

export const RdbManagerPanel: FC<RdbManagerPanelProps> = ({ onDataUpdated }) => {
  const { formatPrice } = useCurrency();
  const [subTab, setSubTab] = useState<RdbSubTab>('doctors');
  const [loading, setLoading] = useState(false);
  const [banner, setBanner] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const [overview, setOverview] = useState<any>({
    directory: 'data/receptionist/rdbmanager',
    tables: [],
    doctors: [],
    departments: [],
    combos: [],
    analyzer: {
      summary: {
        total_doctors: 0,
        available_doctors: 0,
        unavailable_doctors: 0,
        total_categories: 0,
        total_price_packages: 0,
        avg_consultation_fee: 0,
        min_fee: 0,
        max_fee: 0,
        total_catalog_value: 0,
      },
      department_breakdown: [],
      health_checks: [],
    },
  });

  const [docSearch, setDocSearch] = useState('');
  const [docDeptFilter, setDocDeptFilter] = useState('ALL');
  const [docModalOpen, setDocModalOpen] = useState(false);
  const [editingDocId, setEditingDocId] = useState<string | null>(null);
  const [docForm, setDocForm] = useState({
    name: '',
    department_id: 'dep_gen',
    specialty: '',
    room_number: 'Room 101',
    consultation_fee: '35',
    experience_years: '5',
    estimated_wait_minutes: '10',
    is_available: true,
    rating: '4.9',
    arrival_time: '09:00',
    shift_schedule: '09:00 AM - 05:00 PM',
  });

  const [catModalOpen, setCatModalOpen] = useState(false);
  const [editingCatId, setEditingCatId] = useState<string | null>(null);
  const [catForm, setCatForm] = useState({
    name: '',
    code: '',
    description: '',
    wait_time_minutes: '10',
  });

  const [inlineCatOpen, setInlineCatOpen] = useState(false);
  const [inlineCatSaving, setInlineCatSaving] = useState(false);
  const [inlineCodeTouched, setInlineCodeTouched] = useState(false);
  const [inlineCatForm, setInlineCatForm] = useState({
    name: '',
    code: '',
    description: '',
    wait_time_minutes: '10',
  });
  const retryCountRef = useRef(0);
  const retryTimerRef = useRef<any>(null);

  const [pkgModalOpen, setPkgModalOpen] = useState(false);
  const [editingPkgId, setEditingPkgId] = useState<string | null>(null);
  const [pkgForm, setPkgForm] = useState({
    title: '',
    category: 'Diagnostics',
    description: '',
    included_tests: '',
    price: '45',
    priority_bump: '1',
  });

  const [quickPrices, setQuickPrices] = useState<Record<string, string>>({});
  const [selectedCsvFile, setSelectedCsvFile] = useState('doctors.csv');
  const [csvTableData, setCsvTableData] = useState<{
    filename: string;
    headers: string[];
    rows: string[][];
    total_rows: number;
    column_stats: any[];
  }>({
    filename: 'doctors.csv',
    headers: [],
    rows: [],
    total_rows: 0,
    column_stats: [],
  });
  const [savingCsv, setSavingCsv] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const bannerTimerRef = useRef<number | null>(null);
  const [uploadTarget, setUploadTarget] = useState('auto');
  const [uploadMode, setUploadMode] = useState('replace');
  const [uploadingCsv, setUploadingCsv] = useState(false);

  useEffect(() => {
    return () => {
      if (bannerTimerRef.current !== null) window.clearTimeout(bannerTimerRef.current);
      if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
    };
  }, []);

  const notify = (type: 'ok' | 'err', text: string) => {
    setBanner({ type, text });
    if (type === 'ok') emitToast(text, 'ok');
    if (bannerTimerRef.current !== null) window.clearTimeout(bannerTimerRef.current);
    bannerTimerRef.current = window.setTimeout(() => setBanner(null), 5500);
  };

  useEffect(() => {
    if (!docModalOpen && !catModalOpen && !pkgModalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        setDocModalOpen(false);
        setCatModalOpen(false);
        setPkgModalOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [docModalOpen, catModalOpen, pkgModalOpen]);

  const loadOverview = async () => {
    setLoading(true);
    try {
      const res = await api.get('/receptionist/rdb/overview');
      setOverview(res);
      const qp: Record<string, string> = {};
      (res.doctors || []).forEach((d: any) => {
        qp[d.id] = String(d.consultation_fee ?? 0);
      });
      setQuickPrices(qp);
      if ((res.departments || []).length === 0 && retryCountRef.current < 3) {
        retryCountRef.current += 1;
        if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
        retryTimerRef.current = setTimeout(() => loadOverview(), 2200);
      } else {
        retryCountRef.current = 0;
      }
    } catch (e: any) {
      try {
        const [docs, deps, combos] = await Promise.all([
          api.get('/kiosk/doctors').catch(() => []),
          api.get('/kiosk/departments').catch(() => []),
          api.get('/kiosk/combos').catch(() => []),
        ]);
        if ((docs && docs.length) || (deps && deps.length)) {
          setOverview((prev: any) => ({
            ...prev,
            doctors: Array.isArray(docs) ? docs : prev.doctors,
            departments: Array.isArray(deps) ? deps : prev.departments,
            combos: Array.isArray(combos) ? combos : prev.combos,
          }));
          notify('err', 'Primary RDB overview unavailable — loaded fallback catalog.');
        } else {
          notify('err', e?.message || 'Failed to load RDB Manager data');
        }
      } catch {
        notify('err', e?.message || 'Failed to load RDB Manager data');
      }
    } finally {
      setLoading(false);
    }
  };

  const loadCsvTable = async (fname: string) => {
    try {
      const res = await api.get(`/receptionist/rdb/table?filename=${encodeURIComponent(fname)}`);
      setCsvTableData(res);
    } catch {
      notify('err', `Could not load ${fname}`);
    }
  };

  useEffect(() => {
    loadOverview();
  }, []);

  useEffect(() => {
    if (subTab === 'csv_table') {
      loadCsvTable(selectedCsvFile);
    }
  }, [subTab, selectedCsvFile]);

  const refreshAll = async () => {
    await loadOverview();
    if (subTab === 'csv_table') {
      await loadCsvTable(selectedCsvFile);
    }
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('receptionist-db-mutated'));
    }
    onDataUpdated?.();
  };

  const openAddDoctor = () => {
    setEditingDocId(null);
    setInlineCatOpen(false);
    const defaultDep = overview.departments?.[0]?.id || 'dep_gen';
    setDocForm({
      name: '',
      department_id: defaultDep,
      specialty: '',
      room_number: 'Room 101',
      consultation_fee: '35',
      experience_years: '5',
      estimated_wait_minutes: '10',
      is_available: true,
      rating: '4.9',
      arrival_time: '09:00',
      shift_schedule: '09:00 AM - 05:00 PM',
    });
    setDocModalOpen(true);
  };

  const handleSaveInlineCategory = async () => {
    const cleanName = inlineCatForm.name.trim();
    if (!cleanName) {
      notify('err', 'Enter a category name first');
      return;
    }
    const autoCode = (
      inlineCatForm.code.trim() ||
      cleanName.replace(/[^a-zA-Z0-9]/g, '').slice(0, 4) ||
      'CAT'
    ).toUpperCase();
    setInlineCatSaving(true);
    try {
      const created = await api.post('/receptionist/rdb/departments', {
        name: cleanName,
        code: autoCode,
        description: inlineCatForm.description.trim() || `${cleanName} specialist care`,
        wait_time_minutes: parseInt(inlineCatForm.wait_time_minutes, 10) || 10,
      });
      await refreshAll();
      if (created?.id) setDocForm((prev) => ({ ...prev, department_id: created.id }));
      setInlineCatForm({ name: '', code: '', description: '', wait_time_minutes: '10' });
      setInlineCatOpen(false);
      notify('ok', `Created & synced category "${cleanName}" [${autoCode}]`);
    } catch (err: any) {
      notify('err', err?.message || 'Failed to create category');
    } finally {
      setInlineCatSaving(false);
    }
  };

  const openEditDoctor = (d: any) => {
    setEditingDocId(d.id);
    setDocForm({
      name: d.name || '',
      department_id: d.department_id || 'dep_gen',
      specialty: d.specialty || '',
      room_number: d.room_number || '',
      consultation_fee: String(d.consultation_fee ?? 0),
      experience_years: String(d.experience_years ?? 5),
      estimated_wait_minutes: String(d.estimated_wait_minutes ?? 10),
      is_available: Boolean(d.is_available),
      rating: String(d.rating ?? 4.9),
      arrival_time: d.arrival_time || '09:00',
      shift_schedule: d.shift_schedule || '09:00 AM - 05:00 PM',
    });
    setDocModalOpen(true);
  };

  const handleSaveDoctor = async (e: React.FormEvent) => {
    e.preventDefault();
    const payload = {
      name: docForm.name,
      department_id: docForm.department_id,
      specialty: docForm.specialty,
      room_number: docForm.room_number,
      consultation_fee: parseFloat(docForm.consultation_fee) || 0,
      experience_years: parseInt(docForm.experience_years, 10) || 1,
      estimated_wait_minutes: parseInt(docForm.estimated_wait_minutes, 10) || 5,
      is_available: docForm.is_available,
      rating: parseFloat(docForm.rating) || 4.8,
      arrival_time: docForm.arrival_time,
      shift_schedule: docForm.shift_schedule,
    };
    try {
      if (editingDocId) {
        await api.put(`/receptionist/rdb/doctors/${editingDocId}`, payload);
        notify('ok', `Updated ${payload.name} in doctors.csv`);
      } else {
        await api.post('/receptionist/rdb/doctors', payload);
        notify('ok', `Added ${payload.name} to doctors.csv`);
      }
      setDocModalOpen(false);
      await refreshAll();
    } catch (err: any) {
      notify('err', err?.message || 'Failed to save doctor');
    }
  };

  const handleDeleteDoctor = async (docId: string, name: string) => {
    if (!confirm(`Remove ${name} from doctors.csv?`)) return;
    try {
      await api.delete(`/receptionist/rdb/doctors/${docId}`);
      notify('ok', `Removed ${name} from doctors.csv`);
      await refreshAll();
    } catch (err: any) {
      notify('err', err?.message || 'Failed to delete doctor');
    }
  };

  const handleQuickToggleDoc = async (d: any) => {
    try {
      await api.put(`/receptionist/rdb/doctors/${d.id}`, { ...d, is_available: !d.is_available });
      notify('ok', `${d.name} marked ${!d.is_available ? 'AVAILABLE' : 'UNAVAILABLE'}`);
      await refreshAll();
    } catch {
      notify('err', 'Failed to toggle doctor status');
    }
  };

  const handleQuickPriceSave = async (d: any) => {
    const newFee = parseFloat(quickPrices[d.id]);
    if (Number.isNaN(newFee) || newFee < 0) {
      notify('err', 'Enter a valid non-negative price');
      return;
    }
    try {
      await api.put(`/receptionist/rdb/doctors/${d.id}`, { ...d, consultation_fee: newFee });
      notify('ok', `Updated ${d.name} fee to ${formatPrice(newFee)}`);
      await refreshAll();
    } catch {
      notify('err', 'Failed to update fee');
    }
  };

  const openAddCategory = () => {
    setEditingCatId(null);
    setCatForm({ name: '', code: '', description: '', wait_time_minutes: '10' });
    setCatModalOpen(true);
  };

  const openEditCategory = (c: any) => {
    setEditingCatId(c.id);
    setCatForm({
      name: c.name || '',
      code: c.code || '',
      description: c.description || '',
      wait_time_minutes: String(c.wait_time_minutes ?? 10),
    });
    setCatModalOpen(true);
  };

  const handleSaveCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    const payload = {
      name: catForm.name,
      code: catForm.code.toUpperCase(),
      description: catForm.description,
      wait_time_minutes: parseInt(catForm.wait_time_minutes, 10) || 0,
    };
    try {
      if (editingCatId) {
        await api.put(`/receptionist/rdb/departments/${editingCatId}`, payload);
        notify('ok', `Updated category "${payload.name}"`);
      } else {
        await api.post('/receptionist/rdb/departments', payload);
        notify('ok', `Created category "${payload.name}" [${payload.code}]`);
      }
      setCatModalOpen(false);
      await refreshAll();
    } catch (err: any) {
      notify('err', err?.message || 'Failed to save category');
    }
  };

  const handleDeleteCategory = async (depId: string, name: string) => {
    if (!confirm(`Delete category "${name}" from departments.csv?`)) return;
    try {
      await api.delete(`/receptionist/rdb/departments/${depId}`);
      notify('ok', `Deleted category "${name}"`);
      await refreshAll();
    } catch (err: any) {
      notify('err', err?.message || 'Failed to delete category');
    }
  };

  const openAddPackage = () => {
    setEditingPkgId(null);
    setPkgForm({ title: '', category: 'Diagnostics', description: '', included_tests: '', price: '50', priority_bump: '1' });
    setPkgModalOpen(true);
  };

  const openEditPackage = (p: any) => {
    setEditingPkgId(p.id);
    setPkgForm({
      title: p.title || '',
      category: p.category || '',
      description: p.description || '',
      included_tests: Array.isArray(p.included_tests) ? p.included_tests.join('; ') : String(p.included_tests || ''),
      price: String(p.price ?? 0),
      priority_bump: String(p.priority_bump ?? 0),
    });
    setPkgModalOpen(true);
  };

  const handleSavePackage = async (e: React.FormEvent) => {
    e.preventDefault();
    const payload = {
      title: pkgForm.title,
      category: pkgForm.category,
      description: pkgForm.description,
      included_tests: pkgForm.included_tests,
      price: parseFloat(pkgForm.price) || 0,
      priority_bump: parseInt(pkgForm.priority_bump, 10) || 0,
    };
    try {
      if (editingPkgId) {
        await api.put(`/receptionist/rdb/pricing/${editingPkgId}`, payload);
        notify('ok', `Updated price package "${payload.title}"`);
      } else {
        await api.post('/receptionist/rdb/pricing', payload);
        notify('ok', `Added price package "${payload.title}"`);
      }
      setPkgModalOpen(false);
      await refreshAll();
    } catch (err: any) {
      notify('err', err?.message || 'Failed to save package');
    }
  };

  const handleDeletePackage = async (id: string, title: string) => {
    if (!confirm(`Delete price package "${title}"?`)) return;
    try {
      await api.delete(`/receptionist/rdb/pricing/${id}`);
      notify('ok', `Deleted package "${title}"`);
      await refreshAll();
    } catch (err: any) {
      notify('err', err?.message || 'Failed to delete package');
    }
  };

  const handleCellChange = (rIdx: number, cIdx: number, val: string) => {
    setCsvTableData((prev) => {
      const nextRows = prev.rows.map((r, i) => {
        if (i !== rIdx) return r;
        const copy = [...r];
        while (copy.length < prev.headers.length) copy.push('');
        copy[cIdx] = val;
        return copy;
      });
      return { ...prev, rows: nextRows };
    });
  };

  const handleAddCsvRow = () => {
    setCsvTableData((prev) => ({
      ...prev,
      rows: [...prev.rows, prev.headers.map(() => '')],
      total_rows: prev.total_rows + 1,
    }));
  };

  const handleRemoveCsvRow = (rIdx: number) => {
    setCsvTableData((prev) => ({
      ...prev,
      rows: prev.rows.filter((_, i) => i !== rIdx),
      total_rows: Math.max(0, prev.total_rows - 1),
    }));
  };

  const handleSaveCsvTable = async () => {
    setSavingCsv(true);
    try {
      await api.post('/receptionist/rdb/table/save', {
        filename: csvTableData.filename,
        headers: csvTableData.headers,
        rows: csvTableData.rows,
      });
      notify('ok', `Saved ${csvTableData.rows.length} rows to rdbmanager/${csvTableData.filename}`);
      await refreshAll();
    } catch (err: any) {
      notify('err', err?.message || 'Failed to save CSV table');
    } finally {
      setSavingCsv(false);
    }
  };

  const handleCsvUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadingCsv(true);
    try {
      const formData = new FormData();
      formData.append('file', file);
      formData.append('target_table', uploadTarget);
      formData.append('merge_mode', uploadMode);
      const res = await api.upload('/receptionist/rdb/upload', formData);
      notify('ok', `Imported "${res.original_filename}" (${res.rows_imported} rows) into ${res.filename}`);
      setSelectedCsvFile(res.filename);
      setSubTab('csv_table');
      await loadOverview();
      await loadCsvTable(res.filename);
      onDataUpdated?.();
    } catch (err: any) {
      notify('err', `CSV upload failed: ${err?.message || 'Invalid CSV'}`);
    } finally {
      setUploadingCsv(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleDownloadCsv = (fname: string) => {
    window.open(`${getApiBase()}/receptionist/rdb/download?filename=${encodeURIComponent(fname)}`, '_blank');
  };

  const filteredDoctors = (overview.doctors || []).filter((d: any) => {
    const matchesDept = docDeptFilter === 'ALL' || d.department_id === docDeptFilter;
    const q = docSearch.trim().toLowerCase();
    const matchesQuery =
      !q ||
      (d.name || '').toLowerCase().includes(q) ||
      (d.specialty || '').toLowerCase().includes(q) ||
      (d.room_number || '').toLowerCase().includes(q) ||
      (d.id || '').toLowerCase().includes(q);
    return matchesDept && matchesQuery;
  });

  const deptNameMap: Record<string, string> = {};
  (overview.departments || []).forEach((dep: any) => {
    deptNameMap[dep.id] = `${dep.name} (${dep.code})`;
  });

  const summary = overview.analyzer?.summary || {};
  const maxDeptFee = Math.max(1, ...((overview.analyzer?.department_breakdown || []).map((b: any) => b.max_fee || 0)));

  return (
    <section className="rmd-card" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Database size={18} strokeWidth={1.7} style={{ color: 'var(--md-on-primary-container)' }} />
            <h2 className="rmd-page-heading">RDB Manager &amp; CSV Analyzer</h2>
          </div>
          <p className="rmd-muted" style={{ marginTop: 4 }}>
            Directory <span className="rmd-mono">{overview.directory}/</span> · Doctors, categories, packages, raw CSV editor &amp; imports.
          </p>
        </div>

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <input ref={fileInputRef} type="file" accept=".csv,text/csv" style={{ display: 'none' }} onChange={handleCsvUpload} />
          <button type="button" onClick={() => setSubTab('csv_table')} className="rmd-btn rmd-btn-sm">
            <Upload size={13} strokeWidth={1.7} />
            <span>CSV Tables &amp; Import</span>
          </button>
          <button type="button" onClick={refreshAll} disabled={loading} className="rmd-btn rmd-btn-sm">
            {loading ? <Spinner size="xs" label="Syncing CSVs" /> : <RefreshCw size={13} strokeWidth={1.7} />}
            <span>{loading ? 'Syncing...' : 'Sync CSVs'}</span>
          </button>
        </div>
      </div>

      {banner && (
        <div className={`rmd-banner ${banner.type === 'ok' ? 'rmd-banner-ok' : 'rmd-banner-err'}`}>
          {banner.type === 'err' ? `[ERR] ${banner.text}` : banner.text}
        </div>
      )}

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', borderBottom: '1px solid var(--md-outline)', paddingBottom: 12 }}>
        {[
          { id: 'doctors', label: `Doctor Manager (${overview.doctors?.length || 0})` },
          { id: 'categories', label: `Categories (${overview.departments?.length || 0})` },
          { id: 'pricing', label: `Price Tags & Packages (${overview.combos?.length || 0})` },
          { id: 'analyzer', label: 'CSV Analyzer' },
          { id: 'csv_table', label: `Raw CSV Tables (${overview.tables?.length || 0})` },
        ].map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setSubTab(t.id as RdbSubTab)}
            className={`rmd-btn rmd-btn-sm ${subTab === t.id ? 'rmd-btn-primary' : ''}`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {loading && (overview.doctors || []).length === 0 ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="rmd-card-elevated" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div className="rmd-skeleton" style={{ width: '42%' }} />
              <div className="rmd-skeleton" style={{ width: '76%', height: 11 }} />
            </div>
          ))}
        </div>
      ) : null}

      {subTab === 'doctors' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', flex: 1 }}>
              <input
                type="text"
                className="rmd-input"
                style={{ minWidth: 220, flex: 1 }}
                placeholder="Search doctors by name, specialty, room..."
                value={docSearch}
                onChange={(e) => setDocSearch(e.target.value)}
              />
              <select
                className="rmd-select"
                style={{ width: 'auto', minWidth: 190 }}
                value={docDeptFilter}
                onChange={(e) => setDocDeptFilter(e.target.value)}
              >
                <option value="ALL">All Categories ({overview.departments?.length || 0})</option>
                {(overview.departments || []).map((dep: any) => (
                  <option key={dep.id} value={dep.id}>
                    {dep.name} ({dep.code})
                  </option>
                ))}
              </select>
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" onClick={() => handleDownloadCsv('doctors.csv')} className="rmd-btn rmd-btn-sm">
                <Download size={13} strokeWidth={1.7} />
                <span>Export CSV</span>
              </button>
              <button type="button" onClick={openAddDoctor} className="rmd-btn rmd-btn-sm rmd-btn-primary">
                <Plus size={14} strokeWidth={1.8} />
                <span>Add Doctor</span>
              </button>
            </div>
          </div>

          <div className="rmd-table-wrap">
            <table className="rmd-table">
              <thead>
                <tr>
                  <th>Doctor &amp; ID</th>
                  <th>Category</th>
                  <th>Room &amp; Shift</th>
                  <th>Price Tag</th>
                  <th>Status</th>
                  <th style={{ textAlign: 'right' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {filteredDoctors.map((d: any) => (
                  <tr key={d.id}>
                    <td>
                      <div style={{ fontWeight: 600 }}>{d.name}</div>
                      <div className="rmd-muted" style={{ fontSize: 11.5 }}>
                        <span className="rmd-mono">{d.id}</span> · {d.specialty} · {d.experience_years} yrs
                      </div>
                    </td>
                    <td>
                      <span className="rmd-badge">{deptNameMap[d.department_id] || d.department_id}</span>
                    </td>
                    <td>
                      <div>{d.room_number}</div>
                      <div className="rmd-muted" style={{ fontSize: 11 }}>{d.shift_schedule || d.arrival_time || '09:00'}</div>
                    </td>
                    <td className="rmd-mono" style={{ fontWeight: 600, color: 'var(--md-on-primary-container)' }}>
                      {formatPrice(d.consultation_fee || 0)}
                    </td>
                    <td>
                      <button
                        type="button"
                        onClick={() => handleQuickToggleDoc(d)}
                        className={`rmd-badge ${d.is_available ? 'rmd-badge-green' : 'rmd-badge-muted'}`}
                        style={{ cursor: 'pointer' }}
                      >
                        {d.is_available ? 'AVAILABLE' : 'AWAY'}
                      </button>
                    </td>
                    <td style={{ textAlign: 'right' }}>
                      <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
                        <button type="button" onClick={() => openEditDoctor(d)} className="rmd-btn rmd-btn-sm">
                          Edit
                        </button>
                        <button type="button" onClick={() => handleDeleteDoctor(d.id, d.name)} className="rmd-btn rmd-btn-sm">
                          Delete
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {subTab === 'categories' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
            <p className="rmd-muted">
              Medical categories persisted in <span className="rmd-mono">departments.csv</span>.
            </p>
            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" onClick={() => handleDownloadCsv('departments.csv')} className="rmd-btn rmd-btn-sm">
                <Download size={13} strokeWidth={1.7} />
                <span>Export CSV</span>
              </button>
              <button type="button" onClick={openAddCategory} className="rmd-btn rmd-btn-sm rmd-btn-primary">
                <Plus size={14} strokeWidth={1.8} />
                <span>Add Category</span>
              </button>
            </div>
          </div>

          <div className="rmd-table-wrap">
            <table className="rmd-table">
              <thead>
                <tr>
                  <th>Code</th>
                  <th>Category Name</th>
                  <th>Description</th>
                  <th>Active Doctors</th>
                  <th>Est. Wait</th>
                  <th style={{ textAlign: 'right' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {(overview.departments || []).map((dep: any) => (
                  <tr key={dep.id}>
                    <td>
                      <span className="rmd-badge rmd-badge-green rmd-mono">{dep.code}</span>
                    </td>
                    <td>
                      <div style={{ fontWeight: 600 }}>{dep.name}</div>
                      <div className="rmd-muted rmd-mono" style={{ fontSize: 11 }}>{dep.id}</div>
                    </td>
                    <td className="rmd-muted">{dep.description}</td>
                    <td className="rmd-num" style={{ fontWeight: 600, color: 'var(--md-on-primary-container)' }}>{dep.active_doctors_count}</td>
                    <td className="rmd-num">{dep.wait_time_minutes} min</td>
                    <td style={{ textAlign: 'right' }}>
                      <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
                        <button type="button" onClick={() => openEditCategory(dep)} className="rmd-btn rmd-btn-sm">
                          Edit
                        </button>
                        <button type="button" onClick={() => handleDeleteCategory(dep.id, dep.name)} className="rmd-btn rmd-btn-sm">
                          Delete
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {subTab === 'pricing' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
              <div>
                <h3 className="rmd-section-heading">Service Packages &amp; Price Tags</h3>
                <p className="rmd-muted">Synced to combos.csv &amp; pricing_tags.csv</p>
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button type="button" onClick={() => handleDownloadCsv('pricing_tags.csv')} className="rmd-btn rmd-btn-sm">
                  Export CSV
                </button>
                <button type="button" onClick={openAddPackage} className="rmd-btn rmd-btn-sm rmd-btn-primary">
                  + Add Price Package
                </button>
              </div>
            </div>

            <div className="rmd-table-wrap">
              <table className="rmd-table">
                <thead>
                  <tr>
                    <th>Package Title</th>
                    <th>Category</th>
                    <th>Included Tests</th>
                    <th>Price</th>
                    <th>Priority Boost</th>
                    <th style={{ textAlign: 'right' }}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {(overview.combos || []).map((pkg: any) => (
                    <tr key={pkg.id}>
                      <td>
                        <div style={{ fontWeight: 600 }}>{pkg.title}</div>
                        <div className="rmd-muted" style={{ fontSize: 11.5 }}>{pkg.description}</div>
                      </td>
                      <td>
                        <span className="rmd-badge">{pkg.category}</span>
                      </td>
                      <td className="rmd-muted">{(pkg.included_tests || []).join(', ') || '—'}</td>
                      <td className="rmd-mono" style={{ fontWeight: 600, color: 'var(--md-on-primary-container)' }}>
                        {formatPrice(pkg.price)}
                      </td>
                      <td className="rmd-mono">+{pkg.priority_bump}</td>
                      <td style={{ textAlign: 'right' }}>
                        <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
                          <button type="button" onClick={() => openEditPackage(pkg)} className="rmd-btn rmd-btn-sm">
                            Edit
                          </button>
                          <button type="button" onClick={() => handleDeletePackage(pkg.id, pkg.title)} className="rmd-btn rmd-btn-sm">
                            Delete
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <h3 className="rmd-section-heading">Quick Doctor Fee Customizer</h3>
            <div className="rmd-table-wrap">
              <table className="rmd-table">
                <thead>
                  <tr>
                    <th>Doctor</th>
                    <th>Category</th>
                    <th>Current Fee</th>
                    <th>New Fee</th>
                    <th style={{ textAlign: 'right' }}>Save</th>
                  </tr>
                </thead>
                <tbody>
                  {(overview.doctors || []).map((d: any) => (
                    <tr key={d.id}>
                      <td style={{ fontWeight: 500 }}>{d.name}</td>
                      <td className="rmd-muted">{deptNameMap[d.department_id] || d.department_id}</td>
                      <td className="rmd-mono" style={{ color: 'var(--md-on-primary-container)' }}>
                        {formatPrice(d.consultation_fee || 0)}
                      </td>
                      <td>
                        <input
                          type="number"
                          step="0.5"
                          min="0"
                          className="rmd-input rmd-mono"
                          style={{ width: 110, padding: '6px 8px' }}
                          value={quickPrices[d.id] ?? ''}
                          onChange={(e) => setQuickPrices((p) => ({ ...p, [d.id]: e.target.value }))}
                        />
                      </td>
                      <td style={{ textAlign: 'right' }}>
                        <button type="button" onClick={() => handleQuickPriceSave(d)} className="rmd-btn rmd-btn-sm rmd-btn-primary">
                          Update Fee
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {subTab === 'analyzer' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div className="rmd-kpi-grid">
            <div className="rmd-kpi-card">
              <span className="rmd-kpi-label">Total Doctors</span>
              <span className="rmd-kpi-value">{summary.total_doctors || 0}</span>
              <span className="rmd-muted" style={{ fontSize: 12 }}>
                {summary.available_doctors || 0} active · {summary.unavailable_doctors || 0} away
              </span>
            </div>
            <div className="rmd-kpi-card">
              <span className="rmd-kpi-label">Active Categories</span>
              <span className="rmd-kpi-value">{summary.total_categories || 0}</span>
              <span className="rmd-muted" style={{ fontSize: 12 }}>Kiosk departments</span>
            </div>
            <div className="rmd-kpi-card">
              <span className="rmd-kpi-label">Avg Consultation Fee</span>
              <span className="rmd-kpi-value">{formatPrice(summary.avg_consultation_fee || 0)}</span>
              <span className="rmd-muted" style={{ fontSize: 12 }}>
                {formatPrice(summary.min_fee || 0)} – {formatPrice(summary.max_fee || 0)}
              </span>
            </div>
            <div className="rmd-kpi-card">
              <span className="rmd-kpi-label">Price Packages</span>
              <span className="rmd-kpi-value">{summary.total_price_packages || 0}</span>
              <span className="rmd-muted" style={{ fontSize: 12 }}>
                Sum: {formatPrice(summary.total_catalog_value || 0)}
              </span>
            </div>
          </div>

          <div className="rmd-card-elevated" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <h3 className="rmd-section-heading">CSV Integrity &amp; Data Health</h3>
            {(overview.analyzer?.health_checks || []).map((hc: any, i: number) => (
              <div key={i} className={`rmd-banner ${hc.level === 'ok' ? 'rmd-banner-ok' : 'rmd-banner-err'}`}>
                <span>{hc.level === 'ok' ? '[OK] ' : '[WARN] '}{hc.message}</span>
              </div>
            ))}
          </div>

          <div className="rmd-table-wrap">
            <table className="rmd-table">
              <thead>
                <tr>
                  <th>Category</th>
                  <th>Doctors (Active)</th>
                  <th>Avg Fee</th>
                  <th style={{ width: '28%' }}>Fee Scale</th>
                  <th>Min / Max</th>
                  <th>Wait</th>
                </tr>
              </thead>
              <tbody>
                {(overview.analyzer?.department_breakdown || []).map((b: any) => (
                  <tr key={b.id}>
                    <td>
                      <span style={{ fontWeight: 500 }}>{b.name}</span>{' '}
                      <span className="rmd-mono rmd-muted">[{b.code}]</span>
                    </td>
                    <td className="rmd-num">
                      {b.doctors_count} <span className="rmd-muted">({b.available_count} active)</span>
                    </td>
                    <td className="rmd-mono" style={{ color: 'var(--md-on-primary-container)' }}>{formatPrice(b.avg_fee)}</td>
                    <td>
                      <div style={{ width: '100%', height: 8, background: 'var(--md-surface-elevated)', borderRadius: 4, overflow: 'hidden', border: '1px solid var(--md-outline)' }}>
                        <div style={{ width: `${Math.min(100, (b.avg_fee / maxDeptFee) * 100)}%`, height: '100%', background: 'var(--md-primary)' }} />
                      </div>
                    </td>
                    <td className="rmd-mono rmd-muted">{formatPrice(b.min_fee)} – {formatPrice(b.max_fee)}</td>
                    <td className="rmd-num">{b.wait_time_minutes}m</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {subTab === 'csv_table' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div className="rmd-card-elevated" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
            <div>
              <h3 className="rmd-section-heading">Upload CSV into RDB Manager</h3>
              <p className="rmd-muted">Import doctors, departments, packages, or custom CSVs.</p>
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <select className="rmd-select" style={{ width: 'auto' }} value={uploadTarget} onChange={(e) => setUploadTarget(e.target.value)}>
                <option value="auto">Auto-Detect Schema</option>
                <option value="doctors.csv">Doctors (doctors.csv)</option>
                <option value="departments.csv">Categories (departments.csv)</option>
                <option value="combos.csv">Price Packages (combos.csv)</option>
                <option value="custom">Custom CSV</option>
              </select>
              <select className="rmd-select" style={{ width: 'auto' }} value={uploadMode} onChange={(e) => setUploadMode(e.target.value)}>
                <option value="replace">Replace Table</option>
                <option value="append">Append Rows</option>
              </select>
              <button type="button" onClick={() => fileInputRef.current?.click()} disabled={uploadingCsv} className="rmd-btn rmd-btn-sm rmd-btn-primary">
                {uploadingCsv ? <Spinner size="xs" label="Uploading CSV" /> : <Upload size={13} strokeWidth={1.7} />}
                <span>{uploadingCsv ? 'Uploading...' : 'Choose .csv File'}</span>
              </button>
            </div>
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {(overview.tables || []).map((t: any) => (
                <button
                  key={t.filename}
                  type="button"
                  onClick={() => setSelectedCsvFile(t.filename)}
                  className={`rmd-btn rmd-btn-sm ${selectedCsvFile === t.filename ? 'rmd-btn-primary' : ''}`}
                >
                  {t.filename} ({t.row_count})
                </button>
              ))}
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" onClick={handleAddCsvRow} className="rmd-btn rmd-btn-sm">
                + Add row
              </button>
              <button type="button" onClick={() => handleDownloadCsv(csvTableData.filename)} className="rmd-btn rmd-btn-sm">
                Download CSV
              </button>
              <button type="button" onClick={handleSaveCsvTable} disabled={savingCsv} className="rmd-btn rmd-btn-sm rmd-btn-primary">
                {savingCsv && <Spinner size="xs" />}
                <span>{savingCsv ? 'Saving...' : 'Save CSV'}</span>
              </button>
            </div>
          </div>

          {csvTableData.column_stats && csvTableData.column_stats.length > 0 && (
            <div style={{ display: 'flex', gap: 8, overflowX: 'auto', paddingBottom: 4 }}>
              {csvTableData.column_stats.map((cs: any) => (
                <div key={cs.column} className="rmd-card-elevated" style={{ minWidth: 140, padding: '8px 12px', fontSize: 11.5 }}>
                  <div className="rmd-mono" style={{ fontWeight: 600, color: 'var(--md-on-primary-container)' }}>{cs.column}</div>
                  <div className="rmd-muted">{cs.unique} unique · {cs.non_empty} filled</div>
                </div>
              ))}
            </div>
          )}

          <div className="rmd-table-wrap" style={{ maxHeight: 460 }}>
            <table className="rmd-table">
              <thead>
                <tr>
                  <th>#</th>
                  {csvTableData.headers.map((h, i) => (
                    <th key={i} className="rmd-mono">{h}</th>
                  ))}
                  <th>Del</th>
                </tr>
              </thead>
              <tbody>
                {csvTableData.rows.map((row, rIdx) => (
                  <tr key={rIdx}>
                    <td className="rmd-mono rmd-muted">{rIdx + 1}</td>
                    {csvTableData.headers.map((_, cIdx) => (
                      <td key={cIdx}>
                        <input
                          type="text"
                          className="rmd-input"
                          style={{ minWidth: 110, padding: '5px 8px', fontSize: 12 }}
                          value={row[cIdx] ?? ''}
                          onChange={(e) => handleCellChange(rIdx, cIdx, e.target.value)}
                        />
                      </td>
                    ))}
                    <td>
                      <button type="button" onClick={() => handleRemoveCsvRow(rIdx)} className="rmd-btn rmd-btn-sm">
                        Del
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {docModalOpen && (
        <div onClick={() => setDocModalOpen(false)} className="rmd-modal-backdrop">
          <form onSubmit={handleSaveDoctor} onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label={editingDocId ? 'Edit Doctor Profile' : 'Add New Doctor'} className="rmd-modal-card" style={{ maxWidth: 560 }}>
            <h3 className="rmd-section-heading">{editingDocId ? 'Edit Doctor Profile' : 'Add New Doctor'}</h3>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
              <div style={{ gridColumn: 'span 2' }}>
                <label className="rmd-label">Doctor Name *</label>
                <input required type="text" className="rmd-input" value={docForm.name} onChange={(e) => setDocForm({ ...docForm, name: e.target.value })} />
              </div>
              <div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
                  <label className="rmd-label" style={{ marginBottom: 0 }}>Department *</label>
                  <button type="button" onClick={() => setInlineCatOpen((prev) => !prev)} className="rmd-btn rmd-btn-sm">
                    {inlineCatOpen ? 'Close' : '+ New'}
                  </button>
                </div>
                <select
                  className="rmd-select"
                  value={docForm.department_id}
                  onChange={(e) => {
                    if (e.target.value === '__ADD_NEW__') setInlineCatOpen(true);
                    else setDocForm({ ...docForm, department_id: e.target.value });
                  }}
                >
                  {(overview.departments || []).map((dep: any) => (
                    <option key={dep.id} value={dep.id}>
                      {dep.name} ({dep.code})
                    </option>
                  ))}
                  <option value="__ADD_NEW__">+ Add New Category...</option>
                </select>
              </div>
              <div>
                <label className="rmd-label">Consultation Fee *</label>
                <input required type="number" step="0.5" min="0" className="rmd-input rmd-mono" value={docForm.consultation_fee} onChange={(e) => setDocForm({ ...docForm, consultation_fee: e.target.value })} />
              </div>

              {inlineCatOpen && (
                <div className="rmd-card-elevated" style={{ gridColumn: 'span 2', display: 'grid', gridTemplateColumns: '2fr 1fr', gap: 8 }}>
                  <input
                    type="text"
                    className="rmd-input"
                    value={inlineCatForm.name}
                    onChange={(e) => {
                      const val = e.target.value;
                      const gen = val.replace(/[^a-zA-Z0-9]/g, '').slice(0, 4).toUpperCase();
                      setInlineCatForm((prev) => ({ ...prev, name: val, code: inlineCodeTouched && prev.code ? prev.code : gen }));
                    }}
                    placeholder="Category name"
                  />
                  <input
                    type="text"
                    maxLength={6}
                    className="rmd-input rmd-mono"
                    value={inlineCatForm.code}
                    onChange={(e) => {
                      const val = e.target.value.toUpperCase();
                      setInlineCodeTouched(Boolean(val));
                      setInlineCatForm((prev) => ({ ...prev, code: val }));
                    }}
                    placeholder="Code"
                  />
                  <input
                    type="text"
                    className="rmd-input"
                    value={inlineCatForm.description}
                    onChange={(e) => setInlineCatForm((prev) => ({ ...prev, description: e.target.value }))}
                    placeholder="Description"
                  />
                  <button type="button" disabled={inlineCatSaving} onClick={handleSaveInlineCategory} className="rmd-btn rmd-btn-primary">
                    {inlineCatSaving && <Spinner size="xs" />}
                    <span>{inlineCatSaving ? 'Syncing...' : 'Create'}</span>
                  </button>
                </div>
              )}

              <div style={{ gridColumn: 'span 2' }}>
                <label className="rmd-label">Specialty *</label>
                <input required type="text" className="rmd-input" value={docForm.specialty} onChange={(e) => setDocForm({ ...docForm, specialty: e.target.value })} />
              </div>
              <div>
                <label className="rmd-label">Room Number *</label>
                <input required type="text" className="rmd-input" value={docForm.room_number} onChange={(e) => setDocForm({ ...docForm, room_number: e.target.value })} />
              </div>
              <div>
                <label className="rmd-label">Experience (Years)</label>
                <input type="number" className="rmd-input rmd-mono" value={docForm.experience_years} onChange={(e) => setDocForm({ ...docForm, experience_years: e.target.value })} />
              </div>
              <div>
                <label className="rmd-label">Est. Wait (mins)</label>
                <input type="number" className="rmd-input rmd-mono" value={docForm.estimated_wait_minutes} onChange={(e) => setDocForm({ ...docForm, estimated_wait_minutes: e.target.value })} />
              </div>
              <div>
                <label className="rmd-label">Shift Schedule</label>
                <input type="text" className="rmd-input" value={docForm.shift_schedule} onChange={(e) => setDocForm({ ...docForm, shift_schedule: e.target.value })} />
              </div>
            </div>
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              <button type="button" onClick={() => setDocModalOpen(false)} className="rmd-btn">Cancel</button>
              <button type="submit" className="rmd-btn rmd-btn-primary">Save to CSV</button>
            </div>
          </form>
        </div>
      )}

      {catModalOpen && (
        <div onClick={() => setCatModalOpen(false)} className="rmd-modal-backdrop">
          <form onSubmit={handleSaveCategory} onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label={editingCatId ? 'Edit Category' : 'Add Category'} className="rmd-modal-card" style={{ maxWidth: 460 }}>
            <h3 className="rmd-section-heading">{editingCatId ? 'Edit Category' : 'Add Category'}</h3>
            <label>
              <span className="rmd-label">Category Name *</span>
              <input required type="text" className="rmd-input" value={catForm.name} onChange={(e) => setCatForm({ ...catForm, name: e.target.value })} />
            </label>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <label>
                <span className="rmd-label">Code *</span>
                <input required type="text" maxLength={6} className="rmd-input rmd-mono" value={catForm.code} onChange={(e) => setCatForm({ ...catForm, code: e.target.value.toUpperCase() })} />
              </label>
              <label>
                <span className="rmd-label">Est. Wait (mins)</span>
                <input type="number" className="rmd-input rmd-mono" value={catForm.wait_time_minutes} onChange={(e) => setCatForm({ ...catForm, wait_time_minutes: e.target.value })} />
              </label>
            </div>
            <label>
              <span className="rmd-label">Description *</span>
              <input required type="text" className="rmd-input" value={catForm.description} onChange={(e) => setCatForm({ ...catForm, description: e.target.value })} />
            </label>
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              <button type="button" onClick={() => setCatModalOpen(false)} className="rmd-btn">Cancel</button>
              <button type="submit" className="rmd-btn rmd-btn-primary">Save Category</button>
            </div>
          </form>
        </div>
      )}

      {pkgModalOpen && (
        <div onClick={() => setPkgModalOpen(false)} className="rmd-modal-backdrop">
          <form onSubmit={handleSavePackage} onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label={editingPkgId ? 'Edit Price Package' : 'Add Price Package'} className="rmd-modal-card" style={{ maxWidth: 480 }}>
            <h3 className="rmd-section-heading">{editingPkgId ? 'Edit Price Package' : 'Add Price Package'}</h3>
            <label>
              <span className="rmd-label">Title *</span>
              <input required type="text" className="rmd-input" value={pkgForm.title} onChange={(e) => setPkgForm({ ...pkgForm, title: e.target.value })} />
            </label>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <label>
                <span className="rmd-label">Category *</span>
                <input required type="text" className="rmd-input" value={pkgForm.category} onChange={(e) => setPkgForm({ ...pkgForm, category: e.target.value })} />
              </label>
              <label>
                <span className="rmd-label">Price Tag *</span>
                <input required type="number" step="0.5" min="0" className="rmd-input rmd-mono" value={pkgForm.price} onChange={(e) => setPkgForm({ ...pkgForm, price: e.target.value })} />
              </label>
            </div>
            <label>
              <span className="rmd-label">Included Tests</span>
              <input type="text" className="rmd-input" value={pkgForm.included_tests} onChange={(e) => setPkgForm({ ...pkgForm, included_tests: e.target.value })} />
            </label>
            <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: 10 }}>
              <label>
                <span className="rmd-label">Description</span>
                <input type="text" className="rmd-input" value={pkgForm.description} onChange={(e) => setPkgForm({ ...pkgForm, description: e.target.value })} />
              </label>
              <label>
                <span className="rmd-label">Priority Boost</span>
                <input type="number" min="0" max="5" className="rmd-input rmd-mono" value={pkgForm.priority_bump} onChange={(e) => setPkgForm({ ...pkgForm, priority_bump: e.target.value })} />
              </label>
            </div>
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              <button type="button" onClick={() => setPkgModalOpen(false)} className="rmd-btn">Cancel</button>
              <button type="submit" className="rmd-btn rmd-btn-primary">Save Package</button>
            </div>
          </form>
        </div>
      )}
    </section>
  );
};
