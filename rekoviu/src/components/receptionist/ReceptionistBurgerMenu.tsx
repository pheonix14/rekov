'use client';

import React, { useState } from 'react';

export interface ReceptionistMenuItem {
  id: string;
  label: string;
  group: string;
  pinned: boolean;
  visible: boolean;
  editable?: boolean;
  target_tab?: string | null;
  note?: string | null;
}

export const DEFAULT_RECEPTIONIST_MENU: ReceptionistMenuItem[] = [
  { id: 'queue', label: 'Live Queue & Sync', group: 'OPERATIONS', pinned: true, visible: true, editable: false },
  { id: 'history', label: 'History & Audit Log', group: 'OPERATIONS', pinned: true, visible: true, editable: false },
  { id: 'rdbmanager', label: 'RDB Manager & Analyzer', group: 'DATA & CSV', pinned: true, visible: true, editable: false },
  { id: 'apikeys', label: 'API & Keys Vault', group: 'CLOUD & API', pinned: true, visible: true, editable: false },
  { id: 'files', label: 'File Manager', group: 'DATA & CSV', pinned: false, visible: true, editable: false },
  { id: 'scan', label: 'Scan Patient QR', group: 'OPERATIONS', pinned: false, visible: true, editable: false },
  { id: 'timetable', label: 'Doctor Timetables', group: 'STAFF', pinned: false, visible: true, editable: false },
  { id: 'departments', label: 'Dept Staff & Logins', group: 'STAFF', pinned: false, visible: true, editable: false },
  { id: 'backup', label: 'Offline Backup', group: 'DATA & CSV', pinned: false, visible: true, editable: false },
];

interface ReceptionistBurgerMenuProps {
  open: boolean;
  activeTab: string;
  items: ReceptionistMenuItem[];
  autosaveEnabled: boolean;
  autosaveLabel: string;
  onClose: () => void;
  onSelectItem: (item: ReceptionistMenuItem) => void;
  onUpdateItems: (nextItems: ReceptionistMenuItem[]) => void;
  onToggleAutosave: (next: boolean) => void;
  onResetDefaults: () => void;
}

export const ReceptionistBurgerMenu: React.FC<ReceptionistBurgerMenuProps> = ({
  open,
  activeTab,
  items,
  autosaveEnabled,
  autosaveLabel,
  onClose,
  onSelectItem,
  onUpdateItems,
  onToggleAutosave,
  onResetDefaults,
}) => {
  const [editMode, setEditMode] = useState(false);
  const [newLabel, setNewLabel] = useState('');
  const [newTarget, setNewTarget] = useState('queue');
  const [newGroup, setNewGroup] = useState('CUSTOM');

  if (!open) return null;

  const moveItem = (idx: number, dir: -1 | 1) => {
    const nextIdx = idx + dir;
    if (nextIdx < 0 || nextIdx >= items.length) return;
    const copy = [...items];
    const [moved] = copy.splice(idx, 1);
    copy.splice(nextIdx, 0, moved);
    onUpdateItems(copy);
  };

  const updateItem = (idx: number, patch: Partial<ReceptionistMenuItem>) => {
    const copy = items.map((it, i) => (i === idx ? { ...it, ...patch } : it));
    onUpdateItems(copy);
  };

  const removeCustomItem = (idx: number) => {
    onUpdateItems(items.filter((_, i) => i !== idx));
  };

  const handleAddCustom = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newLabel.trim();
    if (!clean) return;
    const id = `custom_${Date.now().toString(36)}`;
    onUpdateItems([
      ...items,
      {
        id,
        label: clean,
        group: newGroup.trim().toUpperCase() || 'CUSTOM',
        pinned: true,
        visible: true,
        editable: true,
        target_tab: newTarget,
      },
    ]);
    setNewLabel('');
  };

  const groups = Array.from(new Set(items.map((it) => it.group || 'OPERATIONS')));

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1200,
        background: 'rgba(0, 0, 0, 0.7)',
        backdropFilter: 'blur(6px)',
        display: 'flex',
        justifyContent: 'flex-start',
      }}
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: editMode ? 480 : 360,
          maxWidth: '94vw',
          height: '100vh',
          background: 'var(--bg-card)',
          borderRight: '1px solid var(--border-color)',
          padding: 22,
          display: 'flex',
          flexDirection: 'column',
          gap: 16,
          overflowY: 'auto',
          boxShadow: '12px 0 40px rgba(0, 0, 0, 0.75)',
          transition: 'width 0.2s ease',
        }}
      >
        {/* Header */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid var(--border-color)', paddingBottom: 14 }}>
          <div>
            <div style={{ fontSize: 10, fontWeight: 800, color: '#D91636', letterSpacing: '0.08em' }}>
              RECEPTIONIST WORKSPACE MENU
            </div>
            <h3 style={{ fontFamily: "'Bebas Neue'", fontSize: 28, margin: '2px 0 0 0', letterSpacing: '0.04em' }}>
              DESK NAVIGATION &amp; EDITOR
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            style={{
              width: 34,
              height: 34,
              borderRadius: 8,
              border: '1px solid var(--border-color)',
              background: 'var(--bg-main)',
              color: '#fff',
              fontWeight: 800,
              cursor: 'pointer',
            }}
          >
            X
          </button>
        </div>

        {/* Autosave & Edit Controls */}
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', background: 'var(--bg-main)', border: '1px solid var(--border-color)', borderRadius: 10, padding: '10px 12px' }}>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <button
              type="button"
              onClick={() => setEditMode((v) => !v)}
              style={{
                padding: '7px 12px',
                borderRadius: 6,
                border: `1px solid ${editMode ? '#007aff' : 'var(--border-color)'}`,
                background: editMode ? '#007aff' : 'var(--bg-card)',
                color: '#fff',
                fontSize: 11,
                fontWeight: 800,
                cursor: 'pointer',
              }}
            >
              {editMode ? 'DONE EDITING' : 'EDIT BURGER MENU'}
            </button>
            <button
              type="button"
              onClick={() => onToggleAutosave(!autosaveEnabled)}
              style={{
                padding: '7px 10px',
                borderRadius: 6,
                border: `1px solid ${autosaveEnabled ? '#34c759' : 'var(--border-color)'}`,
                background: autosaveEnabled ? 'rgba(52,199,89,0.14)' : 'var(--bg-card)',
                color: autosaveEnabled ? '#34c759' : 'var(--text-secondary)',
                fontSize: 11,
                fontWeight: 800,
                cursor: 'pointer',
              }}
            >
              {autosaveEnabled ? 'AUTOSAVE: ON' : 'AUTOSAVE: OFF'}
            </button>
          </div>
          <span style={{ fontSize: 10, fontWeight: 700, color: 'var(--text-secondary)' }}>
            {autosaveLabel}
          </span>
        </div>

        {/* Navigation / Edit Items List */}
        {!editMode ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            {groups.map((grp) => {
              const groupItems = items.filter((it) => (it.group || 'OPERATIONS') === grp && it.visible);
              if (groupItems.length === 0) return null;
              return (
                <div key={grp}>
                  <div style={{ fontSize: 10, fontWeight: 800, color: 'var(--text-secondary)', letterSpacing: '0.08em', marginBottom: 6 }}>
                    {grp}
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {groupItems.map((it) => {
                      const targetId = it.target_tab || it.id;
                      const isCurrent = activeTab === targetId;
                      return (
                        <button
                          key={it.id}
                          type="button"
                          onClick={() => {
                            onSelectItem(it);
                            onClose();
                          }}
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            padding: '11px 14px',
                            borderRadius: 8,
                            border: `1px solid ${isCurrent ? '#D91636' : 'var(--border-color)'}`,
                            background: isCurrent ? 'rgba(217, 22, 54, 0.2)' : 'var(--bg-main)',
                            color: isCurrent ? '#fff' : 'var(--text-primary)',
                            fontSize: 13,
                            fontWeight: 700,
                            cursor: 'pointer',
                            textAlign: 'left',
                          }}
                        >
                          <span>{it.label}</span>
                          {it.pinned && (
                            <span style={{ fontSize: 10, fontWeight: 800, padding: '2px 6px', borderRadius: 4, background: 'rgba(255,255,255,0.08)', color: 'var(--text-secondary)' }}>
                              PINNED
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
              Rename items, pin top shortcuts, toggle visibility, reorder, or add custom shortcuts. All changes autosave.
            </div>

            {items.map((it, idx) => (
              <div
                key={it.id}
                style={{
                  background: 'var(--bg-main)',
                  border: '1px solid var(--border-color)',
                  borderRadius: 8,
                  padding: 10,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                }}
              >
                <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                  <input
                    type="text"
                    value={it.label}
                    onChange={(e) => updateItem(idx, { label: e.target.value })}
                    style={{
                      flex: 1,
                      padding: '6px 10px',
                      background: 'var(--bg-card)',
                      border: '1px solid var(--border-color)',
                      borderRadius: 6,
                      color: '#fff',
                      fontSize: 12,
                      fontWeight: 700,
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => moveItem(idx, -1)}
                    disabled={idx === 0}
                    style={{ padding: '6px 8px', background: 'var(--bg-card)', border: '1px solid var(--border-color)', color: '#fff', borderRadius: 6, cursor: 'pointer', fontSize: 11 }}
                  >
                    UP
                  </button>
                  <button
                    type="button"
                    onClick={() => moveItem(idx, 1)}
                    disabled={idx === items.length - 1}
                    style={{ padding: '6px 8px', background: 'var(--bg-card)', border: '1px solid var(--border-color)', color: '#fff', borderRadius: 6, cursor: 'pointer', fontSize: 11 }}
                  >
                    DN
                  </button>
                </div>

                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between' }}>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <button
                      type="button"
                      onClick={() => updateItem(idx, { pinned: !it.pinned })}
                      style={{
                        padding: '4px 8px',
                        borderRadius: 4,
                        fontSize: 10,
                        fontWeight: 800,
                        cursor: 'pointer',
                        border: `1px solid ${it.pinned ? '#34c759' : 'var(--border-color)'}`,
                        background: it.pinned ? 'rgba(52,199,89,0.16)' : 'transparent',
                        color: it.pinned ? '#34c759' : 'var(--text-secondary)',
                      }}
                    >
                      {it.pinned ? 'PINNED' : 'UNPINNED'}
                    </button>
                    <button
                      type="button"
                      onClick={() => updateItem(idx, { visible: !it.visible })}
                      style={{
                        padding: '4px 8px',
                        borderRadius: 4,
                        fontSize: 10,
                        fontWeight: 800,
                        cursor: 'pointer',
                        border: `1px solid ${it.visible ? '#007aff' : 'var(--border-color)'}`,
                        background: it.visible ? 'rgba(0,122,255,0.16)' : 'transparent',
                        color: it.visible ? '#3897ff' : 'var(--text-secondary)',
                      }}
                    >
                      {it.visible ? 'VISIBLE' : 'HIDDEN'}
                    </button>
                  </div>
                  <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                    <span style={{ fontSize: 10, color: 'var(--text-secondary)' }}>{it.group}</span>
                    {it.editable && (
                      <button
                        type="button"
                        onClick={() => removeCustomItem(idx)}
                        style={{ padding: '4px 8px', borderRadius: 4, fontSize: 10, fontWeight: 800, border: '1px solid #ff3b30', background: 'rgba(255,59,48,0.14)', color: '#ff6b6b', cursor: 'pointer' }}
                      >
                        REMOVE
                      </button>
                    )}
                  </div>
                </div>
              </div>
            ))}

            {/* Add Custom Shortcut */}
            <form onSubmit={handleAddCustom} style={{ background: 'var(--bg-main)', border: '1px dashed var(--border-color)', borderRadius: 8, padding: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ fontSize: 11, fontWeight: 800, color: '#3897ff' }}>ADD CUSTOM MENU SHORTCUT</div>
              <input
                type="text"
                value={newLabel}
                onChange={(e) => setNewLabel(e.target.value)}
                placeholder="Shortcut label (e.g. Shift Reports)"
                style={{ padding: '7px 10px', background: 'var(--bg-card)', border: '1px solid var(--border-color)', borderRadius: 6, color: '#fff', fontSize: 12 }}
              />
              <div style={{ display: 'flex', gap: 6 }}>
                <select
                  value={newTarget}
                  onChange={(e) => setNewTarget(e.target.value)}
                  style={{ flex: 1, padding: '7px 10px', background: 'var(--bg-card)', border: '1px solid var(--border-color)', borderRadius: 6, color: '#fff', fontSize: 12 }}
                >
                  <option value="queue">Target: Live Queue &amp; Sync</option>
                  <option value="history">Target: History &amp; Audit Log</option>
                  <option value="rdbmanager">Target: RDB Manager</option>
                  <option value="apikeys">Target: API &amp; Keys Vault</option>
                  <option value="files">Target: File Manager</option>
                  <option value="scan">Target: Scan QR</option>
                  <option value="timetable">Target: Doctor Timetables</option>
                  <option value="departments">Target: Staff Logins</option>
                  <option value="backup">Target: Offline Backup</option>
                </select>
                <input
                  type="text"
                  value={newGroup}
                  onChange={(e) => setNewGroup(e.target.value)}
                  placeholder="Group"
                  style={{ width: 95, padding: '7px 8px', background: 'var(--bg-card)', border: '1px solid var(--border-color)', borderRadius: 6, color: '#fff', fontSize: 12 }}
                />
              </div>
              <button
                type="submit"
                style={{ padding: '8px 12px', background: '#34c759', border: 'none', borderRadius: 6, color: '#000', fontWeight: 800, fontSize: 12, cursor: 'pointer' }}
              >
                + ADD MENU ITEM
              </button>
            </form>

            <button
              type="button"
              onClick={onResetDefaults}
              style={{ padding: '9px 12px', background: 'transparent', border: '1px solid var(--border-color)', borderRadius: 6, color: 'var(--text-secondary)', fontWeight: 700, fontSize: 12, cursor: 'pointer' }}
            >
              Reset Menu to Defaults
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
