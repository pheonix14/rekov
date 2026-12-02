'use client';

import React, { useState, useEffect } from 'react';
import { usePathname } from 'next/navigation';
import { VoiceAIMicButton } from './VoiceAIMicButton';
import { VoiceAIChatModal } from './VoiceAIChatModal';
import { ReceptionistMiniQwenChat } from '../receptionist/ReceptionistMiniQwenChat';

export const VoiceAIOverlay: React.FC = () => {
  const pathname = usePathname();
  const [isExpanded, setIsExpanded] = useState(false);
  const [isReceptionist, setIsReceptionist] = useState(false);

  useEffect(() => {
    const checkRole = () => {
      let rec = false;
      if (typeof window !== 'undefined') {
        try {
          rec = window.localStorage.getItem('user_role') === 'RECEPTIONIST';
        } catch {}
      }
      setIsReceptionist(rec);
      if (rec) setIsExpanded(false);
    };

    checkRole();
    window.addEventListener('storage', checkRole);
    window.addEventListener('mediverse-role-change', checkRole);
    window.addEventListener('focus', checkRole);
    return () => {
      window.removeEventListener('storage', checkRole);
      window.removeEventListener('mediverse-role-change', checkRole);
      window.removeEventListener('focus', checkRole);
    };
  }, [pathname]);

  // Allow external triggers (such as home page cards or nav buttons) to toggle or open overlay
  useEffect(() => {
    const handleOpen = () => {
      if (!isReceptionist) setIsExpanded(true);
    };
    const handleClose = () => setIsExpanded(false);
    const handleToggle = () => {
      if (!isReceptionist) setIsExpanded(prev => !prev);
    };

    window.addEventListener('open-voice-overlay', handleOpen);
    window.addEventListener('close-voice-overlay', handleClose);
    window.addEventListener('toggle-voice-overlay', handleToggle);

    return () => {
      window.removeEventListener('open-voice-overlay', handleOpen);
      window.removeEventListener('close-voice-overlay', handleClose);
      window.removeEventListener('toggle-voice-overlay', handleToggle);
    };
  }, [isReceptionist]);

  if (isReceptionist) {
    return <ReceptionistMiniQwenChat inline={false} />;
  }

  return (
    <aside
      aria-label="24/7 Voice AI Assistant Overlay"
      style={{
        position: 'fixed',
        top: 9,
        right: 20,
        zIndex: 99999,
        pointerEvents: 'auto',
      }}
    >
      {isExpanded ? (
        <VoiceAIChatModal onMinimize={() => setIsExpanded(false)} />
      ) : (
        <VoiceAIMicButton onExpand={() => setIsExpanded(true)} />
      )}
    </aside>
  );
};
