'use client';

import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { getApiBase } from '@/services/api';

export interface PointerFrame {
  x: number;
  y: number;
  pinching: boolean;
}

export type PointerListener = (frame: PointerFrame | null) => void;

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
  pointerVisible: boolean;
  subscribePointer: (listener: PointerListener) => () => void;
  getPointerFrame: () => PointerFrame | null;
  isPinching: boolean;
  isClutching: boolean;
  hasFace: boolean;
  status: GestureStatus;
  pointerSpeed: number;
  setPointerSpeed: (val: number) => void;
  gestureSensitivity: number;
  setGestureSensitivity: (val: number) => void;
  resetGestureTuning: () => void;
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
  pointerVisible: false,
  subscribePointer: () => () => {},
  getPointerFrame: () => null,
  isPinching: false,
  isClutching: false,
  hasFace: false,
  status: 'off',
  pointerSpeed: 1.0,
  setPointerSpeed: () => {},
  gestureSensitivity: 1.0,
  setGestureSensitivity: () => {},
  resetGestureTuning: () => {},
  advanceGesture: false,
  setAdvanceGesture: () => {},
  proximityThreshold: 0.22,
  setProximityThreshold: () => {},
  previewOpen: false,
  setPreviewOpen: () => {},
  telemetry: DEFAULT_TELEMETRY,
  getVideoElement: () => null,
});

// Precision Touchpad One-Euro adaptive filter + velocity acceleration + 60fps display interpolation constants
const ONE_EURO_D_CUTOFF = 1.0;
const TOUCHPAD_BASE_SCALE_X = 1.65;
const TOUCHPAD_BASE_SCALE_Y = 1.85;
const CLUTCH_MEMORY_MS = 12000; // Preserve last cursor position across hand re-entry for 12s (laptop touchpad clutching)
const HAND_LOSS_GRACE_FRAMES = 18; // ~0.6s hold so brief edge/flicker dropouts never vanish the cursor
const DEFAULT_POINTER_SPEED = 1.0;
const MIN_POINTER_SPEED = 0.4;
const MAX_POINTER_SPEED = 2.5;
const DEFAULT_GESTURE_SENSITIVITY = 1.0;
const MIN_GESTURE_SENSITIVITY = 0.3;
const MAX_GESTURE_SENSITIVITY = 2.0;
const GESTURE_STORAGE_KEY = 'MediVERSE_gesture_enabled';
const ADVANCE_GESTURE_STORAGE_KEY = 'MediVERSE_advance_gesture';
const PROXIMITY_STORAGE_KEY = 'MediVERSE_advance_gesture_distance';
const POINTER_SPEED_STORAGE_KEY = 'MediVERSE_gesture_speed';
const GESTURE_SENSITIVITY_STORAGE_KEY = 'MediVERSE_gesture_sensitivity';

function lowPassAlpha(cutoffHz: number, dtSec: number): number {
  const tau = 1 / (2 * Math.PI * cutoffHz);
  return 1 / (1 + tau / Math.max(dtSec, 1e-4));
}

class OneEuroFilter1D {
  private xPrev: number | null = null;
  private dxPrev = 0;

  reset() {
    this.xPrev = null;
    this.dxPrev = 0;
  }

  filter(x: number, dtSec: number, minCutoff = 1.6, beta = 0.007): number {
    if (this.xPrev === null) {
      this.xPrev = x;
      this.dxPrev = 0;
      return x;
    }
    const safeDt = Math.max(dtSec, 1 / 240);
    const dx = (x - this.xPrev) / safeDt;
    const aD = lowPassAlpha(ONE_EURO_D_CUTOFF, safeDt);
    const dxHat = aD * dx + (1 - aD) * this.dxPrev;
    const cutoff = minCutoff + beta * Math.abs(dxHat);
    const aX = lowPassAlpha(cutoff, safeDt);
    const xHat = aX * x + (1 - aX) * this.xPrev;
    this.xPrev = xHat;
    this.dxPrev = dxHat;
    return xHat;
  }
}

function clampPointerSpeed(val: number): number {
  if (!Number.isFinite(val)) return DEFAULT_POINTER_SPEED;
  return Math.round(Math.max(MIN_POINTER_SPEED, Math.min(MAX_POINTER_SPEED, val)) * 100) / 100;
}

function clampGestureSensitivity(val: number): number {
  if (!Number.isFinite(val)) return DEFAULT_GESTURE_SENSITIVITY;
  return Math.round(Math.max(MIN_GESTURE_SENSITIVITY, Math.min(MAX_GESTURE_SENSITIVITY, val)) * 100) / 100;
}

function computeTouchpadAccel(velNormPerSec: number): number {
  // Precision damping on micro-movements (0.70x) -> smooth ramp up to 2.95x on fast sweeps
  const t = Math.max(0, Math.min(1, (velNormPerSec - 0.06) / 0.84));
  const smooth = t * t * (3 - 2 * t);
  return 0.70 + smooth * (2.95 - 0.70);
}

function isClosedFist(lm: Array<{ x: number; y: number }>): boolean {
  const wrist = lm[0];
  if (!wrist) return false;
  const distToWrist = (pt: { x: number; y: number }) => Math.hypot(pt.x - wrist.x, pt.y - wrist.y);
  const palmSize = Math.max(0.08, distToWrist(lm[9]));
  // Ignore thumb-index pinch / pre-pinch hand poses while typing on virtual keyboards
  const tipDist = Math.hypot(lm[8].x - lm[4].x, lm[8].y - lm[4].y);
  const dTip8 = distToWrist(lm[8]);
  const dPip8 = distToWrist(lm[6]);
  const dMcp8 = Math.max(0.03, distToWrist(lm[5]));
  if (tipDist < palmSize * 0.48 && dTip8 > dMcp8 * 0.96) {
    return false;
  }
  const dTip12 = distToWrist(lm[12]);
  const dPip12 = distToWrist(lm[10]);
  const dMcp12 = Math.max(0.03, distToWrist(lm[9]));
  const dTip16 = distToWrist(lm[16]);
  const dPip16 = distToWrist(lm[14]);
  const dMcp16 = Math.max(0.03, distToWrist(lm[13]));
  const dTip20 = distToWrist(lm[20]);
  const dPip20 = distToWrist(lm[18]);
  const dMcp20 = Math.max(0.03, distToWrist(lm[17]));

  return (
    dTip8 < dPip8 * 1.04 &&
    dTip8 < dMcp8 * 1.12 &&
    dTip12 < dPip12 * 1.05 &&
    dTip12 < dMcp12 * 1.12 &&
    dTip16 < dPip16 * 1.05 &&
    dTip16 < dMcp16 * 1.12 &&
    dTip20 < dPip20 * 1.05 &&
    dTip20 < dMcp20 * 1.12
  );
}

export function estimateDistanceCm(faceRatio: number): number | null {
  if (!faceRatio || faceRatio <= 0.01) return null;
  return Math.round(Math.max(25, Math.min(250, 16 / faceRatio)));
}

function clampProximity(val: number): number {
  if (!Number.isFinite(val)) return 0.22;
  return Math.round(Math.max(0.10, Math.min(0.45, val)) * 100) / 100;
}

function resolveInteractiveElement(el: Element | null): HTMLElement | null {
  let cur: Element | null = el;
  for (let depth = 0; cur && depth < 7; depth++) {
    if (cur === document.body || cur === document.documentElement) return null;
    if (cur.hasAttribute('data-gesture-scroll') && cur.getAttribute('data-interactive') !== 'true') {
      return null;
    }
    const tag = cur.tagName;
    const role = (cur.getAttribute('role') || '').toLowerCase();
    const isInteractiveTag =
      tag === 'BUTTON' ||
      tag === 'A' ||
      tag === 'INPUT' ||
      tag === 'TEXTAREA' ||
      tag === 'SELECT' ||
      tag === 'OPTION' ||
      tag === 'LABEL' ||
      tag === 'SUMMARY' ||
      tag === 'VIDEO' ||
      tag === 'AUDIO';
    const isInteractiveAttr =
      cur.getAttribute('contenteditable') === 'true' ||
      cur.hasAttribute('onclick') ||
      ['button', 'link', 'menuitem', 'tab', 'switch', 'slider', 'checkbox', 'radio', 'option', 'textbox'].includes(role) ||
      cur.classList.contains('dept-card') ||
      cur.classList.contains('kb-key') ||
      cur.classList.contains('fb-calc-key') ||
      cur.classList.contains('abha-card-btn') ||
      cur.classList.contains('MediVERSE-card') ||
      cur.getAttribute('data-interactive') === 'true';

    let hasPointerCursor = false;
    if (!isInteractiveTag && !isInteractiveAttr) {
      try {
        hasPointerCursor = window.getComputedStyle(cur).cursor === 'pointer';
      } catch {
        // ignore computed style edge cases
      }
    }

    if ((isInteractiveTag || isInteractiveAttr || hasPointerCursor) && cur instanceof HTMLElement) {
      return cur;
    }
    cur = cur.parentElement;
  }
  return null;
}

function isInteractiveElement(el: Element | null): boolean {
  return resolveInteractiveElement(el) !== null;
}

function resolveGestureClickTarget(x: number, y: number): {
  hitEl: Element | null;
  interactiveEl: HTMLElement | null;
  inFloatingBoard: boolean;
} {
  const hitEl = document.elementFromPoint(x, y);
  const inFloatingBoard = Boolean(hitEl?.closest?.('[data-floating-board="true"]'));
  let interactiveEl = resolveInteractiveElement(hitEl);
  if (!interactiveEl && inFloatingBoard) {
    // Forgive 4px border/grid-gap slips when pinching FloatingBoard keys without jumping to adjacent keys
    for (const [ox, oy] of [[-4, 0], [4, 0], [0, -4], [0, 4]] as const) {
      const probe = resolveInteractiveElement(document.elementFromPoint(x + ox, y + oy));
      if (probe && probe.closest('[data-floating-board="true"]')) {
        interactiveEl = probe;
        break;
      }
    }
  }
  return { hitEl, interactiveEl, inFloatingBoard };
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
  const [pointerVisible, setPointerVisible] = useState(false);
  const [isPinching, setIsPinching] = useState(false);
  const [isClutching, setIsClutching] = useState(false);
  const [hasFace, setHasFace] = useState(false);
  const [status, setStatus] = useState<GestureStatus>('off');
  const [pointerSpeed, setPointerSpeedState] = useState(DEFAULT_POINTER_SPEED);
  const [gestureSensitivity, setGestureSensitivityState] = useState(DEFAULT_GESTURE_SENSITIVITY);
  const [advanceGesture, setAdvanceGestureState] = useState(false);
  const [proximityThreshold, setProximityThresholdState] = useState(0.22);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [telemetry, setTelemetry] = useState<AdvanceGestureTelemetry>(DEFAULT_TELEMETRY);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const handLandmarkerRef = useRef<any>(null);
  const faceDetectorRef = useRef<any>(null);
  const requestRef = useRef<number>();
  const isPinchingRef = useRef(false);
  const isClutchingRef = useRef(false);
  const enabledRef = useRef(false);
  const statusRef = useRef<GestureStatus>('off');
  const hasFaceRef = useRef(false);
  const pointerVisibleRef = useRef(false);
  const previewOpenRef = useRef(false);
  const pointerSpeedRef = useRef(DEFAULT_POINTER_SPEED);
  const gestureSensitivityRef = useRef(DEFAULT_GESTURE_SENSITIVITY);
  const tuningDirtyRef = useRef(false);
  const saveTuningTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const advanceGestureRef = useRef(false);
  const proximityThresholdRef = useRef(0.22);
  const manualToggleRef = useRef(false);
  const prevAimRef = useRef<{ x: number; y: number } | null>(null);
  const lastCursorPosRef = useRef<{ x: number; y: number } | null>(null);
  const handLostAtRef = useRef<number>(0);
  const handMissedFramesRef = useRef(0);
  const fistFramesRef = useRef(0);
  const smoothPosRef = useRef<{ x: number; y: number } | null>(null);
  const targetPosRef = useRef<{ x: number; y: number } | null>(null);
  const renderPosRef = useRef<{ x: number; y: number } | null>(null);
  const filterXRef = useRef(new OneEuroFilter1D());
  const filterYRef = useRef(new OneEuroFilter1D());
  const lastDetectTsRef = useRef<number>(0);
  const lastRenderTsRef = useRef<number>(0);
  const pointerListenersRef = useRef<Set<PointerListener>>(new Set());
  const frameCountRef = useRef(0);
  const clickCooldownRef = useRef(0);
  const clickCooldownUntilRef = useRef(0);
  const pinchClickedThisHoldRef = useRef(false);
  const pinchReleaseFramesRef = useRef(0);
  const hoveredGestureElRef = useRef<HTMLElement | null>(null);
  const pinchStableFramesRef = useRef(0);
  const faceGraceRef = useRef(0);
  const handGraceRef = useRef(0);
  const humanInZoneRef = useRef(false);
  const telemetryRef = useRef<AdvanceGestureTelemetry>(DEFAULT_TELEMETRY);
  const lastTelemetryEmitRef = useRef(0);
  const saveDistanceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pinchModeRef = useRef<'empty' | 'interactive' | null>(null);
  const lastPinchYRef = useRef<number | null>(null);
  const scrollAnchorAimYRef = useRef<number | null>(null);
  const scrollTargetRef = useRef<HTMLElement | null>(null);

  const setStatusSafe = useCallback((next: GestureStatus) => {
    if (statusRef.current !== next) {
      statusRef.current = next;
      setStatus(next);
    }
  }, []);

  const setHasFaceSafe = useCallback((next: boolean) => {
    if (hasFaceRef.current !== next) {
      hasFaceRef.current = next;
      setHasFace(next);
    }
  }, []);

  const setPinchingSafe = useCallback((next: boolean) => {
    if (isPinchingRef.current !== next) {
      isPinchingRef.current = next;
      setIsPinching(next);
    }
  }, []);

  const setClutchingSafe = useCallback((next: boolean) => {
    if (isClutchingRef.current !== next) {
      isClutchingRef.current = next;
      setIsClutching(next);
    }
  }, []);

  const setPointerVisibleSafe = useCallback((next: boolean) => {
    if (pointerVisibleRef.current !== next) {
      pointerVisibleRef.current = next;
      setPointerVisible(next);
    }
  }, []);

  const emitPointerFrame = useCallback((frame: PointerFrame | null) => {
    pointerListenersRef.current.forEach((listener) => {
      try {
        listener(frame);
      } catch {}
    });
  }, []);

  const subscribePointer = useCallback((listener: PointerListener) => {
    pointerListenersRef.current.add(listener);
    if (renderPosRef.current) {
      listener({
        x: renderPosRef.current.x,
        y: renderPosRef.current.y,
        pinching: isPinchingRef.current,
      });
    } else {
      listener(null);
    }
    return () => {
      pointerListenersRef.current.delete(listener);
    };
  }, []);

  const getPointerFrame = useCallback((): PointerFrame | null => {
    if (!renderPosRef.current) return null;
    return {
      x: renderPosRef.current.x,
      y: renderPosRef.current.y,
      pinching: isPinchingRef.current,
    };
  }, []);

  const getVideoElement = useCallback(() => videoRef.current, []);

  const persistGestureTuning = useCallback((speed: number, sens: number) => {
    try {
      localStorage.setItem(POINTER_SPEED_STORAGE_KEY, String(speed));
      localStorage.setItem(GESTURE_SENSITIVITY_STORAGE_KEY, String(sens));
    } catch {}
    if (typeof window !== 'undefined') {
      fetch(`${getApiBase()}/settings/gesture_tuning`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pointer_speed: speed, gesture_sensitivity: sens }),
      }).catch(() => {});
    }
  }, []);

  const scheduleSaveTuning = useCallback(
    (speed: number, sens: number) => {
      if (saveTuningTimerRef.current) clearTimeout(saveTuningTimerRef.current);
      saveTuningTimerRef.current = setTimeout(() => {
        persistGestureTuning(speed, sens);
      }, 220);
    },
    [persistGestureTuning]
  );

  const setPointerSpeed = useCallback(
    (val: number) => {
      tuningDirtyRef.current = true;
      const clamped = clampPointerSpeed(val);
      setPointerSpeedState(clamped);
      pointerSpeedRef.current = clamped;
      try {
        localStorage.setItem(POINTER_SPEED_STORAGE_KEY, String(clamped));
      } catch {}
      scheduleSaveTuning(clamped, gestureSensitivityRef.current);
    },
    [scheduleSaveTuning]
  );

  const setGestureSensitivity = useCallback(
    (val: number) => {
      tuningDirtyRef.current = true;
      const clamped = clampGestureSensitivity(val);
      setGestureSensitivityState(clamped);
      gestureSensitivityRef.current = clamped;
      try {
        localStorage.setItem(GESTURE_SENSITIVITY_STORAGE_KEY, String(clamped));
      } catch {}
      scheduleSaveTuning(pointerSpeedRef.current, clamped);
    },
    [scheduleSaveTuning]
  );

  const resetGestureTuning = useCallback(() => {
    tuningDirtyRef.current = true;
    setPointerSpeedState(DEFAULT_POINTER_SPEED);
    pointerSpeedRef.current = DEFAULT_POINTER_SPEED;
    setGestureSensitivityState(DEFAULT_GESTURE_SENSITIVITY);
    gestureSensitivityRef.current = DEFAULT_GESTURE_SENSITIVITY;
    persistGestureTuning(DEFAULT_POINTER_SPEED, DEFAULT_GESTURE_SENSITIVITY);
  }, [persistGestureTuning]);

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

  // Sync Advance Gesture & Touchpad Tuning preferences from localStorage & backend settings
  useEffect(() => {
    let hasLocalSpeed = false;
    let hasLocalSens = false;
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
      const localSpeed = localStorage.getItem(POINTER_SPEED_STORAGE_KEY);
      if (localSpeed) {
        const parsed = clampPointerSpeed(parseFloat(localSpeed));
        setPointerSpeedState(parsed);
        pointerSpeedRef.current = parsed;
        hasLocalSpeed = true;
      }
      const localSens = localStorage.getItem(GESTURE_SENSITIVITY_STORAGE_KEY);
      if (localSens) {
        const parsed = clampGestureSensitivity(parseFloat(localSens));
        setGestureSensitivityState(parsed);
        gestureSensitivityRef.current = parsed;
        hasLocalSens = true;
      }
    } catch {}

    if (typeof window !== 'undefined') {
      fetch(`${getApiBase()}/settings/gesture_tuning`, { cache: 'no-store' })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (!d || tuningDirtyRef.current) return;
          if (!hasLocalSpeed && typeof d.pointer_speed === 'number') {
            const clamped = clampPointerSpeed(d.pointer_speed);
            setPointerSpeedState(clamped);
            pointerSpeedRef.current = clamped;
            try {
              localStorage.setItem(POINTER_SPEED_STORAGE_KEY, String(clamped));
            } catch {}
          }
          if (!hasLocalSens && typeof d.gesture_sensitivity === 'number') {
            const clamped = clampGestureSensitivity(d.gesture_sensitivity);
            setGestureSensitivityState(clamped);
            gestureSensitivityRef.current = clamped;
            try {
              localStorage.setItem(GESTURE_SENSITIVITY_STORAGE_KEY, String(clamped));
            } catch {}
          }
        })
        .catch(() => {});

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
  useEffect(() => { pointerSpeedRef.current = pointerSpeed; }, [pointerSpeed]);
  useEffect(() => { gestureSensitivityRef.current = gestureSensitivity; }, [gestureSensitivity]);
  useEffect(() => { advanceGestureRef.current = advanceGesture; }, [advanceGesture]);
  useEffect(() => { proximityThresholdRef.current = proximityThreshold; }, [proximityThreshold]);
  useEffect(() => { previewOpenRef.current = previewOpen; }, [previewOpen]);

  useEffect(() => {
    let active = true;

    async function init() {
      if (!enabled) return;
      setStatusSafe('loading');

      try {
        if (!navigator.mediaDevices?.getUserMedia) {
          throw new Error("Camera API not available. Ensure HTTPS or localhost.");
        }

        // 1. Get camera stream (prefer 60fps when supported for ultra-low pointer latency)
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: 'user',
            width: { ideal: 640 },
            height: { ideal: 480 },
            frameRate: { ideal: 60, min: 24 },
          }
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
            numHands: 1,
            minHandDetectionConfidence: 0.45,
            minHandPresenceConfidence: 0.40,
            minTrackingConfidence: 0.40,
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

        setStatusSafe('tracking');
        lastRenderTsRef.current = performance.now();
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
        setStatusSafe('off');
      }
    }

    let lastVideoTime = -1;

    const resetPointerTracking = (clearClutchMemory = false) => {
      prevAimRef.current = null;
      smoothPosRef.current = null;
      targetPosRef.current = null;
      renderPosRef.current = null;
      filterXRef.current.reset();
      filterYRef.current.reset();
      lastDetectTsRef.current = 0;
      pinchModeRef.current = null;
      lastPinchYRef.current = null;
      scrollAnchorAimYRef.current = null;
      scrollTargetRef.current = null;
      pinchStableFramesRef.current = 0;
      pinchClickedThisHoldRef.current = false;
      pinchReleaseFramesRef.current = 0;
      if (hoveredGestureElRef.current) {
        hoveredGestureElRef.current.removeAttribute('data-gesture-hover');
        hoveredGestureElRef.current = null;
      }
      handGraceRef.current = 0;
      handMissedFramesRef.current = 0;
      fistFramesRef.current = 0;
      if (clearClutchMemory) {
        lastCursorPosRef.current = null;
        handLostAtRef.current = 0;
      } else if (lastCursorPosRef.current) {
        handLostAtRef.current = performance.now();
      }
      setPinchingSafe(false);
      setClutchingSafe(false);
      setPointerVisibleSafe(false);
      emitPointerFrame(null);
    };

    function detectLoop() {
      const video = videoRef.current;
      const handLandmarker = handLandmarkerRef.current;

      if (!video || !handLandmarker || !enabledRef.current) return;
      const now = performance.now();

      if (video.readyState >= 2 && video.currentTime !== lastVideoTime) {
        lastVideoTime = video.currentTime;
        const detectDt = lastDetectTsRef.current > 0 ? Math.min(0.1, Math.max(0.004, (now - lastDetectTsRef.current) / 1000)) : 1 / 30;
        lastDetectTsRef.current = now;
        frameCountRef.current++;

        if (clickCooldownRef.current > 0) clickCooldownRef.current--;

        try {
          const vw = video.videoWidth || 640;
          const vh = video.videoHeight || 480;
          const advOn = advanceGestureRef.current;

          // Run BlazeFace more frequently (~3rd frame) when Advance Gesture needs real-time distance gating
          const faceInterval = advOn ? 3 : 15;
          if (
            faceDetectorRef.current &&
            (advOn || previewOpenRef.current || frameCountRef.current % faceInterval === 1) &&
            (frameCountRef.current % faceInterval === 1 || (!telemetryRef.current.detected && advOn && frameCountRef.current % 2 === 0))
          ) {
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
              setHasFaceSafe(detected);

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
              if ((advOn || previewOpenRef.current) && now - lastTelemetryEmitRef.current > 95) {
                lastTelemetryEmitRef.current = now;
                setTelemetry(nextTel);
              }
            } catch {}
          }

          const allowHandTracking = !advOn || !faceDetectorRef.current || humanInZoneRef.current;

          if (!allowHandTracking) {
            // Advance Gesture Lock: no close human controlling -> clear pointer & suppress all hand detection / clicks
            resetPointerTracking(true);
            if (telemetryRef.current.handDetected) {
              telemetryRef.current = { ...telemetryRef.current, handDetected: false };
            }
            setStatusSafe(telemetryRef.current.detected ? 'face_too_far' : 'no_face');
          } else {
            const handResults = handLandmarker.detectForVideo(video, now);

            if (handResults.landmarks && handResults.landmarks.length > 0) {
              const lm = handResults.landmarks[0];
              if (handMissedFramesRef.current > 0) {
                // Re-anchor relative origin on hand re-entry so pointer never teleports
                prevAimRef.current = null;
                if (handMissedFramesRef.current >= 4) {
                  filterXRef.current.reset();
                  filterYRef.current.reset();
                }
                handMissedFramesRef.current = 0;
              }
              handGraceRef.current = HAND_LOSS_GRACE_FRAMES;
              setStatusSafe('tracking');
              if (!telemetryRef.current.handDetected) {
                telemetryRef.current = { ...telemetryRef.current, handDetected: true };
              }

              const indexTip = lm[8];
              const indexDip = lm[7];
              const indexPip = lm[6];
              const indexMcp = lm[5];
              const thumbTip = lm[4];
              const wrist = lm[0];
              const middleMcp = lm[9];

              // Stable touchpad aim anchor: minimizes pinch-dip pull while preserving finger + palm responsiveness
              const rawMirroredAimX = 1 - (indexPip.x * 0.45 + indexDip.x * 0.30 + indexMcp.x * 0.25);
              const rawMirroredAimY = indexPip.y * 0.45 + indexDip.y * 0.30 + indexMcp.y * 0.25;

              // Read live Speed & Sensitivity controls
              const speed = clampPointerSpeed(pointerSpeedRef.current);
              const sens = clampGestureSensitivity(gestureSensitivityRef.current);

              // Sensitivity tunes One-Euro responsiveness & micro-movement deadzone
              const filterMinCutoff = 0.65 + sens * 0.95;
              const filterBeta = 0.0025 + sens * 0.0045;
              const deadzoneNorm = Math.max(0.0004, 0.0026 - sens * 0.0011);

              const fxNorm = filterXRef.current.filter(rawMirroredAimX * 1000, detectDt, filterMinCutoff, filterBeta) / 1000;
              const fyNorm = filterYRef.current.filter(rawMirroredAimY * 1000, detectDt, filterMinCutoff, filterBeta) / 1000;

              // Ensure cursor position exists (restore saved clutch position within memory window, else screen center)
              if (!targetPosRef.current) {
                const canRestoreClutch =
                  lastCursorPosRef.current !== null &&
                  (handLostAtRef.current === 0 || now - handLostAtRef.current <= CLUTCH_MEMORY_MS);
                const startPos = canRestoreClutch && lastCursorPosRef.current
                  ? {
                      x: Math.max(8, Math.min(window.innerWidth - 8, lastCursorPosRef.current.x)),
                      y: Math.max(8, Math.min(window.innerHeight - 8, lastCursorPosRef.current.y)),
                    }
                  : {
                      x: window.innerWidth * 0.5,
                      y: window.innerHeight * 0.5,
                    };
                targetPosRef.current = { ...startPos };
                smoothPosRef.current = { ...startPos };
                renderPosRef.current = { ...startPos };
                lastCursorPosRef.current = { ...startPos };
                handLostAtRef.current = 0;
              }

              // Scale-invariant pinch distance (normalized against palm size) + sensitivity-adjusted thresholds
              const dx = indexTip.x - thumbTip.x;
              const dy = indexTip.y - thumbTip.y;
              const tipDist = Math.sqrt(dx * dx + dy * dy);
              const palmDx = middleMcp.x - wrist.x;
              const palmDy = middleMcp.y - wrist.y;
              const palmSize = Math.max(0.08, Math.sqrt(palmDx * palmDx + palmDy * palmDy));
              const pinchRatio = tipDist / palmSize;

              const pinchSensOffset = (sens - 1.0) * 0.055;
              const enterPinchRatio = 0.34 + pinchSensOffset;
              const exitPinchRatio = enterPinchRatio + 0.12;
              const enterTipDist = 0.055 + (sens - 1.0) * 0.012;
              const exitTipDist = enterTipDist + 0.020;

              const wasPinching = isPinchingRef.current;
              const fistDetected = !wasPinching && pinchModeRef.current === null && isClosedFist(lm);
              if (fistDetected) {
                fistFramesRef.current++;
              } else {
                fistFramesRef.current = 0;
              }
              const clutchingNow = fistFramesRef.current >= 2;
              setClutchingSafe(clutchingNow);

              if (clutchingNow) {
                // Closed-fist touchpad clutch: keep cursor anchored and re-sync origin as hand repositions
                prevAimRef.current = { x: fxNorm, y: fyNorm };
                pinchStableFramesRef.current = 0;
                setPinchingSafe(false);
                setPointerVisibleSafe(true);
              } else {
                const nowPinching = wasPinching
                  ? (pinchRatio < exitPinchRatio || tipDist < exitTipDist)
                  : (pinchRatio < enterPinchRatio || tipDist < enterTipDist);
                const prePinching = !wasPinching && (pinchRatio < exitPinchRatio || tipDist < exitTipDist);

                // Relative touchpad delta movement + velocity-based pointer acceleration
                let fx = targetPosRef.current.x;
                let fy = targetPosRef.current.y;

                if (!prevAimRef.current) {
                  prevAimRef.current = { x: fxNorm, y: fyNorm };
                } else {
                  const rawDxNorm = fxNorm - prevAimRef.current.x;
                  const rawDyNorm = fyNorm - prevAimRef.current.y;
                  const moveNorm = Math.hypot(rawDxNorm, rawDyNorm);

                  if (moveNorm >= deadzoneNorm) {
                    prevAimRef.current = { x: fxNorm, y: fyNorm };
                    const velNormPerSec = moveNorm / detectDt;
                    const accel = computeTouchpadAccel(velNormPerSec);

                    let dxPx = rawDxNorm * window.innerWidth * TOUCHPAD_BASE_SCALE_X * accel * speed;
                    let dyPx = rawDyNorm * window.innerHeight * TOUCHPAD_BASE_SCALE_Y * accel * speed;

                    // Anti-dip stabilization: dampen micro-pull during pinch onset / FloatingBoard hover / interactive click
                    const curHoverPos = renderPosRef.current || targetPosRef.current;
                    const overBoardKey = curHoverPos
                      ? Boolean(document.elementFromPoint(curHoverPos.x, curHoverPos.y)?.closest?.('[data-floating-board="true"]'))
                      : false;
                    if (prePinching || (nowPinching && (pinchModeRef.current === 'interactive' || overBoardKey))) {
                      const holdBlend = overBoardKey
                        ? (nowPinching ? 0.03 : 0.06)
                        : (pinchModeRef.current === 'interactive' ? 0.06 : 0.20);
                      dxPx *= holdBlend;
                      dyPx *= holdBlend;
                    }

                    fx = Math.max(8, Math.min(window.innerWidth - 8, fx + dxPx));
                    fy = Math.max(8, Math.min(window.innerHeight - 8, fy + dyPx));
                  }
                }

                targetPosRef.current = { x: fx, y: fy };
                smoothPosRef.current = { x: fx, y: fy };
                lastCursorPosRef.current = { x: fx, y: fy };
                if (!renderPosRef.current) {
                  renderPosRef.current = { x: fx, y: fy };
                }
                setPointerVisibleSafe(true);

                // Update live gesture hover highlight without React re-renders
                const hoverPos = renderPosRef.current || targetPosRef.current;
                if (hoverPos) {
                  const { interactiveEl: hoverTarget } = resolveGestureClickTarget(hoverPos.x, hoverPos.y);
                  if (hoveredGestureElRef.current !== hoverTarget) {
                    if (hoveredGestureElRef.current) {
                      hoveredGestureElRef.current.removeAttribute('data-gesture-hover');
                    }
                    hoveredGestureElRef.current = hoverTarget;
                    if (hoverTarget) {
                      hoverTarget.setAttribute('data-gesture-hover', 'true');
                    }
                  }
                }

                if (nowPinching) {
                  pinchStableFramesRef.current++;
                  pinchReleaseFramesRef.current = 0;
                } else {
                  pinchStableFramesRef.current = 0;
                  pinchReleaseFramesRef.current++;
                  if (pinchReleaseFramesRef.current >= 2 || pinchRatio > exitPinchRatio * 1.10) {
                    pinchClickedThisHoldRef.current = false;
                  }
                }

                const requiredPinchFrames = advOn ? 2 : 1;
                const clickPos = renderPosRef.current || targetPosRef.current;
                if (nowPinching && clickPos) {
                  if (pinchModeRef.current === 'empty') {
                    if (scrollAnchorAimYRef.current !== null) {
                      const dyAim = fyNorm - scrollAnchorAimYRef.current;
                      const scrollPx = dyAim * window.innerHeight * 2.2 * speed;
                      if (Math.abs(scrollPx) > 1.2) {
                        applyScrollDelta(scrollTargetRef.current, -scrollPx);
                        scrollAnchorAimYRef.current = fyNorm;
                      }
                    } else {
                      scrollAnchorAimYRef.current = fyNorm;
                    }
                  } else {
                    const { hitEl, interactiveEl, inFloatingBoard } = resolveGestureClickTarget(clickPos.x, clickPos.y);
                    if (interactiveEl || inFloatingBoard) {
                      pinchModeRef.current = 'interactive';
                      lastPinchYRef.current = null;
                      scrollAnchorAimYRef.current = null;
                      scrollTargetRef.current = null;

                      const isDisabledBtn =
                        (interactiveEl instanceof HTMLButtonElement && interactiveEl.disabled) ||
                        interactiveEl?.getAttribute('aria-disabled') === 'true';

                      if (
                        interactiveEl &&
                        !isDisabledBtn &&
                        !pinchClickedThisHoldRef.current &&
                        pinchStableFramesRef.current >= requiredPinchFrames &&
                        now >= clickCooldownUntilRef.current
                      ) {
                        pinchClickedThisHoldRef.current = true;
                        clickCooldownUntilRef.current = now + (inFloatingBoard ? 165 : 260);
                        interactiveEl.setAttribute('data-gesture-active', 'true');
                        window.setTimeout(() => {
                          interactiveEl.removeAttribute('data-gesture-active');
                        }, 140);
                        interactiveEl.click();
                      }
                    } else if (pinchModeRef.current === null) {
                      pinchModeRef.current = 'empty';
                      lastPinchYRef.current = fy;
                      scrollAnchorAimYRef.current = fyNorm;
                      scrollTargetRef.current = findScrollableContainer(hitEl);
                    }
                  }
                } else if (!nowPinching) {
                  pinchModeRef.current = null;
                  lastPinchYRef.current = null;
                  scrollAnchorAimYRef.current = null;
                  scrollTargetRef.current = null;
                }

                setPinchingSafe(nowPinching);
              }
            } else {
              handMissedFramesRef.current++;
              prevAimRef.current = null;
              fistFramesRef.current = 0;
              setClutchingSafe(false);
              if (handGraceRef.current > 0 && targetPosRef.current) {
                handGraceRef.current--;
                if (handGraceRef.current <= HAND_LOSS_GRACE_FRAMES - 4) {
                  pinchStableFramesRef.current = 0;
                  setPinchingSafe(false);
                }
              } else {
                resetPointerTracking(false);
                if (telemetryRef.current.handDetected) {
                  telemetryRef.current = { ...telemetryRef.current, handDetected: false };
                }
                setStatusSafe(advOn ? 'face_detected' : 'tracking');
              }
            }
          }
        } catch (e) {
          console.error('[Gesture] Hand detection error:', e);
        }
      }

      // 60/120Hz display interpolation step — glides smoothly between webcam frames with zero React re-renders
      const renderDt = lastRenderTsRef.current > 0 ? Math.min(0.05, Math.max(0.001, (now - lastRenderTsRef.current) / 1000)) : 1 / 60;
      lastRenderTsRef.current = now;
      if (targetPosRef.current && renderPosRef.current) {
        const followSpeed = 14 + clampPointerSpeed(pointerSpeedRef.current) * 6;
        const followAlpha = 1 - Math.exp(-renderDt * followSpeed);
        renderPosRef.current.x += (targetPosRef.current.x - renderPosRef.current.x) * followAlpha;
        renderPosRef.current.y += (targetPosRef.current.y - renderPosRef.current.y) * followAlpha;
        emitPointerFrame({
          x: renderPosRef.current.x,
          y: renderPosRef.current.y,
          pinching: isPinchingRef.current,
        });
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
      resetPointerTracking(true);
      setHasFaceSafe(false);
      frameCountRef.current = 0;
      faceGraceRef.current = 0;
      humanInZoneRef.current = false;
      telemetryRef.current = DEFAULT_TELEMETRY;
      setTelemetry(DEFAULT_TELEMETRY);
      setStatusSafe('off');
    }

    return () => {
      active = false;
      if (videoRef.current?.srcObject) {
        (videoRef.current.srcObject as MediaStream).getTracks().forEach(t => t.stop());
        videoRef.current = null;
      }
      if (requestRef.current) cancelAnimationFrame(requestRef.current);
    };
  }, [enabled, emitPointerFrame, setClutchingSafe, setHasFaceSafe, setPinchingSafe, setPointerVisibleSafe, setStatusSafe]);

  const contextValue = useMemo<GestureContextType>(
    () => ({
      enabled,
      setEnabled,
      pointerPos: null,
      pointerVisible,
      subscribePointer,
      getPointerFrame,
      isPinching,
      isClutching,
      hasFace,
      status,
      pointerSpeed,
      setPointerSpeed,
      gestureSensitivity,
      setGestureSensitivity,
      resetGestureTuning,
      advanceGesture,
      setAdvanceGesture,
      proximityThreshold,
      setProximityThreshold,
      previewOpen,
      setPreviewOpen,
      telemetry,
      getVideoElement,
    }),
    [
      enabled,
      setEnabled,
      pointerVisible,
      subscribePointer,
      getPointerFrame,
      isPinching,
      isClutching,
      hasFace,
      status,
      pointerSpeed,
      setPointerSpeed,
      gestureSensitivity,
      setGestureSensitivity,
      resetGestureTuning,
      advanceGesture,
      setAdvanceGesture,
      proximityThreshold,
      setProximityThreshold,
      previewOpen,
      telemetry,
      getVideoElement,
    ]
  );

  return (
    <GestureContext.Provider value={contextValue}>
      {children}
    </GestureContext.Provider>
  );
}

export const useGesture = () => useContext(GestureContext);
