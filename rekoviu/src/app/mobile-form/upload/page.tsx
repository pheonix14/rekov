'use client';

import React, { useState, useRef, useEffect, useCallback, Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import { getApiBase } from '@/services/api';
import { useLanguage } from '@/contexts/LanguageContext';
import { SUPPORTED_LANGUAGES, type Language } from '@/data/i18n';
import { getMobileFormCopy } from '@/data/mobileFormI18n';

type DocTypeId = 'prescription' | 'insurance' | 'id_proof' | 'lab_report' | 'xray' | 'other';

const DOC_TYPE_IDS: DocTypeId[] = [
  'prescription',
  'insurance',
  'id_proof',
  'lab_report',
  'xray',
  'other',
];

function DocTypeSvg({ docType, color = '#D91636' }: { docType: string; color?: string }) {
  const props = {
    width: 18,
    height: 18,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: color,
    strokeWidth: 2,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
  };
  switch (docType) {
    case 'prescription':
      return (
        <svg {...props}>
          <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
          <polyline points="14 2 14 8 20 8" />
          <line x1="12" y1="12" x2="12" y2="18" />
          <line x1="9" y1="15" x2="15" y2="15" />
        </svg>
      );
    case 'insurance':
      return (
        <svg {...props}>
          <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
          <polyline points="9 12 11 14 15 10" />
        </svg>
      );
    case 'id_proof':
      return (
        <svg {...props}>
          <rect x="2" y="5" width="20" height="14" rx="2" />
          <circle cx="8" cy="12" r="2.2" />
          <line x1="13" y1="10" x2="19" y2="10" />
          <line x1="13" y1="14" x2="18" y2="14" />
        </svg>
      );
    case 'lab_report':
      return (
        <svg {...props}>
          <path d="M9 3h6M10 3v5l-4.5 9a2 2 0 0 0 1.8 3h9.4a2 2 0 0 0 1.8-3L14 8V3" />
          <line x1="8" y1="14" x2="16" y2="14" />
        </svg>
      );
    case 'xray':
      return (
        <svg {...props}>
          <rect x="4" y="3" width="16" height="18" rx="2" />
          <line x1="12" y1="7" x2="12" y2="17" />
          <path d="M8 9h8M7 13h10M9 17h6" />
        </svg>
      );
    default:
      return (
        <svg {...props}>
          <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
          <polyline points="14 2 14 8 20 8" />
        </svg>
      );
  }
}

interface UploadedDoc {
  name: string;
  url: string;
  download_url?: string;
  type: string;
}

function UploadContent() {
  const searchParams = useSearchParams();
  const sessionId = (searchParams?.get('session') || '').trim();
  const fileRef = useRef<HTMLInputElement>(null);
  const { lang, setLang } = useLanguage();
  const copy = getMobileFormCopy(lang);
  const uCopy = copy.upload;

  const [selectedType, setSelectedType] = useState<DocTypeId>('prescription');
  const [uploads, setUploads] = useState<UploadedDoc[]>([]);
  const [uploading, setUploading] = useState(false);
  const [loadingDocs, setLoadingDocs] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [done, setDone] = useState(false);
  const [dragOver, setDragOver] = useState(false);

  const loadExistingDocuments = useCallback(async () => {
    if (!sessionId) return;
    setLoadingDocs(true);
    try {
      const res = await fetch(`${getApiBase()}/sessions/${encodeURIComponent(sessionId)}/documents`, {
        cache: 'no-store',
      });
      if (!res.ok) return;
      const data = await res.json();
      if (Array.isArray(data?.documents)) {
        setUploads(
          data.documents.map((d: any) => ({
            name: String(d.name || 'Document'),
            url: String(d.url || ''),
            download_url: d.download_url ? String(d.download_url) : undefined,
            type: String(d.type || 'other'),
          }))
        );
      }
    } catch {
      // Keep page usable even if initial hydrate fails
    } finally {
      setLoadingDocs(false);
    }
  }, [sessionId]);

  useEffect(() => {
    void loadExistingDocuments();
  }, [loadExistingDocuments]);

  const uploadFiles = async (fileList: FileList | File[]) => {
    if (!sessionId) {
      setErrorMsg(uCopy.missingSession);
      return;
    }
    const files = Array.from(fileList);
    if (files.length === 0) return;

    setUploading(true);
    setErrorMsg('');
    const apiBase = getApiBase();
    try {
      for (const file of files) {
        const fd = new FormData();
        fd.append('file', file);
        fd.append('doc_type', selectedType);
        const res = await fetch(`${apiBase}/sessions/${encodeURIComponent(sessionId)}/upload`, {
          method: 'POST',
          body: fd,
        });
        if (!res.ok) {
          let detail = `Upload failed (HTTP ${res.status})`;
          try {
            const errJson = await res.json();
            if (errJson?.detail) detail = String(errJson.detail);
          } catch {
            // ignore non-json error
          }
          throw new Error(detail);
        }
        const data = await res.json();
        setUploads((prev) => [
          ...prev,
          {
            name: String(data.name || file.name),
            url: String(data.url || ''),
            download_url: data.download_url ? String(data.download_url) : undefined,
            type: String(data.type || selectedType),
          },
        ]);
      }
    } catch (e: any) {
      setErrorMsg(e?.message || 'Upload failed. Please try again.');
    } finally {
      setUploading(false);
    }
  };

  const handleDeleteDoc = async (docName: string) => {
    if (!sessionId || !docName) return;
    setErrorMsg('');
    try {
      const res = await fetch(
        `${getApiBase()}/sessions/${encodeURIComponent(sessionId)}/documents/${encodeURIComponent(docName)}`,
        { method: 'DELETE' }
      );
      if (!res.ok) throw new Error('Could not remove document');
      setUploads((prev) => prev.filter((d) => d.name !== docName));
    } catch (e: any) {
      setErrorMsg(e?.message || 'Failed to remove document');
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      void uploadFiles(e.target.files);
    }
    e.target.value = '';
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      void uploadFiles(e.dataTransfer.files);
    }
  };

  if (done) {
    return (
      <div
        data-no-translate="true"
        style={{
          minHeight: '100vh',
          background: '#0a0a0f',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          padding: 24,
          textAlign: 'center',
        }}
      >
        <div
          style={{
            width: 82,
            height: 82,
            borderRadius: '50%',
            background: '#30d158',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            marginBottom: 20,
            color: '#fff',
            boxShadow: '0 0 28px rgba(48,209,88,0.45)',
          }}
        >
          <svg width="42" height="42" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
            <polyline points="20 6 9 17 4 12" />
          </svg>
        </div>
        <h1 style={{ fontFamily: "'Bebas Neue'", fontSize: 40, color: '#30d158', letterSpacing: '.06em', marginBottom: 8 }}>
          {uCopy.doneTitle}
        </h1>
        <p style={{ fontFamily: "'Space Grotesk'", color: '#aaa', fontSize: 16, maxWidth: 320, lineHeight: 1.6, marginBottom: 24 }}>
          {uCopy.doneDesc}
        </p>
        {uploads.length > 0 && (
          <div
            style={{
              background: 'rgba(48,209,88,0.08)',
              border: '1px solid rgba(48,209,88,0.3)',
              borderRadius: 12,
              padding: '12px 20px',
              marginBottom: 24,
            }}
          >
            <p style={{ fontFamily: "'Space Grotesk'", color: '#30d158', fontSize: 13, fontWeight: 700, margin: 0 }}>
              {uCopy.uploadedCount}: {uploads.length}
            </p>
          </div>
        )}
        <p style={{ fontFamily: "'Space Grotesk'", color: '#666', fontSize: 12 }}>
          You may close this tab.
        </p>
      </div>
    );
  }

  return (
    <div data-no-translate="true" style={{ minHeight: '100vh', background: '#0a0a0f', color: '#fff', overflowY: 'auto' }}>
      {/* Header */}
      <div
        style={{
          background: 'linear-gradient(135deg, #1a1a2e 0%, #16213e 100%)',
          borderBottom: '1px solid rgba(255,255,255,0.08)',
          padding: '22px 20px 18px',
          textAlign: 'center',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'flex-end', maxWidth: 500, margin: '0 auto 8px' }}>
          <select
            aria-label="Language Selector"
            value={lang}
            onChange={(e) => setLang(e.target.value as Language)}
            style={{
              background: '#1c1c28',
              color: '#fff',
              border: '1px solid rgba(255,255,255,0.2)',
              borderRadius: 8,
              padding: '5px 9px',
              fontFamily: "'Space Grotesk'",
              fontSize: 11,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            {SUPPORTED_LANGUAGES.map((l) => (
              <option key={l.code} value={l.code}>
                {l.selectLabel}
              </option>
            ))}
          </select>
        </div>

        <div
          style={{
            width: 48,
            height: 48,
            borderRadius: 14,
            background: 'rgba(217,22,54,0.16)',
            border: '1px solid rgba(217,22,54,0.4)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            margin: '0 auto 10px',
            color: '#ff6b7f',
          }}
        >
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
          </svg>
        </div>
        <h1 style={{ fontFamily: "'Bebas Neue'", fontSize: 28, letterSpacing: '.08em', margin: '0 0 4px', color: '#fff' }}>
          {uCopy.title}
        </h1>
        <p style={{ fontFamily: "'Space Grotesk'", fontSize: 12, color: '#aaa', margin: 0 }}>
          {uCopy.subtitle}
        </p>
      </div>

      <div style={{ padding: '24px 20px', maxWidth: 500, margin: '0 auto' }}>
        {!sessionId && (
          <div
            style={{
              marginBottom: 16,
              padding: '14px 16px',
              borderRadius: 12,
              background: 'rgba(217, 22, 54, 0.14)',
              border: '1px solid rgba(217, 22, 54, 0.45)',
              color: '#ff8a9e',
              fontFamily: "'Space Grotesk'",
              fontSize: 13,
              lineHeight: 1.5,
            }}
          >
            {uCopy.missingSession}
          </div>
        )}

        {errorMsg && (
          <div
            style={{
              marginBottom: 16,
              padding: '12px 14px',
              borderRadius: 12,
              background: 'rgba(255, 69, 58, 0.14)',
              border: '1px solid rgba(255, 69, 58, 0.45)',
              color: '#ff8a9e',
              fontFamily: "'Space Grotesk'",
              fontSize: 13,
            }}
          >
            {errorMsg}
          </div>
        )}

        {/* Document Type Selector */}
        <div style={{ marginBottom: 20 }}>
          <p
            style={{
              fontFamily: "'Space Grotesk'",
              fontSize: 12,
              color: '#aaa',
              fontWeight: 700,
              letterSpacing: '.08em',
              textTransform: 'uppercase',
              marginBottom: 12,
            }}
          >
            {uCopy.docTypeLabel}
          </p>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
            {DOC_TYPE_IDS.map((id) => {
              const active = selectedType === id;
              return (
                <button
                  type="button"
                  key={id}
                  onClick={() => setSelectedType(id)}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    padding: '10px 12px',
                    border: `1px solid ${active ? '#D91636' : 'rgba(255,255,255,0.1)'}`,
                    background: active ? 'rgba(217,22,54,0.14)' : 'rgba(255,255,255,0.03)',
                    borderRadius: 10,
                    color: active ? '#fff' : '#bbb',
                    fontFamily: "'Space Grotesk'",
                    fontSize: 12,
                    fontWeight: 700,
                    cursor: 'pointer',
                    textAlign: 'left',
                    transition: 'all 0.15s',
                  }}
                >
                  <DocTypeSvg docType={id} color={active ? '#ff6b7f' : '#888'} />
                  <span>{uCopy.docTypes[id]}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Drop Zone */}
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={handleDrop}
          onClick={() => !uploading && sessionId && fileRef.current?.click()}
          style={{
            border: `2px dashed ${dragOver ? '#D91636' : uploading ? '#30d158' : 'rgba(255,255,255,0.18)'}`,
            borderRadius: 16,
            padding: '34px 20px',
            textAlign: 'center',
            background: dragOver ? 'rgba(217,22,54,0.06)' : 'rgba(255,255,255,0.02)',
            cursor: !sessionId ? 'not-allowed' : uploading ? 'wait' : 'pointer',
            opacity: !sessionId ? 0.55 : 1,
            transition: 'all 0.2s',
            marginBottom: 20,
          }}
        >
          <input
            ref={fileRef}
            type="file"
            multiple
            accept="image/*,application/pdf,.pdf,.jpg,.jpeg,.png,.heic,.webp,.txt,.doc,.docx"
            onChange={handleFileChange}
            style={{ display: 'none' }}
          />
          {uploading ? (
            <>
              <div style={{ display: 'flex', justifyContent: 'center', marginBottom: 10, color: '#30d158' }}>
                <svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                  <circle cx="12" cy="12" r="10" />
                  <polyline points="12 6 12 12 16 14" />
                </svg>
              </div>
              <p style={{ fontFamily: "'Space Grotesk'", color: '#30d158', fontWeight: 700, fontSize: 15 }}>
                {uCopy.uploading}
              </p>
            </>
          ) : (
            <>
              <div style={{ display: 'flex', justifyContent: 'center', marginBottom: 10, color: '#ccc' }}>
                <svg width="38" height="38" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z" />
                  <circle cx="12" cy="13" r="4" />
                </svg>
              </div>
              <p style={{ fontFamily: "'Space Grotesk'", color: '#ddd', fontWeight: 700, fontSize: 15, marginBottom: 4 }}>
                {uCopy.chooseFile}
              </p>
              <p style={{ fontFamily: "'Space Grotesk'", color: '#777', fontSize: 12 }}>
                {uCopy.chooseHint}
              </p>
            </>
          )}
        </div>

        {/* Uploaded List */}
        {(uploads.length > 0 || loadingDocs) && (
          <div style={{ marginBottom: 20 }}>
            <p
              style={{
                fontFamily: "'Space Grotesk'",
                fontSize: 12,
                color: '#aaa',
                fontWeight: 700,
                letterSpacing: '.08em',
                textTransform: 'uppercase',
                marginBottom: 10,
              }}
            >
              {loadingDocs && uploads.length === 0 ? uCopy.syncing : `${uCopy.uploadedCount} (${uploads.length})`}
            </p>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {uploads.map((doc, i) => (
                <div
                  key={`${doc.name}-${i}`}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 12,
                    padding: '12px 14px',
                    background: 'rgba(48,209,88,0.06)',
                    border: '1px solid rgba(48,209,88,0.22)',
                    borderRadius: 10,
                  }}
                >
                  <div
                    style={{
                      width: 34,
                      height: 34,
                      borderRadius: 8,
                      background: 'rgba(48,209,88,0.12)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      flexShrink: 0,
                    }}
                  >
                    <DocTypeSvg docType={doc.type} color="#30d158" />
                  </div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div
                      style={{
                        fontFamily: "'Space Grotesk'",
                        fontSize: 13,
                        color: '#fff',
                        fontWeight: 600,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {doc.name}
                    </div>
                    <div style={{ fontFamily: "'Space Grotesk'", fontSize: 11, color: '#999', textTransform: 'uppercase' }}>
                      {doc.type.replace(/_/g, ' ')}
                    </div>
                  </div>
                  <span style={{ color: '#30d158', display: 'flex', alignItems: 'center' }} aria-label="Uploaded">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round">
                      <polyline points="20 6 9 17 4 12" />
                    </svg>
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleDeleteDoc(doc.name)}
                    style={{
                      padding: '4px 8px',
                      borderRadius: 6,
                      background: 'rgba(255, 80, 80, 0.14)',
                      border: '1px solid rgba(255, 80, 80, 0.35)',
                      color: '#ff8a9e',
                      fontFamily: "'Space Grotesk'",
                      fontSize: 11,
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    {uCopy.remove}
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Action Buttons */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <button
            type="button"
            onClick={() => setDone(true)}
            style={{
              padding: '16px',
              background: '#30d158',
              color: '#000',
              border: 'none',
              borderRadius: 14,
              fontFamily: "'Space Grotesk'",
              fontSize: 16,
              fontWeight: 700,
              cursor: 'pointer',
              letterSpacing: '.03em',
              boxShadow: '0 6px 20px rgba(48,209,88,0.3)',
            }}
          >
            {uploads.length > 0 ? `${uCopy.doneBtnPrefix} (${uploads.length})` : uCopy.skipBtn}
          </button>

          <p style={{ fontFamily: "'Space Grotesk'", fontSize: 11, color: '#666', textAlign: 'center', lineHeight: 1.5 }}>
            {uCopy.privacyNote}
          </p>
        </div>
      </div>
    </div>
  );
}

export default function UploadPage() {
  return (
    <Suspense
      fallback={
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            minHeight: '100vh',
            background: '#0a0a0f',
          }}
        >
          <span style={{ color: '#666', fontFamily: "'Space Grotesk'" }}>Loading...</span>
        </div>
      }
    >
      <UploadContent />
    </Suspense>
  );
}
