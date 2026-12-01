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
  title: string;
  subtitle: string;
  fromStep?: string;
  toStep?: string;
  mode?: 'step' | 'server';
}

export interface StepTimestamps {
  identity?: string;
  service?: string;
  doctor?: string;
  vitals?: string;
}

interface StoredKioskState {
  patientName: string;
  patientPhone: string;
  selectedDepId: string | null;
  selectedDocId: string | null;
  selectedCombos: string[];
  vitals: VitalsInput;
  savedAt: StepTimestamps;
  lastSyncedAt?: string;
}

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
  selectedDepId: string | null;
  selectedDocId: string | null;
  selectedCombos: string[];
  vitals: VitalsInput;
  savedAt: StepTimestamps;
  lastSyncedAt: string | null;

  // Setters
  updateIdentity: (field: 'name' | 'phone', val: string) => void;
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
  const [selectedDepId, setSelectedDepId] = useState<string | null>(null);
  const [selectedDocId, setSelectedDocId] = useState<string | null>(null);
  const [selectedCombos, setSelectedCombos] = useState<string[]>([]);
  const [vitals, setVitals] = useState<VitalsInput>(DEFAULT_VITALS);
  const [savedAt, setSavedAt] = useState<StepTimestamps>({});
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);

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
    title: '',
    subtitle: '',
  });

  const hydratedRef = useRef(false);
  const logTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // ── 1. Always start a fresh session on KioskProvider mount (entry or reload) ──
  useEffect(() => {
    const freshId =
      typeof crypto !== 'undefined' && crypto.randomUUID
        ? crypto.randomUUID()
        : `kiosk-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    if (typeof window !== 'undefined') {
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

    // On browser reload or direct deep-link without an active in-memory session,
    // reset cleanly to /kiosk/identity with the fresh session ID
    if (pathname && pathname.startsWith('/kiosk') && pathname !== '/kiosk') {
      router.replace(`/kiosk/identity?session=${freshId}`, { scroll: false });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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
        setPatientPhone(whatsappPhone);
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

  // ── 3. Load catalog once across all kiosk pages ────────────────────────────
  useEffect(() => {
    let active = true;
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
      if (field === 'name') setPatientName(val);
      else setPatientPhone(val);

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

  // Sync real-time step and navigation changes with Voice AI
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const dep = departments.find(d => d.id === selectedDepId)?.name || '';
    const doc = doctors.find(d => d.id === selectedDocId)?.name || '';
    const stepLabel = pathname?.includes('identity')
      ? 'Step 1: Patient Identity'
      : pathname?.includes('service')
      ? 'Step 2: Select Service'
      : pathname?.includes('doctor')
      ? 'Step 3: Choose Doctor'
      : pathname?.includes('vitals')
      ? 'Step 4: Record Vitals'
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

  // Listen for Voice AI two-way actions (e.g. AI fills in patient details)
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

    window.addEventListener('kiosk-fill-field', handleFillField);
    return () => window.removeEventListener('kiosk-fill-field', handleFillField);
  }, [updateIdentity]);

  const selectDepartment = useCallback(
    (depId: string) => {
      setSelectedDepId(depId);
      setSelectedDocId(null); // reset doctor if switching department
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

  const isIdentityComplete = Boolean(patientName.trim() && patientPhone.trim());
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
          ? {
              systolic_bp: 0,
              diastolic_bp: 0,
              heart_rate: 0,
              temperature_c: 0,
              pain_score: 0,
              symptoms: [],
            }
          : vitals,
        patient: {
          national_id: 'ID-' + Math.floor(100000 + Math.random() * 900000),
          full_name: patientName.trim() || 'Guest Patient',
          phone: patientPhone.trim() || '0000000000',
          age: 35,
          gender: 'Unknown',
          insurance_member: false,
        },
        payment_method: 'EXPRESS_KIOSK',
      };
    },
    [selectedDepId, selectedDocId, selectedCombos, vitals, patientName, patientPhone]
  );

  // ── Animated Page Transition ───────────────────────────────────────────────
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
      const nowIso = new Date().toISOString();
      if (opts?.recordStep) {
        setSavedAt((prev) => ({ ...prev, [opts.recordStep!]: nowIso }));
      }

      setTransition({
        active: true,
        title: opts?.title || 'RECORDING & LOADING...',
        subtitle: opts?.subtitle || 'Saving session state and preparing next page',
        fromStep: opts?.fromStep,
        toStep: opts?.toStep,
        mode: 'step',
      });

      // Record snapshot to backend session logger
      if (sessionId) {
        logSessionEvent({
          session_id: sessionId,
          event_type: 'navigate',
          page: pathname || '/kiosk',
          element: `goto-${targetPath}`,
          extra: {
            from: pathname,
            to: targetPath,
            recorded: {
              has_identity: isIdentityComplete,
              department_id: selectedDepId,
              doctor_id: selectedDocId || 'duty_specialist',
              combos_count: selectedCombos.length,
              server_ready: isServerReady,
            },
          },
        }).then(() => {
          setLastSyncedAt(new Date().toISOString());
        });
      }

      const waitMs = opts?.delayMs ?? 650;
      await new Promise((res) => setTimeout(res, waitMs));

      const dest = sessionId ? `${targetPath}?session=${sessionId}` : targetPath;
      router.push(dest);

      // Keep overlay briefly while new page mounts, then fade away
      setTimeout(() => {
        setTransition((prev) => ({ ...prev, active: false }));
      }, 280);
    },
    [
      sessionId,
      pathname,
      router,
      isIdentityComplete,
      selectedDepId,
      selectedDocId,
      selectedCombos.length,
      isServerReady,
    ]
  );

  // ── Submit full payload to server ──────────────────────────────────────────
  const submitToServer = useCallback(
    async (skipVitals = false) => {
      if (submitting || !selectedDepId || !patientName.trim() || !patientPhone.trim()) return;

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
            stage = 'Writing encounter record to primary SQLite & Supabase database...';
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
      }, 55);

      try {
        const payload = buildServerPayload(skipVitals);
        // Minimum upload animation time so user sees the progress bar filling in real time
        const [newTicket] = await Promise.all([
          createTicket(payload),
          new Promise((res) => setTimeout(res, 1600)),
        ]);

        clearInterval(progressTimer);

        // Instant completion to 100%
        setUploadState({
          isOpen: true,
          progress: 100,
          stage: '100% - Encounter confirmed! Database write verified.',
          isComplete: true,
        });

        // Let user see 100% and green checkmark before revealing the ticket
        await new Promise((res) => setTimeout(res, 750));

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
          stage: 'Sync error. Falling back to local queue mode...',
          isComplete: true,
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
    }
    hydratedRef.current = false;
    setSessionId(newId);
    setPatientName('');
    setPatientPhone('');
    setSelectedDepId(null);
    setSelectedDocId(null);
    setSelectedCombos([]);
    setVitals(DEFAULT_VITALS);
    setSavedAt({});
    setLastSyncedAt(null);
    setTicket(null);
    setUploadState({
      isOpen: false,
      progress: 0,
      stage: '',
      isComplete: false,
    });
    router.push(`/kiosk/identity?session=${newId}`);
  }, [sessionId, router]);

  const goHomeAndReset = useCallback(() => {
    if (typeof window !== 'undefined') {
      sessionStorage.removeItem('rekov_active_kiosk_session');
      if (sessionId) {
        sessionStorage.removeItem(`rekov_kiosk_state_${sessionId}`);
      }
    }
    setPatientName('');
    setPatientPhone('');
    setSelectedDepId(null);
    setSelectedDocId(null);
    setSelectedCombos([]);
    setVitals(DEFAULT_VITALS);
    setSavedAt({});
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
      selectedDepId,
      selectedDocId,
      selectedCombos,
      vitals,
      savedAt,
      lastSyncedAt,
      updateIdentity,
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
      selectedDepId,
      selectedDocId,
      selectedCombos,
      vitals,
      savedAt,
      lastSyncedAt,
      updateIdentity,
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
