// Single-Channel Studio Neural Voice Service (Strictly ElevenLabs-only when configured)
import { synthesizeTTSWithMeta } from '@/services/api';

export interface SpeakOptions {
  text: string;
  lang?: string;
  apiKey?: string;
  voiceId?: string;
  onStart?: () => void;
  onEnd?: () => void;
  onError?: (err: any) => void;
}

let currentPlayingAudio: HTMLAudioElement | null = null;
let currentAbortController: AbortController | null = null;
let backendTtsCooldownUntil = 0;
let ttsRequestSeq = 0;
let elevenLabsLockedOn: boolean | null = null;

function stopSpeechSynthesis(): void {
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    try {
      window.speechSynthesis.cancel();
    } catch {}
  }
}

export function cancelCurrentTTS(): void {
  ttsRequestSeq += 1;
  if (currentAbortController) {
    try {
      currentAbortController.abort();
    } catch {}
    currentAbortController = null;
  }
  if (typeof window !== 'undefined') {
    if (currentPlayingAudio) {
      try {
        currentPlayingAudio.onended = null;
        currentPlayingAudio.onerror = null;
        currentPlayingAudio.pause();
        currentPlayingAudio.currentTime = 0;
      } catch {}
      currentPlayingAudio = null;
    }
    stopSpeechSynthesis();
  }
}

async function playAudioBlobUrl(
  audioSrc: string,
  revokeAfter: boolean,
  reqSeq: number,
  onStart?: () => void,
  onEnd?: () => void,
  onPlaybackError?: (err: any) => void,
): Promise<void> {
  if (reqSeq !== ttsRequestSeq) {
    if (revokeAfter) URL.revokeObjectURL(audioSrc);
    return;
  }

  stopSpeechSynthesis();
  const audio = new Audio(audioSrc);
  currentPlayingAudio = audio;

  const cleanupUrl = () => {
    if (revokeAfter) {
      try {
        URL.revokeObjectURL(audioSrc);
      } catch {}
    }
  };

  audio.onended = () => {
    if (currentPlayingAudio === audio) currentPlayingAudio = null;
    cleanupUrl();
    if (reqSeq === ttsRequestSeq && onEnd) onEnd();
  };

  audio.onerror = (e) => {
    if (currentPlayingAudio === audio) currentPlayingAudio = null;
    cleanupUrl();
    if (reqSeq === ttsRequestSeq && onPlaybackError) onPlaybackError(e);
  };

  try {
    await audio.play();
    if (reqSeq !== ttsRequestSeq) {
      audio.onended = null;
      audio.onerror = null;
      try {
        audio.pause();
      } catch {}
      if (currentPlayingAudio === audio) currentPlayingAudio = null;
      cleanupUrl();
      return;
    }
    if (onStart) onStart();
  } catch (err: any) {
    if (currentPlayingAudio === audio) currentPlayingAudio = null;
    cleanupUrl();
    if (err?.name === 'NotAllowedError') {
      console.warn('Audio autoplay blocked by browser before user gesture');
      if (reqSeq === ttsRequestSeq && onEnd) onEnd();
      return;
    }
    if (reqSeq === ttsRequestSeq && onPlaybackError) onPlaybackError(err);
  }
}

export async function speakBilingualText(options: SpeakOptions): Promise<void> {
  const { text, lang = 'hi-IN', onStart, onEnd, onError } = options;
  cancelCurrentTTS();
  const mySeq = ttsRequestSeq;

  const abortCtrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  currentAbortController = abortCtrl;

  const clientApiKey = (
    options.apiKey ||
    (typeof window !== 'undefined'
      ? localStorage.getItem('elevenlabs_api_key') || process.env.NEXT_PUBLIC_ELEVENLABS_API_KEY
      : '') ||
    ''
  ).trim();
  const voiceId = options.voiceId || 'EXAVITQu4vr4xnSDxMaL';

  // 1. If a client-side ElevenLabs key is supplied directly in browser storage/props, strictly use ElevenLabs only
  if (clientApiKey) {
    elevenLabsLockedOn = true;
    try {
      const response = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${voiceId}`, {
        method: 'POST',
        headers: {
          Accept: 'audio/mpeg',
          'Content-Type': 'application/json',
          'xi-api-key': clientApiKey,
        },
        body: JSON.stringify({
          text,
          model_id: 'eleven_flash_v2_5',
          voice_settings: { stability: 0.55, similarity_boost: 0.78 },
        }),
        signal: abortCtrl?.signal,
      });

      if (mySeq !== ttsRequestSeq) return;
      if (response.ok) {
        const audioBlob = await response.blob();
        if (mySeq !== ttsRequestSeq) return;
        const audioUrl = URL.createObjectURL(audioBlob);
        await playAudioBlobUrl(audioUrl, true, mySeq, onStart, onEnd, (err) => {
          console.warn('ElevenLabs audio playback failed (ElevenLabs-only mode):', err);
          if (onError) onError(err);
        });
        return;
      }
      console.warn('ElevenLabs direct API returned', response.status, '(skipping secondary voices)');
      if (onEnd) onEnd();
      return;
    } catch (err: any) {
      if (err?.name !== 'AbortError') {
        console.warn('ElevenLabs direct API error (skipping secondary voices):', err);
        if (mySeq === ttsRequestSeq && onEnd) onEnd();
      }
      return;
    }
  }

  // 2. Backend TTS (/api/v1/ai_voice/tts — enforces ElevenLabs-only whenever backend key is configured)
  await tryBackendNeuralTTS(text, lang, mySeq, abortCtrl?.signal, onStart, onEnd, onError);
}

async function tryBackendNeuralTTS(
  text: string,
  lang: string,
  reqSeq: number,
  signal?: AbortSignal,
  onStart?: () => void,
  onEnd?: () => void,
  onError?: (err: any) => void,
) {
  if (reqSeq !== ttsRequestSeq) return;

  if (elevenLabsLockedOn === false && Date.now() < backendTtsCooldownUntil) {
    fallbackBrowserTTS(text, lang, reqSeq, onStart, onEnd, onError);
    return;
  }

  const meta = await synthesizeTTSWithMeta(text, undefined, signal);
  if (reqSeq !== ttsRequestSeq || meta.provider === 'aborted') return;

  if (meta.elevenlabs_configured) {
    elevenLabsLockedOn = true;
    backendTtsCooldownUntil = 0;
  } else if (meta.provider === 'edge_tts' || meta.provider === 'none') {
    elevenLabsLockedOn = false;
  }

  if (meta.audio_base64) {
    await playAudioBlobUrl(
      `data:audio/mp3;base64,${meta.audio_base64}`,
      false,
      reqSeq,
      onStart,
      onEnd,
      (err) => {
        if (meta.elevenlabs_configured || elevenLabsLockedOn === true) {
          console.warn('ElevenLabs audio playback error (strict ElevenLabs-only):', err);
          if (onError) onError(err);
          return;
        }
        fallbackBrowserTTS(text, lang, reqSeq, onStart, onEnd, onError);
      },
    );
    return;
  }

  // Strictly use ONLY ElevenLabs if configured — do not fall back to browser SpeechSynthesis
  if (meta.elevenlabs_configured || elevenLabsLockedOn === true) {
    console.warn('ElevenLabs TTS returned no audio; skipping browser SpeechSynthesis fallback');
    if (onEnd) onEnd();
    return;
  }

  backendTtsCooldownUntil = Date.now() + 120_000;
  fallbackBrowserTTS(text, lang, reqSeq, onStart, onEnd, onError);
}

function fallbackBrowserTTS(
  text: string,
  lang: string,
  reqSeq: number,
  onStart?: () => void,
  onEnd?: () => void,
  onError?: (err: any) => void,
) {
  if (reqSeq !== ttsRequestSeq || elevenLabsLockedOn === true) {
    if (reqSeq === ttsRequestSeq && onEnd) onEnd();
    return;
  }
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
    if (reqSeq === ttsRequestSeq && onEnd) onEnd();
  };

  const estMs = Math.min(10000, Math.max(2500, text.length * 80));
  const guardTimer = setTimeout(finishOnce, estMs);

  try {
    stopSpeechSynthesis();
    const utterance = new SpeechSynthesisUtterance(text);
    const hasDevanagari = /[\u0900-\u097F]/.test(text);
    utterance.lang = hasDevanagari ? 'hi-IN' : (lang || 'en-IN');
    utterance.rate = 0.95;
    utterance.pitch = 1.0;

    const voices = window.speechSynthesis.getVoices();
    const matchVoice =
      voices.find(
        (v) =>
          (hasDevanagari && (v.lang.includes('hi') || v.name.includes('Hindi') || v.name.includes('Swara') || v.name.includes('Madhur'))) ||
          (!hasDevanagari && (v.lang.includes('en-IN') || v.name.includes('India') || v.name.includes('Neerja') || v.name.includes('Prabhat'))) ||
          v.lang.includes(utterance.lang),
      ) ||
      voices.find((v) => v.lang.includes('IN')) ||
      voices[0];

    if (matchVoice) {
      utterance.voice = matchVoice;
    }

    utterance.onstart = () => {
      if (reqSeq !== ttsRequestSeq) {
        stopSpeechSynthesis();
        return;
      }
      started = true;
      if (onStart) onStart();
    };

    utterance.onend = () => {
      finishOnce();
    };

    utterance.onerror = (e) => {
      if (reqSeq === ttsRequestSeq && onError) onError(e);
      finishOnce();
    };

    window.speechSynthesis.speak(utterance);

    startCheckTimer = setTimeout(() => {
      if (reqSeq !== ttsRequestSeq) {
        stopSpeechSynthesis();
        return;
      }
      if (!started && !window.speechSynthesis.speaking && !window.speechSynthesis.pending) {
        finishOnce();
      }
    }, 600);
  } catch (err) {
    if (reqSeq === ttsRequestSeq && onError) onError(err);
    finishOnce();
  }
}
