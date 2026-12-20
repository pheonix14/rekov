import { useCallback, useEffect, useState } from 'react';
import { Folder, FolderOpen, Home, QrCode, RefreshCw, X } from 'lucide-react';
import { QrScannerBox } from '@/components/QrScannerBox';
import { Spinner } from '@/components/Spinner';
import { api, getApiBase } from '@/services/api';
import {
  dispatchFluidDataMutated,
  FLUID_OPEN_FOLDER_EVENT,
  openPrintableFinalBill,
  type FluidFolderId,
} from './fluidAiStore';

const REPO_FOLDERS = ['all', 'rdbmanager', 'tickets', 'reports', 'receipts', 'logs'] as const;
type RepoFolder = (typeof REPO_FOLDERS)[number];

interface FolderManagersMenuProps {
  externalOpen?: boolean;
  onExternalMenuClose?: () => void;
}

export function FolderManagersMenu({ externalOpen, onExternalMenuClose }: FolderManagersMenuProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [activeFolderModal, setActiveFolderModal] = useState<FluidFolderId | null>(null);

  // File Manager state
  const [filesData, setFilesData] = useState<{ total_files: number; counts: Record<string, number>; files: any[] }>({
    total_files: 0,
    counts: {},
    files: [],
  });
  const [fileLoading, setFileLoading] = useState(false);
  const [fileCategory, setFileCategory] = useState<RepoFolder>('all');
  const [fileSearch, setFileSearch] = useState('');
  const [filePreview, setFilePreview] = useState<{ name: string; path: string; content: string } | null>(null);
  const [isExportingReport, setIsExportingReport] = useState(false);

  // QR Scanner Manager state
  const [scanResult, setScanResult] = useState('');
  const [scannedTicket, setScannedTicket] = useState<Record<string, any> | null>(null);
  const [manualScanToken, setManualScanToken] = useState('');
  const [aiSummary, setAiSummary] = useState('');
  const [loadingSummary, setLoadingSummary] = useState(false);
  const [scanError, setScanError] = useState('');

  const loadFiles = useCallback(async () => {
    setFileLoading(true);
    try {
      const res = await api.get('/receptionist/files');
      if (res && Array.isArray(res.files)) {
        setFilesData(res);
      }
    } catch {} finally {
      setFileLoading(false);
    }
  }, []);

  useEffect(() => {
    loadFiles();
  }, [loadFiles]);

  useEffect(() => {
    const onOpenFolder = (ev: Event) => {
      const custom = ev as CustomEvent<{ folder?: FluidFolderId }>;
      const target = custom?.detail?.folder || 'files';
      setMenuOpen(false);
      setActiveFolderModal(target);
      if (target === 'files') loadFiles();
    };
    window.addEventListener(FLUID_OPEN_FOLDER_EVENT, onOpenFolder);
    return () => window.removeEventListener(FLUID_OPEN_FOLDER_EVENT, onOpenFolder);
  }, [loadFiles]);

  const handleExportReport = async () => {
    setIsExportingReport(true);
    try {
      const res = await api.post('/receptionist/files/export', {});
      await loadFiles();
      if (res?.content) {
        setFilePreview({ name: res.filename || 'shift_report.csv', path: `reports/${res.filename}`, content: res.content });
      }
    } catch {} finally {
      setIsExportingReport(false);
    }
  };

  const handleViewFile = async (relPath: string, name: string) => {
    try {
      const res = await api.get(`/receptionist/files/content?path=${encodeURIComponent(relPath)}`);
      if (res?.content !== undefined) {
        setFilePreview({ name, path: relPath, content: res.content });
      }
    } catch {}
  };

  const handleDownload = (relPath: string) => {
    window.open(`${getApiBase()}/receptionist/files/download?path=${encodeURIComponent(relPath)}`, '_blank', 'noopener,noreferrer');
  };

  const lookupQrPayload = async (rawText: string) => {
    const clean = rawText.trim();
    if (!clean) return;
    setScanError('');
    setLoadingSummary(true);
    try {
      let tid = clean;
      if (clean.includes('ticket_id=')) {
        tid = clean.split('ticket_id=')[1].split('&')[0];
      } else if (clean.includes('id=')) {
        tid = clean.split('id=')[1].split('&')[0];
      }
      const res = await api.get(`/receptionist/tickets/search?query=${encodeURIComponent(tid)}`);
      const t = res?.tickets?.[0] || res?.[0];
      if (!t?.ticket_id) {
        setScanResult(tid);
        setScannedTicket({ ticket_id: tid, token_number: tid, patient_name: 'Patient', total_fee: 0 });
        setAiSummary('Ticket reference queued. Verify token inside All Records.');
      } else {
        setScanResult(t.token_number || t.ticket_id);
        setScannedTicket(t);
        const sum = await api.get(`/ai/summary/${t.ticket_id}`);
        setAiSummary(sum?.summary || 'Patient clinical summary loaded.');
        dispatchFluidDataMutated();
      }
    } catch (err: any) {
      setScanError(err?.message || 'Could not resolve scanned QR ticket.');
      setAiSummary('');
    } finally {
      setLoadingSummary(false);
    }
  };

  const onCameraScan = (text: string) => {
    if (!text) return;
    lookupQrPayload(text);
  };

  const openManager = (folder: FluidFolderId) => {
    setMenuOpen(false);
    onExternalMenuClose?.();
    setActiveFolderModal(folder);
    if (folder === 'files') loadFiles();
  };

  const handlePrintFinalBill = () => {
    const base = scannedTicket || { ticket_id: scanResult, token_number: scanResult };
    openPrintableFinalBill({
      ...base,
      aiSummary: aiSummary || undefined,
    });
  };

  const filteredFiles = (filesData.files || []).filter((f: any) => {
    const matchesCat = fileCategory === 'all' || f.category === fileCategory;
    const q = fileSearch.trim().toLowerCase();
    const matchesSearch =
      !q ||
      String(f.name || '').toLowerCase().includes(q) ||
      String(f.rel_path || '').toLowerCase().includes(q);
    return matchesCat && matchesSearch;
  });

  const isMenuShowing = externalOpen !== undefined ? externalOpen : menuOpen;

  return (
    <>
      {isMenuShowing && (
        <div
          role="menu"
          data-testid="fluid-three-dots-menu"
          className="fluid-three-dots-popover"
          aria-label="More Options & Folder Managers"
        >
          <div className="fluid-menu-caption">More Options · Folders</div>
          <button
            type="button"
            role="menuitem"
            data-testid="fluid-folder-files-item"
            className="fluid-menu-item"
            onClick={() => openManager('files')}
          >
            <span className="fluid-menu-item-icon">
              <FolderOpen size={15} strokeWidth={1.8} />
            </span>
            <span className="fluid-menu-item-text">
              <strong>File Manager</strong>
              <small>{filesData.total_files || 0} files · 5 folders</small>
            </span>
          </button>

          <button
            type="button"
            role="menuitem"
            data-testid="fluid-folder-scanner-item"
            className="fluid-menu-item"
            onClick={() => openManager('scanner')}
          >
            <span className="fluid-menu-item-icon">
              <QrCode size={15} strokeWidth={1.8} />
            </span>
            <span className="fluid-menu-item-text">
              <strong>QR Scanner &amp; Bills</strong>
              <small>Scan tickets &amp; print final bills</small>
            </span>
          </button>

          <button
            type="button"
            role="menuitem"
            className="fluid-menu-item"
            onClick={() => {
              setMenuOpen(false);
              onExternalMenuClose?.();
              if (typeof window !== 'undefined') {
                window.dispatchEvent(new CustomEvent('rekovmd:fluidai-go-home'));
              }
            }}
          >
            <span className="fluid-menu-item-icon">
              <Home size={15} strokeWidth={1.8} />
            </span>
            <span className="fluid-menu-item-text">
              <strong>Home Stage</strong>
              <small>Clear view with glowing Panda</small>
            </span>
          </button>
        </div>
      )}

      {activeFolderModal && (
        <div
          onClick={() => setActiveFolderModal(null)}
          className="rmd-modal-backdrop"
          style={{ zIndex: 75 }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-modal="true"
            aria-label={activeFolderModal === 'files' ? 'File Folder Manager' : 'QR Scanner Manager'}
            className="rmd-modal-card fluid-folder-dialog"
            data-testid={`fluid-folder-dialog-${activeFolderModal}`}
          >
            <div className="fluid-folder-dialog-head">
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <span className="fluid-menu-item-icon">
                  {activeFolderModal === 'files' ? <FolderOpen size={16} /> : <QrCode size={16} />}
                </span>
                <div>
                  <h2 className="rmd-section-heading">
                    {activeFolderModal === 'files' ? 'File Manager · Folder Explorer' : 'QR Scanner · Final Bill & Receipts'}
                  </h2>
                  <p className="rmd-muted" style={{ fontSize: 11.5 }}>
                    {activeFolderModal === 'files'
                      ? `Browse rdbmanager, tickets, reports, receipts, and logs (${filesData.total_files} items)`
                      : 'Scan patient QR token and generate a formatted single-page Final Bill'}
                  </p>
                </div>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <button
                  type="button"
                  onClick={() => setActiveFolderModal('files')}
                  className={`rmd-btn rmd-btn-sm ${activeFolderModal === 'files' ? 'rmd-btn-primary' : ''}`}
                >
                  <FolderOpen size={13} />
                  <span>File Manager</span>
                </button>
                <button
                  type="button"
                  onClick={() => setActiveFolderModal('scanner')}
                  className={`rmd-btn rmd-btn-sm ${activeFolderModal === 'scanner' ? 'rmd-btn-primary' : ''}`}
                >
                  <QrCode size={13} />
                  <span>QR Scanner</span>
                </button>
                <button
                  type="button"
                  aria-label="Close folder manager"
                  onClick={() => setActiveFolderModal(null)}
                  className="rmd-icon-btn"
                >
                  <X size={15} />
                </button>
              </div>
            </div>

            {activeFolderModal === 'files' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 14, minHeight: 0, flex: 1 }}>
                <div className="fluid-folder-grid">
                  {REPO_FOLDERS.map((folder) => {
                    const count =
                      folder === 'all' ? filesData.total_files || 0 : filesData.counts?.[folder] || 0;
                    const active = fileCategory === folder;
                    return (
                      <button
                        key={folder}
                        type="button"
                        onClick={() => setFileCategory(folder)}
                        className={`fluid-folder-tile ${active ? 'is-active' : ''}`}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%' }}>
                          {active ? <FolderOpen size={15} /> : <Folder size={15} />}
                          <span className="rmd-badge rmd-badge-muted rmd-num" style={{ fontSize: 10 }}>
                            {count}
                          </span>
                        </div>
                        <span className="rmd-mono" style={{ fontSize: 11.5, fontWeight: 600 }}>
                          {folder === 'all' ? 'All Folders' : `${folder}/`}
                        </span>
                      </button>
                    );
                  })}
                </div>

                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
                  <input
                    type="text"
                    className="rmd-input"
                    style={{ width: 250 }}
                    placeholder="Filter folder files..."
                    value={fileSearch}
                    onChange={(e) => setFileSearch(e.target.value)}
                  />
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button type="button" onClick={loadFiles} disabled={fileLoading} className="rmd-btn rmd-btn-sm">
                      {fileLoading ? <Spinner size="xs" /> : <RefreshCw size={13} />}
                      <span>{fileLoading ? 'Refreshing...' : 'Refresh'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleExportReport}
                      disabled={isExportingReport}
                      className="rmd-btn rmd-btn-sm rmd-btn-primary"
                    >
                      {isExportingReport && <Spinner size="xs" />}
                      <span>{isExportingReport ? 'Generating...' : '+ Export Shift Report CSV'}</span>
                    </button>
                  </div>
                </div>

                <div className="rmd-table-wrap" style={{ maxHeight: '46vh', overflowY: 'auto' }}>
                  {filteredFiles.length === 0 ? (
                    <div style={{ textAlign: 'center', padding: 28 }}>
                      {fileLoading ? <Spinner size="md" label="Loading folder files..." /> : <p className="rmd-muted">No files in this folder.</p>}
                    </div>
                  ) : (
                    <table className="rmd-table">
                      <thead>
                        <tr>
                          <th>File Name</th>
                          <th>Folder</th>
                          <th>Size</th>
                          <th>Modified</th>
                          <th style={{ textAlign: 'right' }}>Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {filteredFiles.map((f: any) => (
                          <tr key={f.rel_path}>
                            <td className="rmd-mono" style={{ fontWeight: 500 }}>{f.name}</td>
                            <td><span className="rmd-badge">{f.category}/</span></td>
                            <td className="rmd-num rmd-muted">{f.size_formatted}</td>
                            <td className="rmd-mono rmd-muted">{f.modified_at}</td>
                            <td style={{ textAlign: 'right' }}>
                              <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
                                {!String(f.name || '').endsWith('.pdf') && (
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
                  )}
                </div>

                {filePreview && (
                  <div className="rmd-card-elevated" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span className="rmd-mono" style={{ fontWeight: 600 }}>data/receptionist/{filePreview.path}</span>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <button type="button" onClick={() => handleDownload(filePreview.path)} className="rmd-btn rmd-btn-sm rmd-btn-primary">
                          Download
                        </button>
                        <button type="button" onClick={() => setFilePreview(null)} className="rmd-btn rmd-btn-sm">
                          Close Preview
                        </button>
                      </div>
                    </div>
                    <pre className="rmd-mono" style={{ maxHeight: 190, overflowY: 'auto', fontSize: 11.5, whiteSpace: 'pre-wrap' }}>
                      {filePreview.content}
                    </pre>
                  </div>
                )}
              </div>
            )}

            {activeFolderModal === 'scanner' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                <div style={{ display: 'grid', gridTemplateColumns: 'minmax(240px, 360px) 1fr', gap: 16, alignItems: 'start' }}>
                  <div style={{ overflow: 'hidden', borderRadius: 10, border: '1px solid var(--md-primary)' }}>
                    <QrScannerBox onScan={onCameraScan} />
                  </div>

                  <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                    <div className="rmd-card-elevated" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                      <div className="rmd-label">Lookup Token or QR Payload</div>
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          lookupQrPayload(manualScanToken);
                        }}
                        style={{ display: 'flex', gap: 8 }}
                      >
                        <input
                          type="text"
                          className="rmd-input"
                          placeholder="e.g. PSYC-101 or tck-..."
                          value={manualScanToken}
                          onChange={(e) => setManualScanToken(e.target.value)}
                        />
                        <button type="submit" disabled={loadingSummary} className="rmd-btn rmd-btn-primary">
                          {loadingSummary ? <Spinner size="xs" /> : 'Lookup'}
                        </button>
                      </form>
                      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                        <button
                          type="button"
                          onClick={() => {
                            setFileCategory('receipts');
                            setActiveFolderModal('files');
                            loadFiles();
                          }}
                          className="rmd-btn rmd-btn-sm"
                        >
                          <FolderOpen size={13} />
                          <span>Open receipts/ Folder</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setFileCategory('tickets');
                            setActiveFolderModal('files');
                            loadFiles();
                          }}
                          className="rmd-btn rmd-btn-sm"
                        >
                          <FolderOpen size={13} />
                          <span>Open tickets/ Folder</span>
                        </button>
                      </div>
                    </div>

                    {scanError && <div className="rmd-banner rmd-banner-err">{scanError}</div>}

                    {(scanResult || loadingSummary) && (
                      <div className="rmd-card-elevated" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                          <span className="rmd-badge rmd-badge-green rmd-mono">Token: {scanResult || '...'}</span>
                          <button
                            type="button"
                            data-testid="qr-print-final-bill-btn"
                            onClick={handlePrintFinalBill}
                            className="rmd-btn rmd-btn-sm rmd-btn-primary"
                          >
                            Print Final Bill
                          </button>
                        </div>
                        <div className="rmd-label">AI Patient Summary</div>
                        {loadingSummary ? <Spinner size="sm" label="Loading patient summary..." /> : <p>{aiSummary}</p>}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
}
