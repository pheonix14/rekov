import { type FC, useCallback, useEffect, useRef, useState } from 'react';
import { Check, Copy, Eye, EyeOff, KeyRound, RefreshCw } from 'lucide-react';
import { Spinner } from '@/components/Spinner';
import { api } from '@/services/api';

interface VaultEntry {
  id: string;
  env_name: string;
  label: string;
  group: 'cloud_db' | 'ai' | 'voice' | 'messaging' | string;
  is_secret: boolean;
  value: string;
  configured: boolean;
}

interface TestState {
  loading?: boolean;
  ok?: boolean;
  detail?: string;
}

type ApiSection = 'all' | 'cloud_db' | 'ai' | 'messaging';

const KEY_DESCRIPTIONS: Record<string, string> = {
  cloud_url: 'Primary REST gateway URL used for multi-desk queue synchronization and cloud storage.',
  cloud_anon_key: 'Publishable client token safe when row-level policies are active.',
  cloud_service_key: 'Elevated backend credential for privileged cloud sync. Never expose on client devices.',
  ai_mode: 'Primary runtime for patient voice & kiosk assistant: Local On-Device, Cloud Inference, or Simple mode.',
  hf_token: 'Inference API bearer token for hosted Qwen cloud models when Cloud Inference mode is selected.',
  openai_api_key: 'Optional OpenAI API key used in the cloud LLM fallback cascade.',
  openai_model: 'Default OpenAI chat completion model identifier (e.g. gpt-4o-mini).',
  groq_api_key: 'High-speed Groq LPU cloud inference key for low-latency voice turns.',
  groq_model: 'Groq model identifier (e.g. llama-3.1-8b-instant).',
  openrouter_api_key: 'OpenRouter API key supporting multi-model Qwen cloud routing.',
  openrouter_model: 'OpenRouter model slug (e.g. qwen/qwen-2.5-7b-instruct).',
  ollama_url: 'Local Ollama HTTP endpoint when running local GGUF/quantized models.',
  ollama_model: 'Installed Ollama model tag (e.g. qwen2.5:3b).',
  elevenlabs_api_key: 'Neural speech synthesis API key for multilingual spoken announcements.',
  elevenlabs_voice_id: 'Voice profile ID used for spoken assistant announcements.',
  waha_enabled: 'Enable automated WhatsApp receipt QR and turn alerts via WAHA gateway.',
  waha_base_url: 'Self-hosted WhatsApp HTTP gateway base URL.',
  waha_api_key: 'Authentication key protecting the WhatsApp HTTP gateway.',
  waha_session: 'Active WhatsApp session name configured in the gateway container.',
  waha_country_code: 'Default country dialing prefix for patient phone normalization (e.g. 91).',
};

const TEST_PROVIDER_FOR_KEY: Record<string, { provider: string; label: string }> = {
  cloud_url: { provider: 'cloud_db', label: 'Test Cloud Gateway' },
  cloud_anon_key: { provider: 'cloud_db', label: 'Test Client Key' },
  hf_token: { provider: 'huggingface', label: 'Verify HF Token' },
  openai_api_key: { provider: 'openai', label: 'Verify OpenAI' },
  groq_api_key: { provider: 'groq', label: 'Verify Groq' },
  openrouter_api_key: { provider: 'openrouter', label: 'Verify OpenRouter' },
  ollama_url: { provider: 'ollama', label: 'Ping Ollama' },
  elevenlabs_api_key: { provider: 'elevenlabs', label: 'Verify Voice API' },
  waha_base_url: { provider: 'waha', label: 'Test WhatsApp' },
};

export const CloudApiKeysPanel: FC = () => {
  const [section, setSection] = useState<ApiSection>('all');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [projectRef, setProjectRef] = useState('local-node');
  const [configPath, setConfigPath] = useState('config.json');
  const [cloudReachable, setCloudReachable] = useState(false);

  const [entries, setEntries] = useState<Record<string, VaultEntry>>({});
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [revealed, setRevealed] = useState<Record<string, boolean>>({});
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [tests, setTests] = useState<Record<string, TestState>>({});
  const [banner, setBanner] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const bannerTimerRef = useRef<number | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (bannerTimerRef.current !== null) window.clearTimeout(bannerTimerRef.current);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  const showBanner = (kind: 'ok' | 'err', text: string) => {
    setBanner({ kind, text });
    if (bannerTimerRef.current !== null) window.clearTimeout(bannerTimerRef.current);
    bannerTimerRef.current = window.setTimeout(() => setBanner(null), 5000);
  };

  const loadVault = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.get('/settings/api-vault');
      const map: Record<string, VaultEntry> = res?.entries || {};
      const nextDrafts: Record<string, string> = {};
      Object.values(map).forEach((item) => {
        nextDrafts[item.id] = item.value ?? '';
      });
      setEntries(map);
      setDrafts(nextDrafts);
      setProjectRef(res?.project_ref || 'local-node');
      setConfigPath(res?.config_path || 'config.json');
      setCloudReachable(Boolean(res?.cloud_reachable));
    } catch (err: any) {
      showBanner('err', err?.message || 'Could not load API keys vault.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadVault();
  }, [loadVault]);

  const dirtyKeys = Object.keys(entries).filter((id) => {
    const item = entries[id];
    if (!item) return false;
    if (item.is_secret && item.id !== 'hf_token') {
      return (drafts[id] ?? '').trim().length > 0;
    }
    return (drafts[id] ?? '') !== (item.value ?? '');
  });

  const handleSaveUpdates = async (subsetIds?: string[]) => {
    const keysToSave = subsetIds ? subsetIds : dirtyKeys;
    if (keysToSave.length === 0) return;
    setSaving(true);
    try {
      const updates: Record<string, string> = {};
      keysToSave.forEach((id) => {
        updates[id] = drafts[id] ?? '';
      });
      const res = await api.put('/settings/api-vault', { updates });
      const map: Record<string, VaultEntry> = res?.vault?.entries || {};
      if (Object.keys(map).length > 0) {
        setEntries(map);
        const nextDrafts: Record<string, string> = {};
        Object.values(map).forEach((item) => {
          nextDrafts[item.id] = item.value ?? '';
        });
        setDrafts(nextDrafts);
        setCloudReachable(Boolean(res?.vault?.cloud_reachable));
      }
      if (updates.ai_mode) {
        try {
          localStorage.setItem('MediVERSE_ai_mode', updates.ai_mode);
        } catch {}
      }
      showBanner('ok', `Saved ${keysToSave.length} setting${keysToSave.length > 1 ? 's' : ''} to server config.`);
      window.dispatchEvent(new CustomEvent('receptionist-db-mutated'));
    } catch (err: any) {
      showBanner('err', err?.message || 'Failed to save API credentials');
    } finally {
      setSaving(false);
    }
  };

  const handleCopy = async (id: string) => {
    const val = drafts[id] ?? entries[id]?.value ?? '';
    if (!val) return;
    try {
      await navigator.clipboard.writeText(val);
      setCopiedId(id);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopiedId((curr) => (curr === id ? null : curr)), 1600);
    } catch {}
  };

  const handleTest = async (id: string) => {
    const testMeta = TEST_PROVIDER_FOR_KEY[id];
    if (!testMeta) return;
    setTests((prev) => ({ ...prev, [id]: { loading: true } }));
    try {
      const payload: any = { provider: testMeta.provider };
      if (testMeta.provider === 'cloud_db') {
        payload.url = drafts.cloud_url ?? '';
        payload.value = drafts.cloud_anon_key ?? '';
      } else if (testMeta.provider === 'ollama') {
        payload.url = drafts.ollama_url ?? '';
      } else {
        payload.value = drafts[id] ?? '';
      }
      const res = await api.post('/settings/api-vault/test', payload);
      setTests((prev) => ({
        ...prev,
        [id]: { loading: false, ok: Boolean(res?.ok), detail: res?.detail || (res?.ok ? 'Connected' : 'Verification failed') },
      }));
      if (testMeta.provider === 'cloud_db') {
        setCloudReachable(Boolean(res?.ok));
      }
    } catch (err: any) {
      setTests((prev) => ({
        ...prev,
        [id]: { loading: false, ok: false, detail: err?.message || 'Test request failed' },
      }));
    }
  };

  const entryList = Object.values(entries).filter((item) => {
    if (section !== 'all') {
      if (section === 'messaging' && item.group !== 'voice' && item.group !== 'messaging') return false;
      if (section !== 'messaging' && item.group !== section) return false;
    }
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      return (
        item.label.toLowerCase().includes(q) ||
        item.env_name.toLowerCase().includes(q) ||
        (KEY_DESCRIPTIONS[item.id] || '').toLowerCase().includes(q)
      );
    }
    return true;
  });

  const configuredCount = Object.values(entries).filter((e) => e.configured).length;

  const renderSectionGroup = (title: string, subtitle: string, items: VaultEntry[]) => {
    if (items.length === 0) return null;
    return (
      <section className="rmd-card" style={{ padding: 0, overflow: 'hidden' }}>
        <div
          style={{
            padding: '14px 18px',
            borderBottom: '1px solid var(--md-outline)',
            background: 'var(--md-surface-rail)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 10,
          }}
        >
          <div>
            <h3 className="rmd-section-heading">{title}</h3>
            <p className="rmd-muted" style={{ marginTop: 2 }}>{subtitle}</p>
          </div>
          <span className="rmd-badge rmd-badge-green rmd-num">
            {items.filter((i) => i.configured).length} / {items.length} Active
          </span>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column' }}>
          {items.map((item, idx) => {
            const draftVal = drafts[item.id] ?? '';
            const isHiddenSecret = item.is_secret && item.id !== 'hf_token';
            const isDirty = isHiddenSecret ? draftVal.trim().length > 0 : draftVal !== (item.value ?? '');
            const canRevealSecret = !item.is_secret || item.id === 'hf_token';
            const isShown = !item.is_secret || (item.id === 'hf_token' && Boolean(revealed[item.id]));
            const testMeta = TEST_PROVIDER_FOR_KEY[item.id];
            const testResult = tests[item.id];

            return (
              <div
                key={item.id}
                style={{
                  padding: '16px 18px',
                  borderBottom: idx === items.length - 1 ? 'none' : '1px solid var(--md-outline)',
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))',
                  gap: 16,
                  alignItems: 'start',
                }}
              >
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <span style={{ fontWeight: 600 }}>{item.label}</span>
                    <span className={`rmd-badge ${item.configured ? 'rmd-badge-green' : 'rmd-badge-muted'}`}>
                      {item.configured ? 'Configured' : 'Empty'}
                    </span>
                  </div>
                  <div className="rmd-mono rmd-muted" style={{ fontSize: 11.5, marginTop: 4 }}>
                    {item.env_name}
                  </div>
                  <p className="rmd-muted" style={{ marginTop: 6, fontSize: 12 }}>
                    {KEY_DESCRIPTIONS[item.id] || ''}
                  </p>
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {item.id === 'ai_mode' ? (
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                      {[
                        { val: 'local', title: 'Local On-Device Qwen' },
                        { val: 'huggingface', title: 'Cloud Inference Router' },
                        { val: 'simple', title: 'Simple Mode' },
                      ].map((m) => (
                        <button
                          key={m.val}
                          type="button"
                          onClick={() => setDrafts((prev) => ({ ...prev, ai_mode: m.val }))}
                          className={`rmd-btn rmd-btn-sm ${draftVal === m.val ? 'rmd-btn-primary' : ''}`}
                        >
                          {m.title}
                        </button>
                      ))}
                    </div>
                  ) : item.id === 'waha_enabled' ? (
                    <div>
                      <button
                        type="button"
                        onClick={() =>
                          setDrafts((prev) => ({
                            ...prev,
                            waha_enabled: draftVal === 'true' ? 'false' : 'true',
                          }))
                        }
                        className={`rmd-btn rmd-btn-sm ${draftVal === 'true' ? 'rmd-btn-primary' : ''}`}
                      >
                        {draftVal === 'true' ? 'Enabled — Auto QR Alerts' : 'Disabled'}
                      </button>
                    </div>
                  ) : (
                    <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                      <input
                        type={isShown ? 'text' : 'password'}
                        className="rmd-input rmd-mono"
                        value={draftVal}
                        autoComplete="off"
                        onChange={(e) => {
                          const v = e.target.value;
                          setDrafts((prev) => ({ ...prev, [item.id]: v }));
                        }}
                        placeholder={
                          isHiddenSecret && item.configured
                            ? 'Configured & hidden — type new key to replace'
                            : `Enter ${item.label}...`
                        }
                      />
                      {item.is_secret && item.id === 'hf_token' && (
                        <button
                          type="button"
                          className="rmd-icon-btn"
                          onClick={() => setRevealed((prev) => ({ ...prev, [item.id]: !prev[item.id] }))}
                          title={isShown ? 'Hide token' : 'Reveal token'}
                        >
                          {isShown ? <EyeOff size={14} strokeWidth={1.6} /> : <Eye size={14} strokeWidth={1.6} />}
                        </button>
                      )}
                      {canRevealSecret && (
                        <button
                          type="button"
                          className="rmd-icon-btn"
                          disabled={!draftVal}
                          onClick={() => handleCopy(item.id)}
                          title="Copy value"
                        >
                          {copiedId === item.id ? <Check size={14} strokeWidth={1.7} /> : <Copy size={14} strokeWidth={1.6} />}
                        </button>
                      )}
                    </div>
                  )}

                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    {isDirty && (
                      <>
                        <button
                          type="button"
                          disabled={saving}
                          onClick={() => handleSaveUpdates([item.id])}
                          className="rmd-btn rmd-btn-sm rmd-btn-primary"
                        >
                          Save key
                        </button>
                        <button
                          type="button"
                          onClick={() => setDrafts((prev) => ({ ...prev, [item.id]: item.value ?? '' }))}
                          className="rmd-btn rmd-btn-sm"
                        >
                          Discard
                        </button>
                      </>
                    )}

                    {draftVal && !['ai_mode', 'waha_enabled'].includes(item.id) && (
                      <button
                        type="button"
                        onClick={() => setDrafts((prev) => ({ ...prev, [item.id]: '' }))}
                        className="rmd-btn rmd-btn-sm rmd-btn-subtle"
                      >
                        Clear draft
                      </button>
                    )}

                    {testMeta && (
                      <button
                        type="button"
                        disabled={Boolean(testResult?.loading)}
                        onClick={() => handleTest(item.id)}
                        className="rmd-btn rmd-btn-sm"
                      >
                        {testResult?.loading && <Spinner size="xs" label="Testing key" />}
                        <span>{testResult?.loading ? 'Testing...' : testMeta.label}</span>
                      </button>
                    )}

                    {testResult && !testResult.loading && (
                      <span className={`rmd-badge ${testResult.ok ? 'rmd-badge-green' : 'rmd-badge-muted'}`}>
                        {testResult.ok ? 'OK:' : '[ERR]'} {testResult.detail}
                      </span>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </section>
    );
  };

  const cloudItems = entryList.filter((i) => i.group === 'cloud_db');
  const aiItems = entryList.filter((i) => i.group === 'ai');
  const msgItems = entryList.filter((i) => i.group === 'voice' || i.group === 'messaging');

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="rmd-card" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <KeyRound size={17} strokeWidth={1.7} style={{ color: 'var(--md-on-primary-container)' }} />
            <h2 className="rmd-page-heading">Cloud API &amp; Secret Vault</h2>
            <span className={`rmd-badge ${cloudReachable ? 'rmd-badge-green' : 'rmd-badge-muted'}`}>
              {cloudReachable ? 'Cloud Reachable' : 'Local Config'}
            </span>
          </div>
          <p className="rmd-muted" style={{ marginTop: 4 }}>
            Node <span className="rmd-mono">{projectRef}</span> · <span className="rmd-mono">{configPath}</span> · {configuredCount} configured
          </p>
        </div>

        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <input
            type="text"
            className="rmd-input"
            style={{ width: 200 }}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter keys..."
          />
          <button type="button" onClick={loadVault} disabled={loading} className="rmd-btn rmd-btn-sm">
            {loading ? <Spinner size="xs" label="Refreshing keys" /> : <RefreshCw size={13} strokeWidth={1.7} />}
            <span>{loading ? 'Loading...' : 'Refresh'}</span>
          </button>
          <button
            type="button"
            disabled={saving || dirtyKeys.length === 0}
            onClick={() => handleSaveUpdates()}
            className={`rmd-btn rmd-btn-sm ${dirtyKeys.length > 0 ? 'rmd-btn-primary' : ''}`}
          >
            {saving && <Spinner size="xs" label="Saving credentials" />}
            <span>{saving ? 'Saving...' : dirtyKeys.length > 0 ? `Save ${dirtyKeys.length} change(s)` : 'Saved'}</span>
          </button>
        </div>
      </div>

      {banner && (
        <div className={`rmd-banner ${banner.kind === 'ok' ? 'rmd-banner-ok' : 'rmd-banner-err'}`}>
          {banner.kind === 'err' ? `[ERR] ${banner.text}` : banner.text}
        </div>
      )}

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {(
          [
            { id: 'all', label: 'All Keys' },
            { id: 'cloud_db', label: 'Project & Cloud' },
            { id: 'ai', label: 'AI & Models' },
            { id: 'messaging', label: 'Voice & Messaging' },
          ] as const
        ).map((nav) => (
          <button
            key={nav.id}
            type="button"
            onClick={() => setSection(nav.id)}
            className={`rmd-btn rmd-btn-sm ${section === nav.id ? 'rmd-btn-primary' : ''}`}
          >
            {nav.label}
          </button>
        ))}
      </div>

      {loading ? (
        <div className="rmd-card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="rmd-card-elevated" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div className="rmd-skeleton" style={{ width: '34%' }} />
              <div className="rmd-skeleton" style={{ width: '78%', height: 12 }} />
            </div>
          ))}
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          {renderSectionGroup(
            'Project URL & Cloud Keys',
            'Gateway URL and service authentication keys for real-time hospital cloud sync.',
            cloudItems,
          )}
          {renderSectionGroup(
            'AI & Model Keys',
            'Cloud inference tokens and local runtime bindings used by Voice AI & Ask Assistant.',
            aiItems,
          )}
          {renderSectionGroup(
            'Speech Synthesis & WhatsApp Messaging',
            'Voice generation and automated ticket delivery credentials.',
            msgItems,
          )}
          {entryList.length === 0 && (
            <div className="rmd-empty">
              <div style={{ fontWeight: 600 }}>No matching vault keys</div>
              <p className="rmd-muted">Adjust your filter query or section tab to view persisted keys.</p>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
