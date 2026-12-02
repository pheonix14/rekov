'use client';

import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';

interface GestureContextType {
  enabled: boolean;
  setEnabled: (val: boolean) => void;
  pointerPos: { x: number; y: number } | null;
  isPinching: boolean;
  hasFace: boolean;
  status: 'off' | 'loading' | 'no_face' | 'face_detected' | 'tracking';
}

const GestureContext = createContext<GestureContextType>({
  enabled: false,
  setEnabled: () => {},
  pointerPos: null,
  isPinching: false,
  hasFace: false,
  status: 'off',
});

// Smoothing factor for pointer (0 = no smoothing, 1 = frozen)
const SMOOTH = 0.55;
const GESTURE_STORAGE_KEY = 'MediVERSE_gesture_enabled';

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
  const [status, setStatus] = useState<'off' | 'loading' | 'no_face' | 'face_detected' | 'tracking'>('off');

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const handLandmarkerRef = useRef<any>(null);
  const faceDetectorRef = useRef<any>(null);
  const requestRef = useRef<number>();
  const isPinchingRef = useRef(false);
  const enabledRef = useRef(false);
  const manualToggleRef = useRef(false);
  const smoothPosRef = useRef<{ x: number; y: number } | null>(null);
  const frameCountRef = useRef(0);
  const clickCooldownRef = useRef(0);
  const pinchModeRef = useRef<'empty' | 'interactive' | null>(null);
  const lastPinchYRef = useRef<number | null>(null);
  const scrollTargetRef = useRef<HTMLElement | null>(null);

  const setEnabled = useCallback((val: boolean) => {
    manualToggleRef.current = true;
    try {
      localStorage.setItem(GESTURE_STORAGE_KEY, val ? 'true' : 'false');
    } catch {
      // ignore storage errors
    }
    setEnabledState(val);
  }, []);

  // Enable hand gesture controls by default across all pages unless explicitly turned OFF
  useEffect(() => {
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
          // Sample face presence periodically (~twice per second) to trigger registration help when a user approaches
          if (faceDetectorRef.current && frameCountRef.current % 12 === 1) {
            try {
              const faceRes = faceDetectorRef.current.detectForVideo(video, now);
              const detected = Boolean(faceRes?.detections && faceRes.detections.length > 0);
              setHasFace(detected);
            } catch {}
          }

          const handResults = handLandmarker.detectForVideo(video, now);

          if (handResults.landmarks && handResults.landmarks.length > 0) {
            const lm = handResults.landmarks[0];
            setStatus('tracking');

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

            if (nowPinching && !wasPinching) {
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
                  clickCooldownRef.current = 15;
                }
              } else {
                // Pinch started on empty space -> drag-to-scroll mode only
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
            setIsPinching(false);
            isPinchingRef.current = false;
            setStatus('tracking');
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
    <GestureContext.Provider value={{ enabled, setEnabled, pointerPos, isPinching, hasFace, status }}>
      {children}
    </GestureContext.Provider>
  );
}

export const useGesture = () => useContext(GestureContext);
