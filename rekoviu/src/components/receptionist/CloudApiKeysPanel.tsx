'use client';

import React, { useEffect, useState, useCallback } from 'react';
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
  cloud_url: 'Primary REST & realtime gateway endpoint used for multi-desk queue synchronization and cloud storage.',
  cloud_anon_key: 'Client-side publishable token safe to pass from kiosk & browser sessions when row-level policies are active.',
  cloud_service_key: 'Elevated backend admin credential for privileged cloud writes & reading rekov_keys. Keep in Render Secrets only.',
  ai_mode: 'Select primary runtime for patient voice & kiosk assistant (stored in Supabase rekov_keys).',
  remote_llm_url: 'Base URL of your external Qwen llama.cpp/Ollama server (e.g. free 16GB HF Space running hf_qwen_space — zero Render RAM).',
  remote_llm_model: 'Model identifier served at REMOTE_LLM_URL (e.g. qwen2.5-3b-instruct).',
  remote_llm_api_key: 'Optional Bearer API key protecting your external REMOTE_LLM_URL server (stored in Supabase rekov_keys).',
  hf_token: 'Inference API bearer token for hosted Qwen cloud models (stored in Supabase rekov_keys).',
  openai_api_key: 'Optional OpenAI API key used in the cloud LLM fallback cascade (stored in Supabase rekov_keys).',
  openai_model: 'Default OpenAI chat completion model identifier (stored in Supabase rekov_keys).',
  groq_api_key: 'Cardless free high-speed Groq LPU cloud inference key (stored in Supabase rekov_keys).',
  groq_model: 'Groq model identifier (default llama-3.1-8b-instant, stored in Supabase rekov_keys).',
  gemini_api_key: 'Cardless free Google AI Studio Gemini API key for cloud LLM cascade (stored in Supabase rekov_keys).',
  gemini_model: 'Google Gemini model identifier (default gemini-2.5-flash, stored in Supabase rekov_keys).',
  nvidia_api_key: 'Cardless free NVIDIA NIM developer API key supporting Qwen 2.5 / Llama (stored in Supabase rekov_keys).',
  nvidia_model: 'NVIDIA NIM model identifier (default qwen/qwen2.5-7b-instruct, stored in Supabase rekov_keys).',
  sambanova_api_key: 'Cardless free SambaNova Cloud API key supporting Qwen / Llama (stored in Supabase rekov_keys).',
  sambanova_model: 'SambaNova Cloud model identifier (default Meta-Llama-3.3-70B-Instruct, stored in Supabase rekov_keys).',
  cloudflare_api_token: 'Cardless free Cloudflare Workers AI token (10,000 free neurons/day, stored in Supabase rekov_keys).',
  cloudflare_account_id: 'Cloudflare 32-char Account ID paired with CLOUDFLARE_API_TOKEN (stored in Supabase rekov_keys).',
  cloudflare_model: 'Cloudflare Workers AI model slug (default @cf/qwen/qwen2.5-7b-instruct-fp8, stored in Supabase rekov_keys).',
  cohere_api_key: 'Cardless free Cohere API key for fallback cloud chat completions (stored in Supabase rekov_keys).',
  cohere_model: 'Cohere model identifier (default command-r-08-2024, stored in Supabase rekov_keys).',
  openrouter_api_key: 'OpenRouter API key supporting free :free / openrouter/free Qwen routing (stored in Supabase rekov_keys).',
  openrouter_model: 'OpenRouter model slug (default openrouter/free, stored in Supabase rekov_keys).',
  ollama_url: 'Local Ollama HTTP endpoint if running local GGUF/quantized models (stored in Supabase rekov_keys).',
  ollama_model: 'Installed Ollama model tag (stored in Supabase rekov_keys).',
  elevenlabs_api_key: 'Neural speech synthesis API key (stored in Supabase rekov_keys).',
  elevenlabs_voice_id: 'Voice profile ID used for spoken assistant announcements (stored in Supabase rekov_keys).',
  telegram_bot_token: 'Telegram BotFather token (stored in Supabase rekov_keys — no need for Render Secrets).',
  wasender_api_key: 'WaSender primary WhatsApp API key (stored in Supabase rekov_keys).',
  wasender_api_key_backup: 'Optional backup WaSender API key (stored in Supabase rekov_keys).',
  whatsapp_bot_phone: 'Business WhatsApp number shown in Home QR links (stored in Supabase rekov_keys).',
  waha_enabled: 'Enable automated WhatsApp receipt QR and turn alerts via messaging gateway (stored in Supabase rekov_keys).',
  waha_base_url: 'Self-hosted WhatsApp HTTP gateway base URL.',
  waha_api_key: 'Authentication key protecting the WhatsApp HTTP gateway.',
  waha_session: 'Active WhatsApp session name configured in the gateway container.',
  waha_country_code: 'Default country dialing prefix for patient phone normalization (e.g. 91).',
};

const TEST_PROVIDER_FOR_KEY: Record<string, { provider: string; label: string }> = {
  cloud_url: { provider: 'cloud_db', label: 'Test Cloud Gateway' },
  cloud_anon_key: { provider: 'cloud_db', label: 'Test Client Key' },
  hf_token: { provider: 'huggingface', label: 'Verify HF Token' },
  remote_llm_url: { provider: 'remote_llm', label: 'Ping Remote Qwen' },
  openai_api_key: { provider: 'openai', label: 'Verify OpenAI' },
  groq_api_key: { provider: 'groq', label: 'Verify Groq' },
  gemini_api_key: { provider: 'gemini', label: 'Verify Gemini' },
  nvidia_api_key: { provider: 'nvidia', label: 'Verify NVIDIA' },
  sambanova_api_key: { provider: 'sambanova', label: 'Verify SambaNova' },
  cloudflare_api_token: { provider: 'cloudflare', label: 'Verify Cloudflare' },
  cohere_api_key: { provider: 'cohere', label: 'Verify Cohere' },
  openrouter_api_key: { provider: 'openrouter', label: 'Verify OpenRouter' },
  ollama_url: { provider: 'ollama', label: 'Ping Ollama' },
  elevenlabs_api_key: { provider: 'elevenlabs', label: 'Verify Voice API' },
  waha_base_url: { provider: 'waha', label: 'Test WhatsApp' },
};

export const CloudApiKeysPanel: React.FC = () => {
  const [section, setSection] = useState<ApiSection>('all');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [projectRef, setProjectRef] = useState('rekov-cloud');
  const [configPath, setConfigPath] = useState('config.json');
  const [cloudReachable, setCloudReachable] = useState(false);

  const [entries, setEntries] = useState<Record<string, VaultEntry>>(() => DEFAULT_VAULT_PLACEHOLDERS);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [revealed, setRevealed] = useState<Record<string, boolean>>({});
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [tests, setTests] = useState<Record<string, TestState>>({});
  const [banner, setBanner] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const showBanner = (kind: 'ok' | 'err', text: string) => {
    setBanner({ kind, text });
    setTimeout(() => setBanner(null), 5000);
  };

const PLACEHOLDER_HINTS: Record<string, string> = {
  cloud_url: 'https://your-project.supabase.co',
  cloud_key: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...',
  hf_token: 'hf_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx',
  remote_llm_url: 'https://your-hf-space.hf.space',
  remote_llm_model: 'qwen2.5-3b-instruct',
  groq_api_key: 'gsk_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx',
  gemini_api_key: 'AIzaSyxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx',
  gemini_model: 'gemini-2.5-flash',
  nvidia_api_key: 'nvapi-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx',
  nvidia_model: 'qwen/qwen2.5-7b-instruct',
  sambanova_api_key: 'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx',
  sambanova_model: 'Meta-Llama-3.3-70B-Instruct',
  cloudflare_api_token: 'xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx',
  cloudflare_account_id: '32-char Cloudflare Account ID',
  cloudflare_model: '@cf/qwen/qwen2.5-7b-instruct-fp8',
  cohere_api_key: 'xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx',
  cohere_model: 'command-r-08-2024',
  openrouter_model: 'openrouter/free',
  openai_api_key: 'sk-proj-xxxxxxxxxxxxxxxxxxxxxxxxxxxx',
  telegram_bot_token: '123456789:AAHxxxxxxxxxxxxxxxxxxxxxxxx',
  wasender_api_key: 'wasender_primary_key (or comma-separated backup keys)',
  wasender_api_key_backup: 'Enter optional backup WaSender key...',
  whatsapp_token: 'EAAGxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx',
  whatsapp_phone_id: '109876543210987',
};

const DEFAULT_VAULT_PLACEHOLDERS: Record<string, VaultEntry> = {
  cloud_url: { id: 'cloud_url', label: 'Supabase Project URL', env_name: 'SUPABASE_URL', group: 'cloud', is_secret: false, value: '', configured: false },
  cloud_key: { id: 'cloud_key', label: 'Supabase Service / Anon Key', env_name: 'SUPABASE_KEY', group: 'cloud', is_secret: true, value: '', configured: false },
  hf_token: { id: 'hf_token', label: 'Qwen / HuggingFace Token', env_name: 'HF_TOKEN', group: 'ai', is_secret: true, value: '', configured: false },
  remote_llm_url: { id: 'remote_llm_url', label: 'Remote Qwen Server / Free HF Space URL', env_name: 'REMOTE_LLM_URL', group: 'ai', is_secret: false, value: '', configured: false },
  remote_llm_model: { id: 'remote_llm_model', label: 'Remote Qwen Model Name', env_name: 'REMOTE_LLM_MODEL', group: 'ai', is_secret: false, value: '', configured: false },
  remote_llm_api_key: { id: 'remote_llm_api_key', label: 'Remote Qwen Optional Bearer Key', env_name: 'REMOTE_LLM_API_KEY', group: 'ai', is_secret: true, value: '', configured: false },
  groq_api_key: { id: 'groq_api_key', label: 'Groq API Key (Cardless Free LPU)', env_name: 'GROQ_API_KEY', group: 'ai', is_secret: true, value: '', configured: false },
  gemini_api_key: { id: 'gemini_api_key', label: 'Google Gemini API Key (Cardless Free)', env_name: 'GEMINI_API_KEY', group: 'ai', is_secret: true, value: '', configured: false },
  gemini_model: { id: 'gemini_model', label: 'Google Gemini Model', env_name: 'GEMINI_MODEL', group: 'ai', is_secret: false, value: '', configured: false },
  nvidia_api_key: { id: 'nvidia_api_key', label: 'NVIDIA NIM API Key (Cardless Free)', env_name: 'NVIDIA_API_KEY', group: 'ai', is_secret: true, value: '', configured: false },
  nvidia_model: { id: 'nvidia_model', label: 'NVIDIA NIM Model', env_name: 'NVIDIA_MODEL', group: 'ai', is_secret: false, value: '', configured: false },
  sambanova_api_key: { id: 'sambanova_api_key', label: 'SambaNova Cloud API Key (Cardless Free)', env_name: 'SAMBANOVA_API_KEY', group: 'ai', is_secret: true, value: '', configured: false },
  cloudflare_api_token: { id: 'cloudflare_api_token', label: 'Cloudflare Workers AI Token (10K Neurons/d)', env_name: 'CLOUDFLARE_API_TOKEN', group: 'ai', is_secret: true, value: '', configured: false },
  cloudflare_account_id: { id: 'cloudflare_account_id', label: 'Cloudflare Account ID', env_name: 'CLOUDFLARE_ACCOUNT_ID', group: 'ai', is_secret: false, value: '', configured: false },
  cohere_api_key: { id: 'cohere_api_key', label: 'Cohere Free Trial API Key', env_name: 'COHERE_API_KEY', group: 'ai', is_secret: true, value: '', configured: false },
  openrouter_api_key: { id: 'openrouter_api_key', label: 'OpenRouter API Key (:free Qwen/Llama)', env_name: 'OPENROUTER_API_KEY', group: 'ai', is_secret: true, value: '', configured: false },
  openai_api_key: { id: 'openai_api_key', label: 'OpenAI API Key', env_name: 'OPENAI_API_KEY', group: 'ai', is_secret: true, value: '', configured: false },
  telegram_bot_token: { id: 'telegram_bot_token', label: 'Telegram Bot Token', env_name: 'TELEGRAM_BOT_TOKEN', group: 'messaging', is_secret: true, value: '', configured: false },
  wasender_api_key: { id: 'wasender_api_key', label: 'WaSender API Key (Primary / Comma-Separated Backups)', env_name: 'WASENDERAPI_KEY', group: 'messaging', is_secret: true, value: '', configured: false },
  wasender_api_key_backup: { id: 'wasender_api_key_backup', label: 'WaSender API Key (2nd Backup)', env_name: 'WASENDER_API_KEY_BACKUP', group: 'messaging', is_secret: true, value: '', configured: false },
  whatsapp_bot_phone: { id: 'whatsapp_bot_phone', label: 'WhatsApp Bot Phone', env_name: 'WHATSAPP_BOT_PHONE', group: 'messaging', is_secret: false, value: '', configured: false },
  whatsapp_token: { id: 'whatsapp_token', label: 'WhatsApp Cloud / WAHA Token', env_name: 'WHATSAPP_TOKEN', group: 'messaging', is_secret: true, value: '', configured: false },
  whatsapp_phone_id: { id: 'whatsapp_phone_id', label: 'WhatsApp Phone Number ID', env_name: 'WHATSAPP_PHONE_ID', group: 'messaging', is_secret: false, value: '', configured: false },
};

  const loadVault = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.get('/settings/api-vault');
      const map: Record<string, VaultEntry> = { ...DEFAULT_VAULT_PLACEHOLDERS, ...(res?.entries || {}) };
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
      setEntries((prev) => (Object.keys(prev).length > 0 ? prev : DEFAULT_VAULT_PLACEHOLDERS));
      showBanner('err', err?.message || 'Could not load API keys vault — showing placeholders');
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
          localStorage.setItem('REKOV_ai_mode', updates.ai_mode);
        } catch {}
      }
      showBanner('ok', `Saved ${keysToSave.length} setting${keysToSave.length > 1 ? 's' : ''} to Supabase rekov_keys`);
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
      setTimeout(() => setCopiedId((curr) => (curr === id ? null : curr)), 1600);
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
      } else if (testMeta.provider === 'remote_llm') {
        payload.url = drafts.remote_llm_url ?? '';
        payload.value = drafts.remote_llm_api_key ?? '';
      } else if (testMeta.provider === 'cloudflare') {
        payload.url = drafts.cloudflare_account_id ?? '';
        payload.value = drafts.cloudflare_api_token ?? '';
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

  const configuredCount = Object.values(entries).filter((e) => e.configured && e.value).length;

  const renderSectionGroup = (title: string, subtitle: string, items: VaultEntry[]) => {
    if (items.length === 0) return null;
    return (
      <section
        style={{
          background: '#13161d',
          border: '1px solid rgba(255,255,255,0.08)',
          borderRadius: 12,
          overflow: 'hidden',
        }}
      >
        <div
          style={{
            padding: '16px 20px',
            borderBottom: '1px solid rgba(255,255,255,0.07)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 10,
            background: '#171b24',
          }}
        >
          <div>
            <h3 style={{ margin: 0, fontSize: 16, fontWeight: 700, color: '#f3f4f6' }}>{title}</h3>
            <p style={{ margin: '4px 0 0 0', fontSize: 12, color: '#9ca3af' }}>{subtitle}</p>
          </div>
          <span
            style={{
              fontSize: 11,
              fontWeight: 700,
              color: '#3ecf8e',
              background: 'rgba(62, 207, 142, 0.1)',
              border: '1px solid rgba(62, 207, 142, 0.25)',
              padding: '4px 10px',
              borderRadius: 999,
            }}
          >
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
            const badgeColor = item.configured ? '#3ecf8e' : '#71717a';

            return (
              <div
                key={item.id}
                style={{
                  padding: '18px 20px',
                  borderBottom: idx === items.length - 1 ? 'none' : '1px solid rgba(255,255,255,0.06)',
                  display: 'grid',
                  gridTemplateColumns: 'minmax(220px, 310px) minmax(0, 1fr)',
                  gap: 20,
                  alignItems: 'start',
                }}
              >
                {/* Left Column: Label + Env Name + Description */}
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <span style={{ fontSize: 14, fontWeight: 700, color: '#f4f4f5' }}>{item.label}</span>
                    <span
                      style={{
                        fontSize: 10,
                        fontWeight: 700,
                        padding: '2px 7px',
                        borderRadius: 999,
                        color: badgeColor,
                        background: item.configured ? 'rgba(62,207,142,0.12)' : 'rgba(255,255,255,0.05)',
                        border: `1px solid ${item.configured ? 'rgba(62,207,142,0.3)' : 'rgba(255,255,255,0.1)'}`,
                      }}
                    >
                      {item.configured ? 'CONFIGURED' : 'EMPTY'}
                    </span>
                  </div>
                  <div
                    style={{
                      marginTop: 5,
                      display: 'inline-block',
                      fontSize: 11,
                      fontFamily: 'monospace',
                      color: '#9ca3af',
                      background: 'rgba(255,255,255,0.04)',
                      border: '1px solid rgba(255,255,255,0.07)',
                      padding: '2px 7px',
                      borderRadius: 5,
                    }}
                  >
                    {item.env_name}
                  </div>
                  <p style={{ margin: '7px 0 0 0', fontSize: 12, lineHeight: 1.45, color: '#71717a' }}>
                    {KEY_DESCRIPTIONS[item.id] || ''}
                  </p>
                </div>

                {/* Right Column: Studio-style Key Bar + Actions */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {item.id === 'ai_mode' ? (
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                      {[
                        { val: 'local', title: 'Local On-Device Qwen (Private Offline)' },
                        { val: 'huggingface', title: 'Cloud Inference Router (Token Required)' },
                        { val: 'simple', title: 'Simple Mode (On-Demand Qwen, Zero PII)' },
                      ].map((m) => {
                        const active = draftVal === m.val;
                        return (
                          <button
                            key={m.val}
                            type="button"
                            onClick={() => setDrafts((prev) => ({ ...prev, ai_mode: m.val }))}
                            style={{
                              padding: '9px 14px',
                              borderRadius: 8,
                              border: `1px solid ${active ? '#3ecf8e' : 'rgba(255,255,255,0.12)'}`,
                              background: active ? 'rgba(62, 207, 142, 0.14)' : '#0d1016',
                              color: active ? '#3ecf8e' : '#d4d4d8',
                              fontSize: 12.5,
                              fontWeight: 700,
                              cursor: 'pointer',
                            }}
                          >
                            {m.title}
                          </button>
                        );
                      })}
                    </div>
                  ) : item.id === 'waha_enabled' ? (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                      <button
                        type="button"
                        onClick={() =>
                          setDrafts((prev) => ({
                            ...prev,
                            waha_enabled: draftVal === 'true' ? 'false' : 'true',
                          }))
                        }
                        style={{
                          padding: '8px 14px',
                          borderRadius: 8,
                          border: `1px solid ${draftVal === 'true' ? '#3ecf8e' : 'rgba(255,255,255,0.14)'}`,
                          background: draftVal === 'true' ? 'rgba(62,207,142,0.15)' : '#0d1016',
                          color: draftVal === 'true' ? '#3ecf8e' : '#a1a1aa',
                          fontWeight: 700,
                          fontSize: 12.5,
                          cursor: 'pointer',
                        }}
                      >
                        {draftVal === 'true' ? 'ENABLED — Auto-sending QR Alerts' : 'DISABLED'}
                      </button>
                    </div>
                  ) : (
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        background: '#0b0d12',
                        border: `1px solid ${isDirty ? '#3ecf8e' : 'rgba(255,255,255,0.12)'}`,
                        borderRadius: 8,
                        overflow: 'hidden',
                      }}
                    >
                      <input
                        type={isShown ? 'text' : 'password'}
                        value={draftVal}
                        autoComplete="off"
                        onChange={(e) => {
                          const v = e.target.value;
                          setDrafts((prev) => ({ ...prev, [item.id]: v }));
                        }}
                        onKeyDown={(e) => e.stopPropagation()}
                        onKeyUp={(e) => e.stopPropagation()}
                        placeholder={isHiddenSecret && item.configured ? 'Configured & Hidden — type new key to replace' : (PLACEHOLDER_HINTS[item.id] || `Enter ${item.label}...`)}
                        style={{
                          flex: 1,
                          minWidth: 0,
                          padding: '10px 12px',
                          background: 'transparent',
                          border: 'none',
                          color: '#e5e7eb',
                          fontSize: 13,
                          fontFamily: 'monospace',
                          outline: 'none',
                          userSelect: 'text',
                          WebkitUserSelect: 'text',
                          cursor: 'text',
                        }}
                      />

                      {item.is_secret && item.id === 'hf_token' && (
                        <button
                          type="button"
                          onClick={() => setRevealed((prev) => ({ ...prev, [item.id]: !prev[item.id] }))}
                          style={{
                            padding: '8px 11px',
                            background: 'rgba(255,255,255,0.03)',
                            border: 'none',
                            borderLeft: '1px solid rgba(255,255,255,0.08)',
                            color: '#9ca3af',
                            fontSize: 11.5,
                            fontWeight: 700,
                            cursor: 'pointer',
                          }}
                        >
                          {isShown ? 'Hide' : 'Reveal'}
                        </button>
                      )}

                      {canRevealSecret && (
                        <button
                          type="button"
                          onClick={() => handleCopy(item.id)}
                          disabled={!draftVal}
                          style={{
                            padding: '8px 12px',
                            background: copiedId === item.id ? 'rgba(62,207,142,0.18)' : 'rgba(255,255,255,0.03)',
                            border: 'none',
                            borderLeft: '1px solid rgba(255,255,255,0.08)',
                            color: copiedId === item.id ? '#3ecf8e' : '#d1d5db',
                            fontSize: 11.5,
                            fontWeight: 700,
                            cursor: draftVal ? 'pointer' : 'not-allowed',
                          }}
                        >
                          {copiedId === item.id ? 'Copied' : 'Copy'}
                        </button>
                      )}
                    </div>
                  )}

                  {/* Row Action Strip */}
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    {isDirty && (
                      <>
                        <button
                          type="button"
                          disabled={saving}
                          onClick={() => handleSaveUpdates([item.id])}
                          style={{
                            padding: '6px 12px',
                            borderRadius: 6,
                            border: 'none',
                            background: '#3ecf8e',
                            color: '#062014',
                            fontSize: 11.5,
                            fontWeight: 800,
                            cursor: 'pointer',
                          }}
                        >
                          Save Key
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setDrafts((prev) => ({ ...prev, [item.id]: item.value ?? '' }))
                          }
                          style={{
                            padding: '6px 10px',
                            borderRadius: 6,
                            border: '1px solid rgba(255,255,255,0.14)',
                            background: 'transparent',
                            color: '#9ca3af',
                            fontSize: 11.5,
                            fontWeight: 600,
                            cursor: 'pointer',
                          }}
                        >
                          Discard
                        </button>
                      </>
                    )}

                    {draftVal && !['ai_mode', 'waha_enabled'].includes(item.id) && (
                      <button
                        type="button"
                        onClick={() => setDrafts((prev) => ({ ...prev, [item.id]: '' }))}
                        style={{
                          padding: '6px 10px',
                          borderRadius: 6,
                          border: '1px solid rgba(255,255,255,0.1)',
                          background: 'transparent',
                          color: '#a1a1aa',
                          fontSize: 11,
                          fontWeight: 600,
                          cursor: 'pointer',
                        }}
                      >
                        Clear
                      </button>
                    )}

                    {testMeta && (
                      <button
                        type="button"
                        disabled={Boolean(testResult?.loading)}
                        onClick={() => handleTest(item.id)}
                        style={{
                          padding: '6px 11px',
                          borderRadius: 6,
                          border: '1px solid rgba(255,255,255,0.14)',
                          background: 'rgba(255,255,255,0.04)',
                          color: '#e4e4e7',
                          fontSize: 11.5,
                          fontWeight: 700,
                          cursor: 'pointer',
                        }}
                      >
                        {testResult?.loading ? 'Testing...' : testMeta.label}
                      </button>
                    )}

                    {testResult && !testResult.loading && (
                      <span
                        style={{
                          fontSize: 11.5,
                          fontWeight: 700,
                          color: testResult.ok ? '#3ecf8e' : '#ff6b6b',
                        }}
                      >
                        {testResult.ok ? 'OK:' : 'ERR:'} {testResult.detail}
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
    <div
      style={{
        background: '#0f1117',
        border: '1px solid rgba(255,255,255,0.09)',
        borderRadius: 16,
        padding: 24,
        color: '#f4f4f5',
        fontFamily: "'Space Grotesk', sans-serif",
      }}
    >
      {/* Top Project API Console Header */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 14,
          paddingBottom: 18,
          borderBottom: '1px solid rgba(255,255,255,0.08)',
          marginBottom: 20,
        }}
      >
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span
              style={{
                width: 9,
                height: 9,
                borderRadius: '50%',
                background: cloudReachable ? '#3ecf8e' : '#f59e0b',
                boxShadow: cloudReachable ? '0 0 8px #3ecf8e' : 'none',
              }}
            />
            <span style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.08em', color: '#3ecf8e', textTransform: 'uppercase' }}>
              PROJECT SETTINGS • API KEYS &amp; INTEGRATIONS
            </span>
          </div>
          <h2 style={{ fontFamily: "'Bebas Neue', sans-serif", fontSize: 34, margin: '4px 0 2px 0', letterSpacing: '0.04em' }}>
            REKOV CLOUD API &amp; SECRET VAULT
          </h2>
          <p style={{ margin: 0, fontSize: 13, color: '#9ca3af' }}>
            Project Node: <code style={{ color: '#e5e7eb' }}>{projectRef}</code> • Supabase creds in{' '}
            <code style={{ color: '#38bdf8' }}>Render Secrets</code> • API keys stored in Supabase{' '}
            <code style={{ color: '#3ecf8e' }}>rekov_keys</code> ({configuredCount} active)
          </p>
        </div>

        <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => e.stopPropagation()}
            placeholder="Filter keys..."
            style={{
              padding: '9px 12px',
              borderRadius: 8,
              border: '1px solid rgba(255,255,255,0.14)',
              background: '#171a22',
              color: '#fff',
              fontSize: 12.5,
              width: 180,
              outline: 'none',
              userSelect: 'text',
              WebkitUserSelect: 'text',
            }}
          />

          <button
            type="button"
            onClick={loadVault}
            disabled={loading}
            style={{
              padding: '9px 14px',
              borderRadius: 8,
              border: '1px solid rgba(255,255,255,0.15)',
              background: '#171a22',
              color: '#e5e7eb',
              fontSize: 12.5,
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            Refresh
          </button>

          <button
            type="button"
            disabled={saving || dirtyKeys.length === 0}
            onClick={() => handleSaveUpdates()}
            style={{
              padding: '9px 16px',
              borderRadius: 8,
              border: 'none',
              background: dirtyKeys.length > 0 ? '#3ecf8e' : 'rgba(62,207,142,0.18)',
              color: dirtyKeys.length > 0 ? '#052014' : '#6ee7b7',
              fontSize: 12.5,
              fontWeight: 800,
              cursor: dirtyKeys.length > 0 ? 'pointer' : 'not-allowed',
            }}
          >
            {saving ? 'Saving...' : dirtyKeys.length > 0 ? `Save ${dirtyKeys.length} Changes` : 'All Changes Saved'}
          </button>
        </div>
      </div>

      {banner && (
        <div
          style={{
            marginBottom: 16,
            padding: '11px 16px',
            borderRadius: 8,
            background: banner.kind === 'ok' ? 'rgba(62,207,142,0.13)' : 'rgba(239,68,68,0.14)',
            border: `1px solid ${banner.kind === 'ok' ? '#3ecf8e' : '#ef4444'}`,
            color: banner.kind === 'ok' ? '#3ecf8e' : '#fca5a5',
            fontSize: 13,
            fontWeight: 700,
          }}
        >
          {banner.text}
        </div>
      )}

      {/* Left Sidebar + Right Console Sections (Cloud API Studio Clone Layout) */}
      <div style={{ display: 'flex', gap: 22, alignItems: 'flex-start', flexWrap: 'wrap' }}>
        <aside
          style={{
            flex: '0 0 215px',
            maxWidth: '100%',
            background: '#13161d',
            border: '1px solid rgba(255,255,255,0.08)',
            borderRadius: 12,
            padding: 10,
            display: 'flex',
            flexDirection: 'column',
            gap: 4,
          }}
        >
          <div style={{ padding: '6px 10px', fontSize: 10.5, fontWeight: 700, letterSpacing: '0.08em', color: '#71717a', textTransform: 'uppercase' }}>
            Configuration
          </div>
          {(
            [
              { id: 'all', label: 'All API Keys' },
              { id: 'cloud_db', label: 'Project & Cloud Keys' },
              { id: 'ai', label: 'AI & Model Keys' },
              { id: 'messaging', label: 'Voice & Messaging' },
            ] as const
          ).map((nav) => {
            const active = section === nav.id;
            return (
              <button
                key={nav.id}
                type="button"
                onClick={() => setSection(nav.id)}
                style={{
                  textAlign: 'left',
                  padding: '10px 12px',
                  borderRadius: 8,
                  border: 'none',
                  background: active ? 'rgba(62, 207, 142, 0.14)' : 'transparent',
                  color: active ? '#3ecf8e' : '#a1a1aa',
                  fontSize: 13,
                  fontWeight: active ? 700 : 600,
                  cursor: 'pointer',
                }}
              >
                {nav.label}
              </button>
            );
          })}

          <div
            style={{
              marginTop: 10,
              padding: '12px',
              borderRadius: 8,
              background: '#0d1016',
              border: '1px solid rgba(255,255,255,0.06)',
              fontSize: 11.5,
              lineHeight: 1.45,
              color: '#9ca3af',
            }}
          >
            <strong style={{ color: '#e5e7eb', display: 'block', marginBottom: 4 }}>Live Hot-Reload</strong>
            Changes saved here apply immediately to live Cloud Sync, Voice AI, and WhatsApp alerts without restarting the server.
          </div>
        </aside>

        <div style={{ flex: '1 1 600px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 18 }}>
          {loading ? (
            <div style={{ padding: 36, textAlign: 'center', color: '#9ca3af' }}>Loading encrypted API vault...</div>
          ) : (
            <>
              {renderSectionGroup(
                'Project URL & Cloud API Keys',
                'Gateway endpoint and publishable/service authentication keys for real-time hospital cloud sync.',
                cloudItems
              )}
              {renderSectionGroup(
                'AI & Neural Model Keys',
                'Cloud inference tokens and local engine bindings used by the hospital Voice AI & DB assistant.',
                aiItems
              )}
              {renderSectionGroup(
                'Speech Synthesis & WhatsApp Messaging',
                'Voice generation and automated ticket delivery credentials.',
                msgItems
              )}
              {entryList.length === 0 && (
                <div style={{ padding: 28, textAlign: 'center', color: '#71717a', background: '#13161d', borderRadius: 12 }}>
                  No API keys matched "{search}".
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
};
