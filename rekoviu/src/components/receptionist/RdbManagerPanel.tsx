'use client';

import React, { useState, useEffect, useRef } from 'react';
import { api } from '@/services/api';
import { useCurrency } from '@/contexts/CurrencyContext';

interface RdbManagerPanelProps {
  onDataUpdated?: () => void;
}

type RdbSubTab = 'analyzer' | 'doctors' | 'categories' | 'pricing' | 'csv_table';

export const RdbManagerPanel: React.FC<RdbManagerPanelProps> = ({ onDataUpdated }) => {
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

  // Doctor search/filter & modal form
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

  // Category modal form
  const [catModalOpen, setCatModalOpen] = useState(false);
  const [editingCatId, setEditingCatId] = useState<string | null>(null);
  const [catForm, setCatForm] = useState({
    name: '',
    code: '',
    description: '',
    wait_time_minutes: '10',
  });

  // Inline Quick Add Category inside Doctor modal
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

  // Price tag / Package modal form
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

  // Inline quick price tags for doctors
  const [quickPrices, setQuickPrices] = useState<Record<string, string>>({});

  // CSV Table Viewer / Editor + Uploader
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

  // File Upload states
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [uploadTarget, setUploadTarget] = useState('auto');
  const [uploadMode, setUploadMode] = useState('replace');
  const [uploadingCsv, setUploadingCsv] = useState(false);

  const notify = (type: 'ok' | 'err', text: string) => {
    setBanner({ type, text });
    setTimeout(() => setBanner(null), 6000);
  };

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
      // Multi-tier fallback: build overview from kiosk read endpoints if RDB overview fails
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
          notify('err', 'Primary RDB overview unavailable — loaded fallback kiosk catalog.');
        } else {
          if (retryCountRef.current < 3) {
            retryCountRef.current += 1;
            if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
            retryTimerRef.current = setTimeout(() => loadOverview(), 2200);
          }
          notify('err', e?.message || 'Connecting to RDB Manager...');
        }
      } catch {
        if (retryCountRef.current < 3) {
          retryCountRef.current += 1;
          if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
          retryTimerRef.current = setTimeout(() => loadOverview(), 2200);
        }
        notify('err', e?.message || 'Failed to load RDB Manager data');
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    return () => {
      if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
    };
  }, []);

  const loadCsvTable = async (fname: string) => {
    try {
      const res = await api.get(`/receptionist/rdb/table?filename=${encodeURIComponent(fname)}`);
      setCsvTableData(res);
    } catch (e: any) {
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

  // ── Doctor CRUD ──────────────────────────────────────────────────────────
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
    if (!overview.departments || overview.departments.length === 0) {
      loadOverview();
    }
  };

  const handleSaveInlineCategory = async () => {
    const cleanName = inlineCatForm.name.trim();
    if (!cleanName) {
      notify('err', 'Enter a Category / Department name first');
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
      if (created && created.id) {
        setDocForm(prev => ({ ...prev, department_id: created.id }));
      }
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
        notify('ok', `Updated ${payload.name} and synced doctors.csv in rdbmanager/`);
      } else {
        await api.post('/receptionist/rdb/doctors', payload);
        notify('ok', `Added ${payload.name} to doctors.csv in rdbmanager/`);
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
      await api.put(`/receptionist/rdb/doctors/${d.id}`, {
        ...d,
        is_available: !d.is_available,
      });
      notify('ok', `${d.name} marked ${!d.is_available ? 'AVAILABLE' : 'UNAVAILABLE'}`);
      await refreshAll();
    } catch {
      notify('err', 'Failed to toggle doctor status');
    }
  };

  const handleQuickPriceSave = async (d: any) => {
    const newFee = parseFloat(quickPrices[d.id]);
    if (isNaN(newFee) || newFee < 0) {
      notify('err', 'Enter a valid non-negative price');
      return;
    }
    try {
      await api.put(`/receptionist/rdb/doctors/${d.id}`, {
        ...d,
        consultation_fee: newFee,
      });
      notify('ok', `Updated ${d.name} fee to ${formatPrice(newFee)} in CSV`);
      await refreshAll();
    } catch {
      notify('err', 'Failed to update price tag');
    }
  };

  // ── Category CRUD ────────────────────────────────────────────────────────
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
        notify('ok', `Updated category "${payload.name}" in departments.csv`);
      } else {
        await api.post('/receptionist/rdb/departments', payload);
        notify('ok', `Created new category "${payload.name}" [${payload.code}] in departments.csv`);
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

  // ── Price Packages / Combos CRUD ─────────────────────────────────────────
  const openAddPackage = () => {
    setEditingPkgId(null);
    setPkgForm({
      title: '',
      category: 'Diagnostics',
      description: '',
      included_tests: '',
      price: '50',
      priority_bump: '1',
    });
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
        notify('ok', `Updated price package "${payload.title}" in combos.csv`);
      } else {
        await api.post('/receptionist/rdb/pricing', payload);
        notify('ok', `Added price package "${payload.title}" to combos.csv & pricing_tags.csv`);
      }
      setPkgModalOpen(false);
      await refreshAll();
    } catch (err: any) {
      notify('err', err?.message || 'Failed to save price tag package');
    }
  };

  const handleDeletePackage = async (id: string, title: string) => {
    if (!confirm(`Delete price package "${title}"?`)) return;
    try {
      await api.delete(`/receptionist/rdb/pricing/${id}`);
      notify('ok', `Deleted price package "${title}"`);
      await refreshAll();
    } catch (err: any) {
      notify('err', err?.message || 'Failed to delete package');
    }
  };

  // ── Raw CSV Table Editor & File Upload ───────────────────────────────────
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
      notify('ok', `Saved ${csvTableData.rows.length} rows to rdbmanager/${csvTableData.filename} and synced!`);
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
      notify(
        'ok',
        `Imported "${res.original_filename}" (${res.rows_imported} rows) into rdbmanager/${res.filename}${res.applied_to_live_kiosk ? ' & applied live!' : '!'}`
      );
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
    const host = typeof window !== 'undefined' ? window.location.hostname : 'localhost';
    const port = typeof window !== 'undefined' ? window.location.port || '3000' : '3000';
    window.open(
      `http://${host}:${port}/api/v1/receptionist/rdb/download?filename=${encodeURIComponent(fname)}`,
      '_blank'
    );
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
  const maxDeptFee = Math.max(
    1,
    ...((overview.analyzer?.department_breakdown || []).map((b: any) => b.max_fee || 0))
  );

  return (
    <div style={{ background: 'var(--bg-card)', border: '1px solid var(--border-color)', padding: 30, borderRadius: 16 }}>
      {/* Header & Folder Indicator */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 16, marginBottom: 22 }}>
        <div>
          <h2 style={{ fontFamily: "'Bebas Neue'", fontSize: 34, margin: 0, letterSpacing: '.04em' }}>
            RDB MANAGER &amp; CSV ANALYZER
          </h2>
          <p style={{ color: 'var(--text-secondary)', margin: '4px 0 0 0', fontSize: 13 }}>
            Folder: <code style={{ color: '#007aff', fontWeight: 700 }}>{overview.directory}/</code> • Manage Doctors, Categories, Price Tags, Raw CSV Tables &amp; Imports
          </p>
        </div>

        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
          <input
            ref={fileInputRef}
            type="file"
            accept=".csv,text/csv"
            style={{ display: 'none' }}
            onChange={handleCsvUpload}
          />
          <button
            onClick={() => setSubTab('csv_table')}
            style={{
              padding: '9px 15px',
              background: 'rgba(0, 122, 255, 0.14)',
              border: '1px solid #007aff',
              color: '#3897ff',
              borderRadius: 8,
              cursor: 'pointer',
              fontWeight: 700,
              fontSize: 12,
            }}
          >
            Upload Existing CSV
          </button>
          <button
            onClick={refreshAll}
            disabled={loading}
            style={{
              padding: '9px 15px',
              background: 'var(--bg-input)',
              border: '1px solid var(--border-color)',
              color: '#fff',
              borderRadius: 8,
              cursor: 'pointer',
              fontWeight: 700,
              fontSize: 12,
            }}
          >
            {loading ? 'Syncing...' : 'Sync CSVs'}
          </button>
        </div>
      </div>

      {/* Feedback Banner */}
      {banner && (
        <div
          style={{
            background: banner.type === 'ok' ? 'rgba(52, 199, 89, 0.14)' : 'rgba(255, 59, 48, 0.15)',
            border: `1px solid ${banner.type === 'ok' ? '#34c759' : '#ff3b30'}`,
            color: banner.type === 'ok' ? '#34c759' : '#ff6b6b',
            padding: '12px 16px',
            borderRadius: 8,
            marginBottom: 20,
            fontSize: 13,
            fontWeight: 700,
          }}
        >
          {banner.text}
        </div>
      )}

      {/* Sub-navigation Tabs (0 emojis) */}
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 24, borderBottom: '1px solid var(--border-color)', paddingBottom: 14 }}>
        {[
          { id: 'doctors', label: `Doctor Manager (${overview.doctors?.length || 0})` },
          { id: 'categories', label: `Categories (${overview.departments?.length || 0})` },
          { id: 'pricing', label: `Price Tags & Packages (${overview.combos?.length || 0})` },
          { id: 'analyzer', label: 'RDB CSV Analyzer' },
          { id: 'csv_table', label: `CSV Tables & Upload (${overview.tables?.length || 0})` },
        ].map((t) => (
          <button
            key={t.id}
            onClick={() => setSubTab(t.id as RdbSubTab)}
            style={{
              padding: '10px 16px',
              borderRadius: 8,
              background: subTab === t.id ? '#D91636' : 'var(--bg-main)',
              border: `1px solid ${subTab === t.id ? '#D91636' : 'var(--border-color)'}`,
              color: subTab === t.id ? '#fff' : 'var(--text-secondary)',
              fontWeight: 700,
              fontSize: 13,
              cursor: 'pointer',
              transition: 'all 0.15s',
            }}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* ────────────────────────────────────────────────────────────────────── */}
      {/* SUBTAB 1: DOCTOR MANAGER                                              */}
      {/* ────────────────────────────────────────────────────────────────────── */}
      {subTab === 'doctors' && (
        <div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12, marginBottom: 18 }}>
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', flex: 1 }}>
              <input
                type="text"
                placeholder="Search doctors by name, specialty, room..."
                value={docSearch}
                onChange={(e) => setDocSearch(e.target.value)}
                style={{
                  minWidth: 240,
                  flex: 1,
                  padding: '10px 14px',
                  borderRadius: 8,
                  border: '1px solid var(--border-color)',
                  background: 'var(--bg-input)',
                  color: '#fff',
                  fontSize: 13,
                }}
              />
              <select
                value={docDeptFilter}
                onChange={(e) => setDocDeptFilter(e.target.value)}
                style={{
                  padding: '10px 14px',
                  borderRadius: 8,
                  border: '1px solid rgba(255, 255, 255, 0.22)',
                  background: '#12131c',
                  color: '#fff',
                  colorScheme: 'dark',
                  fontSize: 14,
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                <option value="ALL" style={{ background: '#12131c', color: '#fff' }}>
                  {loading && (overview.departments?.length || 0) === 0
                    ? 'Syncing Categories...'
                    : `All Categories (${overview.departments?.length || 0})`}
                </option>
                {(overview.departments || []).map((dep: any) => (
                  <option key={dep.id} value={dep.id} style={{ background: '#12131c', color: '#fff' }}>
                    {dep.name} ({dep.code})
                  </option>
                ))}
              </select>
            </div>
            <div style={{ display: 'flex', gap: 10 }}>
              <button
                onClick={() => handleDownloadCsv('doctors.csv')}
                style={{
                  padding: '10px 14px',
                  background: 'var(--bg-input)',
                  border: '1px solid var(--border-color)',
                  color: '#fff',
                  borderRadius: 8,
                  cursor: 'pointer',
                  fontWeight: 700,
                  fontSize: 12,
                }}
              >
                Export doctors.csv
              </button>
              <button
                onClick={openAddDoctor}
                style={{
                  padding: '10px 18px',
                  background: '#34c759',
                  border: 'none',
                  color: '#000',
                  borderRadius: 8,
                  cursor: 'pointer',
                  fontWeight: 800,
                  fontSize: 13,
                }}
              >
                + Add New Doctor
              </button>
            </div>
          </div>

          <div style={{ overflowX: 'auto', border: '1px solid var(--border-color)', borderRadius: 10, background: 'var(--bg-main)' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: 13 }}>
              <thead>
                <tr style={{ borderBottom: '1px solid var(--border-color)', color: 'var(--text-secondary)', fontSize: 11, textTransform: 'uppercase' }}>
                  <th style={{ padding: '12px 14px' }}>Doctor &amp; ID</th>
                  <th style={{ padding: '12px 14px' }}>Category</th>
                  <th style={{ padding: '12px 14px' }}>Room &amp; Shift</th>
                  <th style={{ padding: '12px 14px' }}>Price Tag</th>
                  <th style={{ padding: '12px 14px' }}>Status</th>
                  <th style={{ padding: '12px 14px', textAlign: 'right' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {filteredDoctors.map((d: any) => (
                  <tr key={d.id} style={{ borderBottom: '1px solid rgba(255,255,255,0.06)' }}>
                    <td style={{ padding: '12px 14px' }}>
                      <div style={{ fontWeight: 700, color: '#fff' }}>{d.name}</div>
                      <div style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                        <code>{d.id}</code> • {d.specialty} • {d.experience_years} yrs
                      </div>
                    </td>
                    <td style={{ padding: '12px 14px' }}>
                      <span style={{ background: 'rgba(255,255,255,0.07)', padding: '3px 8px', borderRadius: 4, fontSize: 11, fontWeight: 700 }}>
                        {deptNameMap[d.department_id] || d.department_id}
                      </span>
                    </td>
                    <td style={{ padding: '12px 14px', color: 'var(--text-secondary)' }}>
                      <div style={{ color: '#fff', fontWeight: 600 }}>{d.room_number}</div>
                      <div style={{ fontSize: 11 }}>{d.shift_schedule || `${d.arrival_time || '09:00'}`}</div>
                    </td>
                    <td style={{ padding: '12px 14px', fontWeight: 800, color: '#ffd60a' }}>
                      {formatPrice(d.consultation_fee || 0)}
                    </td>
                    <td style={{ padding: '12px 14px' }}>
                      <button
                        onClick={() => handleQuickToggleDoc(d)}
                        style={{
                          padding: '4px 10px',
                          borderRadius: 12,
                          border: 'none',
                          cursor: 'pointer',
                          fontSize: 11,
                          fontWeight: 700,
                          background: d.is_available ? 'rgba(52, 199, 89, 0.18)' : 'rgba(255, 59, 48, 0.18)',
                          color: d.is_available ? '#34c759' : '#ff453a',
                        }}
                      >
                        {d.is_available ? 'AVAILABLE' : 'AWAY'}
                      </button>
                    </td>
                    <td style={{ padding: '12px 14px', textAlign: 'right' }}>
                      <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
                        <button
                          onClick={() => openEditDoctor(d)}
                          style={{
                            padding: '6px 10px',
                            background: 'rgba(0, 122, 255, 0.15)',
                            border: '1px solid #007aff',
                            color: '#3897ff',
                            borderRadius: 5,
                            cursor: 'pointer',
                            fontSize: 11,
                            fontWeight: 700,
                          }}
                        >
                          Edit
                        </button>
                        <button
                          onClick={() => handleDeleteDoctor(d.id, d.name)}
                          style={{
                            padding: '6px 10px',
                            background: 'rgba(255, 59, 48, 0.15)',
                            border: '1px solid #ff3b30',
                            color: '#ff6b6b',
                            borderRadius: 5,
                            cursor: 'pointer',
                            fontSize: 11,
                            fontWeight: 700,
                          }}
                        >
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

      {/* ────────────────────────────────────────────────────────────────────── */}
      {/* SUBTAB 2: CATEGORIES / DEPARTMENTS MANAGER                            */}
      {/* ────────────────────────────────────────────────────────────────────── */}
      {subTab === 'categories' && (
        <div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 18, flexWrap: 'wrap', gap: 12 }}>
            <p style={{ margin: 0, color: 'var(--text-secondary)', fontSize: 13 }}>
              Customize kiosk medical categories stored in <code>data/receptionist/rdbmanager/departments.csv</code>. Changes reflect on Kiosk immediately.
            </p>
            <div style={{ display: 'flex', gap: 10 }}>
              <button
                onClick={() => handleDownloadCsv('departments.csv')}
                style={{
                  padding: '10px 14px',
                  background: 'var(--bg-input)',
                  border: '1px solid var(--border-color)',
                  color: '#fff',
                  borderRadius: 8,
                  cursor: 'pointer',
                  fontWeight: 700,
                  fontSize: 12,
                }}
              >
                Export departments.csv
              </button>
              <button
                onClick={openAddCategory}
                style={{
                  padding: '10px 18px',
                  background: '#34c759',
                  border: 'none',
                  color: '#000',
                  borderRadius: 8,
                  cursor: 'pointer',
                  fontWeight: 800,
                  fontSize: 13,
                }}
              >
                + Add New Category
              </button>
            </div>
          </div>

          <div style={{ overflowX: 'auto', border: '1px solid var(--border-color)', borderRadius: 10, background: 'var(--bg-main)' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: 13 }}>
              <thead>
                <tr style={{ borderBottom: '1px solid var(--border-color)', color: 'var(--text-secondary)', fontSize: 11, textTransform: 'uppercase' }}>
                  <th style={{ padding: '12px 14px' }}>Code</th>
                  <th style={{ padding: '12px 14px' }}>Category Name</th>
                  <th style={{ padding: '12px 14px' }}>Description</th>
                  <th style={{ padding: '12px 14px' }}>Active Doctors</th>
                  <th style={{ padding: '12px 14px' }}>Est. Wait</th>
                  <th style={{ padding: '12px 14px', textAlign: 'right' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {(overview.departments || []).map((dep: any) => (
                  <tr key={dep.id} style={{ borderBottom: '1px solid rgba(255,255,255,0.06)' }}>
                    <td style={{ padding: '12px 14px' }}>
                      <code style={{ background: 'rgba(217, 22, 54, 0.18)', color: '#ff4757', padding: '4px 8px', borderRadius: 4, fontWeight: 800 }}>
                        {dep.code}
                      </code>
                    </td>
                    <td style={{ padding: '12px 14px', fontWeight: 700, color: '#fff' }}>
                      {dep.name}
                      <div style={{ fontSize: 11, color: 'var(--text-secondary)', fontWeight: 400 }}>{dep.id}</div>
                    </td>
                    <td style={{ padding: '12px 14px', color: 'var(--text-secondary)' }}>{dep.description}</td>
                    <td style={{ padding: '12px 14px', fontWeight: 700, color: '#34c759' }}>{dep.active_doctors_count}</td>
                    <td style={{ padding: '12px 14px', color: '#fff' }}>{dep.wait_time_minutes} min</td>
                    <td style={{ padding: '12px 14px', textAlign: 'right' }}>
                      <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
                        <button
                          onClick={() => openEditCategory(dep)}
                          style={{
                            padding: '6px 10px',
                            background: 'rgba(0, 122, 255, 0.15)',
                            border: '1px solid #007aff',
                            color: '#3897ff',
                            borderRadius: 5,
                            cursor: 'pointer',
                            fontSize: 11,
                            fontWeight: 700,
                          }}
                        >
                          Edit
                        </button>
                        <button
                          onClick={() => handleDeleteCategory(dep.id, dep.name)}
                          style={{
                            padding: '6px 10px',
                            background: 'rgba(255, 59, 48, 0.15)',
                            border: '1px solid #ff3b30',
                            color: '#ff6b6b',
                            borderRadius: 5,
                            cursor: 'pointer',
                            fontSize: 11,
                            fontWeight: 700,
                          }}
                        >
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

      {/* ────────────────────────────────────────────────────────────────────── */}
      {/* SUBTAB 3: PRICE TAGS & SERVICE PACKAGES                               */}
      {/* ────────────────────────────────────────────────────────────────────── */}
      {subTab === 'pricing' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 28 }}>
          {/* Section A: Service Combo Packages & Price Tags */}
          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14, flexWrap: 'wrap', gap: 12 }}>
              <div>
                <h3 style={{ margin: 0, fontFamily: "'Bebas Neue'", fontSize: 24 }}>SERVICE PACKAGES &amp; ADD-ON PRICE TAGS</h3>
                <p style={{ margin: '2px 0 0', fontSize: 12, color: 'var(--text-secondary)' }}>
                  Synced to <code>combos.csv</code> &amp; <code>pricing_tags.csv</code>
                </p>
              </div>
              <div style={{ display: 'flex', gap: 10 }}>
                <button
                  onClick={() => handleDownloadCsv('pricing_tags.csv')}
                  style={{
                    padding: '9px 14px',
                    background: 'var(--bg-input)',
                    border: '1px solid var(--border-color)',
                    color: '#fff',
                    borderRadius: 8,
                    cursor: 'pointer',
                    fontWeight: 700,
                    fontSize: 12,
                  }}
                >
                  Export pricing_tags.csv
                </button>
                <button
                  onClick={openAddPackage}
                  style={{
                    padding: '9px 18px',
                    background: '#ffd60a',
                    border: 'none',
                    color: '#000',
                    borderRadius: 8,
                    cursor: 'pointer',
                    fontWeight: 800,
                    fontSize: 13,
                  }}
                >
                  + Add New Price Tag / Package
                </button>
              </div>
            </div>

            <div style={{ overflowX: 'auto', border: '1px solid var(--border-color)', borderRadius: 10, background: 'var(--bg-main)' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: 13 }}>
                <thead>
                  <tr style={{ borderBottom: '1px solid var(--border-color)', color: 'var(--text-secondary)', fontSize: 11, textTransform: 'uppercase' }}>
                    <th style={{ padding: '12px 14px' }}>Package Title</th>
                    <th style={{ padding: '12px 14px' }}>Category</th>
                    <th style={{ padding: '12px 14px' }}>Included Tests</th>
                    <th style={{ padding: '12px 14px' }}>Price Tag</th>
                    <th style={{ padding: '12px 14px' }}>Priority Boost</th>
                    <th style={{ padding: '12px 14px', textAlign: 'right' }}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {(overview.combos || []).map((pkg: any) => (
                    <tr key={pkg.id} style={{ borderBottom: '1px solid rgba(255,255,255,0.06)' }}>
                      <td style={{ padding: '12px 14px' }}>
                        <div style={{ fontWeight: 700, color: '#fff' }}>{pkg.title}</div>
                        <div style={{ fontSize: 11, color: 'var(--text-secondary)' }}>{pkg.description}</div>
                      </td>
                      <td style={{ padding: '12px 14px' }}>
                        <span style={{ background: 'rgba(255,255,255,0.07)', padding: '3px 8px', borderRadius: 4, fontSize: 11 }}>
                          {pkg.category}
                        </span>
                      </td>
                      <td style={{ padding: '12px 14px', color: 'var(--text-secondary)', fontSize: 12 }}>
                        {(pkg.included_tests || []).join(', ') || '—'}
                      </td>
                      <td style={{ padding: '12px 14px', fontWeight: 800, color: '#ffd60a', fontSize: 15 }}>
                        {formatPrice(pkg.price)}
                      </td>
                      <td style={{ padding: '12px 14px', color: '#34c759', fontWeight: 700 }}>+{pkg.priority_bump}</td>
                      <td style={{ padding: '12px 14px', textAlign: 'right' }}>
                        <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
                          <button
                            onClick={() => openEditPackage(pkg)}
                            style={{ padding: '5px 10px', background: 'rgba(0,122,255,0.15)', border: '1px solid #007aff', color: '#3897ff', borderRadius: 5, cursor: 'pointer', fontSize: 11, fontWeight: 700 }}
                          >
                            Edit
                          </button>
                          <button
                            onClick={() => handleDeletePackage(pkg.id, pkg.title)}
                            style={{ padding: '5px 10px', background: 'rgba(255,59,48,0.15)', border: '1px solid #ff3b30', color: '#ff6b6b', borderRadius: 5, cursor: 'pointer', fontSize: 11, fontWeight: 700 }}
                          >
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

          {/* Section B: Quick Inline Consultation Price Editor */}
          <div>
            <h3 style={{ margin: '0 0 10px', fontFamily: "'Bebas Neue'", fontSize: 24 }}>QUICK DOCTOR PRICE TAG CUSTOMIZER</h3>
            <div style={{ overflowX: 'auto', border: '1px solid var(--border-color)', borderRadius: 10, background: 'var(--bg-main)' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: 13 }}>
                <thead>
                  <tr style={{ borderBottom: '1px solid var(--border-color)', color: 'var(--text-secondary)', fontSize: 11, textTransform: 'uppercase' }}>
                    <th style={{ padding: '10px 14px' }}>Doctor</th>
                    <th style={{ padding: '10px 14px' }}>Category</th>
                    <th style={{ padding: '10px 14px' }}>Current Fee</th>
                    <th style={{ padding: '10px 14px' }}>Custom Price Tag (Base Unit)</th>
                    <th style={{ padding: '10px 14px', textAlign: 'right' }}>Save</th>
                  </tr>
                </thead>
                <tbody>
                  {(overview.doctors || []).map((d: any) => (
                    <tr key={d.id} style={{ borderBottom: '1px solid rgba(255,255,255,0.06)' }}>
                      <td style={{ padding: '10px 14px', fontWeight: 700 }}>{d.name}</td>
                      <td style={{ padding: '10px 14px', color: 'var(--text-secondary)' }}>{deptNameMap[d.department_id] || d.department_id}</td>
                      <td style={{ padding: '10px 14px', color: '#34c759', fontWeight: 700 }}>{formatPrice(d.consultation_fee || 0)}</td>
                      <td style={{ padding: '10px 14px' }}>
                        <input
                          type="number"
                          step="0.5"
                          min="0"
                          value={quickPrices[d.id] ?? ''}
                          onChange={(e) => setQuickPrices((p) => ({ ...p, [d.id]: e.target.value }))}
                          style={{
                            width: 110,
                            padding: '6px 10px',
                            borderRadius: 6,
                            border: '1px solid var(--border-color)',
                            background: 'var(--bg-input)',
                            color: '#ffd60a',
                            fontWeight: 700,
                          }}
                        />
                      </td>
                      <td style={{ padding: '10px 14px', textAlign: 'right' }}>
                        <button
                          onClick={() => handleQuickPriceSave(d)}
                          style={{
                            padding: '6px 14px',
                            background: '#34c759',
                            color: '#000',
                            border: 'none',
                            borderRadius: 6,
                            fontWeight: 800,
                            fontSize: 12,
                            cursor: 'pointer',
                          }}
                        >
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

      {/* ────────────────────────────────────────────────────────────────────── */}
      {/* SUBTAB 4: RDB CSV ANALYZER                                            */}
      {/* ────────────────────────────────────────────────────────────────────── */}
      {subTab === 'analyzer' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 24 }}>
          {/* Top KPI Analyzer Cards */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 14 }}>
            <div style={{ background: 'var(--bg-main)', border: '1px solid var(--border-color)', borderRadius: 12, padding: 18 }}>
              <div style={{ fontSize: 11, color: 'var(--text-secondary)', textTransform: 'uppercase', fontWeight: 700 }}>Total Doctors</div>
              <div style={{ fontSize: 30, fontWeight: 800, color: '#fff', marginTop: 4 }}>{summary.total_doctors || 0}</div>
              <div style={{ fontSize: 12, color: '#34c759', marginTop: 4 }}>
                {summary.available_doctors || 0} active • {summary.unavailable_doctors || 0} away
              </div>
            </div>

            <div style={{ background: 'var(--bg-main)', border: '1px solid var(--border-color)', borderRadius: 12, padding: 18 }}>
              <div style={{ fontSize: 11, color: 'var(--text-secondary)', textTransform: 'uppercase', fontWeight: 700 }}>Active Categories</div>
              <div style={{ fontSize: 30, fontWeight: 800, color: '#007aff', marginTop: 4 }}>{summary.total_categories || 0}</div>
              <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 4 }}>Kiosk service departments</div>
            </div>

            <div style={{ background: 'var(--bg-main)', border: '1px solid var(--border-color)', borderRadius: 12, padding: 18 }}>
              <div style={{ fontSize: 11, color: 'var(--text-secondary)', textTransform: 'uppercase', fontWeight: 700 }}>Avg Consultation Fee</div>
              <div style={{ fontSize: 30, fontWeight: 800, color: '#ffd60a', marginTop: 4 }}>{formatPrice(summary.avg_consultation_fee || 0)}</div>
              <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 4 }}>
                Range: {formatPrice(summary.min_fee || 0)} – {formatPrice(summary.max_fee || 0)}
              </div>
            </div>

            <div style={{ background: 'var(--bg-main)', border: '1px solid var(--border-color)', borderRadius: 12, padding: 18 }}>
              <div style={{ fontSize: 11, color: 'var(--text-secondary)', textTransform: 'uppercase', fontWeight: 700 }}>Price Packages</div>
              <div style={{ fontSize: 30, fontWeight: 800, color: '#ff4757', marginTop: 4 }}>{summary.total_price_packages || 0}</div>
              <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 4 }}>
                Catalog Sum: {formatPrice(summary.total_catalog_value || 0)}
              </div>
            </div>
          </div>

          {/* Data Health & Integrity Checks */}
          <div style={{ background: 'var(--bg-main)', border: '1px solid var(--border-color)', borderRadius: 12, padding: 20 }}>
            <h3 style={{ margin: '0 0 12px', fontFamily: "'Bebas Neue'", fontSize: 22 }}>CSV INTEGRITY &amp; DATA HEALTH ANALYZER</h3>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {(overview.analyzer?.health_checks || []).map((hc: any, i: number) => (
                <div
                  key={i}
                  style={{
                    padding: '10px 14px',
                    borderRadius: 8,
                    background: hc.level === 'ok' ? 'rgba(52, 199, 89, 0.1)' : 'rgba(255, 214, 10, 0.12)',
                    border: `1px solid ${hc.level === 'ok' ? 'rgba(52, 199, 89, 0.35)' : 'rgba(255, 214, 10, 0.45)'}`,
                    color: hc.level === 'ok' ? '#34c759' : '#ffd60a',
                    fontSize: 13,
                    fontWeight: 600,
                  }}
                >
                  {hc.level === 'ok' ? '[OK] ' : '[WARN] '}
                  {hc.message}
                </div>
              ))}
            </div>
          </div>

          {/* Department Breakdown Table + Price Bars */}
          <div style={{ background: 'var(--bg-main)', border: '1px solid var(--border-color)', borderRadius: 12, padding: 20 }}>
            <h3 style={{ margin: '0 0 14px', fontFamily: "'Bebas Neue'", fontSize: 22 }}>CATEGORY PRICING &amp; WORKFORCE DISTRIBUTION</h3>
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: 13 }}>
                <thead>
                  <tr style={{ borderBottom: '1px solid var(--border-color)', color: 'var(--text-secondary)', fontSize: 11, textTransform: 'uppercase' }}>
                    <th style={{ padding: '10px 12px' }}>Category</th>
                    <th style={{ padding: '10px 12px' }}>Doctors (Avail)</th>
                    <th style={{ padding: '10px 12px' }}>Avg Fee</th>
                    <th style={{ padding: '10px 12px', width: '32%' }}>Fee Scale Visual</th>
                    <th style={{ padding: '10px 12px' }}>Min / Max</th>
                    <th style={{ padding: '10px 12px' }}>Wait</th>
                  </tr>
                </thead>
                <tbody>
                  {(overview.analyzer?.department_breakdown || []).map((b: any) => (
                    <tr key={b.id} style={{ borderBottom: '1px solid rgba(255,255,255,0.05)' }}>
                      <td style={{ padding: '10px 12px', fontWeight: 700 }}>
                        {b.name} <code style={{ fontSize: 11, color: '#ff4757' }}>[{b.code}]</code>
                      </td>
                      <td style={{ padding: '10px 12px' }}>
                        <strong>{b.doctors_count}</strong>{' '}
                        <span style={{ color: '#34c759', fontSize: 12 }}>({b.available_count} active)</span>
                      </td>
                      <td style={{ padding: '10px 12px', fontWeight: 700, color: '#ffd60a' }}>{formatPrice(b.avg_fee)}</td>
                      <td style={{ padding: '10px 12px' }}>
                        <div style={{ width: '100%', height: 10, background: 'rgba(255,255,255,0.08)', borderRadius: 6, overflow: 'hidden' }}>
                          <div
                            style={{
                              width: `${Math.min(100, (b.avg_fee / maxDeptFee) * 100)}%`,
                              height: '100%',
                              background: 'linear-gradient(90deg, #D91636, #ffd60a)',
                              borderRadius: 6,
                            }}
                          />
                        </div>
                      </td>
                      <td style={{ padding: '10px 12px', fontSize: 12, color: 'var(--text-secondary)' }}>
                        {formatPrice(b.min_fee)} – {formatPrice(b.max_fee)}
                      </td>
                      <td style={{ padding: '10px 12px' }}>{b.wait_time_minutes}m</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ────────────────────────────────────────────────────────────────────── */}
      {/* SUBTAB 5: RAW CSV TABLE EDITOR & EXISTING CSV FILE UPLOADER           */}
      {/* ────────────────────────────────────────────────────────────────────── */}
      {subTab === 'csv_table' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 22 }}>
          {/* Upload Existing CSV Card */}
          <div style={{ background: 'rgba(0, 122, 255, 0.08)', border: '1.5px dashed #007aff', borderRadius: 12, padding: 20 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 16 }}>
              <div>
                <h3 style={{ margin: 0, fontFamily: "'Bebas Neue'", fontSize: 24, color: '#fff' }}>
                  UPLOAD EXISTING CSV FILE INTO RDBMANAGER
                </h3>
                <p style={{ margin: '4px 0 0', fontSize: 13, color: 'var(--text-secondary)' }}>
                  Upload any <code>.csv</code> file (doctors, categories, price tags, or custom records). Stored directly in <code>data/receptionist/rdbmanager/</code>.
                </p>
              </div>
              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
                <select
                  value={uploadTarget}
                  onChange={(e) => setUploadTarget(e.target.value)}
                  style={{
                    padding: '9px 12px',
                    borderRadius: 8,
                    border: '1px solid var(--border-color)',
                    background: 'var(--bg-input)',
                    color: '#fff',
                    fontSize: 12,
                  }}
                >
                  <option value="auto">Target: Auto-Detect Schema</option>
                  <option value="doctors.csv">Target: Doctors (doctors.csv)</option>
                  <option value="departments.csv">Target: Categories (departments.csv)</option>
                  <option value="combos.csv">Target: Price Packages (combos.csv)</option>
                  <option value="custom">Target: Keep As Custom CSV</option>
                </select>
                <select
                  value={uploadMode}
                  onChange={(e) => setUploadMode(e.target.value)}
                  style={{
                    padding: '9px 12px',
                    borderRadius: 8,
                    border: '1px solid var(--border-color)',
                    background: 'var(--bg-input)',
                    color: '#fff',
                    fontSize: 12,
                  }}
                >
                  <option value="replace">Mode: Replace Table</option>
                  <option value="append">Mode: Append New Rows</option>
                </select>
                <button
                  onClick={() => fileInputRef.current?.click()}
                  disabled={uploadingCsv}
                  style={{
                    padding: '10px 20px',
                    background: '#007aff',
                    border: 'none',
                    color: '#fff',
                    borderRadius: 8,
                    cursor: uploadingCsv ? 'wait' : 'pointer',
                    fontWeight: 800,
                    fontSize: 13,
                  }}
                >
                  {uploadingCsv ? 'Uploading & Parsing...' : 'Choose .CSV File to Upload'}
                </button>
              </div>
            </div>
          </div>

          {/* CSV Table Selector Pills */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {(overview.tables || []).map((t: any) => (
                <button
                  key={t.filename}
                  onClick={() => setSelectedCsvFile(t.filename)}
                  style={{
                    padding: '8px 14px',
                    borderRadius: 8,
                    border: `1px solid ${selectedCsvFile === t.filename ? '#34c759' : 'var(--border-color)'}`,
                    background: selectedCsvFile === t.filename ? 'rgba(52, 199, 89, 0.16)' : 'var(--bg-main)',
                    color: selectedCsvFile === t.filename ? '#34c759' : '#fff',
                    fontWeight: 700,
                    fontSize: 12,
                    cursor: 'pointer',
                  }}
                >
                  {t.filename} ({t.row_count} rows)
                </button>
              ))}
            </div>

            <div style={{ display: 'flex', gap: 8 }}>
              <button
                onClick={handleAddCsvRow}
                style={{
                  padding: '8px 14px',
                  background: 'var(--bg-input)',
                  border: '1px solid var(--border-color)',
                  color: '#fff',
                  borderRadius: 6,
                  fontWeight: 700,
                  fontSize: 12,
                  cursor: 'pointer',
                }}
              >
                + Add Row
              </button>
              <button
                onClick={() => handleDownloadCsv(csvTableData.filename)}
                style={{
                  padding: '8px 14px',
                  background: 'var(--bg-input)',
                  border: '1px solid var(--border-color)',
                  color: '#fff',
                  borderRadius: 6,
                  fontWeight: 700,
                  fontSize: 12,
                  cursor: 'pointer',
                }}
              >
                Download CSV
              </button>
              <button
                onClick={handleSaveCsvTable}
                disabled={savingCsv}
                style={{
                  padding: '8px 18px',
                  background: '#34c759',
                  border: 'none',
                  color: '#000',
                  borderRadius: 6,
                  fontWeight: 800,
                  fontSize: 12,
                  cursor: savingCsv ? 'wait' : 'pointer',
                }}
              >
                {savingCsv ? 'Saving...' : 'Save CSV & Sync Live'}
              </button>
            </div>
          </div>

          {/* Column Quick Stats */}
          {csvTableData.column_stats && csvTableData.column_stats.length > 0 && (
            <div style={{ display: 'flex', gap: 10, overflowX: 'auto', paddingBottom: 6 }}>
              {csvTableData.column_stats.map((cs: any) => (
                <div
                  key={cs.column}
                  style={{
                    minWidth: 145,
                    background: 'var(--bg-main)',
                    border: '1px solid var(--border-color)',
                    borderRadius: 8,
                    padding: '8px 12px',
                    fontSize: 11,
                  }}
                >
                  <div style={{ fontWeight: 700, color: '#3897ff' }}>{cs.column}</div>
                  <div style={{ color: 'var(--text-secondary)', marginTop: 2 }}>
                    {cs.unique} unique • {cs.non_empty} filled
                  </div>
                  {cs.numeric_avg !== null && (
                    <div style={{ color: '#ffd60a', marginTop: 2 }}>
                      Avg: {cs.numeric_avg} ({cs.numeric_min}–{cs.numeric_max})
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}

          {/* Spreadsheet-style Editable CSV Table */}
          <div style={{ overflowX: 'auto', maxHeight: 460, border: '1px solid var(--border-color)', borderRadius: 10, background: 'var(--bg-main)' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: 12 }}>
              <thead style={{ position: 'sticky', top: 0, background: '#111218', zIndex: 2 }}>
                <tr style={{ borderBottom: '1px solid var(--border-color)' }}>
                  <th style={{ padding: '10px 8px', color: 'var(--text-secondary)', width: 40 }}>#</th>
                  {csvTableData.headers.map((h, i) => (
                    <th key={i} style={{ padding: '10px 8px', color: '#ffd60a', fontWeight: 700, whiteSpace: 'nowrap' }}>
                      {h}
                    </th>
                  ))}
                  <th style={{ padding: '10px 8px', textAlign: 'center', color: 'var(--text-secondary)' }}>Del</th>
                </tr>
              </thead>
              <tbody>
                {csvTableData.rows.map((row, rIdx) => (
                  <tr key={rIdx} style={{ borderBottom: '1px solid rgba(255,255,255,0.06)' }}>
                    <td style={{ padding: '6px 8px', color: 'var(--text-secondary)' }}>{rIdx + 1}</td>
                    {csvTableData.headers.map((_, cIdx) => (
                      <td key={cIdx} style={{ padding: '4px 6px' }}>
                        <input
                          type="text"
                          value={row[cIdx] ?? ''}
                          onChange={(e) => handleCellChange(rIdx, cIdx, e.target.value)}
                          style={{
                            width: '100%',
                            minWidth: 110,
                            padding: '5px 8px',
                            background: 'rgba(255,255,255,0.04)',
                            border: '1px solid rgba(255,255,255,0.1)',
                            borderRadius: 4,
                            color: '#fff',
                            fontSize: 12,
                          }}
                        />
                      </td>
                    ))}
                    <td style={{ padding: '4px 8px', textAlign: 'center' }}>
                      <button
                        onClick={() => handleRemoveCsvRow(rIdx)}
                        style={{
                          background: 'none',
                          border: 'none',
                          color: '#ff453a',
                          cursor: 'pointer',
                          fontWeight: 800,
                          fontSize: 14,
                        }}
                      >
                        &times;
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ────────────────────────────────────────────────────────────────────── */}
      {/* MODALS: ADD/EDIT DOCTOR, CATEGORY, PRICE PACKAGE                      */}
      {/* ────────────────────────────────────────────────────────────────────── */}
      {docModalOpen && (
        <div
          onKeyDown={(e) => e.stopPropagation()}
          style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.84)', backdropFilter: 'blur(6px)', zIndex: 10050, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}
        >
          <form
            onSubmit={handleSaveDoctor}
            onKeyDown={(e) => e.stopPropagation()}
            style={{ background: '#101219', border: '1px solid rgba(255,255,255,0.2)', borderRadius: 16, padding: 26, width: '100%', maxWidth: 560, maxHeight: '92vh', overflowY: 'auto', boxShadow: '0 24px 64px rgba(0,0,0,0.85)' }}
          >
            <h3 style={{ fontFamily: "'Bebas Neue'", fontSize: 28, margin: '0 0 16px', letterSpacing: '0.04em' }}>
              {editingDocId ? 'EDIT DOCTOR PROFILE' : 'ADD NEW DOCTOR TO CSV'}
            </h3>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
              <div style={{ gridColumn: 'span 2' }}>
                <label style={{ fontSize: 12, color: 'var(--text-secondary)', display: 'block', marginBottom: 4 }}>Doctor Name *</label>
                <input
                  required
                  type="text"
                  autoComplete="off"
                  value={docForm.name}
                  onChange={(e) => setDocForm({ ...docForm, name: e.target.value })}
                  onKeyDown={(e) => e.stopPropagation()}
                  placeholder="Dr. John Doe"
                  style={{ width: '100%', padding: '10px 12px', borderRadius: 8, background: '#171923', border: '1px solid rgba(255,255,255,0.2)', color: '#fff', fontSize: 15, userSelect: 'text', WebkitUserSelect: 'text', pointerEvents: 'auto' }}
                />
              </div>
              <div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4, gap: 6 }}>
                  <label style={{ fontSize: 12, color: 'var(--text-secondary)' }}>Category / Department *</label>
                  <button
                    type="button"
                    onClick={() => setInlineCatOpen(prev => !prev)}
                    style={{
                      background: inlineCatOpen ? 'rgba(217, 22, 54, 0.25)' : 'rgba(52, 199, 89, 0.16)',
                      border: `1px solid ${inlineCatOpen ? '#D91636' : 'rgba(52, 199, 89, 0.55)'}`,
                      color: inlineCatOpen ? '#ff6b81' : '#34c759',
                      borderRadius: 6,
                      padding: '2px 8px',
                      fontSize: 11,
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    {inlineCatOpen ? 'Close' : '+ Add New Category'}
                  </button>
                </div>
                <select
                  value={docForm.department_id}
                  onChange={(e) => {
                    if (e.target.value === '__ADD_NEW__') {
                      setInlineCatOpen(true);
                    } else {
                      setDocForm({ ...docForm, department_id: e.target.value });
                    }
                  }}
                  style={{
                    width: '100%',
                    padding: '10px 12px',
                    borderRadius: 8,
                    background: '#171923',
                    border: '1px solid rgba(255,255,255,0.22)',
                    color: '#fff',
                    colorScheme: 'dark',
                    fontSize: 15,
                    fontWeight: 600,
                    cursor: 'pointer',
                    minHeight: 43,
                  }}
                >
                  {(overview.departments || []).length === 0 ? (
                    <option value="" style={{ background: '#171923', color: '#94a3b8' }}>
                      Syncing categories... (or click + Add New Category)
                    </option>
                  ) : (
                    (overview.departments || []).map((dep: any) => (
                      <option key={dep.id} value={dep.id} style={{ background: '#171923', color: '#fff' }}>
                        {dep.name} ({dep.code})
                      </option>
                    ))
                  )}
                  <option value="__ADD_NEW__" style={{ background: '#132419', color: '#34c759', fontWeight: 700 }}>
                    + Add New Category...
                  </option>
                </select>
              </div>
              <div>
                <label style={{ fontSize: 12, color: 'var(--text-secondary)', display: 'block', marginBottom: 4 }}>Consultation Price Tag *</label>
                <input
                  required
                  type="number"
                  step="0.5"
                  min="0"
                  value={docForm.consultation_fee}
                  onChange={(e) => setDocForm({ ...docForm, consultation_fee: e.target.value })}
                  onKeyDown={(e) => e.stopPropagation()}
                  style={{ width: '100%', padding: '10px 12px', borderRadius: 8, background: '#171923', border: '1px solid rgba(255,255,255,0.2)', color: '#ffd60a', fontWeight: 700, fontSize: 15, userSelect: 'text', WebkitUserSelect: 'text', minHeight: 43 }}
                />
              </div>

              {inlineCatOpen && (
                <div style={{ gridColumn: 'span 2', background: 'rgba(52, 199, 89, 0.08)', border: '1px solid rgba(52, 199, 89, 0.45)', borderRadius: 10, padding: 12, display: 'grid', gridTemplateColumns: '2fr 1fr', gap: 8 }}>
                  <div style={{ gridColumn: 'span 2', fontSize: 12, fontWeight: 800, color: '#34c759', letterSpacing: '0.04em', textTransform: 'uppercase' }}>
                    Quick Add &amp; Sync New Category
                  </div>
                  <div>
                    <input
                      type="text"
                      value={inlineCatForm.name}
                      onChange={(e) => {
                        const val = e.target.value;
                        const gen = val.replace(/[^a-zA-Z0-9]/g, '').slice(0, 4).toUpperCase();
                        setInlineCatForm(prev => ({ ...prev, name: val, code: (inlineCodeTouched && prev.code) ? prev.code : gen }));
                      }}
                      onKeyDown={(e) => e.stopPropagation()}
                      placeholder="Category Name (e.g. Radiology)"
                      style={{ width: '100%', padding: '8px 10px', borderRadius: 6, background: '#12141c', border: '1px solid rgba(255,255,255,0.2)', color: '#fff', fontSize: 14, userSelect: 'text', WebkitUserSelect: 'text' }}
                    />
                  </div>
                  <div>
                    <input
                      type="text"
                      maxLength={6}
                      value={inlineCatForm.code}
                      onChange={(e) => {
                        const val = e.target.value.toUpperCase();
                        setInlineCodeTouched(Boolean(val));
                        setInlineCatForm(prev => ({ ...prev, code: val }));
                      }}
                      onKeyDown={(e) => e.stopPropagation()}
                      placeholder="Code (RAD)"
                      style={{ width: '100%', padding: '8px 10px', borderRadius: 6, background: '#12141c', border: '1px solid rgba(255,255,255,0.2)', color: '#ff4757', fontWeight: 700, fontSize: 14, userSelect: 'text', WebkitUserSelect: 'text' }}
                    />
                  </div>
                  <div>
                    <input
                      type="text"
                      value={inlineCatForm.description}
                      onChange={(e) => setInlineCatForm({ ...inlineCatForm, description: e.target.value })}
                      onKeyDown={(e) => e.stopPropagation()}
                      placeholder="Description (X-Ray, MRI, CT scans)"
                      style={{ width: '100%', padding: '8px 10px', borderRadius: 6, background: '#12141c', border: '1px solid rgba(255,255,255,0.2)', color: '#fff', fontSize: 13, userSelect: 'text', WebkitUserSelect: 'text' }}
                    />
                  </div>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <input
                      type="number"
                      min="0"
                      value={inlineCatForm.wait_time_minutes}
                      onChange={(e) => setInlineCatForm({ ...inlineCatForm, wait_time_minutes: e.target.value })}
                      onKeyDown={(e) => e.stopPropagation()}
                      placeholder="Wait"
                      title="Est. wait (mins)"
                      style={{ width: 64, padding: '8px', borderRadius: 6, background: '#12141c', border: '1px solid rgba(255,255,255,0.2)', color: '#fff', fontSize: 13, userSelect: 'text', WebkitUserSelect: 'text' }}
                    />
                    <button
                      type="button"
                      disabled={inlineCatSaving}
                      onClick={handleSaveInlineCategory}
                      style={{ flex: 1, padding: '8px 10px', background: '#34c759', color: '#000', border: 'none', borderRadius: 6, fontWeight: 800, fontSize: 12, cursor: 'pointer' }}
                    >
                      {inlineCatSaving ? 'Syncing...' : 'Create & Sync'}
                    </button>
                  </div>
                </div>
              )}

              <div style={{ gridColumn: 'span 2' }}>
                <label style={{ fontSize: 12, color: 'var(--text-secondary)', display: 'block', marginBottom: 4 }}>Specialty *</label>
                <input required type="text" value={docForm.specialty} onChange={(e) => setDocForm({ ...docForm, specialty: e.target.value })} onKeyDown={(e) => e.stopPropagation()} placeholder="Senior Cardiologist" style={{ width: '100%', padding: '10px 12px', borderRadius: 8, background: '#171923', border: '1px solid rgba(255,255,255,0.2)', color: '#fff', fontSize: 15, userSelect: 'text', WebkitUserSelect: 'text' }} />
              </div>
              <div>
                <label style={{ fontSize: 12, color: 'var(--text-secondary)', display: 'block', marginBottom: 4 }}>Room Number *</label>
                <input required type="text" value={docForm.room_number} onChange={(e) => setDocForm({ ...docForm, room_number: e.target.value })} onKeyDown={(e) => e.stopPropagation()} placeholder="Room 204" style={{ width: '100%', padding: '10px 12px', borderRadius: 8, background: '#171923', border: '1px solid rgba(255,255,255,0.2)', color: '#fff', fontSize: 15, userSelect: 'text', WebkitUserSelect: 'text' }} />
              </div>
              <div>
                <label style={{ fontSize: 12, color: 'var(--text-secondary)', display: 'block', marginBottom: 4 }}>Experience (Years)</label>
                <input type="number" value={docForm.experience_years} onChange={(e) => setDocForm({ ...docForm, experience_years: e.target.value })} onKeyDown={(e) => e.stopPropagation()} style={{ width: '100%', padding: '10px 12px', borderRadius: 8, background: '#171923', border: '1px solid rgba(255,255,255,0.2)', color: '#fff', fontSize: 15, userSelect: 'text', WebkitUserSelect: 'text' }} />
              </div>
              <div>
                <label style={{ fontSize: 12, color: 'var(--text-secondary)', display: 'block', marginBottom: 4 }}>Est. Wait (mins)</label>
                <input type="number" value={docForm.estimated_wait_minutes} onChange={(e) => setDocForm({ ...docForm, estimated_wait_minutes: e.target.value })} onKeyDown={(e) => e.stopPropagation()} style={{ width: '100%', padding: '10px 12px', borderRadius: 8, background: '#171923', border: '1px solid rgba(255,255,255,0.2)', color: '#fff', fontSize: 15, userSelect: 'text', WebkitUserSelect: 'text' }} />
              </div>
              <div>
                <label style={{ fontSize: 12, color: 'var(--text-secondary)', display: 'block', marginBottom: 4 }}>Shift Schedule</label>
                <input type="text" value={docForm.shift_schedule} onChange={(e) => setDocForm({ ...docForm, shift_schedule: e.target.value })} onKeyDown={(e) => e.stopPropagation()} placeholder="09:00 AM - 05:00 PM" style={{ width: '100%', padding: '10px 12px', borderRadius: 8, background: '#171923', border: '1px solid rgba(255,255,255,0.2)', color: '#fff', fontSize: 15, userSelect: 'text', WebkitUserSelect: 'text' }} />
              </div>
            </div>
            <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', marginTop: 20 }}>
              <button type="button" onClick={() => setDocModalOpen(false)} style={{ padding: '10px 18px', background: '#171923', border: '1px solid rgba(255,255,255,0.2)', color: '#fff', borderRadius: 8, cursor: 'pointer', fontWeight: 700 }}>Cancel</button>
              <button type="submit" style={{ padding: '10px 22px', background: '#34c759', border: 'none', color: '#000', borderRadius: 8, cursor: 'pointer', fontWeight: 800 }}>Save to CSV</button>
            </div>
          </form>
        </div>
      )}

      {catModalOpen && (
        <div
          onKeyDown={(e) => e.stopPropagation()}
          style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.84)', backdropFilter: 'blur(6px)', zIndex: 10050, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}
        >
          <form
            onSubmit={handleSaveCategory}
            onKeyDown={(e) => e.stopPropagation()}
            style={{ background: '#101219', border: '1px solid rgba(255,255,255,0.2)', borderRadius: 16, padding: 28, width: '100%', maxWidth: 460, boxShadow: '0 24px 64px rgba(0,0,0,0.85)' }}
          >
            <h3 style={{ fontFamily: "'Bebas Neue'", fontSize: 28, margin: '0 0 16px', letterSpacing: '0.04em' }}>
              {editingCatId ? 'EDIT CATEGORY' : 'ADD NEW CATEGORY TO CSV'}
            </h3>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div>
                <label style={{ fontSize: 12, color: 'var(--text-secondary)', display: 'block', marginBottom: 4 }}>Category / Department Name *</label>
                <input required type="text" value={catForm.name} onChange={(e) => setCatForm({ ...catForm, name: e.target.value })} onKeyDown={(e) => e.stopPropagation()} placeholder="e.g. Radiology & Imaging" style={{ width: '100%', padding: '10px 12px', borderRadius: 8, background: '#171923', border: '1px solid rgba(255,255,255,0.2)', color: '#fff', fontSize: 15, userSelect: 'text', WebkitUserSelect: 'text' }} />
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <div>
                  <label style={{ fontSize: 12, color: 'var(--text-secondary)', display: 'block', marginBottom: 4 }}>Token Prefix Code *</label>
                  <input required type="text" maxLength={6} value={catForm.code} onChange={(e) => setCatForm({ ...catForm, code: e.target.value.toUpperCase() })} onKeyDown={(e) => e.stopPropagation()} placeholder="RAD" style={{ width: '100%', padding: '10px 12px', borderRadius: 8, background: '#171923', border: '1px solid rgba(255,255,255,0.2)', color: '#ff4757', fontWeight: 700, fontSize: 15, userSelect: 'text', WebkitUserSelect: 'text' }} />
                </div>
                <div>
                  <label style={{ fontSize: 12, color: 'var(--text-secondary)', display: 'block', marginBottom: 4 }}>Est. Wait (mins)</label>
                  <input type="number" value={catForm.wait_time_minutes} onChange={(e) => setCatForm({ ...catForm, wait_time_minutes: e.target.value })} onKeyDown={(e) => e.stopPropagation()} style={{ width: '100%', padding: '10px 12px', borderRadius: 8, background: '#171923', border: '1px solid rgba(255,255,255,0.2)', color: '#fff', fontSize: 15, userSelect: 'text', WebkitUserSelect: 'text' }} />
                </div>
              </div>
              <div>
                <label style={{ fontSize: 12, color: 'var(--text-secondary)', display: 'block', marginBottom: 4 }}>Description *</label>
                <input required type="text" value={catForm.description} onChange={(e) => setCatForm({ ...catForm, description: e.target.value })} onKeyDown={(e) => e.stopPropagation()} placeholder="X-Ray, MRI, Ultrasound & CT scans" style={{ width: '100%', padding: '10px 12px', borderRadius: 8, background: '#171923', border: '1px solid rgba(255,255,255,0.2)', color: '#fff', fontSize: 15, userSelect: 'text', WebkitUserSelect: 'text' }} />
              </div>
            </div>
            <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', marginTop: 20 }}>
              <button type="button" onClick={() => setCatModalOpen(false)} style={{ padding: '10px 18px', background: '#171923', border: '1px solid rgba(255,255,255,0.2)', color: '#fff', borderRadius: 8, cursor: 'pointer', fontWeight: 700 }}>Cancel</button>
              <button type="submit" style={{ padding: '10px 22px', background: '#34c759', border: 'none', color: '#000', borderRadius: 8, cursor: 'pointer', fontWeight: 800 }}>Save Category</button>
            </div>
          </form>
        </div>
      )}

      {pkgModalOpen && (
        <div
          onKeyDown={(e) => e.stopPropagation()}
          style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.84)', backdropFilter: 'blur(6px)', zIndex: 10050, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}
        >
          <form
            onSubmit={handleSavePackage}
            onKeyDown={(e) => e.stopPropagation()}
            style={{ background: '#101219', border: '1px solid rgba(255,255,255,0.2)', borderRadius: 16, padding: 28, width: '100%', maxWidth: 480, boxShadow: '0 24px 64px rgba(0,0,0,0.85)' }}
          >
            <h3 style={{ fontFamily: "'Bebas Neue'", fontSize: 28, margin: '0 0 16px', letterSpacing: '0.04em' }}>
              {editingPkgId ? 'EDIT PRICE TAG PACKAGE' : 'ADD NEW PRICE TAG / PACKAGE'}
            </h3>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div>
                <label style={{ fontSize: 12, color: 'var(--text-secondary)', display: 'block', marginBottom: 4 }}>Title *</label>
                <input required type="text" value={pkgForm.title} onChange={(e) => setPkgForm({ ...pkgForm, title: e.target.value })} onKeyDown={(e) => e.stopPropagation()} placeholder="Full Executive Health Panel" style={{ width: '100%', padding: '10px 12px', borderRadius: 8, background: '#171923', border: '1px solid rgba(255,255,255,0.2)', color: '#fff', fontSize: 15, userSelect: 'text', WebkitUserSelect: 'text' }} />
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <div>
                  <label style={{ fontSize: 12, color: 'var(--text-secondary)', display: 'block', marginBottom: 4 }}>Category *</label>
                  <input required type="text" value={pkgForm.category} onChange={(e) => setPkgForm({ ...pkgForm, category: e.target.value })} onKeyDown={(e) => e.stopPropagation()} placeholder="Diagnostics" style={{ width: '100%', padding: '10px 12px', borderRadius: 8, background: '#171923', border: '1px solid rgba(255,255,255,0.2)', color: '#fff', fontSize: 15, userSelect: 'text', WebkitUserSelect: 'text' }} />
                </div>
                <div>
                  <label style={{ fontSize: 12, color: 'var(--text-secondary)', display: 'block', marginBottom: 4 }}>Price Tag *</label>
                  <input required type="number" step="0.5" min="0" value={pkgForm.price} onChange={(e) => setPkgForm({ ...pkgForm, price: e.target.value })} onKeyDown={(e) => e.stopPropagation()} style={{ width: '100%', padding: '10px 12px', borderRadius: 8, background: '#171923', border: '1px solid rgba(255,255,255,0.2)', color: '#ffd60a', fontWeight: 700, fontSize: 15, userSelect: 'text', WebkitUserSelect: 'text' }} />
                </div>
              </div>
              <div>
                <label style={{ fontSize: 12, color: 'var(--text-secondary)', display: 'block', marginBottom: 4 }}>Included Tests (comma or semicolon separated)</label>
                <input type="text" value={pkgForm.included_tests} onChange={(e) => setPkgForm({ ...pkgForm, included_tests: e.target.value })} onKeyDown={(e) => e.stopPropagation()} placeholder="CBC; Lipid Profile; Liver Panel" style={{ width: '100%', padding: '10px 12px', borderRadius: 8, background: '#171923', border: '1px solid rgba(255,255,255,0.2)', color: '#fff', fontSize: 15, userSelect: 'text', WebkitUserSelect: 'text' }} />
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: 10 }}>
                <div>
                  <label style={{ fontSize: 12, color: 'var(--text-secondary)', display: 'block', marginBottom: 4 }}>Description</label>
                  <input type="text" value={pkgForm.description} onChange={(e) => setPkgForm({ ...pkgForm, description: e.target.value })} onKeyDown={(e) => e.stopPropagation()} placeholder="Complete preventative checkup" style={{ width: '100%', padding: '10px 12px', borderRadius: 8, background: '#171923', border: '1px solid rgba(255,255,255,0.2)', color: '#fff', fontSize: 15, userSelect: 'text', WebkitUserSelect: 'text' }} />
                </div>
                <div>
                  <label style={{ fontSize: 12, color: 'var(--text-secondary)', display: 'block', marginBottom: 4 }}>Priority Boost</label>
                  <input type="number" min="0" max="5" value={pkgForm.priority_bump} onChange={(e) => setPkgForm({ ...pkgForm, priority_bump: e.target.value })} onKeyDown={(e) => e.stopPropagation()} style={{ width: '100%', padding: '10px 12px', borderRadius: 8, background: '#171923', border: '1px solid rgba(255,255,255,0.2)', color: '#34c759', fontSize: 15, userSelect: 'text', WebkitUserSelect: 'text' }} />
                </div>
              </div>
            </div>
            <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', marginTop: 20 }}>
              <button type="button" onClick={() => setPkgModalOpen(false)} style={{ padding: '10px 18px', background: '#171923', border: '1px solid rgba(255,255,255,0.2)', color: '#fff', borderRadius: 8, cursor: 'pointer', fontWeight: 700 }}>Cancel</button>
              <button type="submit" style={{ padding: '10px 22px', background: '#ffd60a', border: 'none', color: '#000', borderRadius: 8, cursor: 'pointer', fontWeight: 800 }}>Save Price Tag</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
