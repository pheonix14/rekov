'use client';

import React, { createContext, useContext, useState, useEffect, useRef, useCallback } from 'react';
import { speakBilingualText, cancelCurrentTTS } from '@/services/tts';

export type CallStatus =
  | 'IDLE'
  | 'CONNECTING'
  | 'LISTENING'
  | 'USER_SPEAKING'
  | 'AI_THINKING'
  | 'AI_SPEAKING'
  | 'MUTED';

export type MicMode = 'browser_ws' | 'host_mic_ws';

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
  timestamp: string;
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
  messages: ChatMessage[];
  sessionId: string;
  latestTicket: any | null;
  startCall: () => void;
  endCall: () => void;
  toggleCall: () => void;
  toggleMute: () => void;
  switchMicMode: () => void;
  sendTextMessage: (text: string) => Promise<void>;
  interruptAI: () => void;
  addMessage: (msg: ChatMessage) => void;
  isIvrMode: boolean;
  screenContext: ScreenContext;
  updateScreenContext: (ctx: Partial<ScreenContext>) => void;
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

function getWsBaseUrl(): string {
  if (typeof window === 'undefined') return 'ws://localhost:3000/api/v1';
  const apiEnv = process.env.NEXT_PUBLIC_API_URL;
  if (apiEnv && apiEnv.startsWith('http')) {
    return apiEnv.replace(/^http/, 'ws').replace(/\/$/, '');
  }
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/api/v1`;
}

export const VoiceCallProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  // Always-on by default so the chatbot hears the user at all times across every browser (Brave/Chrome/Edge)
  const [isCallActive, setIsCallActive] = useState<boolean>(true);
  const [callStatus, setCallStatus] = useState<CallStatus>('CONNECTING');
  const [isMuted, setIsMuted] = useState<boolean>(false);
  const [isHearingUser, setIsHearingUser] = useState<boolean>(false);
  const [micLevel, setMicLevel] = useState<number>(0);
  const [micMode, setMicMode] = useState<MicMode>('browser_ws');
  const [micError, setMicError] = useState<string | null>(null);
  const hearingDecayRef = useRef<any>(null);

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
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [sessionId, setSessionId] = useState<string>('');
  const [latestTicket, setLatestTicket] = useState<any | null>(null);
  const [isIvrMode, setIsIvrMode] = useState<boolean>(false);
  const [screenContext, setScreenContext] = useState<ScreenContext>({
    page: typeof window !== 'undefined' ? window.location.pathname : '/kiosk',
    step: 'Step 1: Patient Identity',
    active_field: 'name',
    typing_value: '',
    patient_name: '',
    patient_phone: '',
  });
  const screenContextRef = useRef<ScreenContext>(screenContext);

  const updateScreenContext = useCallback((ctx: Partial<ScreenContext>) => {
    setScreenContext(prev => {
      const next = { ...prev, ...ctx };
      screenContextRef.current = next;
      return next;
    });
  }, []);

  // Listen to kiosk custom events & real-time input typing
  useEffect(() => {
    if (typeof window === 'undefined') return;

    const handleKioskUpdate = (e: any) => {
      if (e.detail) updateScreenContext(e.detail);
    };

    const handleGlobalInput = (e: Event) => {
      const target = e.target as HTMLInputElement | HTMLTextAreaElement;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) {
        const field = target.name || target.placeholder || target.id || 'field';
        const val = target.value;
        updateScreenContext({
          page: window.location.pathname,
          active_field: field,
          typing_value: val,
          patient_name: field.toLowerCase().includes('name') ? val : screenContextRef.current.patient_name,
          patient_phone: field.toLowerCase().includes('phone') ? val : screenContextRef.current.patient_phone,
        });
      }
    };

    window.addEventListener('kiosk-screen-update', handleKioskUpdate);
    window.addEventListener('input', handleGlobalInput, true);
    return () => {
      window.removeEventListener('kiosk-screen-update', handleKioskUpdate);
      window.removeEventListener('input', handleGlobalInput, true);
    };
  }, [updateScreenContext]);

  // Mutable refs for safe event/async access
  const isCallActiveRef = useRef<boolean>(true);
  const isMutedRef = useRef<boolean>(false);
  const isSpeakingRef = useRef<boolean>(false);
  const isProcessingRef = useRef<boolean>(false);
  const micModeRef = useRef<MicMode>('browser_ws');
  const lastAiEndedAtRef = useRef<number>(0);
  const lastAiTextRef = useRef<string>('');
  const lastSubmittedRef = useRef<{ text: string; at: number }>({ text: '', at: 0 });

  const wsRef = useRef<WebSocket | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const isConnectingRef = useRef<boolean>(false);
  const ttsWatchdogRef = useRef<any>(null);
  const sessionIdRef = useRef<string>('');

  useEffect(() => {
    isCallActiveRef.current = isCallActive;
  }, [isCallActive]);

  useEffect(() => {
    isMutedRef.current = isMuted;
  }, [isMuted]);

  useEffect(() => {
    micModeRef.current = micMode;
  }, [micMode]);

  // Generate persistent session ID on mount
  useEffect(() => {
    const sid = 'call-session-' + Math.random().toString(36).substring(2, 9);
    setSessionId(sid);
    sessionIdRef.current = sid;
  }, []);

  const cleanupAudioPipeline = useCallback(() => {
    isConnectingRef.current = false;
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

  const interruptAI = useCallback(() => {
    cancelCurrentTTS();
    isSpeakingRef.current = false;
    lastAiEndedAtRef.current = Date.now();
    if (ttsWatchdogRef.current) clearTimeout(ttsWatchdogRef.current);
    if (isCallActiveRef.current && !isMutedRef.current) {
      setCallStatus('LISTENING');
    }
  }, []);

  const speakAIResponse = useCallback((text: string) => {
    if (!text) return;

    cancelCurrentTTS();
    lastAiTextRef.current = text.toLowerCase();
    isSpeakingRef.current = true;
    setCallStatus('AI_SPEAKING');

    if (ttsWatchdogRef.current) clearTimeout(ttsWatchdogRef.current);
    ttsWatchdogRef.current = setTimeout(() => {
      isSpeakingRef.current = false;
      lastAiEndedAtRef.current = Date.now();
      if (isCallActiveRef.current && !isMutedRef.current) {
        setCallStatus('LISTENING');
      }
    }, 12000);

    const finishSpeaking = () => {
      if (ttsWatchdogRef.current) clearTimeout(ttsWatchdogRef.current);
      isSpeakingRef.current = false;
      lastAiEndedAtRef.current = Date.now();
      if (isCallActiveRef.current && !isMutedRef.current) {
        setCallStatus('LISTENING');
      }
    };

    speakBilingualText({
      text,
      lang: 'hi-IN',
      onStart: () => {
        isSpeakingRef.current = true;
        setCallStatus('AI_SPEAKING');
      },
      onEnd: finishSpeaking,
      onError: finishSpeaking,
    });
  }, []);

  const processUserMessage = useCallback(
    async (userText: string) => {
      const cleaned = (userText || '').trim();
      if (!cleaned || isProcessingRef.current) return;

      // Deduplicate identical transcripts within 1.2s
      const now = Date.now();
      if (lastSubmittedRef.current.text === cleaned.toLowerCase() && now - lastSubmittedRef.current.at < 1200) {
        return;
      }
      lastSubmittedRef.current = { text: cleaned.toLowerCase(), at: now };

      isProcessingRef.current = true;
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
            screen_context: screenContextRef.current,
          }),
        });

        if (!res.ok) throw new Error('Voice API error');

        const data = await res.json();
        const reply = data.reply || 'I am here to help you. What department or service do you need?';
        const replyTimestamp = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

        setIsIvrMode(Boolean(data.is_ivr_mode));
        setLatestAssistantReply(reply);
        setMessages(prev => [...prev, { role: 'assistant', content: reply, timestamp: replyTimestamp }]);

        if (data.action === 'BOOK_TICKET' && data.action_data) {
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
            if (latestTicket?.ticket_id) {
              ticketIdToUse = latestTicket.ticket_id;
            } else if (typeof window !== 'undefined') {
              try {
                const stored = localStorage.getItem('current_ticket');
                if (stored) ticketIdToUse = JSON.parse(stored).ticket_id;
              } catch {}
            }
          }
          if (ticketIdToUse && ticketIdToUse !== 'UNKNOWN') {
            const pdfUrl = `${apiUrl.replace('/api/v1', '')}/kiosk/ticket/${ticketIdToUse}/pdf`;
            setTimeout(() => {
              setMessages(prev => [
                ...prev,
                {
                  role: 'assistant',
                  content: `Here is your receipt link: [DOWNLOAD PDF](${pdfUrl})`,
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
        if (!isSpeakingRef.current && isCallActiveRef.current && !isMutedRef.current) {
          setCallStatus('LISTENING');
        }
      }
    },
    [latestTicket, speakAIResponse]
  );

  // Core always-on WebSocket + PCM listener (supports both Browser Mic & Host Kiosk Mic fallback)
  const connectAlwaysOnListener = useCallback(
    async (preferredMode?: MicMode) => {
      if (typeof window === 'undefined') return;
      if (!isCallActiveRef.current || isMutedRef.current) return;
      if (isConnectingRef.current) return;
      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) return;

      isConnectingRef.current = true;
      setMicError(null);
      if (!isSpeakingRef.current && !isProcessingRef.current) {
        setCallStatus('CONNECTING');
      }

      const modeToTry: MicMode = preferredMode || micModeRef.current || 'browser_ws';
      const lang = window.navigator.language || 'en-IN';
      const wsBase = getWsBaseUrl();

      const attachWsHandlers = (ws: WebSocket, activeMode: MicMode) => {
        ws.onmessage = ev => {
          try {
            const msg = JSON.parse(ev.data);
            if (msg.type === 'ready') {
              setMicMode(activeMode);
              setMicError(null);
              if (!isSpeakingRef.current && !isProcessingRef.current && isCallActiveRef.current && !isMutedRef.current) {
                setCallStatus('LISTENING');
              }
            } else if (msg.type === 'vad') {
              if (!isMutedRef.current) {
                const lvl = msg.rms ?? 0;
                setMicLevel(lvl);
                if ((msg.speaking || lvl >= 10) && !isSpeakingRef.current && !isProcessingRef.current) {
                  triggerHearingPulse();
                  setCallStatus('USER_SPEAKING');
                }
              }
            } else if (msg.type === 'partial') {
              const txt = (msg.text || '').trim();
              if (!txt) return;
              triggerHearingPulse();
              // Allow real-word barge-in even while AI speaks
              if (isSpeakingRef.current && txt.length >= 5) {
                interruptAI();
              }
              if (!isSpeakingRef.current) {
                setLiveTranscript(txt);
                setCallStatus('USER_SPEAKING');
              }
            } else if (msg.type === 'final') {
              const txt = (msg.text || '').trim();
              setLiveTranscript('');
              if (!txt) return;

              // Ignore residual acoustic tail right after TTS stops if it echoes AI reply
              const msSinceAi = Date.now() - lastAiEndedAtRef.current;
              const lowTxt = txt.toLowerCase();
              if (
                (isSpeakingRef.current || msSinceAi < 550) &&
                lastAiTextRef.current &&
                lowTxt.length < 30 &&
                lastAiTextRef.current.includes(lowTxt)
              ) {
                return;
              }

              if (isSpeakingRef.current) {
                interruptAI();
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

          const stream = await navigator.mediaDevices.getUserMedia({
            audio: {
              echoCancellation: true,
              noiseSuppression: true,
              autoGainControl: true,
              channelCount: 1,
            },
          });

          if (!isCallActiveRef.current || isMutedRef.current) {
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

          const ws = new WebSocket(`${wsBase}/ai_voice/ws/listen?lang=${encodeURIComponent(lang)}`);
          ws.binaryType = 'arraybuffer';
          wsRef.current = ws;
          attachWsHandlers(ws, 'browser_ws');

          ws.onopen = () => {
            isConnectingRef.current = false;
            setMicMode('browser_ws');
            setMicError(null);
            if (!isSpeakingRef.current && !isProcessingRef.current) {
              setCallStatus('LISTENING');
            }
          };

          processor.onaudioprocess = ev => {
            if (!isCallActiveRef.current || isMutedRef.current) return;
            const inputData = ev.inputBuffer.getChannelData(0);

            // Instant local RMS meter feedback even during connect
            let sum = 0;
            for (let i = 0; i < inputData.length; i += 4) {
              sum += inputData[i] * inputData[i];
            }
            const rms = Math.sqrt(sum / Math.max(1, inputData.length / 4));
            const lvl = Math.min(100, Math.round(rms * 420));
            setMicLevel(lvl);
            if (lvl >= 10 && !isSpeakingRef.current) {
              triggerHearingPulse();
            }

            if (ws.readyState === WebSocket.OPEN) {
              const pcm16k = downsampleTo16kInt16(inputData, ctx.sampleRate);
              ws.send(pcm16k.buffer);
            }
          };
          return;
        } catch (err: any) {
          // If browser blocks getUserMedia (e.g. non-HTTPS LAN or denied popup) and we are on localhost, auto-fallback to Host Mic!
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
        const ws = new WebSocket(`${wsBase}/ai_voice/ws/host-mic?lang=${encodeURIComponent(lang)}`);
        wsRef.current = ws;
        attachWsHandlers(ws, 'host_mic_ws');
        ws.onopen = () => {
          isConnectingRef.current = false;
          setMicMode('host_mic_ws');
          setMicError(null);
          if (!isSpeakingRef.current && !isProcessingRef.current) {
            setCallStatus('LISTENING');
          }
        };
      } catch (err: any) {
        isConnectingRef.current = false;
        setMicError(err?.message || 'Host mic unavailable');
      }
    },
    [cleanupAudioPipeline, interruptAI, processUserMessage]
  );

  // Connect automatically on initial mount (Always-On 24/7 hearing)
  useEffect(() => {
    connectAlwaysOnListener();
    return () => {
      cleanupAudioPipeline();
    };
  }, []);

  // Self-Healing 2.5s Watchdog: keeps microphone WebSocket always alive!
  useEffect(() => {
    const interval = setInterval(() => {
      if (isCallActiveRef.current && !isMutedRef.current && !isConnectingRef.current) {
        if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
          connectAlwaysOnListener();
        }
      }
    }, 2500);
    return () => clearInterval(interval);
  }, [connectAlwaysOnListener]);

  // First gesture audio-context resume & reconnect if suspended by browser autoplay policy
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleGesture = () => {
      if (audioCtxRef.current && audioCtxRef.current.state === 'suspended') {
        audioCtxRef.current.resume().catch(() => {});
      }
      if (isCallActiveRef.current && !isMutedRef.current && (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN)) {
        connectAlwaysOnListener();
      }
    };
    window.addEventListener('pointerdown', handleGesture, { passive: true });
    window.addEventListener('keydown', handleGesture, { passive: true });
    return () => {
      window.removeEventListener('pointerdown', handleGesture);
      window.removeEventListener('keydown', handleGesture);
    };
  }, [connectAlwaysOnListener]);

  const startCall = () => {
    setIsCallActive(true);
    setIsMuted(false);
    isCallActiveRef.current = true;
    isMutedRef.current = false;
    setCallStatus('CONNECTING');
    connectAlwaysOnListener();
  };

  const endCall = () => {
    setIsCallActive(false);
    isCallActiveRef.current = false;
    setCallStatus('IDLE');
    cancelCurrentTTS();
    cleanupAudioPipeline();
  };

  const toggleCall = () => {
    if (!isCallActive) {
      startCall();
    } else if (isMuted) {
      toggleMute();
    } else {
      toggleMute();
    }
  };

  const toggleMute = () => {
    const nextMute = !isMuted;
    setIsMuted(nextMute);
    isMutedRef.current = nextMute;
    if (nextMute) {
      setCallStatus('MUTED');
      setLiveTranscript('');
      cleanupAudioPipeline();
    } else {
      setIsCallActive(true);
      isCallActiveRef.current = true;
      setCallStatus('CONNECTING');
      connectAlwaysOnListener();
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
    if (!isCallActive) {
      setIsCallActive(true);
      isCallActiveRef.current = true;
    }
    await processUserMessage(text);
  };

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
        messages,
        sessionId,
        latestTicket,
        startCall,
        endCall,
        toggleCall,
        toggleMute,
        switchMicMode,
        sendTextMessage,
        interruptAI,
        addMessage: (msg: ChatMessage) => setMessages(prev => [...prev, msg]),
        isIvrMode,
        screenContext,
        updateScreenContext,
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
