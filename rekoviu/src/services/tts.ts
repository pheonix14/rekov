// Studio-Quality Neural Voice (Edge-TTS / ElevenLabs) Dual TTS Service
import { synthesizeTTSAudio } from '@/services/api';

export interface SpeakOptions {
  text: string;
  lang?: string;
  apiKey?: string;
  voiceId?: string;
  onStart?: () => void;
  onEnd?: () => void;
  onError?: (err: any) => void;
}

// Global reference to currently playing neural audio so it can be cleanly cancelled/stopped
let currentPlayingAudio: HTMLAudioElement | null = null;
let backendTtsCooldownUntil = 0;
let ttsRequestSeq = 0;

export function cancelCurrentTTS(): void {
  ttsRequestSeq += 1;
  if (typeof window !== 'undefined') {
    if (currentPlayingAudio) {
      try {
        currentPlayingAudio.pause();
        currentPlayingAudio.currentTime = 0;
      } catch (e) {}
      currentPlayingAudio = null;
    }
    if ('speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch (e) {}
    }
  }
}

export async function speakBilingualText(options: SpeakOptions): Promise<void> {
  const { text, lang = 'hi-IN', onStart, onEnd, onError } = options;
  cancelCurrentTTS();
  const mySeq = ttsRequestSeq;

  const apiKey = options.apiKey || (typeof window !== 'undefined' ? localStorage.getItem('elevenlabs_api_key') || process.env.NEXT_PUBLIC_ELEVENLABS_API_KEY : '');
  const voiceId = options.voiceId || 'EXAVITQu4vr4xnSDxMaL'; // Built-in Sarah voice (compatible with free/paid tiers)

  // 1. Try ElevenLabs directly ONLY if client explicitly supplies an API key in browser
  if (apiKey) {
    try {
      if (onStart) onStart();
      const response = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${voiceId}`, {
        method: 'POST',
        headers: {
          'Accept': 'audio/mpeg',
          'Content-Type': 'application/json',
          'xi-api-key': apiKey,
        },
        body: JSON.stringify({
          text,
          model_id: 'eleven_flash_v2_5',
          voice_settings: {
            stability: 0.55,
            similarity_boost: 0.78,
          }
        })
      });

      if (mySeq !== ttsRequestSeq) return;
      if (response.ok) {
        const audioBlob = await response.blob();
        if (mySeq !== ttsRequestSeq) return;
        const audioUrl = URL.createObjectURL(audioBlob);
        const audio = new Audio(audioUrl);
        currentPlayingAudio = audio;

        audio.onended = () => {
          currentPlayingAudio = null;
          URL.revokeObjectURL(audioUrl);
          if (onEnd) onEnd();
        };
        audio.onerror = (e) => {
          currentPlayingAudio = null;
          URL.revokeObjectURL(audioUrl);
          console.warn('ElevenLabs audio error, falling back to backend neural TTS', e);
          if (mySeq === ttsRequestSeq) {
            tryBackendNeuralTTS(text, lang, mySeq, onStart, onEnd, onError);
          }
        };

        await audio.play();
        return;
      }
    } catch (err) {
      console.warn('ElevenLabs API error, falling back to backend neural TTS:', err);
    }
  }

  if (mySeq !== ttsRequestSeq) return;
  // 2. Primary Studio Engine: Backend ElevenLabs / Neural Edge-TTS
  await tryBackendNeuralTTS(text, lang, mySeq, onStart, onEnd, onError);
}

async function tryBackendNeuralTTS(
  text: string,
  lang: string,
  reqSeq: number,
  onStart?: () => void,
  onEnd?: () => void,
  onError?: (err: any) => void
) {
  if (Date.now() < backendTtsCooldownUntil) {
    fallbackBrowserTTS(text, lang, onStart, onEnd, onError);
    return;
  }

  try {
    const audioB64 = await synthesizeTTSAudio(text);
    if (reqSeq !== ttsRequestSeq) return;
    if (audioB64) {
      const audio = new Audio(`data:audio/mp3;base64,${audioB64}`);
      currentPlayingAudio = audio;

      audio.onended = () => {
        currentPlayingAudio = null;
        if (onEnd) onEnd();
      };
      audio.onerror = (e) => {
        currentPlayingAudio = null;
        console.warn('Neural audio play error, falling back to browser SpeechSynthesis', e);
        fallbackBrowserTTS(text, lang, onStart, onEnd, onError);
      };

      await audio.play();
      if (onStart) onStart();
      return;
    } else {
      backendTtsCooldownUntil = Date.now() + 120_000;
    }
  } catch (err: any) {
    currentPlayingAudio = null;
    if (err?.name === 'NotAllowedError') {
      // Autoplay blocked before user gesture: complete cleanly instead of hanging in speaking state
      console.warn('Audio autoplay blocked by browser before user tap');
      if (onEnd) onEnd();
      return;
    }
    backendTtsCooldownUntil = Date.now() + 120_000;
    console.warn('Backend neural TTS failed, falling back to browser SpeechSynthesis', err);
  }

  // 3. Fallback: Browser SpeechSynthesis tuned with Indian English / Hindi voice matching
  fallbackBrowserTTS(text, lang, onStart, onEnd, onError);
}

function fallbackBrowserTTS(
  text: string,
  lang: string,
  onStart?: () => void,
  onEnd?: () => void,
  onError?: (err: any) => void
) {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
    if (onEnd) onEnd();
    return;
  }

  let finished = false;
  let started = false;
  let startCheckTimer: ReturnType<typeof setTimeout> | null = null;
  const finishOnce = () => {
    if (finished) return;
    finished = true;
    clearTimeout(guardTimer);
    if (startCheckTimer) clearTimeout(startCheckTimer);
    if (onEnd) onEnd();
  };

  // Safety guard if browser blocks or never emits speechSynthesis.onend
  const estMs = Math.min(10000, Math.max(2500, text.length * 80));
  const guardTimer = setTimeout(finishOnce, estMs);

  try {
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    const hasDevanagari = /[\u0900-\u097F]/.test(text);
    utterance.lang = hasDevanagari ? 'hi-IN' : (lang || 'en-IN');
    utterance.rate = 0.95;
    utterance.pitch = 1.0;

    // Pick best Hindi / English voice if available
    const voices = window.speechSynthesis.getVoices();
    const matchVoice = voices.find(v => 
      (hasDevanagari && (v.lang.includes('hi') || v.name.includes('Hindi') || v.name.includes('Swara') || v.name.includes('Madhur'))) ||
      (!hasDevanagari && (v.lang.includes('en-IN') || v.name.includes('India') || v.name.includes('Neerja') || v.name.includes('Prabhat'))) ||
      v.lang.includes(utterance.lang)
    ) || voices.find(v => v.lang.includes('IN')) || voices[0];

    if (matchVoice) {
      utterance.voice = matchVoice;
    }

    utterance.onstart = () => {
      started = true;
      if (onStart) onStart();
    };

    utterance.onend = () => {
      finishOnce();
    };

    utterance.onerror = (e) => {
      if (onError) onError(e);
      finishOnce();
    };

    window.speechSynthesis.speak(utterance);

    // If browser silently suppressed speechSynthesis without firing onstart/onerror, exit speaking state promptly
    startCheckTimer = setTimeout(() => {
      if (!started && !window.speechSynthesis.speaking && !window.speechSynthesis.pending) {
        finishOnce();
      }
    }, 600);
  } catch (err) {
    if (onError) onError(err);
    finishOnce();
  }
}
