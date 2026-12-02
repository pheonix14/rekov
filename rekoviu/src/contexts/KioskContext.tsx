'use client';

import React, {
  createContext,
  useContext,
  useState,
  useEffect,
  useCallback,
  useRef,
  useMemo,
} from 'react';
import { useRouter, usePathname } from 'next/navigation';
import {
  Department,
  Doctor,
  HealthComboPackage,
  VitalsInput,
  AttachedDocument,
  QueueTicket,
  TicketCreateRequest,
} from '@/types';
import {
  fetchDepartments,
  fetchDoctors,
  fetchHealthCombos,
  createTicket,
  logSessionEvent,
} from '@/services/api';

export interface DatabaseUploadState {
  isOpen: boolean;
  progress: number;
  stage: string;
  isComplete: boolean;
}

export interface KioskTransitionState {
  active: boolean;
  progress: number;
  stageText?: string;
  title: string;
  subtitle: string;
  fromStep?: string;
  toStep?: string;
  mode?: 'step' | 'server';
}

export interface StepTimestamps {
  identity?: string;
  details?: string;
  service?: string;
  doctor?: string;
  vitals?: string;
}

export interface ScanAutofillMeta {
  documentType?: string | null;
  matchedDoctorId?: string | null;
  matchedDoctorName?: string | null;
  matchedDoctorRoom?: string | null;
  matchedDeptId?: string | null;
  matchedDeptName?: string | null;
  matchedDoctorDb?: boolean;
  matchedDepartmentDb?: boolean;
  autoFilledDept?: boolean;
  autoFilledDoctor?: boolean;
  autoFilledDetails?: boolean;
  autoFilledVitals?: boolean;
}

const KIOSK_NAV_HANDOFF_KEY = 'rekov_nav_handoff_v1';

interface StoredKioskState {
  sessionId?: string;
  patientName: string;
  patientPhone: string;
  phoneSkipped?: boolean;
  patientAge: number | null;
  patientGender: string;
  attachedDocs: AttachedDocument[];
  selectedDepId: string | null;
  selectedDocId: string | null;
  selectedCombos: string[];
  vitals: VitalsInput;
  savedAt: StepTimestamps;
  scanAutofillMeta?: ScanAutofillMeta | null;
  lastSyncedAt?: string;
}

const normalizeKioskPath = (p?: string | null): string => {
  if (!p) return '';
  const noQuery = p.split('?')[0];
  return noQuery.length > 1 && noQuery.endsWith('/') ? noQuery.slice(0, -1) : noQuery;
};

const clampNum = (val: number, min: number, max: number, fallback: number): number => {
  const num = Number(val);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, num));
};

const KIOSK_STEP_PATHS = [
  '/kiosk/identity',
  '/kiosk/details',
  '/kiosk/service',
  '/kiosk/doctor',
  '/kiosk/vitals',
];

const DEFAULT_VITALS: VitalsInput = {
  systolic_bp: 120,
  diastolic_bp: 80,
  heart_rate: 75,
  temperature_c: 36.8,
  pain_score: 0,
  symptoms: [],
};

interface KioskContextValue {
  sessionId: string;
  departments: Department[];
  doctors: Doctor[];
  combos: HealthComboPackage[];
  loadingCatalog: boolean;

  // Recorded form data
  patientName: string;
  patientPhone: string;
  phoneSkipped: boolean;
  patientAge: number | null;
  patientGender: string;
  attachedDocs: AttachedDocument[];
  selectedDepId: string | null;
  selectedDocId: string | null;
  selectedCombos: string[];
  vitals: VitalsInput;
  savedAt: StepTimestamps;
  scanAutofillMeta: ScanAutofillMeta | null;
  lastSyncedAt: string | null;

  // Setters
  updateIdentity: (field: 'name' | 'phone', val: string) => void;
  skipPhone: (skip?: boolean) => void;
  updateDetails: (fields: { age?: number | null; gender?: string }) => void;
  addAttachedDoc: (doc: AttachedDocument) => void;
  removeAttachedDoc: (index: number) => void;
  setAttachedDocs: (docs: AttachedDocument[]) => void;
  selectDepartment: (depId: string) => void;
  selectDoctor: (docId: string | null) => void;
  toggleCombo: (id: string) => void;
  updateVitals: (v: VitalsInput) => void;

  // Computed helpers
  getFilteredDoctors: () => Doctor[];
  getSelectedDepartment: () => Department | null;
  getSelectedDoctor: () => Doctor | null;
  getBaseFee: () => number;
  getCombosTotal: () => number;
  getTotalFee: () => number;
  buildServerPayload: (skipVitals?: boolean) => TicketCreateRequest;
  isIdentityComplete: boolean;
  isDetailsComplete: boolean;
  isServiceComplete: boolean;
  isDoctorComplete: boolean;
  isVitalsComplete: boolean;
  isServerReady: boolean;

  // Navigation & Transition Loader
  transition: KioskTransitionState;
  navigateWithTransition: (
    targetPath: string,
    opts?: {
      title?: string;
      subtitle?: string;
      fromStep?: string;
      toStep?: string;
      recordStep?: keyof StepTimestamps;
      delayMs?: number;
    }
  ) => Promise<void>;

  // Submission
  submitting: boolean;
  uploadState: DatabaseUploadState;
  ticket: QueueTicket | null;
  submitToServer: (skipVitals?: boolean) => Promise<void>;
  resetSession: () => void;
  goHomeAndReset: () => void;
}

const KioskContext = createContext<KioskContextValue | null>(null);

export function KioskProvider({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();

  const [sessionId, setSessionId] = useState<string>('');
  const [departments, setDepartments] = useState<Department[]>([]);
  const [doctors, setDoctors] = useState<Doctor[]>([]);
  const [combos, setCombos] = useState<HealthComboPackage[]>([]);
  const [loadingCatalog, setLoadingCatalog] = useState(true);

  const [patientName, setPatientName] = useState('');
  const [patientPhone, setPatientPhone] = useState('');
  const [phoneSkipped, setPhoneSkipped] = useState(false);
  const [patientAge, setPatientAge] = useState<number | null>(null);
  const [patientGender, setPatientGender] = useState<string>('');
  const [attachedDocs, setAttachedDocs] = useState<AttachedDocument[]>([]);
  const [patientNationalId, setPatientNationalId] = useState<string>('');
  const [insuranceMember, setInsuranceMember] = useState<boolean>(false);
  const [insuranceId, setInsuranceId] = useState<string | undefined>(undefined);
  const [selectedDepId, setSelectedDepId] = useState<string | null>(null);
  const [selectedDocId, setSelectedDocId] = useState<string | null>(null);
  const [selectedCombos, setSelectedCombos] = useState<string[]>([]);
  const [vitals, setVitals] = useState<VitalsInput>(DEFAULT_VITALS);
  const [savedAt, setSavedAt] = useState<StepTimestamps>({});
  const [scanAutofillMeta, setScanAutofillMeta] = useState<ScanAutofillMeta | null>(null);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);

  const doctorsRef = useRef<Doctor[]>([]);
  const departmentsRef = useRef<Department[]>([]);
  doctorsRef.current = doctors;
  departmentsRef.current = departments;

  const [submitting, setSubmitting] = useState(false);
  const [ticket, setTicket] = useState<QueueTicket | null>(null);
  const [uploadState, setUploadState] = useState<DatabaseUploadState>({
    isOpen: false,
    progress: 0,
    stage: '',
    isComplete: false,
  });
  const [transition, setTransition] = useState<KioskTransitionState>({
    active: false,
    progress: 0,
    stageText: '',
    title: '',
    subtitle: '',
  });

  const hydratedRef = useRef(false);
  const logTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingTargetRef = useRef<string | null>(null);
  const transitionActiveRef = useRef(false);
  const transitionTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const transitionTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const transitionRetryRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const transitionCompleteRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearTransitionTimers = useCallback(() => {
    if (transitionTimerRef.current) {
      clearInterval(transitionTimerRef.current);
      transitionTimerRef.current = null;
    }
    if (transitionTimeoutRef.current) {
      clearTimeout(transitionTimeoutRef.current);
      transitionTimeoutRef.current = null;
    }
    if (transitionRetryRef.current) {
      clearTimeout(transitionRetryRef.current);
      transitionRetryRef.current = null;
    }
    if (transitionCompleteRef.current) {
      clearTimeout(transitionCompleteRef.current);
      transitionCompleteRef.current = null;
    }
  }, []);

  // ── 1. Always start a fresh session on KioskProvider mount (or restore fallback handoff) ──
  useEffect(() => {
    const freshId =
      typeof crypto !== 'undefined' && crypto.randomUUID
        ? crypto.randomUUID()
        : `kiosk-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    if (typeof window !== 'undefined') {
      try {
        const handoffRaw = sessionStorage.getItem(KIOSK_NAV_HANDOFF_KEY);
        if (handoffRaw) {
          sessionStorage.removeItem(KIOSK_NAV_HANDOFF_KEY);
          const handoff = JSON.parse(handoffRaw) as StoredKioskState;
          if (handoff && handoff.sessionId) {
            setSessionId(handoff.sessionId);
            if (handoff.patientName) setPatientName(handoff.patientName);
            if (handoff.patientPhone) setPatientPhone(handoff.patientPhone);
            if (typeof handoff.phoneSkipped === 'boolean') setPhoneSkipped(handoff.phoneSkipped);
            if (handoff.patientAge !== undefined) setPatientAge(handoff.patientAge);
            if (handoff.patientGender) setPatientGender(handoff.patientGender);
            if (Array.isArray(handoff.attachedDocs)) setAttachedDocs(handoff.attachedDocs);
            if (handoff.selectedDepId) setSelectedDepId(handoff.selectedDepId);
            if (handoff.selectedDocId) setSelectedDocId(handoff.selectedDocId);
            if (Array.isArray(handoff.selectedCombos)) setSelectedCombos(handoff.selectedCombos);
            if (handoff.vitals) setVitals(handoff.vitals);
            if (handoff.savedAt) setSavedAt(handoff.savedAt);
            if (handoff.scanAutofillMeta !== undefined) setScanAutofillMeta(handoff.scanAutofillMeta);
            return;
          }
        }
      } catch {
        // ignore invalid handoff
      }

      // Wipe any stale kiosk session keys so reload / returning from Home never resurrects old data
      try {
        sessionStorage.removeItem('rekov_active_kiosk_session');
        for (let i = sessionStorage.length - 1; i >= 0; i--) {
          const k = sessionStorage.key(i);
          if (k && k.startsWith('rekov_kiosk_state_')) {
            sessionStorage.removeItem(k);
          }
        }
      } catch {
        // ignore storage errors
      }
    }

    setSessionId(freshId);

    const currentClean = normalizeKioskPath(pathname);
    // On browser reload or direct deep-link without an active in-memory session,
    // reset cleanly to /kiosk/identity with the fresh session ID
    if (currentClean === '/kiosk/identity' && typeof window !== 'undefined') {
      // Avoid extra Next.js RSC round-trip when already on /kiosk/identity
      window.history.replaceState(null, '', `/kiosk/identity/?session=${freshId}`);
    } else if (currentClean.startsWith('/kiosk') && currentClean !== '/kiosk') {
      router.replace(`/kiosk/identity/?session=${freshId}`, { scroll: false });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Prefetch all 5 kiosk step routes both bare and with active session so Continue clicks move immediately
  useEffect(() => {
    const t = setTimeout(() => {
      for (const p of KIOSK_STEP_PATHS) {
        try {
          router.prefetch(`${p}/`);
          if (sessionId) router.prefetch(`${p}/?session=${sessionId}`);
        } catch {
          // ignore prefetch failures
        }
      }
    }, 0);
    return () => clearTimeout(t);
  }, [sessionId, router]);

  useEffect(() => clearTransitionTimers, [clearTransitionTimers]);

  // Complete transition loading bar as soon as Next.js commits the destination pathname
  useEffect(() => {
    const pending = pendingTargetRef.current;
    if (!pending) return;
    if (normalizeKioskPath(pathname) === pending) {
      pendingTargetRef.current = null;
      clearTransitionTimers();
      setTransition((prev) => ({
        ...prev,
        active: true,
        progress: 100,
        stageText: 'Step loaded — opening screen...',
      }));
      transitionCompleteRef.current = setTimeout(() => {
        transitionActiveRef.current = false;
        setTransition((prev) => ({ ...prev, active: false, progress: 0 }));
      }, 130);
    }
  }, [pathname, clearTransitionTimers]);

  // ── 2. Consume one-time voice / QR prefills (never stale sessionStorage) ───
  useEffect(() => {
    if (!sessionId || hydratedRef.current) return;
    hydratedRef.current = true;

    if (typeof window !== 'undefined') {
      // Check voice / QR / WhatsApp / Telegram prefills
      const intentDept = localStorage.getItem('voice_intent_dept');
      const intentIssue = localStorage.getItem('voice_intent_issue');
      const intentEmergency = localStorage.getItem('voice_intent_emergency') === 'true';
      const whatsappPhone = localStorage.getItem('whatsapp_phone');
      const telName = localStorage.getItem('telegram_name');
      const telSymptoms = localStorage.getItem('telegram_symptoms');

      if (whatsappPhone) {
        setPatientPhone(whatsappPhone.replace(/\D/g, '').slice(-10));
        localStorage.removeItem('whatsapp_phone');
      }
      if (telName) {
        setPatientName(telName);
        localStorage.removeItem('telegram_name');
      }
      if (telSymptoms) {
        setVitals((v) => ({ ...v, symptoms: [telSymptoms] }));
        localStorage.removeItem('telegram_symptoms');
      }
      if (intentDept) {
        setSelectedDepId(intentDept);
        localStorage.removeItem('voice_intent_dept');
        if (intentIssue) {
          setVitals((v) => ({ ...v, symptoms: [intentIssue] }));
          localStorage.removeItem('voice_intent_issue');
        }
        if (intentEmergency) {
          setVitals((v) => ({ ...v, pain_score: 9 }));
          localStorage.removeItem('voice_intent_emergency');
        }
      }
    }
  }, [sessionId]);

  // ── 3. Load catalog once across all kiosk pages (instant cache + silent refresh)
  useEffect(() => {
    let active = true;
    const CATALOG_CACHE_KEY = 'rekov_catalog_cache_v1';
    try {
      const cachedRaw = sessionStorage.getItem(CATALOG_CACHE_KEY);
      if (cachedRaw) {
        const cached = JSON.parse(cachedRaw);
        if (Array.isArray(cached?.deps) && cached.deps.length > 0) {
          setDepartments(cached.deps);
          setDoctors(cached.docs || []);
          setCombos(cached.cmbs || []);
          setLoadingCatalog(false);
        }
      }
    } catch {
      // ignore cache parse errors
    }

    async function loadCatalog() {
      try {
        const [deps, docs, cmbs] = await Promise.all([
          fetchDepartments(),
          fetchDoctors(),
          fetchHealthCombos(),
        ]);
        if (!active) return;
        setDepartments(deps);
        setDoctors(docs);
        setCombos(cmbs);
        try {
          sessionStorage.setItem(CATALOG_CACHE_KEY, JSON.stringify({ deps, docs, cmbs }));
        } catch {
          // ignore storage quota errors
        }
      } finally {
        if (active) setLoadingCatalog(false);
      }
    }
    loadCatalog();
    return () => {
      active = false;
    };
  }, []);

  // ── Field setters with server event recording ──────────────────────────────
  const updateIdentity = useCallback(
    (field: 'name' | 'phone', val: string) => {
      if (field === 'name') {
        setPatientName(val);
      } else {
        const cleanDigits = val.replace(/\D/g, '').slice(0, 10);
        setPatientPhone(cleanDigits);
        if (cleanDigits.length > 0) setPhoneSkipped(false);
      }

      // Instant real-time broadcast to Voice AI overlay
      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('kiosk-screen-update', {
            detail: {
              page: pathname || '/kiosk/identity',
              step: 'Step 1: Patient Identity',
              active_field: field,
              typing_value: val,
              patient_name: field === 'name' ? val : patientName,
              patient_phone: field === 'phone' ? val : patientPhone,
            },
          })
        );
      }

      if (logTimeoutRef.current) clearTimeout(logTimeoutRef.current);
      logTimeoutRef.current = setTimeout(() => {
        if (!sessionId) return;
        logSessionEvent({
          session_id: sessionId,
          event_type: 'input',
          page: '/kiosk/identity',
          element: `patient-${field}`,
          value: field === 'phone' ? '***' : val,
        });
        setLastSyncedAt(new Date().toISOString());
      }, 450);
    },
    [sessionId, pathname, patientName, patientPhone]
  );

  const skipPhone = useCallback(
    (skip = true) => {
      setPhoneSkipped(skip);
      if (skip) setPatientPhone('');
      if (sessionId) {
        logSessionEvent({
          session_id: sessionId,
          event_type: 'click',
          page: '/kiosk/identity',
          element: 'skip-phone',
          value: skip ? 'skipped' : 'unskipped',
        });
        setLastSyncedAt(new Date().toISOString());
      }
    },
    [sessionId]
  );

  const updateDetails = useCallback(
    (fields: { age?: number | null; gender?: string }) => {
      const nextAge = fields.age !== undefined ? fields.age : patientAge;
      const nextGender = fields.gender !== undefined ? fields.gender : patientGender;
      if (fields.age !== undefined) setPatientAge(fields.age);
      if (fields.gender !== undefined) setPatientGender(fields.gender);

      if (sessionId) {
        logSessionEvent({
          session_id: sessionId,
          event_type: 'input',
          page: '/kiosk/details',
          element: 'patient-details',
          extra: { age: nextAge, gender: nextGender },
        });
        setLastSyncedAt(new Date().toISOString());
      }
    },
    [sessionId, patientAge, patientGender]
  );

  const addAttachedDoc = useCallback((doc: AttachedDocument) => {
    setAttachedDocs((prev) => {
      if (prev.some((d) => d.name === doc.name && d.url === doc.url)) return prev;
      return [...prev, doc];
    });
  }, []);

  const removeAttachedDoc = useCallback((index: number) => {
    setAttachedDocs((prev) => prev.filter((_, idx) => idx !== index));
  }, []);

  // Sync real-time step and navigation changes with Voice AI
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const dep = departments.find(d => d.id === selectedDepId)?.name || '';
    const doc = doctors.find(d => d.id === selectedDocId)?.name || '';
    const stepLabel = pathname?.includes('identity')
      ? 'Step 1: Patient Identity'
      : pathname?.includes('details')
      ? 'Step 2: Age, Gender & Documents'
      : pathname?.includes('service')
      ? 'Step 3: Select Service'
      : pathname?.includes('doctor')
      ? 'Step 4: Choose Doctor'
      : pathname?.includes('vitals')
      ? 'Step 5: Record Vitals'
      : 'Kiosk';

    window.dispatchEvent(
      new CustomEvent('kiosk-screen-update', {
        detail: {
          page: pathname || '/kiosk',
          step: stepLabel,
          patient_name: patientName,
          patient_phone: patientPhone,
          typing_value: patientName || patientPhone,
          selected_department: dep,
          selected_doctor: doc,
        },
      })
    );
  }, [pathname, patientName, patientPhone, selectedDepId, selectedDocId, departments, doctors]);

  // Listen for Voice AI two-way actions & Document Scanner auto-fill
  useEffect(() => {
    if (typeof window === 'undefined') return;

    const handleFillField = (e: any) => {
      const { field, value } = e.detail || {};
      if (field === 'name' && typeof value === 'string') {
        updateIdentity('name', value);
      } else if (field === 'phone' && typeof value === 'string') {
        updateIdentity('phone', value);
      }
    };

    const handleApplyScan = (e: any) => {
      const d = e.detail || {};
      if (d.patient_name) setPatientName(String(d.patient_name));
      if (d.phone) {
        setPatientPhone(String(d.phone).replace(/\D/g, '').slice(-10));
        setPhoneSkipped(false);
      }
      if (typeof d.age === 'number' && d.age > 0) setPatientAge(d.age);
      if (d.gender) setPatientGender(String(d.gender));
      if (d.national_id) setPatientNationalId(String(d.national_id));
      if (typeof d.insurance_member === 'boolean') setInsuranceMember(d.insurance_member);
      if (d.insurance_id) setInsuranceId(String(d.insurance_id));

      // Match scanned Doctor and/or Department against loaded hospital database catalog
      const liveDocs = doctorsRef.current;
      const liveDepts = departmentsRef.current;
      const cleanDocName = (raw?: string | null) =>
        String(raw || '')
          .toLowerCase()
          .replace(/\b(?:dr|doctor|prof|mbbs|md|ms|dm|mch|dnb)\b\.?/gi, ' ')
          .replace(/[^a-z\s]/g, ' ')
          .replace(/\s+/g, ' ')
          .trim();

      let matchedDoc: Doctor | undefined =
        d.doctor_id ? liveDocs.find((doc) => doc.id === String(d.doctor_id)) : undefined;
      if (!matchedDoc && d.doctor_name) {
        const target = cleanDocName(d.doctor_name);
        if (target) {
          const tTokens = target.split(' ').filter(Boolean);
          matchedDoc = liveDocs.find((doc) => {
            const dClean = cleanDocName(doc.name);
            return dClean === target || (tTokens.length >= 2 && tTokens.every((tok) => dClean.includes(tok)));
          });
        }
      }

      let matchedDepId: string | null = null;
      if (matchedDoc?.department_id) {
        matchedDepId = matchedDoc.department_id;
      } else if (d.department_id) {
        matchedDepId = String(d.department_id);
      } else if (d.department_name) {
        const dNameLow = String(d.department_name).toLowerCase().trim();
        const foundDep = liveDepts.find(
          (dep) => dep.name.toLowerCase() === dNameLow || dep.name.toLowerCase().includes(dNameLow)
        );
        if (foundDep) matchedDepId = foundDep.id;
      }

      const matchedDepObj = matchedDepId ? liveDepts.find((dep) => dep.id === matchedDepId) : undefined;
      const nowIso = new Date().toISOString();
      const savedPatch: Partial<StepTimestamps> = {};

      const resolvedDocId = matchedDoc?.id || (d.doctor_id && d.matched_doctor_db ? String(d.doctor_id) : null);

      if (matchedDepId) {
        setSelectedDepId(matchedDepId);
        savedPatch.service = nowIso;
      }
      if (resolvedDocId) {
        setSelectedDocId(resolvedDocId);
        savedPatch.doctor = nowIso;
      } else if (matchedDepId) {
        // Ensure stale doctor from another department isn't kept if dept changed via scan
        setSelectedDocId((prevDoc) => {
          const prevObj = liveDocs.find((doc) => doc.id === prevDoc);
          return prevObj && prevObj.department_id === matchedDepId ? prevDoc : null;
        });
      }

      const hasAge = typeof d.age === 'number' && d.age > 0;
      const hasGender = Boolean(d.gender && String(d.gender).trim());
      if (hasAge && hasGender) {
        savedPatch.details = nowIso;
      }

      const hasVitals = Boolean(d.vitals && Object.keys(d.vitals).length > 0);
      const hasSymptoms = Array.isArray(d.symptoms) && d.symptoms.length > 0;
      if (hasVitals || hasSymptoms) {
        setVitals((prev) => ({
          ...prev,
          ...(d.vitals || {}),
          symptoms: hasSymptoms ? d.symptoms : prev.symptoms,
        }));
        savedPatch.vitals = nowIso;
      }

      if (Object.keys(savedPatch).length > 0) {
        setSavedAt((prev) => ({ ...prev, ...savedPatch }));
      }

      if (matchedDepId || resolvedDocId || d.matched_doctor_db || d.matched_department_db) {
        setScanAutofillMeta({
          documentType: d.document_type || null,
          matchedDoctorId: resolvedDocId,
          matchedDoctorName: matchedDoc?.name || (d.matched_doctor_db ? d.doctor_name : null) || null,
          matchedDoctorRoom: matchedDoc?.room_number || d.doctor_room || null,
          matchedDeptId: matchedDepId,
          matchedDeptName: matchedDepObj?.name || d.department_name || null,
          matchedDoctorDb: Boolean(matchedDoc || d.matched_doctor_db),
          matchedDepartmentDb: Boolean(matchedDepObj || d.matched_department_db || matchedDepId),
          autoFilledDept: Boolean(matchedDepId),
          autoFilledDoctor: Boolean(resolvedDocId),
          autoFilledDetails: hasAge && hasGender,
          autoFilledVitals: hasVitals || hasSymptoms,
        });
      }
    };

    window.addEventListener('kiosk-fill-field', handleFillField);
    window.addEventListener('kiosk-apply-scan', handleApplyScan);
    return () => {
      window.removeEventListener('kiosk-fill-field', handleFillField);
      window.removeEventListener('kiosk-apply-scan', handleApplyScan);
    };
  }, [updateIdentity]);

  const selectDepartment = useCallback(
    (depId: string) => {
      setSelectedDepId(depId);
      setSelectedDocId(null); // reset doctor if switching department
      setScanAutofillMeta((prev) =>
        prev && prev.matchedDeptId === depId ? { ...prev, autoFilledDoctor: false } : null
      );
      setSavedAt((prev) => ({ ...prev, service: new Date().toISOString() }));
      if (sessionId) {
        logSessionEvent({
          session_id: sessionId,
          event_type: 'click',
          page: '/kiosk/service',
          element: 'select-department',
          value: depId,
        });
        setLastSyncedAt(new Date().toISOString());
      }
    },
    [sessionId]
  );

  const selectDoctor = useCallback(
    (docId: string | null) => {
      setSelectedDocId(docId);
      setSavedAt((prev) => ({ ...prev, doctor: new Date().toISOString() }));
      if (sessionId) {
        logSessionEvent({
          session_id: sessionId,
          event_type: 'click',
          page: '/kiosk/doctor',
          element: 'select-doctor',
          value: docId || 'duty_specialist',
        });
        setLastSyncedAt(new Date().toISOString());
      }
    },
    [sessionId]
  );

  const toggleCombo = useCallback(
    (id: string) => {
      setSelectedCombos((prev) => {
        const next = prev.includes(id) ? prev.filter((c) => c !== id) : [...prev, id];
        if (sessionId) {
          logSessionEvent({
            session_id: sessionId,
            event_type: 'click',
            page: '/kiosk/doctor',
            element: 'toggle-combo',
            value: id,
            extra: { selected_combos: next },
          });
          setLastSyncedAt(new Date().toISOString());
        }
        return next;
      });
    },
    [sessionId]
  );

  const updateVitals = useCallback((v: VitalsInput) => {
    setVitals(v);
    setSavedAt((prev) => ({ ...prev, vitals: new Date().toISOString() }));
  }, []);

  // ── Computed helpers ───────────────────────────────────────────────────────
  const getFilteredDoctors = useCallback(() => {
    if (!selectedDepId) return [];
    return doctors.filter((d) => d.department_id === selectedDepId);
  }, [doctors, selectedDepId]);

  const getSelectedDepartment = useCallback(() => {
    if (!selectedDepId) return null;
    return departments.find((d) => d.id === selectedDepId) || null;
  }, [departments, selectedDepId]);

  const getSelectedDoctor = useCallback(() => {
    if (!selectedDocId) return null;
    return doctors.find((d) => d.id === selectedDocId) || null;
  }, [doctors, selectedDocId]);

  const getBaseFee = useCallback(() => {
    const doc = getSelectedDoctor();
    return doc ? doc.consultation_fee : 35;
  }, [getSelectedDoctor]);

  const getCombosTotal = useCallback(() => {
    return combos
      .filter((c) => selectedCombos.includes(c.id))
      .reduce((sum, c) => sum + c.price, 0);
  }, [combos, selectedCombos]);

  const getTotalFee = useCallback(() => {
    return getBaseFee() + getCombosTotal();
  }, [getBaseFee, getCombosTotal]);

  const hasValidPhone = phoneSkipped || /^\d{10}$/.test(patientPhone.trim());
  const isIdentityComplete = Boolean(patientName.trim() && hasValidPhone);
  const isDetailsComplete = Boolean(
    patientAge !== null && patientAge >= 1 && patientAge <= 120 && patientGender.trim().length > 0
  );
  const isServiceComplete = Boolean(selectedDepId);
  const isDoctorComplete = Boolean(savedAt.doctor || (isServiceComplete && selectedCombos.length > 0));
  const isVitalsComplete = Boolean(savedAt.vitals);
  const isServerReady = isIdentityComplete && isServiceComplete;

  const buildServerPayload = useCallback(
    (skipVitals = false): TicketCreateRequest => {
      return {
        department_id: selectedDepId || 'dep_gen',
        doctor_id: selectedDocId || undefined,
        combo_package_ids: selectedCombos,
        vitals: skipVitals
          ? undefined
          : {
              systolic_bp: Math.round(clampNum(vitals.systolic_bp, 60, 240, 120)),
              diastolic_bp: Math.round(clampNum(vitals.diastolic_bp, 40, 140, 80)),
              heart_rate: Math.round(clampNum(vitals.heart_rate, 40, 220, 75)),
              temperature_c: Number(clampNum(vitals.temperature_c, 34, 42, 36.8).toFixed(1)),
              pain_score: Math.round(clampNum(vitals.pain_score, 0, 10, 0)),
              symptoms: vitals.symptoms || [],
            },
        patient: {
          national_id: patientNationalId || 'ID-' + Math.floor(100000 + Math.random() * 900000),
          full_name: patientName.trim() || 'Guest Patient',
          phone: phoneSkipped ? '0000000000' : (patientPhone.trim() || '0000000000'),
          age: patientAge !== null && patientAge >= 1 ? patientAge : 35,
          gender: patientGender || 'Other',
          insurance_member: insuranceMember,
          insurance_id: insuranceId,
        },
        payment_method: 'EXPRESS_CARD',
        session_id: sessionId || undefined,
        attached_docs: attachedDocs,
      };
    },
    [selectedDepId, selectedDocId, selectedCombos, vitals, patientName, patientPhone, phoneSkipped, patientAge, patientGender, patientNationalId, insuranceMember, insuranceId, sessionId, attachedDocs]
  );

  // ── Animated Page Transition (real pathname-tracked progress bar + guaranteed non-stick fallback)
  const navigateWithTransition = useCallback(
    async (
      targetPath: string,
      opts?: {
        title?: string;
        subtitle?: string;
        fromStep?: string;
        toStep?: string;
        recordStep?: keyof StepTimestamps;
        delayMs?: number;
      }
    ) => {
      const cleanTarget = normalizeKioskPath(targetPath);
      if (transitionActiveRef.current || normalizeKioskPath(pathname) === cleanTarget) {
        return;
      }

      const nowIso = new Date().toISOString();
      const nextSavedAt = opts?.recordStep ? { ...savedAt, [opts.recordStep]: nowIso } : savedAt;
      if (opts?.recordStep) {
        setSavedAt(nextSavedAt);
      }

      clearTransitionTimers();
      transitionActiveRef.current = true;
      pendingTargetRef.current = cleanTarget;

      setTransition({
        active: true,
        progress: 24,
        stageText: 'Saving step data & loading next step...',
        title: opts?.title || 'RECORDING & LOADING...',
        subtitle: opts?.subtitle || 'Saving session state and preparing next page',
        fromStep: opts?.fromStep,
        toStep: opts?.toStep,
        mode: 'step',
      });

      // Animate bar smoothly up toward 92% until Next.js commits destination route
      transitionTimerRef.current = setInterval(() => {
        setTransition((prev) => {
          if (!prev.active || prev.progress >= 92) return prev;
          const inc = prev.progress < 58 ? 8 : prev.progress < 80 ? 4 : 1.5;
          const next = Math.min(92, prev.progress + inc);
          const stageText =
            next < 48
              ? 'Saving step data...'
              : next < 76
              ? 'Loading next step interface...'
              : 'Rendering view...';
          return { ...prev, progress: next, stageText };
        });
      }, 40);

      // Fire session audit asynchronously so navigation is never blocked
      if (sessionId) {
        void logSessionEvent({
          session_id: sessionId,
          event_type: 'navigate',
          page: pathname || '/kiosk',
          element: `goto-${cleanTarget}`,
          extra: {
            from: pathname,
            to: cleanTarget,
            recorded: {
              has_identity: isIdentityComplete,
              has_details: isDetailsComplete,
              department_id: selectedDepId,
              doctor_id: selectedDocId || 'duty_specialist',
              combos_count: selectedCombos.length,
              docs_count: attachedDocs.length,
              server_ready: isServerReady,
            },
          },
        })
          .then(() => {
            setLastSyncedAt(new Date().toISOString());
          })
          .catch(() => {});
      }

      const dest = sessionId ? `${cleanTarget}/?session=${sessionId}` : `${cleanTarget}/`;

      try {
        router.prefetch(`${cleanTarget}/`);
        router.prefetch(dest);
      } catch {
        // ignore
      }

      // Paint loader frame first so loading bar renders reliably across every step, then trigger route transition
      if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
        window.requestAnimationFrame(() => router.push(dest));
      } else {
        router.push(dest);
      }

      // Retry router push quickly if client router didn't swap yet
      transitionRetryRef.current = setTimeout(() => {
        if (pendingTargetRef.current === cleanTarget) {
          router.push(dest);
        }
      }, 950);

      // Hard failsafe: never leave user stuck on old step — preserve in-flight state and hard navigate if router stalls
      transitionTimeoutRef.current = setTimeout(() => {
        if (pendingTargetRef.current === cleanTarget) {
          pendingTargetRef.current = null;
          clearTransitionTimers();
          transitionActiveRef.current = false;
          if (typeof window !== 'undefined') {
            try {
              const snapshot: StoredKioskState = {
                sessionId,
                patientName,
                patientPhone,
                phoneSkipped,
                patientAge,
                patientGender,
                attachedDocs,
                selectedDepId,
                selectedDocId,
                selectedCombos,
                vitals,
                savedAt: nextSavedAt,
                scanAutofillMeta,
              };
              sessionStorage.setItem(KIOSK_NAV_HANDOFF_KEY, JSON.stringify(snapshot));
            } catch {
              // ignore
            }
            window.location.assign(dest);
            return;
          }
          setTransition((prev) => ({ ...prev, active: false, progress: 0 }));
        }
      }, 2600);
    },
    [
      sessionId,
      pathname,
      router,
      clearTransitionTimers,
      savedAt,
      patientName,
      patientPhone,
      phoneSkipped,
      patientAge,
      patientGender,
      attachedDocs,
      vitals,
      isIdentityComplete,
      isDetailsComplete,
      selectedDepId,
      selectedDocId,
      selectedCombos,
      scanAutofillMeta,
      isServerReady,
    ]
  );

  // ── Submit full payload to server ──────────────────────────────────────────
  const submitToServer = useCallback(
    async (skipVitals = false) => {
      if (submitting || !selectedDepId || !patientName.trim() || (!phoneSkipped && !/^\d{10}$/.test(patientPhone.trim()))) return;

      setSubmitting(true);
      // Launch live database upload modal with progress percentage
      setUploadState({
        isOpen: true,
        progress: 5,
        stage: 'Connecting to hospital database cluster & securing session...',
        isComplete: false,
      });

      // Animate progress smoothly towards 92% while database query executes
      let currentProgress = 5;
      const progressTimer = setInterval(() => {
        setUploadState((prev) => {
          if (!prev.isOpen || prev.isComplete) return prev;
          let next = prev.progress;
          if (next < 30) {
            next += Math.random() * 4 + 2.5;
          } else if (next < 60) {
            next += Math.random() * 3 + 1.8;
          } else if (next < 85) {
            next += Math.random() * 2 + 1;
          } else if (next < 92) {
            next += Math.random() * 0.8 + 0.3;
          }

          let stage = prev.stage;
          if (next >= 15 && next < 35) {
            stage = 'Encrypting patient identity & triage vitals payload...';
          } else if (next >= 35 && next < 60) {
            stage = 'Writing encounter record to primary SQLite & Cloud database...';
          } else if (next >= 60 && next < 80) {
            stage = 'Assigning physician encounter, room number & queue token...';
          } else if (next >= 80) {
            stage = 'Archiving ticket copy into receptionist file repository...';
          }

          currentProgress = Math.min(next, 94);
          return {
            ...prev,
            progress: currentProgress,
            stage,
          };
        });
      }, 35);

      try {
        const payload = buildServerPayload(skipVitals);
        // Brief minimum progress animation so user sees live upload bar reach 100%
        const [newTicket] = await Promise.all([
          createTicket(payload),
          new Promise((res) => setTimeout(res, 650)),
        ]);

        clearInterval(progressTimer);

        // Instant completion to 100%
        setUploadState({
          isOpen: true,
          progress: 100,
          stage: '100% - Encounter confirmed! Database write verified.',
          isComplete: true,
        });

        // Let user see 100% and checkmark briefly before revealing the ticket
        await new Promise((res) => setTimeout(res, 320));

        setSavedAt((prev) => ({ ...prev, vitals: new Date().toISOString() }));
        setUploadState({
          isOpen: false,
          progress: 100,
          stage: '',
          isComplete: true,
        });
        setTicket(newTicket);

        if (sessionId) {
          await logSessionEvent({
            session_id: sessionId,
            event_type: 'submit',
            page: '/kiosk/vitals',
            element: 'create-ticket',
            value: newTicket.token_number,
            extra: {
              ticket_id: newTicket.ticket_id,
              department: newTicket.department_name,
              patient: patientName,
              combos: selectedCombos,
              payload_sent: true,
            },
          });
          setLastSyncedAt(new Date().toISOString());
        }
      } catch (err) {
        clearInterval(progressTimer);
        console.error('Failed to submit check-in:', err);
        setUploadState({
          isOpen: true,
          progress: 100,
          stage: err instanceof Error ? `Check-in failed: ${err.message}` : 'Check-in failed. Please retry.',
          isComplete: false,
        });
        setTimeout(() => {
          setUploadState({ isOpen: false, progress: 0, stage: '', isComplete: false });
        }, 1200);
      } finally {
        setSubmitting(false);
      }
    },
    [
      submitting,
      selectedDepId,
      patientName,
      patientPhone,
      phoneSkipped,
      buildServerPayload,
      sessionId,
      selectedCombos,
    ]
  );

  const resetSession = useCallback(() => {
    const newId =
      typeof crypto !== 'undefined' && crypto.randomUUID
        ? crypto.randomUUID()
        : `kiosk-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    if (typeof window !== 'undefined' && sessionId) {
      sessionStorage.removeItem(`rekov_kiosk_state_${sessionId}`);
      sessionStorage.removeItem('rekov_active_kiosk_session');
      sessionStorage.removeItem(KIOSK_NAV_HANDOFF_KEY);
    }
    hydratedRef.current = false;
    setSessionId(newId);
    setPatientName('');
    setPatientPhone('');
    setPhoneSkipped(false);
    setPatientAge(null);
    setPatientGender('');
    setAttachedDocs([]);
    setSelectedDepId(null);
    setSelectedDocId(null);
    setSelectedCombos([]);
    setVitals(DEFAULT_VITALS);
    setSavedAt({});
    setScanAutofillMeta(null);
    setLastSyncedAt(null);
    setTicket(null);
    setUploadState({
      isOpen: false,
      progress: 0,
      stage: '',
      isComplete: false,
    });
    router.push(`/kiosk/identity/?session=${newId}`);
  }, [sessionId, router]);

  const goHomeAndReset = useCallback(() => {
    if (typeof window !== 'undefined') {
      sessionStorage.removeItem('rekov_active_kiosk_session');
      sessionStorage.removeItem(KIOSK_NAV_HANDOFF_KEY);
      if (sessionId) {
        sessionStorage.removeItem(`rekov_kiosk_state_${sessionId}`);
      }
    }
    setPatientName('');
    setPatientPhone('');
    setPhoneSkipped(false);
    setPatientAge(null);
    setPatientGender('');
    setAttachedDocs([]);
    setSelectedDepId(null);
    setSelectedDocId(null);
    setSelectedCombos([]);
    setVitals(DEFAULT_VITALS);
    setSavedAt({});
    setScanAutofillMeta(null);
    setLastSyncedAt(null);
    setTicket(null);
    router.push('/');
  }, [sessionId, router]);

  const value = useMemo<KioskContextValue>(
    () => ({
      sessionId,
      departments,
      doctors,
      combos,
      loadingCatalog,
      patientName,
      patientPhone,
      phoneSkipped,
      patientAge,
      patientGender,
      attachedDocs,
      selectedDepId,
      selectedDocId,
      selectedCombos,
      vitals,
      savedAt,
      scanAutofillMeta,
      lastSyncedAt,
      updateIdentity,
      skipPhone,
      updateDetails,
      addAttachedDoc,
      removeAttachedDoc,
      setAttachedDocs,
      selectDepartment,
      selectDoctor,
      toggleCombo,
      updateVitals,
      getFilteredDoctors,
      getSelectedDepartment,
      getSelectedDoctor,
      getBaseFee,
      getCombosTotal,
      getTotalFee,
      buildServerPayload,
      isIdentityComplete,
      isDetailsComplete,
      isServiceComplete,
      isDoctorComplete,
      isVitalsComplete,
      isServerReady,
      transition,
      navigateWithTransition,
      submitting,
      uploadState,
      ticket,
      submitToServer,
      resetSession,
      goHomeAndReset,
    }),
    [
      sessionId,
      departments,
      doctors,
      combos,
      loadingCatalog,
      patientName,
      patientPhone,
      phoneSkipped,
      patientAge,
      patientGender,
      attachedDocs,
      selectedDepId,
      selectedDocId,
      selectedCombos,
      vitals,
      savedAt,
      scanAutofillMeta,
      lastSyncedAt,
      updateIdentity,
      skipPhone,
      updateDetails,
      addAttachedDoc,
      removeAttachedDoc,
      selectDepartment,
      selectDoctor,
      toggleCombo,
      updateVitals,
      getFilteredDoctors,
      getSelectedDepartment,
      getSelectedDoctor,
      getBaseFee,
      getCombosTotal,
      getTotalFee,
      buildServerPayload,
      isIdentityComplete,
      isDetailsComplete,
      isServiceComplete,
      isDoctorComplete,
      isVitalsComplete,
      isServerReady,
      transition,
      navigateWithTransition,
      submitting,
      uploadState,
      ticket,
      submitToServer,
      resetSession,
      goHomeAndReset,
    ]
  );

  return <KioskContext.Provider value={value}>{children}</KioskContext.Provider>;
}

export function useKiosk() {
  const ctx = useContext(KioskContext);
  if (!ctx) {
    throw new Error('useKiosk must be used within a KioskProvider');
  }
  return ctx;
}
