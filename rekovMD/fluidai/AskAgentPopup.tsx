import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  Copy,
  Cpu,
  History,
  KeyRound,
  Minimize2,
  Plus,
  Send,
  Trash2,
  X,
} from 'lucide-react';
import { Spinner } from '@/components/Spinner';
import { api, doctorCopilotChat } from '@/services/api';
import { readStaffSession } from '@/services/auth';
import { copyToClipboardWithToast } from '@/services/toast';
import { HexConeExpand, HexConeIcon } from './HexConeExpand';
import {
  broadcastFluidState,
  createThread,
  detectActiveDomain,
  dispatchFluidDataMutated,
  fetchFluidModels,
  fetchFluidRemoteState,
  nowClockLabel,
  pushFluidRemoteState,
  readLocalFluidState,
  selectFluidModelRemote,
  subscribeFluidBroadcast,
  type FluidAiMessage,
  type FluidAiModelOption,
  type FluidAiStoreState,
  type FluidAiThread,
} from './fluidAiStore';

const SIMPLE_STARTERS = [
  'Hi',
  'Namaste, aaj ka queue batao',
  'Total revenue and fees billed',
  'Which doctors are absent?',
];

interface AskAgentPopupProps {
  isOpen: boolean;
  expanding: boolean;
  onClose: () => void;
}

export function AskAgentPopup({ isOpen, expanding, onClose }: AskAgentPopupProps) {
  const [store, setStore] = useState<FluidAiStoreState>(() => readLocalFluidState());
  const [models, setModels] = useState<FluidAiModelOption[]>([]);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const [apiKeyFormOpen, setApiKeyFormOpen] = useState(false);
  const [apiKeyFieldId, setApiKeyFieldId] = useState<'hf_token' | 'openai_api_key' | 'groq_api_key' | 'openrouter_api_key' | 'ollama_url'>('groq_api_key');
  const [apiKeyValue, setApiKeyValue] = useState('');
  const [apiModelOverride, setApiModelOverride] = useState('');
  const [savingApiKey, setSavingApiKey] = useState(false);

  const [historyOpen, setHistoryOpen] = useState(false);
  const [domain, setDomain] = useState<'doctor-desk' | 'receptionist' | 'portal'>(() => detectActiveDomain());

  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const listEndRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const storeUpdatedRef = useRef<number>(store.updatedAt);
  storeUpdatedRef.current = store.updatedAt;

  useEffect(() => {
    const syncRoute = () => setDomain(detectActiveDomain());
    window.addEventListener('hashchange', syncRoute);
    return () => window.removeEventListener('hashchange', syncRoute);
  }, []);

  const refreshModels = useCallback(async () => {
    setModelsLoading(true);
    try {
      const res = await fetchFluidModels();
      if (Array.isArray(res.models)) {
        setModels(res.models);
      }
      if (res.active_model) {
        setStore((prev) =>
          prev.selectedModelId === res.active_model ? prev : { ...prev, selectedModelId: res.active_model },
        );
      }
    } catch {} finally {
      setModelsLoading(false);
    }
  }, []);

  useEffect(() => {
    refreshModels();
  }, [refreshModels]);

  useEffect(() => {
    if (isOpen) {
      refreshModels();
      const t = window.setTimeout(() => inputRef.current?.focus(), 140);
      return () => window.clearTimeout(t);
    }
  }, [isOpen, refreshModels]);

  // Cross-tab & cross-origin real-time sync
  useEffect(() => {
    const unsub = subscribeFluidBroadcast((incoming) => {
      if (incoming.updatedAt > storeUpdatedRef.current) {
        setStore(incoming);
      }
    });

    let alive = true;
    const pullRemote = async () => {
      const remote = await fetchFluidRemoteState();
      if (!alive || !remote || !remote.sessions.length) return;
      if (remote.updatedAt > storeUpdatedRef.current) {
        setStore(remote);
        broadcastFluidState(remote);
      }
    };
    pullRemote();
    const timer = window.setInterval(pullRemote, isOpen ? 3000 : 10000);

    return () => {
      alive = false;
      unsub();
      window.clearInterval(timer);
    };
  }, [isOpen]);

  const commitStore = useCallback((updater: (prev: FluidAiStoreState) => FluidAiStoreState) => {
    setStore((prev) => {
      const next = { ...updater(prev), updatedAt: Date.now() };
      broadcastFluidState(next);
      pushFluidRemoteState(next);
      return next;
    });
  }, []);

  const activeThread: FluidAiThread =
    store.sessions.find((s) => s.id === store.activeSessionId) || store.sessions[0] || createThread(domain);

  useEffect(() => {
    if (!isOpen) return;
    listEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [isOpen, activeThread.messages.length, sending]);

  const handleSelectModel = async (modelId: string) => {
    setModelMenuOpen(false);
    commitStore((prev) => ({
      ...prev,
      selectedModelId: modelId,
      sessions: prev.sessions.map((s) => (s.id === activeThread.id ? { ...s, modelId } : s)),
    }));
    try {
      const res = await selectFluidModelRemote(modelId);
      if (Array.isArray(res.models)) setModels(res.models);
    } catch {}
  };

  const handleSaveCustomApi = async () => {
    const cleanKey = apiKeyValue.trim();
    if (!cleanKey || savingApiKey) return;
    setSavingApiKey(true);
    try {
      const updates: Record<string, string> = { [apiKeyFieldId]: cleanKey };
      const modelMap: Record<string, string> = {
        openai_api_key: 'openai_model',
        groq_api_key: 'groq_model',
        openrouter_api_key: 'openrouter_model',
        ollama_url: 'ollama_model',
      };
      if (apiModelOverride.trim() && modelMap[apiKeyFieldId]) {
        updates[modelMap[apiKeyFieldId]] = apiModelOverride.trim();
      }
      await api.put('/settings/api-vault', { updates });
      setApiKeyValue('');
      setApiModelOverride('');
      setApiKeyFormOpen(false);
      await refreshModels();
    } catch {} finally {
      setSavingApiKey(false);
    }
  };

  const handleNewThread = () => {
    const nextThread = createThread(domain, store.selectedModelId);
    commitStore((prev) => ({
      ...prev,
      activeSessionId: nextThread.id,
      sessions: [nextThread, ...prev.sessions].slice(0, 30),
    }));
    setHistoryOpen(false);
  };

  const handleDeleteThread = (tid: string) => {
    commitStore((prev) => {
      const remaining = prev.sessions.filter((s) => s.id !== tid);
      if (remaining.length === 0) {
        const fresh = createThread(domain, prev.selectedModelId);
        return { ...prev, activeSessionId: fresh.id, sessions: [fresh] };
      }
      const nextActive = prev.activeSessionId === tid ? remaining[0].id : prev.activeSessionId;
      return { ...prev, activeSessionId: nextActive, sessions: remaining };
    });
  };

  const sendMessage = async (textArg?: string) => {
    const qText = (textArg ?? input).trim();
    if (!qText || sending) return;
    if (!textArg) setInput('');

    const userMsg: FluidAiMessage = {
      id: `u_${Date.now()}`,
      role: 'user',
      content: qText,
      timestamp: nowClockLabel(),
      domain,
    };

    const currentHistory = [...activeThread.messages, userMsg]
      .slice(-8)
      .map((m) => ({ role: m.role, content: m.content }));

    const nextTitle =
      activeThread.messages.length <= 1 ? qText.slice(0, 40) + (qText.length > 40 ? '...' : '') : activeThread.title;

    commitStore((prev) => ({
      ...prev,
      activeSessionId: activeThread.id,
      sessions: prev.sessions.map((s) =>
        s.id === activeThread.id
          ? {
              ...s,
              title: nextTitle,
              domain,
              modelId: prev.selectedModelId,
              updatedAt: Date.now(),
              messages: [...s.messages, userMsg],
            }
          : s,
      ),
    }));

    setSending(true);
    try {
      const staff = readStaffSession();
      const chosenModel = store.selectedModelId || 'auto';
      let replyText = '';
      let sourceLbl = chosenModel;
      let mutated = false;

      if (domain === 'doctor-desk' && staff?.role === 'DOCTOR') {
        const res = await doctorCopilotChat({
          doctor_id: staff.userId,
          doctor_name: staff.userName,
          message: qText,
          mode: 'chat',
          history: currentHistory,
          model: chosenModel,
        });
        replyText = res.reply || 'No clinical response returned.';
        sourceLbl = res.backend || chosenModel;
      } else {
        const res = await api.post('/receptionist/ai-helper', {
          query: qText,
          history: currentHistory,
          use_qwen: chosenModel !== 'simple:deterministic',
          model: chosenModel,
        });
        replyText = res?.reply || 'Query finished.';
        sourceLbl = res?.source || chosenModel;
        mutated = Boolean(res?.mutated);
      }

      const botMsg: FluidAiMessage = {
        id: `a_${Date.now()}`,
        role: 'assistant',
        content: replyText,
        source: sourceLbl,
        timestamp: nowClockLabel(),
        domain,
      };

      commitStore((prev) => ({
        ...prev,
        sessions: prev.sessions.map((s) =>
          s.id === activeThread.id
            ? { ...s, updatedAt: Date.now(), messages: [...s.messages, botMsg] }
            : s,
        ),
      }));

      if (mutated) dispatchFluidDataMutated();
    } catch (err: any) {
      const errMsg: FluidAiMessage = {
        id: `e_${Date.now()}`,
        role: 'assistant',
        content: `[ERR] ${err?.message || 'Unable to reach Fluid AI agent.'}`,
        source: 'error',
        timestamp: nowClockLabel(),
        domain,
      };
      commitStore((prev) => ({
        ...prev,
        sessions: prev.sessions.map((s) =>
          s.id === activeThread.id
            ? { ...s, updatedAt: Date.now(), messages: [...s.messages, errMsg] }
            : s,
        ),
      }));
    } finally {
      setSending(false);
    }
  };

  const handleCopy = async (id: string, text: string) => {
    const ok = await copyToClipboardWithToast(text, 'Ask Agent reply');
    if (ok) {
      setCopiedId(id);
      window.setTimeout(() => setCopiedId((curr) => (curr === id ? null : curr)), 1600);
    }
  };

  if (!isOpen) return null;

  const selectedModelMeta = models.find((m) => m.id === store.selectedModelId);
  const modelShortLabel = selectedModelMeta
    ? selectedModelMeta.label.replace(' (Fluid AI Orchestrator)', '').replace(' (On-Device)', '')
    : store.selectedModelId === 'auto'
    ? 'Qwen 2.5 Core'
    : store.selectedModelId;

  return (
    <div className="fluid-popup-anchor" data-testid="fluid-ask-agent-popup-wrap">
      <HexConeExpand active={expanding} />

      <section
        role="dialog"
        aria-modal="false"
        aria-label="Ask Agent · Fluid AI Orchestrator"
        data-testid="fluid-ask-agent-popup"
        className="fluid-popup-card"
      >
        <header className="fluid-popup-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 9, minWidth: 0 }}>
            <HexConeIcon size={22} />
            <div style={{ minWidth: 0 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <strong style={{ fontSize: 13.5, color: 'var(--md-text-primary)' }}>Ask Agent</strong>
                <span className="rmd-badge rmd-badge-green rmd-mono" style={{ fontSize: 10 }}>
                  {sending ? <Spinner size="xs" /> : <span className="rmd-dot-live" aria-hidden="true" />}
                  <span>{sending ? 'Thinking...' : 'Fluid AI · Qwen'}</span>
                </span>
              </div>
              <div className="rmd-muted" style={{ fontSize: 10.5 }}>
                English · Hindi · Hinglish supported
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <button
              type="button"
              data-testid="fluid-history-btn"
              onClick={() => {
                setModelMenuOpen(false);
                setHistoryOpen((prev) => !prev);
              }}
              className={`rmd-btn rmd-btn-sm ${historyOpen ? 'rmd-btn-primary' : ''}`}
              title="Chat History"
            >
              <History size={13} />
              <span>History</span>
            </button>
            <button
              type="button"
              aria-label="Minimize Ask Agent"
              onClick={onClose}
              className="rmd-icon-btn"
              style={{ width: 28, height: 28, minWidth: 28, minHeight: 28 }}
            >
              <Minimize2 size={13} />
            </button>
            <button
              type="button"
              aria-label="Close Ask Agent"
              onClick={onClose}
              className="rmd-icon-btn"
              style={{ width: 28, height: 28, minWidth: 28, minHeight: 28 }}
            >
              <X size={13} />
            </button>
          </div>
        </header>

        {/* Simple Model Select Toolbar (Qwen core + User APIs) */}
        <div className="fluid-popup-toolbar">
          <div style={{ position: 'relative', flex: 1, minWidth: 0 }}>
            <button
              type="button"
              data-testid="fluid-model-select-btn"
              onClick={() => {
                setHistoryOpen(false);
                setModelMenuOpen((prev) => !prev);
                refreshModels();
              }}
              className="fluid-model-trigger"
              aria-expanded={modelMenuOpen}
            >
              <Cpu size={13} style={{ flexShrink: 0, color: 'var(--md-on-primary-container)' }} />
              <span className="rmd-mono" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {modelShortLabel}
              </span>
              <ChevronDown size={12} style={{ flexShrink: 0 }} />
            </button>

            {modelMenuOpen && (
              <div data-testid="fluid-model-dropdown" className="fluid-model-dropdown" role="listbox" aria-label="Select AI Model">
                <div className="fluid-menu-caption" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span>Model (Inside Fluid AI)</span>
                  <button
                    type="button"
                    onClick={() => setApiKeyFormOpen((p) => !p)}
                    className="rmd-btn rmd-btn-sm"
                    style={{ minHeight: 22, padding: '2px 7px', fontSize: 10 }}
                  >
                    <KeyRound size={11} />
                    <span>+ Use API Key</span>
                  </button>
                </div>

                {apiKeyFormOpen && (
                  <div className="rmd-card-elevated" style={{ display: 'flex', flexDirection: 'column', gap: 6, marginBottom: 4 }}>
                    <select
                      className="rmd-select"
                      style={{ fontSize: 11, minHeight: 28 }}
                      value={apiKeyFieldId}
                      onChange={(e) => setApiKeyFieldId(e.target.value as typeof apiKeyFieldId)}
                    >
                      <option value="groq_api_key">Groq API Key</option>
                      <option value="openai_api_key">OpenAI API Key</option>
                      <option value="openrouter_api_key">OpenRouter API Key</option>
                      <option value="hf_token">HuggingFace Token (Qwen)</option>
                      <option value="ollama_url">Ollama Endpoint URL</option>
                    </select>
                    <input
                      type="password"
                      className="rmd-input"
                      style={{ minHeight: 28, fontSize: 11 }}
                      placeholder={apiKeyFieldId === 'ollama_url' ? 'http://127.0.0.1:11434' : 'Paste API Key...'}
                      value={apiKeyValue}
                      onChange={(e) => setApiKeyValue(e.target.value)}
                    />
                    {apiKeyFieldId !== 'hf_token' && (
                      <input
                        type="text"
                        className="rmd-input"
                        style={{ minHeight: 28, fontSize: 11 }}
                        placeholder="Optional model ID (e.g. gpt-4o-mini)"
                        value={apiModelOverride}
                        onChange={(e) => setApiModelOverride(e.target.value)}
                      />
                    )}
                    <button
                      type="button"
                      disabled={savingApiKey || !apiKeyValue.trim()}
                      onClick={handleSaveCustomApi}
                      className="rmd-btn rmd-btn-sm rmd-btn-primary"
                    >
                      {savingApiKey ? <Spinner size="xs" /> : 'Save & Activate'}
                    </button>
                  </div>
                )}

                {modelsLoading && <Spinner size="xs" label="Refreshing models..." />}

                {models.map((m) => {
                  const active = store.selectedModelId === m.id;
                  return (
                    <button
                      key={m.id}
                      type="button"
                      role="option"
                      aria-selected={active}
                      data-testid={`fluid-model-option-${m.id}`}
                      onClick={() => handleSelectModel(m.id)}
                      className={`fluid-model-option ${active ? 'is-selected' : ''}`}
                    >
                      <div style={{ minWidth: 0, textAlign: 'left' }}>
                        <div style={{ fontSize: 12, fontWeight: 500, color: 'var(--md-text-primary)' }}>{m.label}</div>
                        <div className="rmd-mono rmd-muted" style={{ fontSize: 10 }}>
                          {m.provider} · {m.tier}
                        </div>
                      </div>
                      <span className={`rmd-badge ${m.available ? 'rmd-badge-green' : 'rmd-badge-muted'}`} style={{ fontSize: 10 }}>
                        {m.warm ? 'Ready' : m.configured ? 'Configured' : 'Standby'}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <button type="button" onClick={handleNewThread} className="rmd-btn rmd-btn-sm" title="New Chat">
            <Plus size={13} />
            <span>New</span>
          </button>
        </div>

        {historyOpen ? (
          <div data-testid="fluid-history-panel" className="fluid-history-panel">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span className="rmd-label">Saved Conversations ({store.sessions.length})</span>
              <button type="button" onClick={handleNewThread} className="rmd-btn rmd-btn-sm rmd-btn-primary">
                <Plus size={12} />
                <span>New Chat</span>
              </button>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, overflowY: 'auto', flex: 1 }}>
              {store.sessions.map((s) => {
                const isCurr = s.id === activeThread.id;
                return (
                  <div
                    key={s.id}
                    className={`fluid-history-item ${isCurr ? 'is-active' : ''}`}
                    onClick={() => {
                      commitStore((prev) => ({ ...prev, activeSessionId: s.id }));
                      setHistoryOpen(false);
                    }}
                  >
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ fontSize: 12.5, fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        {s.title}
                      </div>
                      <div className="rmd-mono rmd-muted" style={{ fontSize: 10.5 }}>
                        {s.messages.length} msgs · {s.modelId}
                      </div>
                    </div>
                    <button
                      type="button"
                      aria-label={`Delete chat ${s.title}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        handleDeleteThread(s.id);
                      }}
                      className="rmd-icon-btn"
                      style={{ width: 26, height: 26, minWidth: 26, minHeight: 26 }}
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        ) : (
          <>
            <div className="fluid-quick-prompts">
              {SIMPLE_STARTERS.map((p) => (
                <button
                  key={p}
                  type="button"
                  disabled={sending}
                  onClick={() => sendMessage(p)}
                  className="rmd-btn rmd-btn-sm"
                  style={{ whiteSpace: 'nowrap', fontSize: 11 }}
                >
                  {p}
                </button>
              ))}
            </div>

            <div className="fluid-messages-scroll" role="log" aria-live="polite">
              {activeThread.messages.map((m) => (
                <div
                  key={m.id}
                  className={`rmd-msg-enter fluid-msg-bubble ${m.role === 'user' ? 'is-user' : 'is-assistant'}`}
                >
                  <div style={{ whiteSpace: 'pre-wrap', fontSize: 13, lineHeight: 1.5 }}>{m.content}</div>
                  <div className="fluid-msg-meta">
                    <span className="rmd-mono">{m.timestamp}</span>
                    {m.role === 'assistant' && (
                      <button
                        type="button"
                        onClick={() => handleCopy(m.id, m.content)}
                        className="rmd-btn rmd-btn-sm"
                        style={{ minHeight: 20, padding: '1px 6px', fontSize: 10 }}
                      >
                        {copiedId === m.id ? <Check size={10} /> : <Copy size={10} />}
                        <span>{copiedId === m.id ? 'Copied' : 'Copy'}</span>
                      </button>
                    )}
                  </div>
                </div>
              ))}

              {sending && (
                <div className="fluid-msg-bubble is-assistant">
                  <Spinner size="xs" label="Replying..." />
                </div>
              )}
              <div ref={listEndRef} />
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                sendMessage();
              }}
              className="fluid-popup-composer"
            >
              <input
                ref={inputRef}
                type="text"
                className="rmd-input"
                placeholder="Say hi, or ask in English / Hindi / Hinglish..."
                value={input}
                onChange={(e) => setInput(e.target.value)}
                disabled={sending}
              />
              <button
                type="submit"
                disabled={sending || !input.trim()}
                className="rmd-btn rmd-btn-primary"
                style={{ minHeight: 36, padding: '0 14px', flexShrink: 0 }}
              >
                {sending ? <Spinner size="xs" /> : <Send size={14} />}
                <span>Send</span>
              </button>
            </form>
          </>
        )}
      </section>
    </div>
  );
}
