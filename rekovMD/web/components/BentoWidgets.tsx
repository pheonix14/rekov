import { useState, type FC, type ReactNode } from 'react';
import { Copy, Sparkles, TrendingUp } from 'lucide-react';
import { copyToClipboardWithToast } from '@/services/toast';
import { Spinner } from './Spinner';

export interface MiniKpiBarCardProps {
  title: string;
  value: string | number;
  deltaLabel: string;
  subLabel: string;
  bars: number[];
  loading?: boolean;
}

export interface MiniKpiDonutCardProps {
  title: string;
  value: string | number;
  deltaLabel: string;
  primaryPct: number;
  primaryLabel: string;
  secondaryLabel: string;
  loading?: boolean;
}

export interface MiniKpiLineCardProps {
  title: string;
  value: string | number;
  deltaLabel: string;
  subLabel: string;
  points: number[];
  loading?: boolean;
}

export interface FlowBarBucket {
  label: string;
  primary: number;
  secondary: number;
  detailTitle: string;
  primaryText: string;
  secondaryText: string;
}

export interface FlowAnalyticsCardProps {
  title: string;
  headlineValue: string | number;
  headlineCaption: string;
  buckets: FlowBarBucket[];
  primaryLegend: string;
  secondaryLegend: string;
  rightStats: Array<{ label: string; value: string; delta: string }>;
  scopeLabel?: string;
  onToggleScope?: () => void;
  loading?: boolean;
}

export interface QuickActionTile {
  id: string;
  label: string;
  icon: ReactNode;
  disabled?: boolean;
  loading?: boolean;
  onClick: () => void;
}

export interface QuickAvatarItem {
  id: string;
  name: string;
  initials: string;
  subtitle?: string;
  active?: boolean;
  onClick: () => void;
}

export interface DeskIdentityCardProps {
  cardTitle: string;
  roleTag: string;
  holderName: string;
  cardNumberLabel: string;
  cardIdToCopy: string;
  metaRightLabel: string;
  quickActions: QuickActionTile[];
  quickAvatarsTitle: string;
  quickAvatars: QuickAvatarItem[];
}

export interface CapacityGaugeCardProps {
  title: string;
  subtitle: string;
  percent: number;
  centerCaption: string;
  headlineValue: string;
  subDelta: string;
  footnote: string;
  filterLabel?: string;
}

export interface BreakdownSegmentItem {
  id: string;
  label: string;
  count: number;
  percent: number;
  detail?: string;
}

export interface BreakdownCardProps {
  title: string;
  subtitle: string;
  headlineValue: string | number;
  segments: BreakdownSegmentItem[];
  onSelectSegment?: (id: string) => void;
}

export const BentoKpiThreeRow: FC<{
  barCard: MiniKpiBarCardProps;
  donutCard: MiniKpiDonutCardProps;
  lineCard: MiniKpiLineCardProps;
}> = ({ barCard, donutCard, lineCard }) => {
  const maxBar = Math.max(1, ...barCard.bars);
  const clampedPct = Math.max(0, Math.min(100, Math.round(donutCard.primaryPct)));
  const r = 21;
  const circ = 2 * Math.PI * r;
  const dashLen = (clampedPct / 100) * circ;

  const pts = lineCard.points.length >= 2 ? lineCard.points : [0, 1, 1, 2];
  const minP = Math.min(...pts);
  const maxP = Math.max(minP + 1, ...pts);
  const coords = pts.map((v, idx) => {
    const x = (idx / Math.max(1, pts.length - 1)) * 108 + 6;
    const y = 38 - ((v - minP) / (maxP - minP)) * 28;
    return [x, y] as const;
  });
  const polyline = coords.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  const lastPt = coords[coords.length - 1];

  return (
    <div className="rmd-bento-kpi-3">
      {/* Mini Bar KPI */}
      <div className="rmd-bento-card" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
        <div style={{ minWidth: 0 }}>
          <div className="rmd-kpi-label" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span>{barCard.title}</span>
            {barCard.loading && <Spinner size="xs" label="Refreshing metric" />}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 6, flexWrap: 'wrap' }}>
            <span className="rmd-kpi-value rmd-num" style={{ fontSize: 22 }}>{barCard.value}</span>
            <span className="rmd-badge rmd-badge-green rmd-mono" style={{ fontSize: 10.5 }}>{barCard.deltaLabel}</span>
          </div>
          <div className="rmd-muted" style={{ fontSize: 11, marginTop: 4 }}>{barCard.subLabel}</div>
        </div>

        <div style={{ display: 'flex', alignItems: 'flex-end', gap: 4, height: 50, flexShrink: 0 }} aria-hidden="true">
          {barCard.bars.slice(0, 6).map((val, idx) => {
            const pct = Math.max(18, Math.round((val / maxBar) * 100));
            return (
              <span
                key={idx}
                style={{
                  width: 8,
                  height: `${pct}%`,
                  borderRadius: 4,
                  background: idx === barCard.bars.length - 1 ? 'var(--md-on-primary-container)' : 'var(--md-primary-hover)',
                }}
              />
            );
          })}
        </div>
      </div>

      {/* Mini Donut Ring KPI */}
      <div className="rmd-bento-card" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
        <div style={{ minWidth: 0 }}>
          <div className="rmd-kpi-label" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span>{donutCard.title}</span>
            {donutCard.loading && <Spinner size="xs" label="Refreshing ratio" />}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 6, flexWrap: 'wrap' }}>
            <span className="rmd-kpi-value rmd-num" style={{ fontSize: 22 }}>{donutCard.value}</span>
            <span className="rmd-badge rmd-badge-green rmd-mono" style={{ fontSize: 10.5 }}>{donutCard.deltaLabel}</span>
          </div>
          <div className="rmd-muted rmd-mono" style={{ fontSize: 10.5, marginTop: 4 }}>
            {donutCard.primaryLabel} · {donutCard.secondaryLabel}
          </div>
        </div>

        <div style={{ position: 'relative', width: 54, height: 54, flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <svg width="54" height="54" viewBox="0 0 54 54" aria-hidden="true">
            <circle cx="27" cy="27" r={r} fill="none" stroke="rgba(255, 255, 255, 0.12)" strokeWidth="6" />
            <circle
              cx="27"
              cy="27"
              r={r}
              fill="none"
              stroke="#D91636"
              strokeWidth="6"
              strokeLinecap="round"
              strokeDasharray={`${dashLen} ${circ}`}
              transform="rotate(-90 27 27)"
            />
          </svg>
          <span className="rmd-mono" style={{ position: 'absolute', fontSize: 10.5, fontWeight: 600, color: 'var(--md-on-primary-container)' }}>
            {clampedPct}%
          </span>
        </div>
      </div>

      {/* Mini Sparkline KPI */}
      <div className="rmd-bento-card" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
        <div style={{ minWidth: 0 }}>
          <div className="rmd-kpi-label" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span>{lineCard.title}</span>
            {lineCard.loading && <Spinner size="xs" label="Refreshing trend" />}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 6, flexWrap: 'wrap' }}>
            <span className="rmd-kpi-value rmd-num" style={{ fontSize: 22 }}>{lineCard.value}</span>
            <span className="rmd-badge rmd-badge-green rmd-mono" style={{ fontSize: 10.5 }}>{lineCard.deltaLabel}</span>
          </div>
          <div className="rmd-muted" style={{ fontSize: 11, marginTop: 4 }}>{lineCard.subLabel}</div>
        </div>

        <svg width="116" height="46" viewBox="0 0 120 46" style={{ flexShrink: 0 }} aria-hidden="true">
          <polyline fill="none" stroke="#D91636" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" points={polyline} />
          <circle cx={lastPt[0]} cy={lastPt[1]} r="3.5" fill="#FFFFFF" />
        </svg>
      </div>
    </div>
  );
};

export const FlowAnalyticsCard: FC<FlowAnalyticsCardProps> = ({
  title,
  headlineValue,
  headlineCaption,
  buckets,
  primaryLegend,
  secondaryLegend,
  rightStats,
  scopeLabel,
  onToggleScope,
  loading,
}) => {
  const [selectedIdx, setSelectedIdx] = useState<number | null>(null);
  const safeBuckets = buckets.length > 0 ? buckets : [{ label: 'Now', primary: 1, secondary: 0, detailTitle: 'Current', primaryText: '0', secondaryText: '0' }];
  const maxVal = Math.max(1, ...safeBuckets.map((b) => b.primary + b.secondary));
  const activeIdx = selectedIdx === null ? -1 : Math.min(selectedIdx, safeBuckets.length - 1);

  return (
    <section className="rmd-bento-card rmd-flow-split">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10, minWidth: 0 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10, flexWrap: 'wrap' }}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span className="rmd-kpi-label">{title}</span>
              {loading && <Spinner size="xs" label="Updating chart" />}
            </div>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, marginTop: 2 }}>
              <span className="rmd-kpi-value rmd-num" style={{ fontSize: 24 }}>{headlineValue}</span>
              <span className="rmd-muted">{headlineCaption}</span>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 10, fontSize: 11 }} className="rmd-muted">
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                <span style={{ width: 8, height: 8, borderRadius: 2, background: 'var(--md-primary-hover)' }} />
                {primaryLegend}
              </span>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                <span style={{ width: 8, height: 8, borderRadius: 2, background: 'var(--md-on-primary-container)' }} />
                {secondaryLegend}
              </span>
            </div>
            {scopeLabel && onToggleScope && (
              <button type="button" onClick={onToggleScope} className="rmd-btn rmd-btn-sm">
                {scopeLabel}
              </button>
            )}
          </div>
        </div>

        <div
          className="rmd-chart-bars"
          style={{ gridTemplateColumns: `repeat(${safeBuckets.length}, minmax(0, 1fr))` }}
          onMouseLeave={() => setSelectedIdx(null)}
          aria-label="Analytics bar chart"
        >
          {safeBuckets.map((b, idx) => {
            const total = b.primary + b.secondary;
            const fillPct = total === 0 ? 8 : Math.max(14, Math.round((total / maxVal) * 100));
            const isSel = idx === activeIdx;
            return (
              <button
                key={b.label + idx}
                type="button"
                className={`rmd-chart-bar-col ${isSel ? 'is-active' : ''}`}
                onMouseEnter={() => setSelectedIdx(idx)}
                onClick={() => setSelectedIdx(idx)}
                title={`${b.detailTitle}: ${b.primaryText}`}
              >
                {isSel && (
                  <div className="rmd-chart-tooltip">
                    <div style={{ fontWeight: 600, color: 'var(--md-text-primary)', marginBottom: 2 }}>{b.detailTitle}</div>
                    <div className="rmd-mono" style={{ color: 'var(--md-on-primary-container)' }}>{b.primaryText}</div>
                    <div className="rmd-mono rmd-muted">{b.secondaryText}</div>
                  </div>
                )}
                <div className="rmd-chart-track">
                  <div className="rmd-chart-fill" style={{ height: `${fillPct}%` }} />
                </div>
                <span className="rmd-mono rmd-muted" style={{ fontSize: 10.5 }}>{b.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div style={{ borderLeft: '1px solid var(--md-border-subtle)', paddingLeft: 16, display: 'flex', flexDirection: 'column', justifyContent: 'space-between', gap: 10 }}>
        {rightStats.map((st) => (
          <div key={st.label}>
            <div className="rmd-kpi-label">{st.label}</div>
            <div className="rmd-kpi-value rmd-num" style={{ fontSize: 17, marginTop: 2 }}>{st.value}</div>
            <div className="rmd-mono" style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, color: 'var(--md-on-primary-container)', marginTop: 1 }}>
              <TrendingUp size={11} />
              <span>{st.delta}</span>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
};

export const DeskIdentityCard: FC<DeskIdentityCardProps> = ({
  cardTitle,
  roleTag,
  holderName,
  cardNumberLabel,
  cardIdToCopy,
  metaRightLabel,
  quickActions,
  quickAvatarsTitle,
  quickAvatars,
}) => {
  return (
    <section className="rmd-bento-card" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <span className="rmd-section-heading">{cardTitle}</span>
        <span className="rmd-badge rmd-badge-green rmd-mono">{roleTag}</span>
      </div>

      <div className="rmd-hero-identity-card">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span className="rmd-mono" style={{ fontSize: 11, opacity: 0.85 }}>rekovMD · Active Session</span>
          <Sparkles size={15} />
        </div>

        <div>
          <div style={{ fontSize: 16, fontWeight: 600, letterSpacing: '-0.01em' }}>{holderName}</div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginTop: 10 }}>
            <button
              type="button"
              className="rmd-copy-pill"
              onClick={() => copyToClipboardWithToast(cardIdToCopy, 'Staff ID')}
              style={{ color: '#FFFFFF', padding: '2px 6px', fontSize: 12 }}
              title="Copy ID"
            >
              <span>{cardNumberLabel} · {cardIdToCopy}</span>
              <Copy size={11} />
            </button>
            <span className="rmd-mono" style={{ fontSize: 11.5, color: 'rgba(255,255,255,0.82)' }}>{metaRightLabel}</span>
          </div>
        </div>
      </div>

      <div className="rmd-quick-actions">
        {quickActions.map((act) => (
          <button
            key={act.id}
            type="button"
            disabled={act.disabled || act.loading}
            onClick={act.onClick}
            className="rmd-quick-tile"
          >
            {act.loading ? <Spinner size="sm" label={act.label} /> : act.icon}
            <span>{act.label}</span>
          </button>
        ))}
      </div>

      {quickAvatars.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div className="rmd-kpi-label">{quickAvatarsTitle}</div>
          <div style={{ display: 'flex', gap: 8, overflowX: 'auto', paddingBottom: 2 }}>
            {quickAvatars.map((av) => (
              <button
                key={av.id}
                type="button"
                onClick={av.onClick}
                title={av.subtitle ? `${av.name} — ${av.subtitle}` : av.name}
                style={{
                  background: 'transparent',
                  border: 'none',
                  padding: 0,
                  cursor: 'pointer',
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  gap: 4,
                  minWidth: 46,
                }}
              >
                <span
                  className="rmd-avatar-chip"
                  style={
                    av.active
                      ? { background: 'var(--md-primary)', color: 'var(--md-on-primary)', borderColor: 'var(--md-on-primary-container)' }
                      : undefined
                  }
                >
                  {av.initials}
                </span>
                <span className="rmd-muted" style={{ fontSize: 10.5, maxWidth: 48, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {av.name.replace(/^(?:dr\.?\s+)/i, '').trim().split(/\s+/)[0] || av.initials}
                </span>
              </button>
            ))}
          </div>
        </div>
      )}
    </section>
  );
};

export const CapacityGaugeAndBreakdown: FC<{
  gauge: CapacityGaugeCardProps;
  breakdown: BreakdownCardProps;
}> = ({ gauge, breakdown }) => {
  const clamped = Math.max(0, Math.min(100, Math.round(gauge.percent)));
  const r = 68;
  const arcLen = Math.PI * r;
  const fillLen = (clamped / 100) * arcLen;

  return (
    <div className="rmd-bento-kpi-2">
      {/* Segmented Semicircular Health Gauge */}
      <section className="rmd-bento-card" style={{ display: 'flex', flexDirection: 'column', justifyContent: 'space-between', gap: 10 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
          <div>
            <h3 className="rmd-section-heading">{gauge.title}</h3>
            <div className="rmd-muted">{gauge.subtitle}</div>
          </div>
          {gauge.filterLabel && <span className="rmd-badge rmd-badge-muted rmd-mono">{gauge.filterLabel}</span>}
        </div>

        <div style={{ display: 'flex', alignItems: 'baseline', gap: 10 }}>
          <span className="rmd-kpi-value rmd-num" style={{ fontSize: 22 }}>{gauge.headlineValue}</span>
          <span className="rmd-mono" style={{ fontSize: 11.5, color: 'var(--md-on-primary-container)' }}>{gauge.subDelta}</span>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', margin: '4px 0' }}>
          <svg width="176" height="96" viewBox="0 0 176 96" aria-label={`${gauge.title}: ${clamped}%`}>
            <path
              d="M 20 86 A 68 68 0 0 1 156 86"
              fill="none"
              stroke="rgba(255, 255, 255, 0.12)"
              strokeWidth="14"
              strokeLinecap="round"
            />
            <path
              d="M 20 86 A 68 68 0 0 1 156 86"
              fill="none"
              stroke="#D91636"
              strokeWidth="14"
              strokeLinecap="round"
              strokeDasharray={`${fillLen} ${arcLen}`}
            />
            <text x="88" y="66" textAnchor="middle" fill="#FFFFFF" fontSize="26" fontWeight="400" fontFamily="Bebas Neue, sans-serif" letterSpacing="1">
              {clamped}%
            </text>
            <text x="88" y="84" textAnchor="middle" fill="rgba(255,255,255,0.62)" fontSize="11" fontFamily="Space Grotesk, sans-serif">
              {gauge.centerCaption}
            </text>
          </svg>
        </div>

        <div className="rmd-muted" style={{ fontSize: 11, textAlign: 'center' }}>{gauge.footnote}</div>
      </section>

      {/* Department / Volume Segmented Breakdown */}
      <section className="rmd-bento-card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
          <div>
            <h3 className="rmd-section-heading">{breakdown.title}</h3>
            <div className="rmd-muted">{breakdown.subtitle}</div>
          </div>
          <span className="rmd-kpi-value rmd-num" style={{ fontSize: 20 }}>{breakdown.headlineValue}</span>
        </div>

        <div style={{ display: 'flex', gap: 4, height: 14, width: '100%' }} aria-hidden="true">
          {breakdown.segments.slice(0, 6).map((seg, idx) => (
            <div
              key={seg.id}
              style={{
                flex: Math.max(8, seg.percent),
                borderRadius: 2,
                background: idx === 0 ? '#D91636' : idx < 3 ? '#FFFFFF' : 'rgba(255,255,255,0.45)',
                opacity: Math.max(0.45, 1 - idx * 0.11),
              }}
              title={`${seg.label}: ${seg.count}`}
            />
          ))}
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
          {breakdown.segments.length === 0 ? (
            <div className="rmd-muted" style={{ textAlign: 'center', padding: 12 }}>No department activity logged yet.</div>
          ) : (
            breakdown.segments.slice(0, 5).map((seg, idx) => (
              <button
                key={seg.id}
                type="button"
                disabled={!breakdown.onSelectSegment}
                onClick={breakdown.onSelectSegment ? () => breakdown.onSelectSegment?.(seg.id) : undefined}
                style={{
                  background: 'transparent',
                  border: 'none',
                  padding: 0,
                  color: 'inherit',
                  textAlign: 'left',
                  width: '100%',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                  fontSize: 12,
                  cursor: breakdown.onSelectSegment ? 'pointer' : 'default',
                }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                  <span
                    style={{
                      width: 8,
                      height: 8,
                      borderRadius: 2,
                      background: idx === 0 ? '#D91636' : 'rgba(255,255,255,0.65)',
                      flexShrink: 0,
                    }}
                  />
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{seg.label}</span>
                </span>
                <span className="rmd-mono rmd-muted" style={{ flexShrink: 0 }}>
                  {seg.detail ? `${seg.detail} · ` : ''}{seg.percent}%
                </span>
              </button>
            ))
          )}
        </div>
      </section>
    </div>
  );
};
