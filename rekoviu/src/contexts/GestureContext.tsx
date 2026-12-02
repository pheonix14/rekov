'use client';

import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { getApiBase } from '@/services/api';

export interface AdvanceGestureTelemetry {
  detected: boolean;
  faceRatio: number;
  estimatedCm: number | null;
  withinRange: boolean;
  box: { xNorm: number; yNorm: number; wNorm: number; hNorm: number } | null;
  handDetected: boolean;
  videoWidth: number;
  videoHeight: number;
}

export type GestureStatus = 'off' | 'loading' | 'no_face' | 'face_detected' | 'face_too_far' | 'tracking';

interface GestureContextType {
  enabled: boolean;
  setEnabled: (val: boolean) => void;
  pointerPos: { x: number; y: number } | null;
  isPinching: boolean;
  hasFace: boolean;
  status: GestureStatus;
  advanceGesture: boolean;
  setAdvanceGesture: (val: boolean, openPreview?: boolean) => void;
  proximityThreshold: number;
  setProximityThreshold: (val: number) => void;
  previewOpen: boolean;
  setPreviewOpen: (val: boolean) => void;
  telemetry: AdvanceGestureTelemetry;
  getVideoElement: () => HTMLVideoElement | null;
}

const DEFAULT_TELEMETRY: AdvanceGestureTelemetry = {
  detected: false,
  faceRatio: 0,
  estimatedCm: null,
  withinRange: false,
  box: null,
  handDetected: false,
  videoWidth: 640,
  videoHeight: 480,
};

const GestureContext = createContext<GestureContextType>({
  enabled: false,
  setEnabled: () => {},
  pointerPos: null,
  isPinching: false,
  hasFace: false,
  status: 'off',
  advanceGesture: false,
  setAdvanceGesture: () => {},
  proximityThreshold: 0.22,
  setProximityThreshold: () => {},
  previewOpen: false,
  setPreviewOpen: () => {},
  telemetry: DEFAULT_TELEMETRY,
  getVideoElement: () => null,
});

// Smoothing factor for pointer (0 = no smoothing, 1 = frozen)
const SMOOTH = 0.55;
const GESTURE_STORAGE_KEY = 'MediVERSE_gesture_enabled';
const ADVANCE_GESTURE_STORAGE_KEY = 'MediVERSE_advance_gesture';
const PROXIMITY_STORAGE_KEY = 'MediVERSE_advance_gesture_distance';

export function estimateDistanceCm(faceRatio: number): number | null {
  if (!faceRatio || faceRatio <= 0.01) return null;
  return Math.round(Math.max(25, Math.min(250, 16 / faceRatio)));
}

function clampProximity(val: number): number {
  if (!Number.isFinite(val)) return 0.22;
  return Math.round(Math.max(0.10, Math.min(0.45, val)) * 100) / 100;
}

function isInteractiveElement(el: Element | null): boolean {
  let cur: Element | null = el;
  for (let depth = 0; cur && depth < 7; depth++) {
    if (cur === document.body || cur === document.documentElement) return false;
    if (cur.hasAttribute('data-gesture-scroll') && cur.getAttribute('data-interactive') !== 'true') {
      return false;
    }
    const tag = cur.tagName;
    if (
      tag === 'BUTTON' ||
      tag === 'A' ||
      tag === 'INPUT' ||
      tag === 'TEXTAREA' ||
      tag === 'SELECT' ||
      tag === 'OPTION' ||
      tag === 'LABEL' ||
      tag === 'SUMMARY' ||
      tag === 'VIDEO' ||
      tag === 'AUDIO'
    ) {
      return true;
    }
    if (cur.getAttribute('contenteditable') === 'true' || cur.hasAttribute('onclick')) {
      return true;
    }
    const role = (cur.getAttribute('role') || '').toLowerCase();
    if (['button', 'link', 'menuitem', 'tab', 'switch', 'slider', 'checkbox', 'radio', 'option', 'textbox'].includes(role)) {
      return true;
    }
    if (
      cur.classList.contains('dept-card') ||
      cur.classList.contains('kb-key') ||
      cur.classList.contains('abha-card-btn') ||
      cur.classList.contains('MediVERSE-card')
    ) {
      return true;
    }
    if (cur.getAttribute('data-interactive') === 'true') {
      return true;
    }
    try {
      const style = window.getComputedStyle(cur);
      if (style.cursor === 'pointer') {
        return true;
      }
    } catch {
      // ignore computed style edge cases
    }
    cur = cur.parentElement;
  }
  return false;
}

function findScrollableContainer(startEl: Element | null): HTMLElement | null {
  let cur: Element | null = startEl;
  while (cur && cur !== document.body && cur !== document.documentElement) {
    if (cur instanceof HTMLElement) {
      const style = window.getComputedStyle(cur);
      const oy = style.overflowY;
      if ((oy === 'auto' || oy === 'scroll' || oy === 'overlay') && cur.scrollHeight > cur.clientHeight + 2) {
        return cur;
      }
    }
    cur = cur.parentElement;
  }

  // Fallback for inner-scroll layouts (like KioskShell / QueueBoard / Receptionist) when pinching margins
  const marked = document.querySelectorAll<HTMLElement>('[data-gesture-scroll="true"]');
  for (let i = 0; i < marked.length; i++) {
    const node = marked[i];
    if (node.scrollHeight > node.clientHeight + 2) {
      return node;
    }
  }

  const root = (document.scrollingElement as HTMLElement) || document.documentElement;
  if (root && root.scrollHeight > root.clientHeight + 2) {
    return root;
  }

  const allDivs = document.querySelectorAll<HTMLElement>('main, main div, section');
  let bestFallback: HTMLElement | null = null;
  let bestHeight = 0;
  for (let i = 0; i < allDivs.length; i++) {
    const node = allDivs[i];
    const oy = window.getComputedStyle(node).overflowY;
    if ((oy === 'auto' || oy === 'scroll' || oy === 'overlay') && node.scrollHeight > node.clientHeight + 4) {
      if (node.clientHeight > bestHeight) {
        bestHeight = node.clientHeight;
        bestFallback = node;
      }
    }
  }
  return bestFallback;
}

function applyScrollDelta(target: HTMLElement | null, scrollDelta: number): void {
  if (!scrollDelta) return;
  if (target && target !== document.documentElement && target !== document.body) {
    const prev = target.scrollTop;
    target.scrollTop += scrollDelta;
    if (target.scrollTop !== prev) return;
  }
  const root = (document.scrollingElement as HTMLElement) || document.documentElement;
  if (root && root.scrollHeight > root.clientHeight + 2) {
    const prevSmooth = document.documentElement.style.scrollBehavior;
    document.documentElement.style.scrollBehavior = 'auto';
    root.scrollTop += scrollDelta;
    document.documentElement.style.scrollBehavior = prevSmooth;
  } else {
    window.scrollBy(0, scrollDelta);
  }
}

export function GestureProvider({ children }: { children: React.ReactNode }) {
  const [enabled, setEnabledState] = useState(false);
  const [pointerPos, setPointerPos] = useState<{ x: number; y: number } | null>(null);
  const [isPinching, setIsPinching] = useState(false);
  const [hasFace, setHasFace] = useState(false);
  const [status, setStatus] = useState<GestureStatus>('off');
  const [advanceGesture, setAdvanceGestureState] = useState(false);
  const [proximityThreshold, setProximityThresholdState] = useState(0.22);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [telemetry, setTelemetry] = useState<AdvanceGestureTelemetry>(DEFAULT_TELEMETRY);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const handLandmarkerRef = useRef<any>(null);
  const faceDetectorRef = useRef<any>(null);
  const requestRef = useRef<number>();
  const isPinchingRef = useRef(false);
  const enabledRef = useRef(false);
  const advanceGestureRef = useRef(false);
  const proximityThresholdRef = useRef(0.22);
  const manualToggleRef = useRef(false);
  const smoothPosRef = useRef<{ x: number; y: number } | null>(null);
  const frameCountRef = useRef(0);
  const clickCooldownRef = useRef(0);
  const pinchStableFramesRef = useRef(0);
  const faceGraceRef = useRef(0);
  const humanInZoneRef = useRef(false);
  const telemetryRef = useRef<AdvanceGestureTelemetry>(DEFAULT_TELEMETRY);
  const lastTelemetryEmitRef = useRef(0);
  const saveDistanceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pinchModeRef = useRef<'empty' | 'interactive' | null>(null);
  const lastPinchYRef = useRef<number | null>(null);
  const scrollTargetRef = useRef<HTMLElement | null>(null);

  const getVideoElement = useCallback(() => videoRef.current, []);

  const persistAdvanceSettings = useCallback((advEnabled: boolean, dist: number) => {
    try {
      localStorage.setItem(ADVANCE_GESTURE_STORAGE_KEY, advEnabled ? 'true' : 'false');
      localStorage.setItem(PROXIMITY_STORAGE_KEY, String(dist));
    } catch {}
    if (typeof window !== 'undefined') {
      fetch(`${getApiBase()}/settings/advance_gesture`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: advEnabled, min_proximity_score: dist }),
      }).catch(() => {});
    }
  }, []);

  const setEnabled = useCallback((val: boolean) => {
    manualToggleRef.current = true;
    try {
      localStorage.setItem(GESTURE_STORAGE_KEY, val ? 'true' : 'false');
    } catch {
      // ignore storage errors
    }
    if (!val) setPreviewOpen(false);
    setEnabledState(val);
  }, []);

  const setAdvanceGesture = useCallback(
    (val: boolean, openPreviewOnEnable = true) => {
      const clamped = clampProximity(proximityThresholdRef.current);
      setAdvanceGestureState(val);
      advanceGestureRef.current = val;
      if (val) {
        manualToggleRef.current = true;
        try {
          localStorage.setItem(GESTURE_STORAGE_KEY, 'true');
        } catch {}
        setEnabledState(true);
        if (openPreviewOnEnable) setPreviewOpen(true);
      } else {
        setPreviewOpen(false);
        faceGraceRef.current = 0;
        humanInZoneRef.current = false;
      }
      persistAdvanceSettings(val, clamped);
    },
    [persistAdvanceSettings]
  );

  const setProximityThreshold = useCallback(
    (val: number) => {
      const clamped = clampProximity(val);
      setProximityThresholdState(clamped);
      proximityThresholdRef.current = clamped;
      const cur = telemetryRef.current;
      const nextInRange = cur.detected && cur.faceRatio >= clamped;
      humanInZoneRef.current = nextInRange;
      telemetryRef.current = { ...cur, withinRange: nextInRange };
      setTelemetry(telemetryRef.current);
      try {
        localStorage.setItem(PROXIMITY_STORAGE_KEY, String(clamped));
      } catch {}
      if (saveDistanceTimerRef.current) clearTimeout(saveDistanceTimerRef.current);
      saveDistanceTimerRef.current = setTimeout(() => {
        persistAdvanceSettings(advanceGestureRef.current, clamped);
      }, 250);
    },
    [persistAdvanceSettings]
  );

  // Sync Advance Gesture preferences from localStorage & backend settings
  useEffect(() => {
    try {
      const localAdv = localStorage.getItem(ADVANCE_GESTURE_STORAGE_KEY);
      if (localAdv === 'true') {
        setAdvanceGestureState(true);
        advanceGestureRef.current = true;
      }
      const localDist = localStorage.getItem(PROXIMITY_STORAGE_KEY);
      if (localDist) {
        const parsed = clampProximity(parseFloat(localDist));
        setProximityThresholdState(parsed);
        proximityThresholdRef.current = parsed;
      }
    } catch {}

    if (typeof window !== 'undefined') {
      fetch(`${getApiBase()}/settings/advance_gesture`, { cache: 'no-store' })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (!d) return;
          if (typeof d.min_proximity_score === 'number') {
            const clamped = clampProximity(d.min_proximity_score);
            setProximityThresholdState(clamped);
            proximityThresholdRef.current = clamped;
            try {
              localStorage.setItem(PROXIMITY_STORAGE_KEY, String(clamped));
            } catch {}
          }
          if (typeof d.enabled === 'boolean') {
            setAdvanceGestureState(d.enabled);
            advanceGestureRef.current = d.enabled;
            try {
              localStorage.setItem(ADVANCE_GESTURE_STORAGE_KEY, d.enabled ? 'true' : 'false');
            } catch {}
            if (d.enabled) {
              try {
                if (localStorage.getItem(GESTURE_STORAGE_KEY) !== 'false') {
                  setEnabledState(true);
                }
              } catch {}
            }
          }
        })
        .catch(() => {});
    }

    try {
      const saved = localStorage.getItem(GESTURE_STORAGE_KEY);
      if (saved !== 'false') {
        const t = setTimeout(() => setEnabledState(true), 250);
        return () => clearTimeout(t);
      }
    } catch {
      const t = setTimeout(() => setEnabledState(true), 250);
      return () => clearTimeout(t);
    }
  }, []);

  useEffect(() => { enabledRef.current = enabled; }, [enabled]);
  useEffect(() => { advanceGestureRef.current = advanceGesture; }, [advanceGesture]);
  useEffect(() => { proximityThresholdRef.current = proximityThreshold; }, [proximityThreshold]);

  useEffect(() => {
    let active = true;

    async function init() {
      if (!enabled) return;
      setStatus('loading');

      try {
        if (!navigator.mediaDevices?.getUserMedia) {
          throw new Error("Camera API not available. Ensure HTTPS or localhost.");
        }

        // 1. Get camera stream
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } }
        });
        if (!active) { stream.getTracks().forEach(t => t.stop()); return; }

        const video = document.createElement('video');
        video.setAttribute('playsinline', '');
        video.setAttribute('autoplay', '');
        video.muted = true;
        video.srcObject = stream;
        videoRef.current = video;
        await video.play();
        if (!active) { stream.getTracks().forEach(t => t.stop()); return; }

        // 2. Load MediaPipe models (Hand + lightweight BlazeFace FaceDetector) asynchronously after paint
        const { FilesetResolver, HandLandmarker, FaceDetector } = await import('@mediapipe/tasks-vision');

        const vision = await FilesetResolver.forVisionTasks(
          "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.3/wasm"
        );
        if (!active) return;

        const [handLandmarker, faceDetector] = await Promise.all([
          HandLandmarker.createFromOptions(vision, {
            baseOptions: {
              modelAssetPath: "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task",
              delegate: "GPU"
            },
            runningMode: "VIDEO",
            numHands: 1
          }),
          FaceDetector.createFromOptions(vision, {
            baseOptions: {
              modelAssetPath: "https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite",
              delegate: "GPU"
            },
            runningMode: "VIDEO",
            minDetectionConfidence: 0.55
          }).catch(() => null),
        ]);
        if (!active) return;
        handLandmarkerRef.current = handLandmarker;
        faceDetectorRef.current = faceDetector;

        setStatus('tracking');
        detectLoop();

      } catch (err: any) {
        if (manualToggleRef.current) {
          if (err?.name === 'NotAllowedError') {
            alert("Camera access denied. Please allow camera permissions to use Gesture Controls.");
          } else {
            console.warn("[Gesture] Manual init failed:", err);
          }
        } else {
          // Silent graceful fallback on auto-start if no camera / permission is present
          console.info("[Gesture] Auto-start skipped (camera/model unavailable):", err?.message || err);
        }
        setEnabledState(false);
        setStatus('off');
      }
    }

    let lastVideoTime = -1;

    function detectLoop() {
      const video = videoRef.current;
      const handLandmarker = handLandmarkerRef.current;

      if (!video || !handLandmarker || !enabledRef.current) return;
      if (video.readyState < 2) {
        requestRef.current = requestAnimationFrame(detectLoop);
        return;
      }

      if (video.currentTime !== lastVideoTime) {
        lastVideoTime = video.currentTime;
        const now = performance.now();
        frameCountRef.current++;

        if (clickCooldownRef.current > 0) clickCooldownRef.current--;

        try {
          const vw = video.videoWidth || 640;
          const vh = video.videoHeight || 480;
          const advOn = advanceGestureRef.current;

          // Run BlazeFace more frequently (~3rd frame) when Advance Gesture needs real-time distance gating
          const faceInterval = advOn ? 3 : 12;
          if (faceDetectorRef.current && (frameCountRef.current % faceInterval === 1 || !telemetryRef.current.detected && advOn && frameCountRef.current % 2 === 0)) {
            try {
              const faceRes = faceDetectorRef.current.detectForVideo(video, now);
              const detections = faceRes?.detections || [];
              let bestRatio = 0;
              let bestBox: { xNorm: number; yNorm: number; wNorm: number; hNorm: number } | null = null;

              for (const det of detections) {
                const bb = det?.boundingBox;
                if (!bb) continue;
                const wNorm = bb.width > 2 ? bb.width / vw : bb.width;
                const hNorm = bb.height > 2 ? bb.height / vh : bb.height;
                const xNorm = bb.originX > 2 ? bb.originX / vw : bb.originX / (bb.originX > 1 ? vw : 1);
                const yNorm = bb.originY > 2 ? bb.originY / vh : bb.originY / (bb.originY > 1 ? vh : 1);
                const ratio = Math.max(wNorm, hNorm);
                if (ratio > bestRatio) {
                  bestRatio = ratio;
                  bestBox = {
                    xNorm: Math.max(0, Math.min(1, xNorm)),
                    yNorm: Math.max(0, Math.min(1, yNorm)),
                    wNorm: Math.max(0, Math.min(1, wNorm)),
                    hNorm: Math.max(0, Math.min(1, hNorm)),
                  };
                }
              }

              const detected = bestRatio > 0;
              setHasFace(detected);

              const targetRatio = proximityThresholdRef.current;
              const withinNow = detected && bestRatio >= targetRatio;
              if (withinNow) {
                faceGraceRef.current = 14;
              } else if (faceGraceRef.current > 0) {
                faceGraceRef.current--;
              }
              humanInZoneRef.current = withinNow || faceGraceRef.current > 0;

              const nextTel: AdvanceGestureTelemetry = {
                detected,
                faceRatio: Math.round(bestRatio * 1000) / 1000,
                estimatedCm: estimateDistanceCm(bestRatio),
                withinRange: humanInZoneRef.current,
                box: bestBox,
                handDetected: telemetryRef.current.handDetected,
                videoWidth: vw,
                videoHeight: vh,
              };
              telemetryRef.current = nextTel;
              if (now - lastTelemetryEmitRef.current > 85) {
                lastTelemetryEmitRef.current = now;
                setTelemetry(nextTel);
              }
            } catch {}
          }

          const allowHandTracking = !advOn || !faceDetectorRef.current || humanInZoneRef.current;

          if (!allowHandTracking) {
            // Advance Gesture Lock: no close human controlling -> clear pointer & suppress all hand detection / clicks
            setPointerPos(null);
            smoothPosRef.current = null;
            pinchModeRef.current = null;
            lastPinchYRef.current = null;
            scrollTargetRef.current = null;
            pinchStableFramesRef.current = 0;
            setIsPinching(false);
            isPinchingRef.current = false;
            telemetryRef.current = { ...telemetryRef.current, handDetected: false };
            setStatus(telemetryRef.current.detected ? 'face_too_far' : 'no_face');
          } else {
            const handResults = handLandmarker.detectForVideo(video, now);

            if (handResults.landmarks && handResults.landmarks.length > 0) {
              const lm = handResults.landmarks[0];
              setStatus('tracking');
              telemetryRef.current = { ...telemetryRef.current, handDetected: true };

              const indexTip = lm[8];
              const thumbTip = lm[4];

              const rawX = (1 - indexTip.x) * window.innerWidth;
              const rawY = indexTip.y * window.innerHeight;

              if (smoothPosRef.current) {
                smoothPosRef.current = {
                  x: smoothPosRef.current.x * SMOOTH + rawX * (1 - SMOOTH),
                  y: smoothPosRef.current.y * SMOOTH + rawY * (1 - SMOOTH),
                };
              } else {
                smoothPosRef.current = { x: rawX, y: rawY };
              }
              setPointerPos({ ...smoothPosRef.current });

              const dx = indexTip.x - thumbTip.x;
              const dy = indexTip.y - thumbTip.y;
              const dist = Math.sqrt(dx * dx + dy * dy);

              const wasPinching = isPinchingRef.current;
              const nowPinching = wasPinching ? dist < 0.08 : dist < 0.06;

              if (nowPinching) {
                pinchStableFramesRef.current++;
              } else {
                pinchStableFramesRef.current = 0;
              }

              const requiredPinchFrames = advOn ? 2 : 1;
              const fireClickNow = advOn
                ? pinchStableFramesRef.current === requiredPinchFrames
                : nowPinching && !wasPinching;

              if (fireClickNow) {
                const hitEl = document.elementFromPoint(
                  smoothPosRef.current.x,
                  smoothPosRef.current.y
                );
                if (isInteractiveElement(hitEl)) {
                  pinchModeRef.current = 'interactive';
                  lastPinchYRef.current = null;
                  scrollTargetRef.current = null;
                  if (clickCooldownRef.current <= 0 && hitEl instanceof HTMLElement) {
                    hitEl.click();
                    clickCooldownRef.current = advOn ? 18 : 15;
                  }
                } else {
                  pinchModeRef.current = 'empty';
                  lastPinchYRef.current = smoothPosRef.current.y;
                  scrollTargetRef.current = findScrollableContainer(hitEl);
                }
              } else if (nowPinching && wasPinching && pinchModeRef.current === 'empty') {
                if (lastPinchYRef.current !== null) {
                  const deltaY = smoothPosRef.current.y - lastPinchYRef.current;
                  if (Math.abs(deltaY) > 1.5) {
                    applyScrollDelta(scrollTargetRef.current, -deltaY * 2.5);
                    lastPinchYRef.current = smoothPosRef.current.y;
                  }
                } else {
                  lastPinchYRef.current = smoothPosRef.current.y;
                }
              } else if (!nowPinching) {
                pinchModeRef.current = null;
                lastPinchYRef.current = null;
                scrollTargetRef.current = null;
              }

              isPinchingRef.current = nowPinching;
              setIsPinching(nowPinching);
            } else {
              setPointerPos(null);
              smoothPosRef.current = null;
              pinchModeRef.current = null;
              lastPinchYRef.current = null;
              scrollTargetRef.current = null;
              pinchStableFramesRef.current = 0;
              setIsPinching(false);
              isPinchingRef.current = false;
              telemetryRef.current = { ...telemetryRef.current, handDetected: false };
              setStatus(advOn ? 'face_detected' : 'tracking');
            }
          }
        } catch (e) {
          console.error('[Gesture] Hand detection error:', e);
        }
      }

      requestRef.current = requestAnimationFrame(detectLoop);
    }

    if (enabled) {
      init();
    } else {
      if (videoRef.current?.srcObject) {
        (videoRef.current.srcObject as MediaStream).getTracks().forEach(t => t.stop());
        videoRef.current = null;
      }
      handLandmarkerRef.current = null;
      if (requestRef.current) cancelAnimationFrame(requestRef.current);
      setPointerPos(null);
      setIsPinching(false);
      setHasFace(false);
      isPinchingRef.current = false;
      pinchModeRef.current = null;
      lastPinchYRef.current = null;
      scrollTargetRef.current = null;
      smoothPosRef.current = null;
      frameCountRef.current = 0;
      pinchStableFramesRef.current = 0;
      faceGraceRef.current = 0;
      humanInZoneRef.current = false;
      telemetryRef.current = DEFAULT_TELEMETRY;
      setTelemetry(DEFAULT_TELEMETRY);
      setStatus('off');
    }

    return () => {
      active = false;
      if (videoRef.current?.srcObject) {
        (videoRef.current.srcObject as MediaStream).getTracks().forEach(t => t.stop());
        videoRef.current = null;
      }
      if (requestRef.current) cancelAnimationFrame(requestRef.current);
    };
  }, [enabled]);

  return (
    <GestureContext.Provider
      value={{
        enabled,
        setEnabled,
        pointerPos,
        isPinching,
        hasFace,
        status,
        advanceGesture,
        setAdvanceGesture,
        proximityThreshold,
        setProximityThreshold,
        previewOpen,
        setPreviewOpen,
        telemetry,
        getVideoElement,
      }}
    >
      {children}
    </GestureContext.Provider>
  );
}

export const useGesture = () => useContext(GestureContext);
