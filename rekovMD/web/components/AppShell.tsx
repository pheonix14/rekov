import { type FC, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Command,
  Info,
  LogOut,
  Menu,
  Search,
  ShieldCheck,
  Terminal,
  X,
} from 'lucide-react';
import { subscribeToasts, type ToastPayload } from '../services/toast';
import { Spinner } from './Spinner';

export interface RailSubItem {
  id: string;
  label: string;
  badge?: string | number;
  disabled?: boolean;
}

export interface RailNavItem {
  id: string;
  label: string;
  shortLabel?: string;
  icon: ReactNode;
  badge?: string | number;
  disabled?: boolean;
  subItems?: RailSubItem[];
}

export interface TopPillItem {
  id: string;
  label: string;
  badge?: string | number;
  disabled?: boolean;
}

export interface CommandPaletteAction {
  id: string;
  label: string;
  hint?: string;
  disabled?: boolean;
  onRun: () => void;
}

interface AppShellProps {
  roleLabel: string;
  title: string;
  subtitle?: string;
  navItems: RailNavItem[];
  activeNav: string;
  activeSubNav?: string;
  onSelectNav: (id: string) => void;
  topPills?: TopPillItem[];
  statusChips?: ReactNode;
  headerActions?: ReactNode;
  onSignOut: () => void;
  signOutLabel?: string;
  commandActions?: CommandPaletteAction[];
  engineOnline?: boolean;
  engineLabel?: string;
  promoActionLabel?: string;
  promoActionLoading?: boolean;
  onPromoAction?: () => void;
  children: ReactNode;
}

export const AppShell: FC<AppShellProps> = ({
  roleLabel,
  title,
  subtitle,
  navItems,
  activeNav,
  activeSubNav,
  onSelectNav,
  topPills,
  statusChips,
  headerActions,
  onSignOut,
  signOutLabel = 'Sign out',
  commandActions = [],
  engineOnline = true,
  engineLabel,
  promoActionLabel = 'Sync & Backup',
  promoActionLoading = false,
  onPromoAction,
  children,
}) => {
  const [expanded, setExpanded] = useState<boolean>(() =>
    typeof window === 'undefined' ? true : window.innerWidth >= 1024,
  );
  const [mobileOpen, setMobileOpen] = useState(false);
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({});
  const [cmdOpen, setCmdOpen] = useState(false);
  const [cmdQuery, setCmdQuery] = useState('');
  const [cmdIdx, setCmdIdx] = useState(0);
  const [toasts, setToasts] = useState<ToastPayload[]>([]);
  const [isMobileViewport, setIsMobileViewport] = useState(
    () => typeof window !== 'undefined' && window.innerWidth < 768,
  );

  const cmdInputRef = useRef<HTMLInputElement | null>(null);
  const cmdListRef = useRef<HTMLDivElement | null>(null);
  const railRef = useRef<HTMLElement | null>(null);
  const cmdOpenRef = useRef(cmdOpen);
  const mobileOpenRef = useRef(mobileOpen);

  cmdOpenRef.current = cmdOpen;
  mobileOpenRef.current = mobileOpen;

  const openCmdPalette = useCallback(() => {
    setCmdOpen(true);
    setCmdQuery('');
    setCmdIdx(0);
  }, []);

  useEffect(() => {
    const onResize = () => setIsMobileViewport(window.innerWidth < 768);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    const railEl = railRef.current as (HTMLElement & { inert?: boolean }) | null;
    if (railEl) {
      railEl.inert = isMobileViewport && !mobileOpen;
    }
  }, [isMobileViewport, mobileOpen]);

  useEffect(() => {
    const timers: number[] = [];
    const unsubscribe = subscribeToasts((toast) => {
      setToasts((prev) => [...prev.slice(-2), toast]);
      const tid = window.setTimeout(() => {
        setToasts((prev) => prev.filter((item) => item.id !== toast.id));
      }, 2800);
      timers.push(tid);
    });
    return () => {
      unsubscribe();
      timers.forEach((tid) => window.clearTimeout(tid));
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        e.stopImmediatePropagation();
        setCmdOpen((prev) => {
          const next = !prev;
          if (next) {
            setCmdQuery('');
            setCmdIdx(0);
          }
          return next;
        });
        return;
      }
      if (e.key === 'Escape') {
        if (cmdOpenRef.current) {
          e.preventDefault();
          e.stopImmediatePropagation();
          setCmdOpen(false);
        } else if (mobileOpenRef.current) {
          e.preventDefault();
          e.stopImmediatePropagation();
          setMobileOpen(false);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, []);

  useEffect(() => {
    if (cmdOpen) {
      const tid = window.setTimeout(() => cmdInputRef.current?.focus(), 20);
      return () => window.clearTimeout(tid);
    }
  }, [cmdOpen]);

  useEffect(() => {
    if (!cmdOpen || !cmdListRef.current) return;
    const activeEl = cmdListRef.current.querySelector<HTMLElement>(`[data-cmd-idx="${cmdIdx}"]`);
    activeEl?.scrollIntoView({ block: 'nearest' });
  }, [cmdOpen, cmdIdx]);

  const allCommands = useMemo<CommandPaletteAction[]>(() => {
    const navCmds: CommandPaletteAction[] = [];
    navItems.forEach((item) => {
      navCmds.push({
        id: `nav:${item.id}`,
        label: `Open ${item.label}`,
        hint: 'View',
        disabled: item.disabled,
        onRun: () => onSelectNav(item.id),
      });
      item.subItems?.forEach((sub) => {
        navCmds.push({
          id: `sub:${sub.id}`,
          label: `${item.label} / ${sub.label}`,
          hint: 'Section',
          disabled: sub.disabled,
          onRun: () => onSelectNav(sub.id),
        });
      });
    });
    return [
      ...navCmds,
      ...commandActions,
      {
        id: 'action:signout',
        label: signOutLabel,
        hint: 'Session',
        onRun: onSignOut,
      },
    ];
  }, [navItems, commandActions, signOutLabel, onSelectNav, onSignOut]);

  const filteredCommands = useMemo(() => {
    const q = cmdQuery.trim().toLowerCase();
    return allCommands.filter((c) => !c.disabled && (!q || c.label.toLowerCase().includes(q) || (c.hint || '').toLowerCase().includes(q)));
  }, [allCommands, cmdQuery]);

  const executeCmd = (item?: CommandPaletteAction) => {
    if (!item || item.disabled) return;
    setCmdOpen(false);
    setCmdQuery('');
    item.onRun();
  };

  const handleToggleRail = () => {
    if (typeof window !== 'undefined' && window.innerWidth < 768) {
      setMobileOpen((prev) => !prev);
    } else {
      setExpanded((prev) => !prev);
    }
  };

  return (
    <div className="rmd-shell">
      <header className="rmd-topbar">
        <div className="rmd-topbar-left">
          <button
            type="button"
            className="rmd-icon-btn"
            onClick={handleToggleRail}
            aria-label={mobileOpen ? 'Close navigation menu' : 'Toggle navigation rail'}
            aria-expanded={mobileOpen || expanded}
          >
            {mobileOpen ? <X size={17} strokeWidth={1.6} /> : <Menu size={17} strokeWidth={1.6} />}
          </button>

          <div className="rmd-brand">
            <span className="rmd-brand-mark" aria-hidden="true">
              <ShieldCheck size={15} strokeWidth={1.8} />
            </span>
            <span>rekovMD</span>
            <span className="rmd-badge rmd-badge-green">{roleLabel}</span>
          </div>

          <span className="rmd-topbar-divider" aria-hidden="true" />

          <div className="rmd-topbar-context">
            <span className="rmd-topbar-title">{title}</span>
            <span className="rmd-topbar-breadcrumb">
              <span>rekovmd</span>
              <span>/</span>
              <span>{roleLabel.toLowerCase()}</span>
              <span>/</span>
              <span style={{ color: 'var(--md-on-primary-container)' }}>{activeNav}</span>
              {subtitle ? <span>· {subtitle}</span> : null}
            </span>
          </div>
        </div>

        <div className="rmd-topbar-right">
          <button
            type="button"
            className="rmd-cmdk-trigger"
            onClick={openCmdPalette}
            aria-label="Open Command Palette"
            title="Quick search (Ctrl+K)"
          >
            <Search size={13} strokeWidth={1.7} />
            <span>Quick search</span>
            <kbd className="rmd-kbd">Ctrl+K</kbd>
          </button>
          {statusChips}
          {headerActions}
        </div>
      </header>

      <div className="rmd-body">
        <div
          className={`rmd-drawer-backdrop ${mobileOpen ? 'is-open' : ''}`}
          onClick={() => setMobileOpen(false)}
          aria-hidden="true"
        />

        <nav
          ref={railRef}
          aria-label="rekovMD Navigation Rail"
          className={`rmd-rail ${expanded ? 'is-expanded' : ''} ${mobileOpen ? 'is-mobile-open' : ''}`}
        >
          <div className="rmd-rail-list">
            <div className="rmd-mobile-drawer-head">
              <div className="rmd-brand">
                <span className="rmd-brand-mark" aria-hidden="true">
                  <ShieldCheck size={15} strokeWidth={1.8} />
                </span>
                <span>rekovMD</span>
              </div>
              <button
                type="button"
                className="rmd-icon-btn"
                onClick={() => setMobileOpen(false)}
                aria-label="Close navigation drawer"
              >
                <X size={16} strokeWidth={1.6} />
              </button>
            </div>
            {navItems.map((item) => {
              const hasSubs = Boolean(item.subItems && item.subItems.length > 0);
              const subActive = item.subItems?.some((s) => s.id === activeNav || (activeSubNav && s.id === activeSubNav));
              const isActive = activeNav === item.id || Boolean(subActive);
              const isGroupOpen = openGroups[item.id] ?? Boolean(subActive || item.id === 'queue');
              return (
                <div key={item.id}>
                  <button
                    type="button"
                    disabled={item.disabled}
                    onClick={() => {
                      onSelectNav(item.id);
                      if (hasSubs && (expanded || mobileOpen)) {
                        setOpenGroups((prev) => ({
                          ...prev,
                          [item.id]: activeNav === item.id ? !isGroupOpen : true,
                        }));
                      }
                      setMobileOpen(false);
                    }}
                    title={item.label}
                    aria-current={activeNav === item.id ? 'page' : undefined}
                    className={`rmd-rail-item ${isActive ? 'is-active' : ''}`}
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                      {item.icon}
                    </span>
                    <span className="rmd-rail-label">
                      {expanded || mobileOpen ? item.label : item.shortLabel || item.label}
                    </span>
                    {(expanded || mobileOpen) && item.badge !== undefined && item.badge !== '' && (
                      <span className="rmd-badge rmd-badge-muted rmd-num" style={{ marginLeft: 'auto' }}>
                        {item.badge}
                      </span>
                    )}
                    {(expanded || mobileOpen) && hasSubs && (
                      <ChevronDown
                        size={13}
                        style={{
                          marginLeft: item.badge !== undefined ? 4 : 'auto',
                          transform: isGroupOpen ? 'rotate(180deg)' : 'rotate(0deg)',
                          transition: 'transform 150ms ease-out',
                        }}
                      />
                    )}
                  </button>

                  {hasSubs && (expanded || mobileOpen) && isGroupOpen && (
                    <div className="rmd-sidebar-sublist">
                      {item.subItems!.map((sub) => {
                        const subIsSelected = activeSubNav ? activeSubNav === sub.id : activeNav === sub.id;
                        return (
                        <button
                          key={sub.id}
                          type="button"
                          disabled={sub.disabled}
                          onClick={() => {
                            onSelectNav(sub.id);
                            setMobileOpen(false);
                          }}
                          className={`rmd-sidebar-subitem ${subIsSelected ? 'is-active' : ''}`}
                        >
                          <span>{sub.label}</span>
                          {sub.badge !== undefined && <span className="rmd-kbd">{sub.badge}</span>}
                        </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          <div className="rmd-rail-footer">
            {(expanded || mobileOpen) && (
              <div className="rmd-sidebar-promo">
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                  <span style={{ fontSize: 12, fontWeight: 600 }}>Pure-CSV Engine</span>
                  <span className={engineOnline ? 'rmd-dot-live' : 'rmd-dot-offline'} aria-hidden="true" />
                </div>
                <p className="rmd-muted" style={{ fontSize: 11 }}>
                  {engineOnline ? 'Cloud replica active & dual-synced.' : 'Local CSV snapshot active.'}
                </p>
                {onPromoAction && (
                  <button
                    type="button"
                    disabled={promoActionLoading}
                    onClick={onPromoAction}
                    className="rmd-btn rmd-btn-sm rmd-btn-primary"
                    style={{ width: '100%' }}
                  >
                    {promoActionLoading ? <Spinner size="xs" label={promoActionLabel} /> : null}
                    <span>{promoActionLoading ? 'Syncing...' : promoActionLabel}</span>
                  </button>
                )}
              </div>
            )}

            <button
              type="button"
              className="rmd-rail-item"
              onClick={handleToggleRail}
              title={expanded ? 'Collapse sidebar' : 'Expand sidebar'}
              aria-label={expanded ? 'Collapse sidebar' : 'Expand sidebar'}
            >
              {expanded ? <ChevronLeft size={16} strokeWidth={1.7} /> : <ChevronRight size={16} strokeWidth={1.7} />}
              <span className="rmd-rail-label">{expanded ? 'Collapse sidebar' : 'Expand'}</span>
            </button>

            <button
              type="button"
              className="rmd-rail-item"
              onClick={() => {
                setMobileOpen(false);
                onSignOut();
              }}
              title={signOutLabel}
            >
              <LogOut size={18} strokeWidth={1.6} />
              <span className="rmd-rail-label">{signOutLabel}</span>
            </button>
          </div>
        </nav>

        <main className="rmd-main">
          {topPills && topPills.length > 0 && (
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
              <div className="rmd-topbar-pills" role="tablist" aria-label="Workspace quick tabs">
                {topPills.map((pill) => {
                  const isActive = activeNav === pill.id;
                  return (
                    <button
                      key={pill.id}
                      type="button"
                      role="tab"
                      aria-selected={isActive}
                      disabled={pill.disabled}
                      onClick={() => onSelectNav(pill.id)}
                      className={`rmd-top-pill ${isActive ? 'is-active' : ''}`}
                    >
                      <span>{pill.label}</span>
                      {pill.badge !== undefined && pill.badge !== '' && (
                        <span className="rmd-mono" style={{ fontSize: 10.5, opacity: 0.85 }}>
                          {pill.badge}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
          {children}
        </main>
      </div>

      <footer className="rmd-statusbar" aria-label="Workspace telemetry bar">
        <div className="rmd-statusbar-group">
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, color: 'var(--md-text-secondary)' }}>
            <span className={engineOnline ? 'rmd-dot-live' : 'rmd-dot-offline'} aria-hidden="true" />
            <span>{engineLabel || (engineOnline ? 'PURE-CSV · CLOUD SYNC READY' : 'PURE-CSV · LOCAL OFFLINE')}</span>
          </span>
          <span>role:{roleLabel.toLowerCase()}</span>
          <span>view:{activeNav}</span>
        </div>
        <div className="rmd-statusbar-group rmd-statusbar-secondary">
          <button
            type="button"
            onClick={openCmdPalette}
            style={{
              background: 'none',
              border: 'none',
              padding: 0,
              color: 'var(--md-text-secondary)',
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
            }}
          >
            <Command size={11} />
            <span>Ctrl+K Palette</span>
          </button>
          <span>PBKDF2-SHA256</span>
        </div>
      </footer>

      {cmdOpen && (
        <div
          className="rmd-cmdk-backdrop"
          onClick={() => setCmdOpen(false)}
        >
          <div
            className="rmd-cmdk-dialog"
            role="dialog"
            aria-modal="true"
            aria-label="Command Palette"
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 14px', borderBottom: '1px solid var(--md-border-subtle)' }}>
              <Terminal size={15} style={{ color: 'var(--md-on-primary-container)', flexShrink: 0 }} />
              <input
                ref={cmdInputRef}
                type="text"
                value={cmdQuery}
                onChange={(e) => {
                  setCmdQuery(e.target.value);
                  setCmdIdx(0);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    setCmdIdx((i) => Math.min(Math.max(filteredCommands.length - 1, 0), i + 1));
                  } else if (e.key === 'ArrowUp') {
                    e.preventDefault();
                    setCmdIdx((i) => Math.max(0, i - 1));
                  } else if (e.key === 'Enter') {
                    e.preventDefault();
                    executeCmd(filteredCommands[cmdIdx] || filteredCommands[0]);
                  }
                }}
                placeholder="Type a command or jump to view..."
                style={{
                  flex: 1,
                  background: 'transparent',
                  border: 'none',
                  outline: 'none',
                  fontSize: 13.5,
                  color: 'var(--md-text-primary)',
                }}
              />
              <kbd className="rmd-kbd">ESC</kbd>
            </div>
            <div
              ref={cmdListRef}
              role="listbox"
              aria-label="Available commands"
              style={{ maxHeight: 300, overflowY: 'auto', padding: 6, display: 'flex', flexDirection: 'column', gap: 2 }}
            >
              {filteredCommands.length === 0 ? (
                <div className="rmd-muted" style={{ padding: 16, textAlign: 'center' }}>
                  No matching commands.
                </div>
              ) : (
                filteredCommands.map((cmd, idx) => (
                  <button
                    key={cmd.id}
                    type="button"
                    role="option"
                    aria-selected={idx === cmdIdx}
                    data-cmd-idx={idx}
                    className={`rmd-cmdk-item ${idx === cmdIdx ? 'is-selected' : ''}`}
                    onMouseEnter={() => setCmdIdx(idx)}
                    onClick={() => executeCmd(cmd)}
                  >
                    <span>{cmd.label}</span>
                    {cmd.hint && <span className="rmd-kbd">{cmd.hint}</span>}
                  </button>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {toasts.length > 0 && (
        <div className="rmd-toast-stack" aria-live="polite">
          {toasts.map((t) => (
            <div key={t.id} className="rmd-toast">
              {t.kind === 'err' ? (
                <AlertTriangle size={14} style={{ color: 'var(--md-muted-badge-text)', flexShrink: 0 }} />
              ) : t.kind === 'info' ? (
                <Info size={14} style={{ color: 'var(--md-on-primary-container)', flexShrink: 0 }} />
              ) : (
                <Check size={14} style={{ color: 'var(--md-on-primary-container)', flexShrink: 0 }} />
              )}
              <span>{t.text}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
