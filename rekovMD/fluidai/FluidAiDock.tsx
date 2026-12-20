import { useEffect, useRef, useState } from 'react';
import { MoreHorizontal, QrCode, X } from 'lucide-react';
import { AskAgentPopup } from './AskAgentPopup';
import { FluidGraffitiBg } from './FluidGraffitiBg';
import { FolderManagersMenu } from './FolderManagersMenu';
import { HexConeIcon } from './HexConeExpand';
import { PrintableFinalBill } from './PrintableFinalBill';
import { FLUID_OPEN_AGENT_EVENT, openFluidFolderManager } from './fluidAiStore';

export interface FluidAiDockProps {
  showBackground?: boolean;
  showFolders?: boolean;
}

/**
 * Floating bottom-right Graffiti Home launcher (`uploaded_media_2_1797689986422.jpg` style):
 * clicking the circular Graffiti Home button cleanly unfolds Ask Agent (Fluid AI / Qwen),
 * QR Scanner, and `•••` More Options (Folder Managers).
 */
export function FluidAiDock({ showBackground = true, showFolders = true }: FluidAiDockProps) {
  const [hubOpen, setHubOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [agentOpen, setAgentOpen] = useState(false);
  const [expandingAnim, setExpandingAnim] = useState(false);
  const expandTimerRef = useRef<number | null>(null);
  const dockRef = useRef<HTMLElement | null>(null);

  const openAgentWithHexCones = () => {
    setHubOpen(false);
    setMoreOpen(false);
    setAgentOpen(true);
    setExpandingAnim(true);
    if (expandTimerRef.current !== null) window.clearTimeout(expandTimerRef.current);
    expandTimerRef.current = window.setTimeout(() => setExpandingAnim(false), 520);
  };

  useEffect(() => {
    const onOpenEvent = () => openAgentWithHexCones();
    window.addEventListener(FLUID_OPEN_AGENT_EVENT, onOpenEvent);
    return () => {
      window.removeEventListener(FLUID_OPEN_AGENT_EVENT, onOpenEvent);
      if (expandTimerRef.current !== null) window.clearTimeout(expandTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!hubOpen) return;
    const onOutside = (e: MouseEvent) => {
      if (dockRef.current && !dockRef.current.contains(e.target as Node)) {
        setHubOpen(false);
        setMoreOpen(false);
      }
    };
    document.addEventListener('mousedown', onOutside);
    return () => document.removeEventListener('mousedown', onOutside);
  }, [hubOpen]);

  return (
    <>
      {showBackground && <FluidGraffitiBg />}
      <PrintableFinalBill />

      <AskAgentPopup
        isOpen={agentOpen}
        expanding={expandingAnim}
        onClose={() => setAgentOpen(false)}
      />

      <aside ref={dockRef} className="fluid-dock-stack" aria-label="Bottom-Right Home & Fluid AI Launcher">
        {/* Expanded action stack revealed when clicking the bottom-right Graffiti Home button */}
        {hubOpen && (
          <div className="fluid-hub-fan" data-testid="fluid-home-hub-fan">
            <button
              type="button"
              data-testid="fluid-ask-agent-launcher"
              onClick={openAgentWithHexCones}
              className="fluid-ask-agent-btn"
            >
              <HexConeIcon size={18} />
              <div style={{ textAlign: 'left', lineHeight: 1.15 }}>
                <div style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--md-text-primary)' }}>Ask Agent</div>
                <div className="rmd-mono" style={{ fontSize: 9.5, color: 'var(--md-on-primary-container)' }}>
                  Fluid AI · Qwen
                </div>
              </div>
              <span className="rmd-dot-live" aria-hidden="true" />
            </button>

            {showFolders && (
              <>
                <button
                  type="button"
                  data-testid="fluid-hub-qr-btn"
                  onClick={() => {
                    setHubOpen(false);
                    setMoreOpen(false);
                    openFluidFolderManager('scanner');
                  }}
                  className="fluid-three-dots-btn"
                >
                  <QrCode size={14} strokeWidth={1.8} />
                  <span>QR Scanner</span>
                </button>

                <button
                  type="button"
                  data-testid="fluid-three-dots-btn"
                  onClick={() => setMoreOpen((p) => !p)}
                  className={`fluid-three-dots-btn ${moreOpen ? 'is-open' : ''}`}
                >
                  <MoreHorizontal size={15} strokeWidth={2} />
                  <span>More Options</span>
                </button>
              </>
            )}
          </div>
        )}

        {/* Always mount FolderManagersMenu dialogs & popover anchor cleanly */}
        <FolderManagersMenu
          externalOpen={showFolders && moreOpen}
          onExternalMenuClose={() => {
            setMoreOpen(false);
            setHubOpen(false);
          }}
        />

        {/* Primary Bottom-Right Dripping Graffiti Home Button */}
        <button
          type="button"
          data-testid="fluid-home-hub-btn"
          aria-expanded={hubOpen}
          aria-label="Open Fluid AI, QR Scanner & Folder Options"
          onClick={() => {
            if (hubOpen) {
              setHubOpen(false);
              setMoreOpen(false);
            } else {
              setHubOpen(true);
            }
          }}
          className={`fluid-graffiti-home-btn ${hubOpen ? 'is-open' : ''}`}
        >
          {hubOpen ? (
            <X size={20} strokeWidth={2.2} style={{ color: '#FF4D6D' }} />
          ) : (
            <img src="./graffiti-home.png" alt="Home Hub" className="fluid-graffiti-home-img" />
          )}
        </button>
      </aside>
    </>
  );
}
