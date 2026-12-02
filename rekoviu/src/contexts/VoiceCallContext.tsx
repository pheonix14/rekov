'use client';

import React, { createContext, useContext, useState, useEffect, useRef, useCallback } from 'react';
import { usePathname } from 'next/navigation';
import { speakBilingualText, cancelCurrentTTS } from '@/services/tts';
import { useGesture } from '@/contexts/GestureContext';

export type CallStatus =
  | 'IDLE'
  | 'STANDBY'
  | 'CONNECTING'
  | 'LISTENING'
  | 'USER_SPEAKING'
  | 'AI_THINKING'
  | 'AI_SPEAKING'
  | 'MUTED';

export type MicMode = 'browser_ws' | 'host_mic_ws';
export type SpeechLang =
  | 'en-IN'
  | 'hi-IN'
  | 'auto'
  | 'ta-IN'
  | 'te-IN'
  | 'bn-IN'
  | 'kn-IN'
  | 'mr-IN'
  | 'gu-IN'
  | 'ml-IN'
  | 'pa-IN';

export interface QuickReplyOption {
  label: string;
  value: string;
  variant?: 'primary' | 'secondary' | 'danger' | 'accent';
}

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
  timestamp: string;
  action?: string;
  actionData?: any;
  quickReplies?: QuickReplyOption[];
}

export interface ScreenContext {
  page: string;
  step?: string;
  stepNumber?: number;
  active_field?: string;
  typing_value?: string;
  patient_name?: string;
  patient_phone?: string;
  selected_department?: string;
  selected_doctor?: string;
}

export interface DecodedNoteResult {
  text: string;
  engine: string;
  durationSec: number;
  sent: boolean;
}

interface VoiceCallContextType {
  isCallActive: boolean;
  callStatus: CallStatus;
  isMuted: boolean;
  isHearingUser: boolean;
  micLevel: number;
  micMode: MicMode;
  micError: string | null;
  liveTranscript: string;
  latestUserQuery: string;
  latestAssistantReply: string;
  processingText: string;
  processingElapsed: number;
  activeModel: string;
  messages: ChatMessage[];
  sessionId: string;
  latestTicket: any | null;
  startCall: (options?: { skipGreet?: boolean }) => void;
  endCall: () => void;
  toggleCall: () => void;
  toggleMute: () => void;
  switchMicMode: () => void;
  sendTextMessage: (text: string) => Promise<void>;
  sendFileInChat: (file: File, purpose?: string) => Promise<void>;
  teachSttCorrection: (heard: string, corrected: string) => Promise<void>;
  speechLang: SpeechLang;
  setSpeechLang: (lang: SpeechLang) => void;
  intakeStage: string;
  flushSpeech: () => void;
  interruptAI: () => void;
  addMessage: (msg: ChatMessage) => void;
  clearChat: () => void;
  isIvrMode: boolean;
  screenContext: ScreenContext;
  updateScreenContext: (ctx: Partial<ScreenContext>) => void;
  phraseGatePending: boolean;
  phrasePromptReason: 'face' | 'speech' | null;
  confirmPhrase: string;
  confirmPhraseGate: () => void;
  dismissPhraseGate: () => void;
  listen247: boolean;
  aiMode: 'local' | 'huggingface' | 'simple';
  isRecordingNote: boolean;
  isDecodingNote: boolean;
  noteDurationSec: number;
  noteError: string | null;
  lastDecodedNote: DecodedNoteResult | null;
  clearNoteFeedback: () => void;
  startNoteRecording: () => Promise<void>;
  stopNoteRecording: (options?: { sendToChat?: boolean }) => Promise<DecodedNoteResult | null>;
  cancelNoteRecording: () => Promise<void>;
}

const NOISE_FILLERS = new Set([
  'and', 'if', 'the', 'a', 'an', 'in', 'on', 'at', 'of', 'to', 'for', 'from',
  'is', 'it', 'or', 'but', 'so', 'as', 'be', 'by', 'this', 'that', 'they',
  'we', 'he', 'she', 'you', 'your', 'our', 'uh', 'um', 'er', 'ah', 'oh',
  'eh', 'hm', 'hmm', 'huh', 'mhm', 'uhh', 'umm', 'hah',
]);

function isMeaningfulVoiceTranscript(txt: string, intakeStage?: string): boolean {
  const tokens = txt
    .toLowerCase()
    .replace(/[^a-z0-9\u0900-\u097f'\s]/gi, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (tokens.length === 0) return false;
  if (tokens.some(t => /^\d+$/.test(t))) return true;
  const stUp = (intakeStage || '').toUpperCase();
  if (stUp === 'ASK_NAME' || stUp === 'CONFIRM_NAME') {
    if (tokens.some(t => t.length === 1 && /^[a-z]$/i.test(t))) return true;
  }
  if (tokens.every(t => NOISE_FILLERS.has(t))) return false;
  if (tokens.length === 1 && tokens[0].length <= 1) return false;
  return true;
}

function isAiEchoText(candidate: string, lastAiText: string): boolean {
  const low = (candidate || '').toLowerCase().trim();
  const ai = (lastAiText || '').toLowerCase().trim();
  if (!low || !ai) return false;
  if (ai.includes(low) || low.includes('repeat') || low.includes('3-word') || low.includes('cancel and close')) {
    return true;
  }
  const candWords = low.replace(/[^a-z0-9\u0900-\u097f\s]/gi, ' ').split(/\s+/).filter(w => w.length > 2);
  if (candWords.length === 0) return false;
  const aiSet = new Set(ai.replace(/[^a-z0-9\u0900-\u097f\s]/gi, ' ').split(/\s+/));
  const overlap = candWords.filter(w => aiSet.has(w)).length;
  return overlap / candWords.length >= 0.45;
}

const VoiceCallContext = createContext<VoiceCallContextType | undefined>(undefined);

/**
 * Downsample Float32 PCM audio from native AudioContext sampleRate (e.g. 48kHz/44.1kHz)
 * down to 16000Hz mono signed 16-bit PCM using linear interpolation.
 */
function downsampleTo16kInt16(input: Float32Array, sourceRate: number): Int16Array {
  if (sourceRate === 16000) {
    const out = new Int16Array(input.length);
    for (let i = 0; i < input.length; i++) {
      const s = Math.max(-1, Math.min(1, input[i]));
      out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    return out;
  }

  const ratio = sourceRate / 16000;
  const newLength = Math.max(1, Math.round(input.length / ratio));
  const out = new Int16Array(newLength);

  for (let i = 0; i < newLength; i++) {
    const srcPos = i * ratio;
    const idx = Math.floor(srcPos);
    const frac = srcPos - idx;
    const s0 = input[idx] ?? 0;
    const s1 = input[Math.min(idx + 1, input.length - 1)] ?? s0;
    const interpolated = Math.max(-1, Math.min(1, s0 + (s1 - s0) * frac));
    out[i] = interpolated < 0 ? interpolated * 0x8000 : interpolated * 0x7fff;
  }

  return out;
}

/**
 * Wrap concatenated 16kHz 16-bit mono PCM chunks in a standard RIFF WAV container
 * so the backend decodes recorded voice notes natively without lossy recompression.
 */
function encodeWav16k(chunks: Int16Array[]): Blob {
  let totalSamples = 0;
  for (const c of chunks) totalSamples += c.length;
  const dataByteLen = totalSamples * 2;
  const buf = new ArrayBuffer(44 + dataByteLen);
  const view = new DataView(buf);
  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i));
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataByteLen, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 16000, true);
  view.setUint32(28, 32000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataByteLen, true);
  const dst = new Int16Array(buf, 44, totalSamples);
  let offset = 0;
  for (const c of chunks) {
    dst.set(c, offset);
    offset += c.length;
  }
  return new Blob([buf], { type: 'audio/wav' });
}

function getWsBaseUrl(): string {
  if (typeof window === 'undefined') return 'ws://localhost:3000/api/v1';
  const apiEnv = process.env.NEXT_PUBLIC_API_URL;
  if (apiEnv && apiEnv.startsWith('http')) {
    return apiEnv.replace(/^http/, 'ws').replace(/\/$/, '');
  }
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/api/v1`;
}

const CONFIRM_PHRASE = 'yes yes yes';
const WAKE_RE = /\b(start\s+chat|start\s+voice\s+chat|start\s+the\s+chat|open\s+chat|open\s+voice\s+chat|begin\s+chat|chat\s+shuru\s+karo|shuru\s+karo|yes[\s,.!]+yes[\s,.!]+yes|ok[\s,.!]+ok[\s,.!]+ok|haan[\s,.!]+haan[\s,.!]+haan|start[\s,.!]+start[\s,.!]+start|yes\s+start\s+now)\b|चैट\s*शुरू|शुरू\s*करो|हाँ\s*हाँ/i;
const CANCEL_RE = /\b(stop[\s,.!]+stop[\s,.!]+stop|stop\s+stop|cancel\s+chat|stop\s+chat|close\s+chat|end\s+chat|minimize\s+chat|exit\s+chat|chat\s+band\s+karo|band\s+karo|ruk\s+jao)\b|चैट\s*बंद|बंद\s*करो/i;

function matchesThreeWordPhrase(txt: string): boolean {
  const norm = (txt || '').toLowerCase().replace(/[^a-z0-9\u0900-\u097f\s]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!norm) return false;
  if (/\b(yes[\s,]+yes|ok(?:ay)?[\s,]+ok(?:ay)?|haan[\s,]+haan|ha[\s,]+ha|start[\s,]+start|yes\s+start\s+now)\b/i.test(norm)) {
    return true;
  }
  const words = norm.split(' ').filter(Boolean);
  const yesLikes = words.filter(w => ['yes', 'yeah', 'yep', 'haan', 'ha', 'ok', 'okay', 'start', 'जी', 'हाँ', 'हां'].includes(w)).length;
  return yesLikes >= 2;
}

function isReceptionistSession(pathname?: string | null): boolean {
  if (pathname && pathname.startsWith('/receptionist')) return true;
  if (typeof window !== 'undefined') {
    if (window.location.pathname.startsWith('/receptionist')) return true;
    try {
      if (window.localStorage.getItem('user_role') === 'RECEPTIONIST') return true;
    } catch {}
  }
  return false;
}

export const VoiceCallProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const pathname = usePathname();
  const { hasFace } = useGesture();
  // Standby by default: listens offline locally ONLY for wake/confirmation phrases until unlocked
  const [isCallActive, setIsCallActive] = useState<boolean>(false);
  const [phraseGatePending, setPhraseGatePending] = useState<boolean>(false);
  const [phrasePromptReason, setPhrasePromptReason] = useState<'face' | 'speech' | null>(null);
  const [callStatus, setCallStatus] = useState<CallStatus>('IDLE');
  const [listen247, setListen247] = useState<boolean>(false);
  const [aiMode, setAiMode] = useState<'local' | 'huggingface' | 'simple'>('local');
  const [isMuted, setIsMuted] = useState<boolean>(false);
  const [isHearingUser, setIsHearingUser] = useState<boolean>(false);
  const [micLevel, setMicLevel] = useState<number>(0);
  const [micMode, setMicMode] = useState<MicMode>('browser_ws');
  const [speechLang, setSpeechLangState] = useState<SpeechLang>('en-IN');
  const [micError, setMicError] = useState<string | null>(null);
  const [activeModel, setActiveModel] = useState<string>('Qwen (standby)');
  const [intakeStage, setIntakeStageState] = useState<string>('START');
  const hearingDecayRef = useRef<any>(null);
  const sttWatchdogRef = useRef<any>(null);
  const speechLangRef = useRef<SpeechLang>('en-IN');
  const intakeStageRef = useRef<string>('START');

  const updateIntakeStage = useCallback((nextStage?: string | null) => {
    const clean = (nextStage || 'START').trim() || 'START';
    setIntakeStageState(clean);
    intakeStageRef.current = clean;
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      try {
        wsRef.current.send(JSON.stringify({ type: 'config', intake_stage: clean }));
      } catch {}
    }
  }, []);

  const triggerHearingPulse = useCallback(() => {
    setIsHearingUser(true);
    if (hearingDecayRef.current) clearTimeout(hearingDecayRef.current);
    hearingDecayRef.current = setTimeout(() => {
      setIsHearingUser(false);
    }, 1500);
  }, []);

  const [liveTranscript, setLiveTranscript] = useState<string>('');
  const [latestUserQuery, setLatestUserQuery] = useState<string>('');
  const [latestAssistantReply, setLatestAssistantReply] = useState<string>('');
  const [processingText, setProcessingText] = useState<string>('');
  const [processingElapsed, setProcessingElapsed] = useState<number>(0);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [sessionId, setSessionId] = useState<string>('');
  const [latestTicket, setLatestTicket] = useState<any | null>(null);
  const [isIvrMode, setIsIvrMode] = useState<boolean>(false);
  const [screenContext] = useState<ScreenContext>({
    page: typeof window !== 'undefined' ? window.location.pathname : '/kiosk',
    step: 'Step 1: Patient Identity',
    active_field: 'name',
    typing_value: '',
    patient_name: '',
    patient_phone: '',
  });
  const screenContextRef = useRef<ScreenContext>(screenContext);

  const updateScreenContext = useCallback((ctx: Partial<ScreenContext>) => {
    // Update mutable ref directly without forcing root-tree re-renders on every keystroke
    screenContextRef.current = { ...screenContextRef.current, ...ctx };
  }, []);

  // Listen to kiosk custom events & real-time input typing
  useEffect(() => {
    if (typeof window === 'undefined') return;

    const handleKioskUpdate = (e: any) => {
      if (e.detail) updateScreenContext(e.detail);
    };

    const handleGlobalInput = (e: Event) => {
      if (typeof window === 'undefined' || !window.location.pathname.startsWith('/kiosk')) return;
      const target = e.target as HTMLInputElement | HTMLTextAreaElement;
      if (!target || (target.tagName !== 'INPUT' && target.tagName !== 'TEXTAREA')) return;
      // Do not track Voice AI modal / FloatingBoard inputs as kiosk patient form fields
      if (target.closest('aside[aria-label="24/7 Voice AI Assistant Overlay"], [data-floating-board="true"]')) {
        return;
      }
      const field = target.name || target.placeholder || target.id || 'field';
      const val = target.value;
      updateScreenContext({
        page: window.location.pathname,
        active_field: field,
        typing_value: val,
        patient_name: field.toLowerCase().includes('name') ? val : screenContextRef.current.patient_name,
        patient_phone: field.toLowerCase().includes('phone') ? val : screenContextRef.current.patient_phone,
      });
    };

    window.addEventListener('kiosk-screen-update', handleKioskUpdate);
    window.addEventListener('input', handleGlobalInput, false);
    return () => {
      window.removeEventListener('kiosk-screen-update', handleKioskUpdate);
      window.removeEventListener('input', handleGlobalInput, false);
    };
  }, [updateScreenContext]);

  // Mutable refs for safe event/async access
  const isReceptionistRef = useRef<boolean>(false);
  const isCallActiveRef = useRef<boolean>(false);
  const listen247Ref = useRef<boolean>(false);
  const phraseGatePendingRef = useRef<boolean>(false);
  const gateConfirmedAtRef = useRef<number>(0);
  const lastGatePromptAtRef = useRef<number>(0);
  const lastFaceDismissedAtRef = useRef<number>(0);
  const faceStableTimerRef = useRef<any>(null);
  const isMutedRef = useRef<boolean>(false);
  const isSpeakingRef = useRef<boolean>(false);
  const isProcessingRef = useRef<boolean>(false);
  const micModeRef = useRef<MicMode>('browser_ws');
  const lastAiEndedAtRef = useRef<number>(0);
  const lastAiTextRef = useRef<string>('');
  const lastSubmittedRef = useRef<{ text: string; at: number }>({ text: '', at: 0 });
  const lastCommandAtRef = useRef<number>(0);

  const wsRef = useRef<WebSocket | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const isConnectingRef = useRef<boolean>(false);
  const browserStallTimerRef = useRef<any>(null);
  const nonZeroFramesRef = useRef<number>(0);
  const ttsWatchdogRef = useRef<any>(null);
  const speakSeqRef = useRef<number>(0);
  const isGreetingInFlightRef = useRef<boolean>(false);
  const sessionIdRef = useRef<string>('');
  const messagesRef = useRef<ChatMessage[]>([]);
  const latestTicketRef = useRef<any | null>(null);

  // Voice Note (record-first, batch-decode) state & refs
  const [isRecordingNote, setIsRecordingNote] = useState<boolean>(false);
  const [isDecodingNote, setIsDecodingNote] = useState<boolean>(false);
  const [noteDurationSec, setNoteDurationSec] = useState<number>(0);
  const [noteError, setNoteError] = useState<string | null>(null);
  const [lastDecodedNote, setLastDecodedNote] = useState<DecodedNoteResult | null>(null);
  const isRecordingNoteRef = useRef<boolean>(false);
  const isDecodingNoteRef = useRef<boolean>(false);
  const noteSeqRef = useRef<number>(0);
  const noteRecordModeRef = useRef<'browser' | 'host_mic' | null>(null);
  const noteStreamRef = useRef<MediaStream | null>(null);
  const noteAudioCtxRef = useRef<AudioContext | null>(null);
  const noteProcessorRef = useRef<ScriptProcessorNode | null>(null);
  const noteChunksRef = useRef<Int16Array[]>([]);
  const noteNonZeroFramesRef = useRef<number>(0);
  const noteTimerRef = useRef<any>(null);
  const noteSilenceWatchTimerRef = useRef<any>(null);
  const noteHostPollRef = useRef<any>(null);
  const wasMutedBeforeNoteRef = useRef<boolean>(false);
  const cancelNoteRecordingRef = useRef<() => Promise<void>>(async () => {});

  useEffect(() => {
    isCallActiveRef.current = isCallActive;
  }, [isCallActive]);

  useEffect(() => {
    isMutedRef.current = isMuted;
  }, [isMuted]);

  useEffect(() => {
    micModeRef.current = micMode;
  }, [micMode]);

  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  useEffect(() => {
    latestTicketRef.current = latestTicket;
  }, [latestTicket]);

  // Every page load / refresh creates a brand-new unique session and wipes stale chat data
  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      sessionStorage.removeItem('mediverse_voice_session_id');
      sessionStorage.removeItem('mediverse_voice_messages');
      sessionStorage.removeItem('mediverse_voice_ticket');
      localStorage.removeItem('mediverse_speech_lang');
      localStorage.removeItem('mediverse_speech_lang_manual');
    } catch {}

    const sid = 'call-session-' + Date.now().toString(36) + '-' + Math.random().toString(36).substring(2, 8);
    setSessionId(sid);
    sessionIdRef.current = sid;
    setLatestTicket(null);
    latestTicketRef.current = null;
    setSpeechLangState('en-IN');
    speechLangRef.current = 'en-IN';

    const ts = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const initMsgs: ChatMessage[] = [{ role: 'assistant', content: 'Hi', timestamp: ts }];
    setMessages(initMsgs);
    messagesRef.current = initMsgs;
  }, []);

  const cleanupAudioPipeline = useCallback(() => {
    isConnectingRef.current = false;
    if (browserStallTimerRef.current) {
      clearTimeout(browserStallTimerRef.current);
      browserStallTimerRef.current = null;
    }
    nonZeroFramesRef.current = 0;
    if (processorRef.current) {
      try {
        processorRef.current.disconnect();
      } catch {}
      processorRef.current.onaudioprocess = null;
      processorRef.current = null;
    }
    if (audioCtxRef.current) {
      try {
        audioCtxRef.current.close();
      } catch {}
      audioCtxRef.current = null;
    }
    if (streamRef.current) {
      try {
        streamRef.current.getTracks().forEach(t => t.stop());
      } catch {}
      streamRef.current = null;
    }
    if (wsRef.current) {
      try {
        wsRef.current.onclose = null;
        wsRef.current.onerror = null;
        wsRef.current.onmessage = null;
        wsRef.current.close();
      } catch {}
      wsRef.current = null;
    }
    setMicLevel(0);
  }, []);

  // Elapsed processing timer so UI shows real progress during speech STT / LLM thinking
  useEffect(() => {
    if (callStatus !== 'AI_THINKING') {
      setProcessingElapsed(0);
      return;
    }
    const startedAt = Date.now();
    setProcessingElapsed(0);
    const id = setInterval(() => {
      setProcessingElapsed(Math.max(1, Math.floor((Date.now() - startedAt) / 1000)));
    }, 500);
    return () => clearInterval(id);
  }, [callStatus]);

  // Interruption disabled intentionally: always let AI finish processing and speaking
  const interruptAI = useCallback(() => {}, []);

  const speakAIResponse = useCallback((text: string) => {
    if (!text) return;

    const mySpeakSeq = ++speakSeqRef.current;
    cancelCurrentTTS();
    lastAiTextRef.current = text.toLowerCase();
    isSpeakingRef.current = true;
    setCallStatus('AI_SPEAKING');

    const armWatchdog = (ms: number) => {
      if (ttsWatchdogRef.current) clearTimeout(ttsWatchdogRef.current);
      ttsWatchdogRef.current = setTimeout(() => {
        if (mySpeakSeq !== speakSeqRef.current) return;
        isSpeakingRef.current = false;
        lastAiEndedAtRef.current = Date.now();
        if (isCallActiveRef.current && !isMutedRef.current) {
          setCallStatus('LISTENING');
        } else if (!isCallActiveRef.current) {
          setCallStatus('STANDBY');
        }
      }, ms);
    };

    // Allow time for cloud ElevenLabs fetch before falling back to watchdog
    armWatchdog(18000);

    const finishSpeaking = () => {
      if (mySpeakSeq !== speakSeqRef.current) return;
      if (ttsWatchdogRef.current) clearTimeout(ttsWatchdogRef.current);
      isSpeakingRef.current = false;
      lastAiEndedAtRef.current = Date.now();
      if (isCallActiveRef.current && !isMutedRef.current) {
        setCallStatus('LISTENING');
      } else if (!isCallActiveRef.current) {
        setCallStatus('STANDBY');
      }
    };

    const hasDevanagari = /[\u0900-\u097F]/.test(text);
    const hasHinglish = /\b(aap|aapke|aapko|bukhar|dard|karein|kahein|kripya|namaste|dhanyawaad|theek|ji)\b/i.test(text);
    const ttsLang = hasDevanagari || hasHinglish ? 'hi-IN' : 'en-IN';

    speakBilingualText({
      text,
      lang: ttsLang,
      onStart: () => {
        if (mySpeakSeq !== speakSeqRef.current) return;
        isSpeakingRef.current = true;
        setCallStatus('AI_SPEAKING');
        // Now that audio started playing, extend watchdog cleanly for full utterance duration
        armWatchdog(Math.min(45000, Math.max(8000, text.length * 100 + 2500)));
      },
      onEnd: finishSpeaking,
      onError: finishSpeaking,
    });
  }, []);

  const processUserMessage = useCallback(
    async (userText: string) => {
      const cleaned = (userText || '').trim();
      if (!cleaned || isProcessingRef.current || isSpeakingRef.current) return;

      // Deduplicate identical transcripts within 1.2s
      const now = Date.now();
      if (lastSubmittedRef.current.text === cleaned.toLowerCase() && now - lastSubmittedRef.current.at < 1200) {
        return;
      }
      lastSubmittedRef.current = { text: cleaned.toLowerCase(), at: now };

      isProcessingRef.current = true;
      setProcessingText(cleaned);
      setCallStatus('AI_THINKING');

      const timestamp = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      setLatestUserQuery(cleaned);
      setMessages(prev => [...prev, { role: 'user', content: cleaned, timestamp }]);

      try {
        const origin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000';
        const apiUrl = process.env.NEXT_PUBLIC_API_URL || `${origin}/api/v1`;

        const res = await fetch(`${apiUrl}/ai_voice/chat`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            session_id: sessionIdRef.current,
            message: cleaned,
            screen_context: {
              ...(screenContextRef.current || {}),
              speech_lang: speechLangRef.current || 'en-IN',
              origin,
            },
            history: messagesRef.current.slice(-12).map(m => ({ role: m.role, content: m.content })),
            last_ticket: latestTicketRef.current,
          }),
        });

        if (!res.ok) throw new Error('Voice API error');

        const data = await res.json();
        if (data.model_used) {
          setActiveModel(String(data.model_used));
        }
        if (data.intake_stage) {
          updateIntakeStage(String(data.intake_stage));
        }
        const reply = data.reply || 'I am here to help you. What department or service do you need?';
        const replyTimestamp = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

        setIsIvrMode(Boolean(data.is_ivr_mode));
        setLatestAssistantReply(reply);
        setMessages(prev => [
          ...prev,
          {
            role: 'assistant',
            content: reply,
            timestamp: replyTimestamp,
            action: data.action || undefined,
            actionData: data.action_data || undefined,
            quickReplies: Array.isArray(data.quick_replies) ? data.quick_replies : undefined,
          },
        ]);

        if (data.action === 'SET_LANGUAGE' && data.action_data?.speech_lang) {
          setSpeechLang(data.action_data.speech_lang as SpeechLang);
          speakAIResponse(reply);
        } else if (data.action === 'BOOK_TICKET' && data.action_data) {
          const ticket = data.action_data.ticket || data.action_data;
          setLatestTicket(ticket);
          if (typeof window !== 'undefined') {
            localStorage.setItem('current_ticket', JSON.stringify(ticket));
          }
          speakAIResponse(reply);
        } else if (data.action === 'GENERATE_RECEIPT' && data.action_data) {
          speakAIResponse(reply);
          let ticketIdToUse = data.action_data.ticket_id;
          if (!ticketIdToUse || ticketIdToUse === 'UNKNOWN') {
            if (latestTicketRef.current?.ticket_id) {
              ticketIdToUse = latestTicketRef.current.ticket_id;
            } else if (typeof window !== 'undefined') {
              try {
                const stored = localStorage.getItem('current_ticket');
                if (stored) ticketIdToUse = JSON.parse(stored).ticket_id;
              } catch {}
            }
          }
          if (ticketIdToUse && ticketIdToUse !== 'UNKNOWN') {
            const receiptLink = `${origin}/receipt?id=${encodeURIComponent(ticketIdToUse)}`;
            setTimeout(() => {
              setMessages(prev => [
                ...prev,
                {
                  role: 'assistant',
                  content: `Here is your digital receipt link: [VIEW RECEIPT](${receiptLink})`,
                  timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
                },
              ]);
            }, 400);
          }
        } else if (data.action === 'FILL_KIOSK_FIELD' && data.action_data) {
          speakAIResponse(reply);
          if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('kiosk-fill-field', { detail: data.action_data }));
          }
        } else if (data.action === 'CHANGE_KIOSK_STEP' && data.action_data) {
          speakAIResponse(reply);
          if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('kiosk-change-step', { detail: data.action_data }));
          }
        } else if (data.action === 'GO_TO_VOICE_ASSISTANT') {
          speakAIResponse(reply);
          if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('open-voice-overlay'));
          }
        } else if (data.action === 'CANCEL_CHAT') {
          endCallRef.current();
        } else {
          speakAIResponse(reply);
        }
      } catch {
        const errMsg = "I'm having trouble connecting right now. Please try speaking again.";
        setMessages(prev => [
          ...prev,
          { role: 'assistant', content: errMsg, timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) },
        ]);
        speakAIResponse(errMsg);
      } finally {
        isProcessingRef.current = false;
        setProcessingText('');
        if (!isSpeakingRef.current && isCallActiveRef.current && !isMutedRef.current) {
          setCallStatus('LISTENING');
        }
      }
    },
    [speakAIResponse]
  );

  const startCallRef = useRef<(options?: { skipGreet?: boolean; afterGate?: boolean }) => void>(() => {});

  const sendFileInChat = useCallback(
    async (file: File, purpose: string = 'auto') => {
      if (!file || isProcessingRef.current) return;
      if (!isCallActiveRef.current) {
        startCallRef.current({ skipGreet: true });
      }
      isProcessingRef.current = true;
      setProcessingText(`Uploading ${file.name}...`);
      setCallStatus('AI_THINKING');

      const timestamp = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      setMessages(prev => [...prev, { role: 'user', content: `Uploaded file: **${file.name}**`, timestamp }]);

      try {
        const origin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000';
        const apiUrl = process.env.NEXT_PUBLIC_API_URL || `${origin}/api/v1`;
        const fd = new FormData();
        fd.append('session_id', sessionIdRef.current);
        fd.append('purpose', purpose);
        fd.append('file', file);

        const res = await fetch(`${apiUrl}/ai_voice/upload-chat-file`, {
          method: 'POST',
          body: fd,
        });
        if (!res.ok) throw new Error(`File upload failed (${res.status})`);
        const data = await res.json();
        if (data.model_used) setActiveModel(String(data.model_used));
        if (data.intake_stage) updateIntakeStage(String(data.intake_stage));
        const reply = data.reply || `Saved **${file.name}** cleanly.`;
        const replyTimestamp = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        setLatestAssistantReply(reply);
        setMessages(prev => [
          ...prev,
          {
            role: 'assistant',
            content: reply,
            timestamp: replyTimestamp,
            action: data.action || undefined,
            actionData: data.action_data || undefined,
            quickReplies: Array.isArray(data.quick_replies) ? data.quick_replies : undefined,
          },
        ]);
        speakAIResponse(reply);
      } catch {
        const errMsg = `Could not process ${file.name}. Please try uploading the PDF or image again.`;
        setMessages(prev => [
          ...prev,
          { role: 'assistant', content: errMsg, timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) },
        ]);
        speakAIResponse(errMsg);
      } finally {
        isProcessingRef.current = false;
        setProcessingText('');
        if (!isSpeakingRef.current && isCallActiveRef.current && !isMutedRef.current) {
          setCallStatus('LISTENING');
        }
      }
    },
    [speakAIResponse]
  );

  const endCallRef = useRef<() => void>(() => {});
  const beginPhraseGateRef = useRef<(reason: 'face' | 'speech', heardTxt?: string) => void>(() => {});
  const confirmPhraseGateRef = useRef<() => void>(() => {});
  const dismissPhraseGateRef = useRef<() => void>(() => {});

  // Core WebSocket + PCM listener (runs in light 'wake' standby OR active 'chat' mode)
  const connectAlwaysOnListener = useCallback(
    async (preferredMode?: MicMode) => {
      if (typeof window === 'undefined') return;
      if (isReceptionistRef.current || isReceptionistSession(pathname)) {
        cleanupAudioPipeline();
        return;
      }
      if (!listen247Ref.current && !isCallActiveRef.current) return;
      if (isMutedRef.current) return;
      if (isRecordingNoteRef.current || isDecodingNoteRef.current) return;
      if (isConnectingRef.current) return;
      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) return;

      isConnectingRef.current = true;
      setMicError(null);
      if (!isSpeakingRef.current && !isProcessingRef.current && isCallActiveRef.current) {
        setCallStatus('CONNECTING');
      }

      const modeToTry: MicMode = preferredMode || micModeRef.current || 'browser_ws';
      const lang = speechLangRef.current || 'en-IN';
      const listenMode = isCallActiveRef.current ? 'chat' : 'wake';
      const wsBase = getWsBaseUrl();

      const attachWsHandlers = (ws: WebSocket, activeMode: MicMode) => {
        ws.onmessage = ev => {
          try {
            const msg = JSON.parse(ev.data);
            if (msg.type === 'ready') {
              setMicMode(activeMode);
              setMicError(null);
              if (!isSpeakingRef.current && !isProcessingRef.current && !isMutedRef.current) {
                setCallStatus(isCallActiveRef.current ? 'LISTENING' : 'STANDBY');
              }
            } else if (msg.type === 'processing') {
              if (isCallActiveRef.current && !isSpeakingRef.current && !isProcessingRef.current && !isMutedRef.current) {
                const hintTxt = (msg.text || '').trim();
                setLiveTranscript('');
                setProcessingText(hintTxt || 'speech detected');
                setCallStatus('AI_THINKING');
                if (sttWatchdogRef.current) clearTimeout(sttWatchdogRef.current);
                sttWatchdogRef.current = setTimeout(() => {
                  sttWatchdogRef.current = null;
                  if (!isProcessingRef.current && !isSpeakingRef.current && isCallActiveRef.current) {
                    setProcessingText('');
                    setCallStatus(isMutedRef.current ? 'MUTED' : 'LISTENING');
                  }
                }, 8500);
              }
            } else if (msg.type === 'vad') {
              if (!isMutedRef.current && !isSpeakingRef.current && !isProcessingRef.current) {
                const lvl = msg.rms ?? 0;
                setMicLevel(lvl);
                if (isCallActiveRef.current && (msg.speaking || lvl >= 3)) {
                  triggerHearingPulse();
                  setCallStatus('USER_SPEAKING');
                }
              }
            } else if (msg.type === 'partial') {
              if (isSpeakingRef.current || isProcessingRef.current) {
                return;
              }
              const txt = (msg.text || '').trim();
              if (!txt) return;

              const msSinceAiPartial = Date.now() - lastAiEndedAtRef.current;
              const lowPartial = txt.toLowerCase();
              const isAiSelfEcho =
                msSinceAiPartial < 1500 &&
                Boolean(lastAiTextRef.current) &&
                lastAiTextRef.current.includes(lowPartial);
              if (isAiSelfEcho) {
                return;
              }

              // Cancel when idle/listening on "stop stop stop" or "cancel chat"
              if (CANCEL_RE.test(txt) && Date.now() - lastCommandAtRef.current > 1200) {
                lastCommandAtRef.current = Date.now();
                setLiveTranscript('');
                if (phraseGatePendingRef.current) {
                  dismissPhraseGateRef.current();
                } else if (isCallActiveRef.current) {
                  endCallRef.current();
                }
                return;
              }

              // Voice Gate Verification: must repeat easy 3-word phrase ("yes yes yes")
              if (phraseGatePendingRef.current) {
                triggerHearingPulse();
                setLiveTranscript(txt);
                if (matchesThreeWordPhrase(txt) && Date.now() - lastCommandAtRef.current > 1200) {
                  lastCommandAtRef.current = Date.now();
                  setLiveTranscript('');
                  confirmPhraseGateRef.current();
                }
                return;
              }

              // Wake phrase while in Standby
              if (!isCallActiveRef.current) {
                if (WAKE_RE.test(txt) && Date.now() - lastCommandAtRef.current > 1200) {
                  lastCommandAtRef.current = Date.now();
                  setLiveTranscript('');
                  startCallRef.current();
                }
                return;
              }

              triggerHearingPulse();
              setLiveTranscript(txt);
              setCallStatus('USER_SPEAKING');
            } else if (msg.type === 'final') {
              if (sttWatchdogRef.current) {
                clearTimeout(sttWatchdogRef.current);
                sttWatchdogRef.current = null;
              }
              // Never allow user voice to interrupt AI while thinking or speaking
              if (isSpeakingRef.current || isProcessingRef.current) {
                setLiveTranscript('');
                return;
              }
              const txt = (msg.text || '').trim();
              setLiveTranscript('');
              setProcessingText('');
              if (!txt) {
                if (isCallActiveRef.current && !isMutedRef.current) {
                  setCallStatus('LISTENING');
                }
                return;
              }

              // Guard against AI hearing its own speaker TTS echo (including partial/multi-word speaker leakage)
              const msSinceAi = Date.now() - lastAiEndedAtRef.current;
              const lowTxt = txt.toLowerCase();
              if (msSinceAi < 2200 && isAiEchoText(lowTxt, lastAiTextRef.current)) {
                setProcessingText('');
                if (isCallActiveRef.current && !isMutedRef.current) {
                  setCallStatus('LISTENING');
                }
                return;
              }

              // Immediate cancel when AI is finished on "stop stop stop" or "cancel chat"
              if (CANCEL_RE.test(txt) && Date.now() - lastCommandAtRef.current > 1200) {
                lastCommandAtRef.current = Date.now();
                setProcessingText('');
                if (phraseGatePendingRef.current) {
                  dismissPhraseGateRef.current();
                } else if (isCallActiveRef.current) {
                  endCallRef.current();
                }
                return;
              }

              // Gate Verification mode: accept "yes yes yes", block random chatter without looping self-echo reminders
              if (phraseGatePendingRef.current) {
                setProcessingText('');
                if (matchesThreeWordPhrase(txt)) {
                  lastCommandAtRef.current = Date.now();
                  confirmPhraseGateRef.current();
                } else if (
                  msSinceAi >= 2200 &&
                  isMeaningfulVoiceTranscript(txt) &&
                  Date.now() - lastGatePromptAtRef.current > 20000
                ) {
                  lastGatePromptAtRef.current = Date.now();
                  const remind = `Say "${CONFIRM_PHRASE}" to start, or "stop stop stop" to close.`;
                  setMessages(prev => {
                    const last = prev[prev.length - 1];
                    if (last && last.role === 'assistant' && last.content === remind) return prev;
                    return [
                      ...prev,
                      { role: 'assistant', content: remind, timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) },
                    ];
                  });
                  speakAIResponse(remind);
                }
                return;
              }

              // Wake phrase or random-speech confirmation check while in Standby
              if (!isCallActiveRef.current) {
                setProcessingText('');
                if (matchesThreeWordPhrase(txt) || (WAKE_RE.test(txt) && Date.now() - lastCommandAtRef.current > 1200)) {
                  lastCommandAtRef.current = Date.now();
                  startCallRef.current();
                } else if (
                  isMeaningfulVoiceTranscript(txt) &&
                  Date.now() - lastGatePromptAtRef.current > 20000 &&
                  Date.now() - lastFaceDismissedAtRef.current > 8000
                ) {
                  beginPhraseGateRef.current('speech', txt);
                }
                return;
              }

              // Suppress trailing final echo of the 3-word wake gate confirmation ("yes yes yes")
              if (matchesThreeWordPhrase(txt) && Date.now() - gateConfirmedAtRef.current < 3500) {
                setProcessingText('');
                return;
              }

              // Ignore stray single filler/background noise fragments ('and', 'if', 'the', 'uh', etc.)
              if (!isMeaningfulVoiceTranscript(txt, intakeStageRef.current)) {
                setProcessingText('');
                if (isCallActiveRef.current && !isMutedRef.current) {
                  setCallStatus('LISTENING');
                }
                return;
              }

              processUserMessage(txt);
            } else if (msg.type === 'error') {
              setMicError(msg.detail || 'STT error');
            }
          } catch {}
        };

        ws.onerror = () => {
          isConnectingRef.current = false;
        };

        ws.onclose = () => {
          isConnectingRef.current = false;
          wsRef.current = null;
        };
      };

      if (modeToTry === 'browser_ws') {
        try {
          if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
            throw new Error('Browser mediaDevices unavailable (switching to host mic)');
          }

          // Timeout guard so pending browser mic prompts (e.g. Brave Shields) never stall forever
          const stream = await Promise.race([
            navigator.mediaDevices.getUserMedia({
              audio: {
                echoCancellation: true,
                noiseSuppression: true,
                autoGainControl: true,
                channelCount: 1,
              },
            }),
            new Promise<never>((_, reject) =>
              setTimeout(() => reject(new Error('Browser mic request timed out (switching to host mic)')), 3500)
            ),
          ]);

          if (isMutedRef.current) {
            stream.getTracks().forEach(t => t.stop());
            isConnectingRef.current = false;
            return;
          }

          cleanupAudioPipeline();
          isConnectingRef.current = true;
          streamRef.current = stream;

          const AudioCtx = (window as any).AudioContext || (window as any).webkitAudioContext;
          const ctx: AudioContext = new AudioCtx();
          audioCtxRef.current = ctx;
          if (ctx.state === 'suspended') {
            ctx.resume().catch(() => {});
          }

          const source = ctx.createMediaStreamSource(stream);
          const processor = ctx.createScriptProcessor(4096, 1, 1);
          const silentSink = ctx.createGain();
          silentSink.gain.value = 0;

          processorRef.current = processor;
          source.connect(processor);
          processor.connect(silentSink);
          silentSink.connect(ctx.destination);

          const ws = new WebSocket(`${wsBase}/ai_voice/ws/listen?lang=${encodeURIComponent(lang)}&mode=${listenMode}&intake_stage=${encodeURIComponent(intakeStageRef.current || 'START')}`);
          ws.binaryType = 'arraybuffer';
          wsRef.current = ws;
          attachWsHandlers(ws, 'browser_ws');

          ws.onopen = () => {
            isConnectingRef.current = false;
            setMicMode('browser_ws');
            setMicError(null);
            if (!isSpeakingRef.current && !isProcessingRef.current) {
              setCallStatus(isCallActiveRef.current ? 'LISTENING' : 'STANDBY');
            }
            // If browser sends zero live PCM frames (e.g. suspended AudioContext or muted browser stream), fallback on localhost
            if (browserStallTimerRef.current) clearTimeout(browserStallTimerRef.current);
            browserStallTimerRef.current = setTimeout(() => {
              const isLocalHost =
                window.location.hostname === 'localhost' ||
                window.location.hostname === '127.0.0.1';
              if (
                isLocalHost &&
                !isMutedRef.current &&
                micModeRef.current === 'browser_ws' &&
                nonZeroFramesRef.current === 0
              ) {
                console.warn('Browser mic yielded no audio frames; switching to host kiosk microphone.');
                cleanupAudioPipeline();
                connectAlwaysOnListener('host_mic_ws');
              }
            }, 3000);
          };

          processor.onaudioprocess = ev => {
            if (isMutedRef.current) return;
            const inputData = ev.inputBuffer.getChannelData(0);

            let sum = 0;
            for (let i = 0; i < inputData.length; i += 4) {
              sum += inputData[i] * inputData[i];
            }
            const rms = Math.sqrt(sum / Math.max(1, inputData.length / 4));
            if (rms > 0.0001) {
              nonZeroFramesRef.current += 1;
            }
            const lvl = isSpeakingRef.current || isProcessingRef.current ? 0 : Math.min(100, Math.round(rms * 900));
            setMicLevel(lvl);
            if (isCallActiveRef.current && lvl >= 6 && !isSpeakingRef.current && !isProcessingRef.current) {
              triggerHearingPulse();
            }

            if (ws.readyState === WebSocket.OPEN) {
              const pcm16k = downsampleTo16kInt16(inputData, ctx.sampleRate);
              ws.send(pcm16k.buffer);
            }
          };
          return;
        } catch (err: any) {
          cleanupAudioPipeline();
          const isLocalHost =
            window.location.hostname === 'localhost' ||
            window.location.hostname === '127.0.0.1';
          if (isLocalHost) {
            console.warn('Browser mic unavailable, falling back to kiosk host microphone:', err?.message);
            isConnectingRef.current = false;
            await connectAlwaysOnListener('host_mic_ws');
            return;
          }
          setMicError(err?.name === 'NotAllowedError' ? 'Mic permission denied — click Allow' : (err?.message || 'Mic unavailable'));
          setIsMuted(true);
          setCallStatus('MUTED');
          isConnectingRef.current = false;
          return;
        }
      }

      // Host Kiosk Microphone Mode (Windows sounddevice -> Vosk/Google STT over WebSocket)
      try {
        cleanupAudioPipeline();
        isConnectingRef.current = true;
        const ws = new WebSocket(`${wsBase}/ai_voice/ws/host-mic?lang=${encodeURIComponent(lang)}&mode=${listenMode}&intake_stage=${encodeURIComponent(intakeStageRef.current || 'START')}`);
        wsRef.current = ws;
        attachWsHandlers(ws, 'host_mic_ws');
        ws.onopen = () => {
          isConnectingRef.current = false;
          setMicMode('host_mic_ws');
          setMicError(null);
          if (!isSpeakingRef.current && !isProcessingRef.current) {
            setCallStatus(isCallActiveRef.current ? 'LISTENING' : 'STANDBY');
          }
        };
      } catch (err: any) {
        isConnectingRef.current = false;
        setMicError(err?.message || 'Host mic unavailable');
      }
    },
    [cleanupAudioPipeline, interruptAI, processUserMessage, triggerHearingPulse]
  );

  // Disable and clean up patient Voice AI whenever Receptionist is logged in or on /receptionist
  useEffect(() => {
    const syncRoleGuard = () => {
      const activeRec = isReceptionistSession(pathname);
      const wasRec = isReceptionistRef.current;
      isReceptionistRef.current = activeRec;
      if (activeRec) {
        setIsCallActive(false);
        isCallActiveRef.current = false;
        setIsHearingUser(false);
        setLiveTranscript('');
        setCallStatus('MUTED');
        cancelCurrentTTS();
        isSpeakingRef.current = false;
        isProcessingRef.current = false;
        cleanupAudioPipeline();
      } else if (wasRec && !isMutedRef.current && (listen247Ref.current || isCallActiveRef.current)) {
        setCallStatus(isCallActiveRef.current ? 'CONNECTING' : 'STANDBY');
        connectAlwaysOnListener();
      }
    };

    syncRoleGuard();
    if (typeof window === 'undefined') return;
    window.addEventListener('storage', syncRoleGuard);
    window.addEventListener('mediverse-role-change', syncRoleGuard);
    return () => {
      window.removeEventListener('storage', syncRoleGuard);
      window.removeEventListener('mediverse-role-change', syncRoleGuard);
    };
  }, [pathname, cleanupAudioPipeline, connectAlwaysOnListener]);

  // Sync Listen 24/7 & AI Mode settings from backend + Settings panel toggle
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const applyListenSetting = (en: boolean) => {
      listen247Ref.current = en;
      setListen247(en);
      if (isReceptionistRef.current || isReceptionistSession(pathname)) return;
      if (!en) {
        if (!isCallActiveRef.current) {
          cleanupAudioPipeline();
          setCallStatus('IDLE');
        }
        if (phraseGatePendingRef.current) {
          setPhraseGatePending(false);
          phraseGatePendingRef.current = false;
          setPhrasePromptReason(null);
        }
      } else if (!isMutedRef.current) {
        setCallStatus(isCallActiveRef.current ? 'LISTENING' : 'STANDBY');
        connectAlwaysOnListener();
      }
    };

    try {
      const savedL = localStorage.getItem('MediVERSE_listen_24_7');
      if (savedL !== null) applyListenSetting(savedL === 'true');
      const savedM = localStorage.getItem('MediVERSE_ai_mode') as 'local' | 'huggingface' | 'simple' | null;
      if (savedM && ['local', 'huggingface', 'simple'].includes(savedM)) setAiMode(savedM);
    } catch {}

    const origin = window.location.origin;
    const apiUrl = process.env.NEXT_PUBLIC_API_URL || `${origin}/api/v1`;
    fetch(`${apiUrl}/settings/listen_247`)
      .then(r => (r.ok ? r.json() : null))
      .then(d => {
        if (typeof d?.enabled === 'boolean') {
          try { localStorage.setItem('MediVERSE_listen_24_7', String(d.enabled)); } catch {}
          applyListenSetting(d.enabled);
        }
      })
      .catch(() => {});
    fetch(`${apiUrl}/settings/ai_mode`)
      .then(r => (r.ok ? r.json() : null))
      .then(d => {
        if (d?.mode && ['local', 'huggingface', 'simple'].includes(d.mode)) {
          setAiMode(d.mode);
          try { localStorage.setItem('MediVERSE_ai_mode', d.mode); } catch {}
        }
      })
      .catch(() => {});

    const onListenEvent = (e: Event) => {
      const en = Boolean((e as CustomEvent)?.detail?.enabled);
      applyListenSetting(en);
    };
    const onModeEvent = (e: Event) => {
      const m = (e as CustomEvent)?.detail?.mode;
      if (m && ['local', 'huggingface', 'simple'].includes(m)) setAiMode(m);
    };
    window.addEventListener('mediverse-listen-247-change', onListenEvent);
    window.addEventListener('mediverse-ai-mode-change', onModeEvent);
    return () => {
      window.removeEventListener('mediverse-listen-247-change', onListenEvent);
      window.removeEventListener('mediverse-ai-mode-change', onModeEvent);
    };
  }, [pathname, cleanupAudioPipeline, connectAlwaysOnListener]);

  // Connect automatically on mount ONLY when Listen 24/7 is enabled (never Receptionist)
  useEffect(() => {
    if (!isReceptionistSession(pathname)) {
      isReceptionistRef.current = false;
      if (listen247Ref.current) {
        connectAlwaysOnListener();
      } else {
        setCallStatus('IDLE');
      }
    } else {
      isReceptionistRef.current = true;
      cleanupAudioPipeline();
    }
    return () => {
      cleanupAudioPipeline();
    };
  }, []);

  // Self-Healing 2.5s Watchdog: only keeps WebSocket alive when actively chatting or Listen 24/7 is ON
  useEffect(() => {
    const interval = setInterval(() => {
      if (isReceptionistSession(pathname)) {
        if (!isReceptionistRef.current) {
          isReceptionistRef.current = true;
          cleanupAudioPipeline();
        }
        return;
      }
      isReceptionistRef.current = false;
      if (!isCallActiveRef.current && !listen247Ref.current) {
        return;
      }
      if (isRecordingNoteRef.current || isDecodingNoteRef.current) {
        return;
      }
      if (!isMutedRef.current && !isConnectingRef.current) {
        if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
          connectAlwaysOnListener();
        }
      }
    }, 2500);
    return () => clearInterval(interval);
  }, [pathname, cleanupAudioPipeline, connectAlwaysOnListener]);

  // First gesture audio-context resume & reconnect if Listen 24/7 or active call is enabled
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleGesture = () => {
      if (isReceptionistRef.current || isReceptionistSession(pathname)) return;
      if (isRecordingNoteRef.current || isDecodingNoteRef.current) return;
      if (audioCtxRef.current && audioCtxRef.current.state === 'suspended') {
        audioCtxRef.current.resume().catch(() => {});
      }
      if ((isCallActiveRef.current || listen247Ref.current) && !isMutedRef.current && (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN)) {
        connectAlwaysOnListener();
      }
    };
    window.addEventListener('pointerdown', handleGesture, { passive: true });
    window.addEventListener('keydown', handleGesture, { passive: true });
    return () => {
      window.removeEventListener('pointerdown', handleGesture);
      window.removeEventListener('keydown', handleGesture);
    };
  }, [pathname, connectAlwaysOnListener]);

  const warmupQwen = useCallback(() => {
    if (typeof window === 'undefined') return;
    const origin = window.location.origin;
    const apiUrl = process.env.NEXT_PUBLIC_API_URL || `${origin}/api/v1`;
    fetch(`${apiUrl}/ai_voice/warmup`, { method: 'POST' })
      .then(r => r.json())
      .then(d => {
        if (d?.active_backend && d.active_backend !== 'warming' && d.active_backend !== 'fallback') {
          setActiveModel(String(d.active_backend));
        } else if (d?.local_model_id) {
          setActiveModel(`Qwen (${d.local_model_id.split('/').pop()})`);
        }
      })
      .catch(() => {});
  }, []);

  const startCall = useCallback((options?: { skipGreet?: boolean; afterGate?: boolean }) => {
    if (isReceptionistRef.current || isReceptionistSession(pathname)) return;
    setIsCallActive(true);
    setIsMuted(false);
    isCallActiveRef.current = true;
    isMutedRef.current = false;
    setCallStatus('LISTENING');
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('open-voice-overlay'));
    }
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      try {
        wsRef.current.send(
          JSON.stringify({
            type: 'config',
            mode: 'chat',
            lang: speechLangRef.current || 'en-IN',
            intake_stage: intakeStageRef.current || 'START',
          })
        );
      } catch {}
    } else {
      connectAlwaysOnListener();
    }

    const msgs = messagesRef.current;
    const isTransientGreetingMsg = (m: ChatMessage) =>
      m.role === 'assistant' &&
      (m.content.trim() === 'Hi' ||
        m.content.includes(`"${CONFIRM_PHRASE}" to start`) ||
        m.content.includes('"yes yes yes" to start'));
    const hasOnlyPlaceholderOrGate = msgs.length === 0 || msgs.every(isTransientGreetingMsg);
    if (!options?.skipGreet && (options?.afterGate || hasOnlyPlaceholderOrGate) && !isGreetingInFlightRef.current) {
      isGreetingInFlightRef.current = true;
      const origin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000';
      const apiUrl = process.env.NEXT_PUBLIC_API_URL || `${origin}/api/v1`;
      fetch(`${apiUrl}/ai_voice/greet`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          session_id: sessionIdRef.current,
          lang: speechLangRef.current || 'en-IN',
          reset: true,
        }),
      })
        .then(r => (r.ok ? r.json() : null))
        .then(d => {
          if (d?.reply && isCallActiveRef.current) {
            if (d.intake_stage) updateIntakeStage(String(d.intake_stage));
            const ts = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
            const greetMsg: ChatMessage = {
              role: 'assistant',
              content: d.reply,
              timestamp: ts,
              action: d.action || undefined,
              actionData: d.action_data || undefined,
              quickReplies: Array.isArray(d.quick_replies) ? d.quick_replies : undefined,
            };
            setMessages(prev => {
              const onlyTransient = prev.length === 0 || prev.every(isTransientGreetingMsg);
              return onlyTransient ? [greetMsg] : [...prev, greetMsg];
            });
            setActiveModel(String(d.backend || 'scripted:greeting'));
            speakAIResponse(d.reply);
          }
        })
        .catch(() => {})
        .finally(() => {
          isGreetingInFlightRef.current = false;
        });
    }
  }, [pathname, connectAlwaysOnListener, speakAIResponse]);

  const endCall = useCallback(() => {
    if (isRecordingNoteRef.current) {
      void cancelNoteRecordingRef.current();
    }
    setIsCallActive(false);
    isCallActiveRef.current = false;
    setPhraseGatePending(false);
    phraseGatePendingRef.current = false;
    setPhrasePromptReason(null);
    setIsHearingUser(false);
    setLiveTranscript('');
    cancelCurrentTTS();
    isSpeakingRef.current = false;
    isProcessingRef.current = false;
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('close-voice-overlay'));
    }
    if (!listen247Ref.current) {
      cleanupAudioPipeline();
      setCallStatus(isMutedRef.current ? 'MUTED' : 'IDLE');
      return;
    }
    setCallStatus(isMutedRef.current ? 'MUTED' : 'STANDBY');
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      try {
        wsRef.current.send(JSON.stringify({ type: 'config', mode: 'wake' }));
      } catch {}
    }
  }, [cleanupAudioPipeline]);

  const beginPhraseGate = useCallback(
    (reason: 'face' | 'speech', heardTxt?: string) => {
      if (!listen247Ref.current) return;
      if (isReceptionistRef.current || isReceptionistSession(pathname) || isMutedRef.current) return;
      if (isCallActiveRef.current || phraseGatePendingRef.current) return;
      lastGatePromptAtRef.current = Date.now();
      setPhraseGatePending(true);
      phraseGatePendingRef.current = true;
      setPhrasePromptReason(reason);
      setIsCallActive(true);
      isCallActiveRef.current = true;
      setCallStatus('LISTENING');
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('open-voice-overlay'));
      }
      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
        try {
          wsRef.current.send(JSON.stringify({ type: 'config', mode: 'chat' }));
        } catch {}
      } else {
        connectAlwaysOnListener();
      }
      const promptMsg =
        reason === 'face'
          ? `Hello! Should I help you register? Say "${CONFIRM_PHRASE}" to start, or "stop stop stop" to close.`
          : `Did you say something? Say "${CONFIRM_PHRASE}" to start, or "stop stop stop" to close.`;
      const ts = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      setMessages(prev => [...prev, { role: 'assistant', content: promptMsg, timestamp: ts }]);
      speakAIResponse(promptMsg);
    },
    [pathname, connectAlwaysOnListener, speakAIResponse]
  );

  const confirmPhraseGate = useCallback(() => {
    gateConfirmedAtRef.current = Date.now();
    setPhraseGatePending(false);
    phraseGatePendingRef.current = false;
    setPhrasePromptReason(null);
    startCall({ afterGate: true });
  }, [startCall]);

  const dismissPhraseGate = useCallback(() => {
    lastFaceDismissedAtRef.current = Date.now();
    endCall();
  }, [endCall]);

  startCallRef.current = startCall;
  endCallRef.current = endCall;
  beginPhraseGateRef.current = beginPhraseGate;
  confirmPhraseGateRef.current = confirmPhraseGate;
  dismissPhraseGateRef.current = dismissPhraseGate;

  // Face detection auto-welcome: offers registration help with 3-word confirmation phrase
  useEffect(() => {
    if (!hasFace) {
      if (faceStableTimerRef.current) {
        clearTimeout(faceStableTimerRef.current);
        faceStableTimerRef.current = null;
      }
      return;
    }
    if (
      !listen247Ref.current ||
      isReceptionistRef.current ||
      isReceptionistSession(pathname) ||
      isCallActiveRef.current ||
      phraseGatePendingRef.current ||
      isMutedRef.current
    ) {
      return;
    }
    if (Date.now() - lastFaceDismissedAtRef.current < 45000 || Date.now() - lastGatePromptAtRef.current < 45000) {
      return;
    }
    faceStableTimerRef.current = setTimeout(() => {
      if (
        listen247Ref.current &&
        !isReceptionistRef.current &&
        !isReceptionistSession(pathname) &&
        !isCallActiveRef.current &&
        !phraseGatePendingRef.current &&
        !isMutedRef.current
      ) {
        beginPhraseGateRef.current('face');
      }
    }, 900);
    return () => {
      if (faceStableTimerRef.current) {
        clearTimeout(faceStableTimerRef.current);
        faceStableTimerRef.current = null;
      }
    };
  }, [hasFace, listen247, pathname]);

  const toggleCall = () => {
    if (!isCallActive) {
      startCall();
    } else {
      toggleMute();
    }
  };

  const toggleMute = () => {
    const nextMute = !isMuted;
    setIsMuted(nextMute);
    isMutedRef.current = nextMute;
    if (nextMute) {
      if (isRecordingNoteRef.current) {
        void cancelNoteRecordingRef.current();
      }
      setCallStatus('MUTED');
      setLiveTranscript('');
      cleanupAudioPipeline();
    } else {
      if (!isCallActiveRef.current && !listen247Ref.current) {
        startCall();
      } else {
        setCallStatus(isCallActiveRef.current ? 'CONNECTING' : 'STANDBY');
        connectAlwaysOnListener();
      }
    }
  };

  const switchMicMode = () => {
    const next: MicMode = micModeRef.current === 'browser_ws' ? 'host_mic_ws' : 'browser_ws';
    setMicMode(next);
    micModeRef.current = next;
    cleanupAudioPipeline();
    if (!isMutedRef.current) {
      connectAlwaysOnListener(next);
    }
  };

  const sendTextMessage = async (text: string) => {
    if (isProcessingRef.current || isSpeakingRef.current) {
      return;
    }
    if (CANCEL_RE.test(text)) {
      dismissPhraseGate();
      return;
    }
    if (phraseGatePendingRef.current) {
      if (matchesThreeWordPhrase(text)) {
        confirmPhraseGate();
        return;
      }
      setPhraseGatePending(false);
      phraseGatePendingRef.current = false;
      setPhrasePromptReason(null);
    }
    if (!isCallActiveRef.current) {
      startCall({ skipGreet: true });
    }
    await processUserMessage(text);
  };

  const setSpeechLang = useCallback((lang: SpeechLang) => {
    setSpeechLangState(lang);
    speechLangRef.current = lang;
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      try {
        wsRef.current.send(JSON.stringify({ type: 'config', lang }));
      } catch {}
    }
  }, []);

  const teachSttCorrection = useCallback(
    async (heard: string, corrected: string) => {
      const cleanHeard = (heard || '').trim();
      const cleanCorrected = (corrected || '').trim();
      if (!cleanHeard || !cleanCorrected) return;
      try {
        const origin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000';
        const apiUrl = process.env.NEXT_PUBLIC_API_URL || `${origin}/api/v1`;
        await fetch(`${apiUrl}/ai_voice/learn-stt`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ heard: cleanHeard, corrected: cleanCorrected }),
        });
      } catch {}

      const ts = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      setMessages(prev => [
        ...prev,
        {
          role: 'assistant',
          content: `Learned: "${cleanHeard}" -> "${cleanCorrected}". Applying now.`,
          timestamp: ts,
        },
      ]);

      if (CANCEL_RE.test(cleanCorrected)) {
        setTimeout(() => endCallRef.current(), 500);
      } else if (WAKE_RE.test(cleanCorrected)) {
        startCallRef.current();
      } else {
        await processUserMessage(cleanCorrected);
      }
    },
    [processUserMessage]
  );

  const cleanupNoteAudioNodes = useCallback(() => {
    if (noteTimerRef.current) {
      clearInterval(noteTimerRef.current);
      noteTimerRef.current = null;
    }
    if (noteSilenceWatchTimerRef.current) {
      clearTimeout(noteSilenceWatchTimerRef.current);
      noteSilenceWatchTimerRef.current = null;
    }
    if (noteHostPollRef.current) {
      clearInterval(noteHostPollRef.current);
      noteHostPollRef.current = null;
    }
    if (noteProcessorRef.current) {
      try {
        noteProcessorRef.current.disconnect();
      } catch {}
      noteProcessorRef.current.onaudioprocess = null;
      noteProcessorRef.current = null;
    }
    if (noteAudioCtxRef.current) {
      try {
        noteAudioCtxRef.current.close();
      } catch {}
      noteAudioCtxRef.current = null;
    }
    if (noteStreamRef.current) {
      try {
        noteStreamRef.current.getTracks().forEach(t => t.stop());
      } catch {}
      noteStreamRef.current = null;
    }
    setMicLevel(0);
  }, []);

  const clearNoteFeedback = useCallback(() => {
    setNoteError(null);
    setLastDecodedNote(null);
  }, []);

  const resumeRealtimeAfterNote = useCallback(() => {
    if (
      !wasMutedBeforeNoteRef.current &&
      !isMutedRef.current &&
      !isReceptionistRef.current &&
      !isReceptionistSession(pathname) &&
      (isCallActiveRef.current || listen247Ref.current)
    ) {
      setCallStatus(isCallActiveRef.current ? 'LISTENING' : 'STANDBY');
      connectAlwaysOnListener();
    } else if (wasMutedBeforeNoteRef.current || isMutedRef.current) {
      setCallStatus('MUTED');
    } else if (!isCallActiveRef.current) {
      setCallStatus(listen247Ref.current ? 'STANDBY' : 'IDLE');
    }
  }, [pathname, connectAlwaysOnListener]);

  const startNoteRecording = useCallback(async () => {
    if (typeof window === 'undefined') return;
    if (isRecordingNoteRef.current || isDecodingNoteRef.current) return;
    if (isReceptionistRef.current || isReceptionistSession(pathname)) return;

    const mySeq = ++noteSeqRef.current;
    // Stop any AI TTS playback so note microphone captures clean speech immediately
    cancelCurrentTTS();
    speakSeqRef.current += 1;
    isSpeakingRef.current = false;
    if (ttsWatchdogRef.current) {
      clearTimeout(ttsWatchdogRef.current);
      ttsWatchdogRef.current = null;
    }
    if (hearingDecayRef.current) {
      clearTimeout(hearingDecayRef.current);
      hearingDecayRef.current = null;
    }
    setIsHearingUser(false);
    setLiveTranscript('');
    setProcessingText('');
    setNoteError(null);
    setLastDecodedNote(null);

    wasMutedBeforeNoteRef.current = isMutedRef.current;
    isRecordingNoteRef.current = true;
    setIsRecordingNote(true);
    setNoteDurationSec(0);
    noteChunksRef.current = [];
    noteNonZeroFramesRef.current = 0;

    // Halt real-time STT WebSocket so nothing auto-cuts off or interferes during note capture
    cleanupAudioPipeline();

    const origin = window.location.origin;
    const apiUrl = process.env.NEXT_PUBLIC_API_URL || `${origin}/api/v1`;

    const startDurationTimer = () => {
      const startedAt = Date.now();
      if (noteTimerRef.current) clearInterval(noteTimerRef.current);
      noteTimerRef.current = setInterval(() => {
        setNoteDurationSec(Math.floor((Date.now() - startedAt) / 1000));
      }, 400);
    };

    const startHostMicNote = async () => {
      try {
        const res = await fetch(`${apiUrl}/ai_voice/notes/start`, { method: 'POST' });
        if (!res.ok) {
          const errData = await res.json().catch(() => ({}));
          throw new Error(errData?.detail || 'Host microphone note recording unavailable');
        }
        if (!isRecordingNoteRef.current || mySeq !== noteSeqRef.current) {
          fetch(`${apiUrl}/ai_voice/notes/cancel`, { method: 'POST' }).catch(() => {});
          return;
        }
        noteRecordModeRef.current = 'host_mic';
        startDurationTimer();
        if (noteHostPollRef.current) clearInterval(noteHostPollRef.current);
        noteHostPollRef.current = setInterval(async () => {
          if (!isRecordingNoteRef.current || mySeq !== noteSeqRef.current) return;
          try {
            const st = await fetch(`${apiUrl}/ai_voice/notes/status`);
            if (st.ok) {
              const d = await st.json();
              if (typeof d.rms === 'number') setMicLevel(Math.min(100, Math.round(d.rms)));
              if (typeof d.duration_sec === 'number') {
                setNoteDurationSec(Math.floor(d.duration_sec));
              }
            }
          } catch {}
        }, 240);
      } catch (err: any) {
        isRecordingNoteRef.current = false;
        setIsRecordingNote(false);
        cleanupNoteAudioNodes();
        noteRecordModeRef.current = null;
        setNoteError(err?.message || 'Could not start microphone for Note');
        resumeRealtimeAfterNote();
      }
    };

    const isLocalHost =
      window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';

    if (micModeRef.current !== 'host_mic_ws' && navigator.mediaDevices?.getUserMedia) {
      try {
        const stream = await Promise.race([
          navigator.mediaDevices.getUserMedia({
            audio: {
              echoCancellation: true,
              noiseSuppression: true,
              autoGainControl: true,
              channelCount: 1,
            },
          }),
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error('Browser mic request timed out')), 3000)
          ),
        ]);

        if (!isRecordingNoteRef.current || mySeq !== noteSeqRef.current) {
          stream.getTracks().forEach(t => t.stop());
          return;
        }

        const AudioCtx = (window as any).AudioContext || (window as any).webkitAudioContext;
        const ctx: AudioContext = new AudioCtx();
        if (ctx.state === 'suspended') {
          await ctx.resume().catch(() => {});
        }
        const source = ctx.createMediaStreamSource(stream);
        const processor = ctx.createScriptProcessor(4096, 1, 1);
        const silentSink = ctx.createGain();
        silentSink.gain.value = 0;

        source.connect(processor);
        processor.connect(silentSink);
        silentSink.connect(ctx.destination);

        noteStreamRef.current = stream;
        noteAudioCtxRef.current = ctx;
        noteProcessorRef.current = processor;
        noteRecordModeRef.current = 'browser';

        processor.onaudioprocess = ev => {
          if (!isRecordingNoteRef.current || mySeq !== noteSeqRef.current) return;
          const inputData = ev.inputBuffer.getChannelData(0);
          let sum = 0;
          for (let i = 0; i < inputData.length; i += 4) {
            sum += inputData[i] * inputData[i];
          }
          const rms = Math.sqrt(sum / Math.max(1, inputData.length / 4));
          if (rms > 0.00002) {
            noteNonZeroFramesRef.current += 1;
          }
          setMicLevel(Math.min(100, Math.round(rms * 900)));
          noteChunksRef.current.push(downsampleTo16kInt16(inputData, ctx.sampleRate));
        };

        startDurationTimer();

        // Rescue blocked/zero-frame browser streams (e.g., Brave Shields) on localhost when browser mic hasn't been proven live
        if (micModeRef.current !== 'browser_ws' || nonZeroFramesRef.current === 0) {
          noteSilenceWatchTimerRef.current = setTimeout(() => {
            if (
              isLocalHost &&
              isRecordingNoteRef.current &&
              mySeq === noteSeqRef.current &&
              noteRecordModeRef.current === 'browser' &&
              noteNonZeroFramesRef.current === 0
            ) {
              cleanupNoteAudioNodes();
              noteChunksRef.current = [];
              void startHostMicNote();
            }
          }, 2200);
        }
        return;
      } catch (err: any) {
        cleanupNoteAudioNodes();
        if (isLocalHost) {
          await startHostMicNote();
          return;
        }
        isRecordingNoteRef.current = false;
        setIsRecordingNote(false);
        noteRecordModeRef.current = null;
        setNoteError(
          err?.name === 'NotAllowedError'
            ? 'Microphone permission denied — allow mic access to record a Note.'
            : (err?.message || 'Microphone unavailable')
        );
        resumeRealtimeAfterNote();
        return;
      }
    }

    await startHostMicNote();
  }, [pathname, cleanupAudioPipeline, cleanupNoteAudioNodes, resumeRealtimeAfterNote]);

  const cancelNoteRecording = useCallback(async () => {
    noteSeqRef.current += 1;
    const mode = noteRecordModeRef.current;
    isRecordingNoteRef.current = false;
    setIsRecordingNote(false);
    cleanupNoteAudioNodes();
    noteChunksRef.current = [];
    noteRecordModeRef.current = null;
    setNoteDurationSec(0);
    setNoteError(null);
    if (mode === 'host_mic' && typeof window !== 'undefined') {
      const origin = window.location.origin;
      const apiUrl = process.env.NEXT_PUBLIC_API_URL || `${origin}/api/v1`;
      fetch(`${apiUrl}/ai_voice/notes/cancel`, { method: 'POST' }).catch(() => {});
    }
    resumeRealtimeAfterNote();
  }, [cleanupNoteAudioNodes, resumeRealtimeAfterNote]);

  cancelNoteRecordingRef.current = cancelNoteRecording;

  const stopNoteRecording = useCallback(
    async (options?: { sendToChat?: boolean }): Promise<DecodedNoteResult | null> => {
      if (!isRecordingNoteRef.current) return null;

      noteSeqRef.current += 1;
      const mode = noteRecordModeRef.current;
      const chunks = noteChunksRef.current;
      const recordedSec = Math.max(1, noteDurationSec);

      isRecordingNoteRef.current = false;
      setIsRecordingNote(false);
      isDecodingNoteRef.current = true;
      setIsDecodingNote(true);

      cleanupNoteAudioNodes();
      noteChunksRef.current = [];
      noteRecordModeRef.current = null;

      const origin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000';
      const apiUrl = process.env.NEXT_PUBLIC_API_URL || `${origin}/api/v1`;

      let decodedText = '';
      let decodedEngine = 'none';
      let durationOut = recordedSec;

      try {
        if (mode === 'browser') {
          if (chunks.length > 0) {
            const wavBlob = encodeWav16k(chunks);
            const fd = new FormData();
            fd.append('file', wavBlob, 'voice_note.wav');
            fd.append('lang', speechLangRef.current || 'en-IN');
            fd.append('intake_stage', intakeStageRef.current || 'START');
            fd.append('mode', 'note');

            const res = await fetch(`${apiUrl}/ai_voice/transcribe`, {
              method: 'POST',
              body: fd,
              signal: typeof AbortSignal !== 'undefined' && 'timeout' in AbortSignal ? AbortSignal.timeout(25000) : undefined,
            });
            if (!res.ok) throw new Error(`Decode failed (${res.status})`);
            const data = await res.json();
            decodedText = (data?.text || '').trim();
            decodedEngine = String(data?.engine || 'stt');
            if (typeof data?.duration_sec === 'number' && data.duration_sec > 0) {
              durationOut = data.duration_sec;
            }
          }
        } else if (mode === 'host_mic') {
          const res = await fetch(`${apiUrl}/ai_voice/notes/stop`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              lang: speechLangRef.current || 'en-IN',
              intake_stage: intakeStageRef.current || 'START',
            }),
            signal: typeof AbortSignal !== 'undefined' && 'timeout' in AbortSignal ? AbortSignal.timeout(25000) : undefined,
          });
          if (!res.ok) throw new Error(`Decode failed (${res.status})`);
          const data = await res.json();
          decodedText = (data?.text || '').trim();
          decodedEngine = String(data?.engine || 'stt');
          if (typeof data?.duration_sec === 'number' && data.duration_sec > 0) {
            durationOut = data.duration_sec;
          }
        }
      } catch (err: any) {
        setNoteError(err?.message || 'Failed to decode voice note');
        isDecodingNoteRef.current = false;
        setIsDecodingNote(false);
        setNoteDurationSec(0);
        resumeRealtimeAfterNote();
        return null;
      }

      isDecodingNoteRef.current = false;
      setIsDecodingNote(false);
      setNoteDurationSec(0);

      if (!decodedText) {
        setNoteError(`No clear speech detected in ${durationOut}s note — try again.`);
        resumeRealtimeAfterNote();
        return null;
      }

      const result: DecodedNoteResult = {
        text: decodedText,
        engine: decodedEngine,
        durationSec: durationOut,
        sent: Boolean(options?.sendToChat),
      };
      setNoteError(null);
      setLastDecodedNote(result);

      if (options?.sendToChat) {
        if (!isCallActiveRef.current) {
          startCallRef.current({ skipGreet: true });
        }
        await processUserMessage(decodedText);
      }

      resumeRealtimeAfterNote();
      return result;
    },
    [noteDurationSec, cleanupNoteAudioNodes, processUserMessage, resumeRealtimeAfterNote]
  );

  const flushSpeech = useCallback(() => {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      try {
        wsRef.current.send(JSON.stringify({ type: 'flush' }));
      } catch {}
    }
  }, []);

  const clearChat = useCallback(() => {
    const newSid = 'call-session-' + Date.now().toString(36) + '-' + Math.random().toString(36).substring(2, 8);
    setSessionId(newSid);
    sessionIdRef.current = newSid;
    updateIntakeStage('MAIN_MENU');
    setLatestTicket(null);
    latestTicketRef.current = null;
    setSpeechLangState('en-IN');
    speechLangRef.current = 'en-IN';
    const ts = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const resetMsgs: ChatMessage[] = [{ role: 'assistant', content: 'Hi', timestamp: ts }];
    setMessages(resetMsgs);
    messagesRef.current = resetMsgs;
    if (typeof window !== 'undefined') {
      try {
        sessionStorage.removeItem('mediverse_voice_session_id');
        sessionStorage.removeItem('mediverse_voice_messages');
        sessionStorage.removeItem('mediverse_voice_ticket');
      } catch {}
    }
    if (isCallActiveRef.current) {
      const origin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000';
      const apiUrl = process.env.NEXT_PUBLIC_API_URL || `${origin}/api/v1`;
      fetch(`${apiUrl}/ai_voice/greet`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          session_id: newSid,
          lang: speechLangRef.current || 'en-IN',
          reset: true,
        }),
      })
        .then(r => (r.ok ? r.json() : null))
        .then(d => {
          if (d?.reply && sessionIdRef.current === newSid) {
            const gMsg: ChatMessage = {
              role: 'assistant',
              content: d.reply,
              timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
              action: d.action || undefined,
              actionData: d.action_data || undefined,
              quickReplies: Array.isArray(d.quick_replies) ? d.quick_replies : undefined,
            };
            setMessages([gMsg]);
            setActiveModel(String(d.backend || 'scripted:greeting'));
            speakAIResponse(d.reply);
          }
        })
        .catch(() => {});
    }
  }, [speakAIResponse]);

  return (
    <VoiceCallContext.Provider
      value={{
        isCallActive,
        callStatus,
        isMuted,
        isHearingUser,
        micLevel,
        micMode,
        micError,
        liveTranscript,
        latestUserQuery,
        latestAssistantReply,
        processingText,
        processingElapsed,
        activeModel,
        messages,
        sessionId,
        latestTicket,
        startCall,
        endCall,
        toggleCall,
        toggleMute,
        switchMicMode,
        sendTextMessage,
        sendFileInChat,
        teachSttCorrection,
        speechLang,
        setSpeechLang,
        intakeStage,
        flushSpeech,
        interruptAI,
        addMessage: (msg: ChatMessage) => setMessages(prev => [...prev, msg]),
        clearChat,
        isIvrMode,
        screenContext,
        updateScreenContext,
        phraseGatePending,
        phrasePromptReason,
        confirmPhrase: CONFIRM_PHRASE,
        confirmPhraseGate,
        dismissPhraseGate,
        listen247,
        aiMode,
        isRecordingNote,
        isDecodingNote,
        noteDurationSec,
        noteError,
        lastDecodedNote,
        clearNoteFeedback,
        startNoteRecording,
        stopNoteRecording,
        cancelNoteRecording,
      }}
    >
      {children}
    </VoiceCallContext.Provider>
  );
};

export const useVoiceCall = () => {
  const context = useContext(VoiceCallContext);
  if (!context) {
    throw new Error('useVoiceCall must be used within a VoiceCallProvider');
  }
  return context;
};
