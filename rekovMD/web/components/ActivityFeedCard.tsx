import type { FC } from 'react';
import { Activity } from 'lucide-react';
import { getInitials } from '@/services/bento';
import { Spinner } from './Spinner';

export interface ActivityFeedItem {
  id: string;
  title: string;
  subtitle: string;
  amountLabel: string;
  active?: boolean;
  onClick: () => void;
}

export interface ActivityFeedCardProps {
  heading: string;
  actionLabel?: string;
  onAction?: () => void;
  loading?: boolean;
  loadingLabel?: string;
  emptyText: string;
  items: ActivityFeedItem[];
}

export const ActivityFeedCard: FC<ActivityFeedCardProps> = ({
  heading,
  actionLabel,
  onAction,
  loading = false,
  loadingLabel = 'Loading activity...',
  emptyText,
  items,
}) => {
  return (
    <section className="rmd-bento-card" style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <Activity size={14} style={{ color: 'var(--md-on-primary-container)' }} />
          <h3 className="rmd-section-heading">{heading}</h3>
        </div>
        {loading ? (
          <Spinner size="xs" />
        ) : actionLabel && onAction ? (
          <button type="button" onClick={onAction} className="rmd-btn rmd-btn-sm">
            {actionLabel}
          </button>
        ) : null}
      </div>

      {loading && items.length === 0 ? (
        <div style={{ display: 'flex', justifyContent: 'center', padding: 20 }}>
          <Spinner size="sm" label={loadingLabel} />
        </div>
      ) : items.length === 0 ? (
        <div className="rmd-muted" style={{ padding: '14px 4px', fontSize: 12.5 }}>
          {emptyText}
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {items.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={item.onClick}
              className="rmd-card-elevated"
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 10,
                padding: '8px 10px',
                textAlign: 'left',
                cursor: 'pointer',
                borderColor: item.active ? 'var(--md-primary-border)' : undefined,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                <span className="rmd-avatar-circle" style={{ width: 28, height: 28, fontSize: 10.5 }}>
                  {getInitials(item.title)}
                </span>
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 12.5, fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {item.title}
                  </div>
                  <div className="rmd-muted rmd-mono" style={{ fontSize: 10.5 }}>
                    {item.subtitle}
                  </div>
                </div>
              </div>
              <span className="rmd-mono rmd-num" style={{ fontSize: 12, color: 'var(--md-on-primary-container)', flexShrink: 0 }}>
                {item.amountLabel}
              </span>
            </button>
          ))}
        </div>
      )}
    </section>
  );
};
