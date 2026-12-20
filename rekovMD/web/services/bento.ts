import type {
  BreakdownSegmentItem,
  FlowBarBucket,
} from '@/components/BentoWidgets';

export interface TicketLike {
  ticket_id?: string;
  token_number?: string;
  patient_name?: string;
  department_id?: string;
  department_name?: string;
  doctor_id?: string;
  doctor_name?: string;
  status?: string;
  total_fee?: number | string;
  synced?: boolean;
  priority_level?: string;
}

export interface SyncLike {
  supabase_connected?: boolean;
  total_tickets?: number;
  synced_count?: number;
  offline_backups_count?: number;
}

export interface ComputedDeskBento {
  totalTickets: number;
  activeCount: number;
  completedCount: number;
  skippedCount: number;
  syncedCount: number;
  syncPct: number;
  completionOrActivePct: number;
  totalFee: number;
  miniBars: number[];
  sparkPoints: number[];
  buckets: FlowBarBucket[];
  segments: BreakdownSegmentItem[];
}

export function getInitials(name: string): string {
  const cleaned = String(name || '')
    .replace(/\([^()]*\)/g, ' ')
    .replace(/\([^()]*\)/g, ' ')
    .replace(/^(?:dr\.?\s+)/i, '')
    .trim();
  const parts = cleaned.split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'MD';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export function buildDeskBentoMetrics(
  tickets: TicketLike[],
  syncStatus: SyncLike,
): ComputedDeskBento {
  const safeTickets = Array.isArray(tickets) ? tickets : [];
  const totalFromSync = Number(syncStatus?.total_tickets || 0);
  const totalTickets = Math.max(safeTickets.length, totalFromSync);

  let waitingOrCall = 0;
  let completedCount = 0;
  let skippedCount = 0;
  let totalFee = 0;
  let localSyncedCount = 0;

  const deptMap = new Map<string, { id: string; label: string; active: number; done: number; skipped: number; fee: number }>();

  for (const t of safeTickets) {
    const status = String(t.status || 'WAITING').toUpperCase();
    const isSkipped = status === 'SKIPPED' || status === 'REJECTED' || status === 'FAILED';
    const isCompleted = status === 'COMPLETED' || status === 'SUCCESS';
    if (isSkipped) skippedCount += 1;
    else if (isCompleted) completedCount += 1;
    else waitingOrCall += 1;

    const fee = Number(t.total_fee || 0);
    if (Number.isFinite(fee)) totalFee += fee;
    if (t.synced) localSyncedCount += 1;

    const deptName = (t.department_name || 'General Medicine').trim() || 'General Medicine';
    const deptKey = deptName.toLowerCase();
    const prev = deptMap.get(deptKey) || {
      id: t.department_id || deptKey,
      label: deptName,
      active: 0,
      done: 0,
      skipped: 0,
      fee: 0,
    };
    if (isSkipped) prev.skipped += 1;
    else if (isCompleted) prev.done += 1;
    else prev.active += 1;
    if (Number.isFinite(fee)) prev.fee += fee;
    deptMap.set(deptKey, prev);
  }

  const activeCount = waitingOrCall;
  const syncedCount = Math.max(Number(syncStatus?.synced_count ?? localSyncedCount), localSyncedCount);
  const syncDenom = totalTickets > 0 ? totalTickets : 1;
  const syncPct = totalTickets > 0 ? Math.min(100, Math.round((syncedCount / syncDenom) * 100)) : 100;

  const nonSkipped = safeTickets.length - skippedCount;
  const completionOrActivePct =
    safeTickets.length > 0 ? Math.round((nonSkipped / safeTickets.length) * 100) : 100;

  const deptEntries = Array.from(deptMap.values()).sort(
    (a, b) => b.active + b.done + b.skipped - (a.active + a.done + a.skipped),
  );

  // Use department buckets when 3+ departments appear; otherwise fall back to real ticket lifecycle stages.
  let buckets: FlowBarBucket[];
  if (deptEntries.length >= 3) {
    buckets = deptEntries.slice(0, 7).map((d) => ({
      label: d.label.slice(0, 7),
      primary: d.active + d.done,
      secondary: d.skipped,
      detailTitle: d.label,
      primaryText: `Active: ${d.active} · Done: ${d.done}`,
      secondaryText: `Skipped: ${d.skipped}`,
    }));
  } else {
    const stageCounts = [
      { key: 'Wait', full: 'Waiting Queue', a: safeTickets.filter((t) => String(t.status || '').toUpperCase() === 'WAITING').length, s: 0 },
      { key: 'Calling', full: 'Now Calling', a: safeTickets.filter((t) => String(t.status || '').toUpperCase() === 'NOW_CALLING').length, s: 0 },
      { key: 'Consult', full: 'In Consultation', a: safeTickets.filter((t) => String(t.status || '').toUpperCase() === 'IN_CONSULTATION').length, s: 0 },
      { key: 'Done', full: 'Completed Visits', a: completedCount, s: 0 },
      { key: 'Skip', full: 'Skipped / Missed', a: 0, s: skippedCount },
      { key: 'Synced', full: 'Cloud Synced', a: localSyncedCount, s: Math.max(0, safeTickets.length - localSyncedCount) },
    ];
    buckets = stageCounts.map((st) => ({
      label: st.key,
      primary: st.a,
      secondary: st.s,
      detailTitle: st.full,
      primaryText: `Count: ${st.a}`,
      secondaryText: st.s > 0 ? `Pending / Exception: ${st.s}` : 'Queue state count',
    }));
  }

  const rawBars = buckets.slice(0, 5).map((b) => Math.max(1, b.primary + b.secondary));
  while (rawBars.length < 5) {
    rawBars.push(1);
  }

  // Deterministic sparkline built from real ticket slice throughput/fees (zero randomness).
  let sparkPoints: number[] = [];
  if (safeTickets.length >= 2) {
    const sliceCount = Math.min(6, safeTickets.length);
    const chunkSize = safeTickets.length / sliceCount;
    for (let i = 0; i < sliceCount; i += 1) {
      const slice = safeTickets.slice(Math.floor(i * chunkSize), Math.floor((i + 1) * chunkSize));
      const val = slice.reduce((acc, item) => acc + Math.max(1, Math.round(Number(item.total_fee || 0) / 100 || 1)), 0);
      sparkPoints.push(val);
    }
  } else {
    sparkPoints = [0, activeCount, completedCount, totalTickets];
  }

  const segTotal = Math.max(1, safeTickets.length);
  let segments: BreakdownSegmentItem[] = deptEntries.slice(0, 5).map((d) => {
    const count = d.active + d.done + d.skipped;
    return {
      id: d.id,
      label: d.label,
      count,
      percent: Math.round((count / segTotal) * 100),
      detail: `${count} ticket(s)`,
    };
  });
  if (deptEntries.length > 5) {
    const restCount = deptEntries
      .slice(5)
      .reduce((acc, d) => acc + d.active + d.done + d.skipped, 0);
    if (restCount > 0) {
      segments.push({
        id: 'other',
        label: 'Other Departments',
        count: restCount,
        percent: Math.round((restCount / segTotal) * 100),
        detail: `${restCount} ticket(s)`,
      });
    }
  }
  if (segments.length === 0) {
    segments = [
      {
        id: 'none',
        label: 'Queue Empty',
        count: 0,
        percent: 0,
        detail: '0 tickets',
      },
    ];
  }

  return {
    totalTickets,
    activeCount,
    completedCount,
    skippedCount,
    syncedCount,
    syncPct,
    completionOrActivePct,
    totalFee,
    miniBars: rawBars,
    sparkPoints,
    buckets,
    segments,
  };
}
