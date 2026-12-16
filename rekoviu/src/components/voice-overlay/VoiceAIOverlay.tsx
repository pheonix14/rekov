'use client';

import React, { useState, useEffect } from 'react';
import { usePathname } from 'next/navigation';
import { VoiceAIMicButton } from './VoiceAIMicButton';
import { VoiceAIChatModal } from './VoiceAIChatModal';
import { ReceptionistMiniQwenChat } from '../receptionist/ReceptionistMiniQwenChat';
import { readStaffRole, StaffRole } from '@/services/staffAuth';

export const VoiceAIOverlay: React.FC = () => {
  const pathname = usePathname();
  const [isExpanded, setIsExpanded] = useState(false);
  const [staffRole, setStaffRole] = useState<StaffRole>(null);
  const isReceptionist = staffRole === 'RECEPTIONIST';
  const isDoctor = staffRole === 'DOCTOR';

  useEffect(() => {
    const checkRole = () => {
      const role = readStaffRole(pathname);
      setStaffRole(role);
      if (role === 'RECEPTIONIST' || role === 'DOCTOR') setIsExpanded(false);
    };

    checkRole();
    window.addEventListener('storage', checkRole);
    window.addEventListener('rekov-role-change', checkRole);
    window.addEventListener('focus', checkRole);
    return () => {
      window.removeEventListener('storage', checkRole);
      window.removeEventListener('rekov-role-change', checkRole);
      window.removeEventListener('focus', checkRole);
    };
  }, [pathname]);

  // Allow external triggers (such as home page cards or nav buttons) to toggle or open overlay
  useEffect(() => {
    const handleOpen = () => {
      if (!isReceptionist && !isDoctor) setIsExpanded(true);
    };
    const handleClose = () => setIsExpanded(false);
    const handleToggle = () => {
      if (!isReceptionist && !isDoctor) setIsExpanded(prev => !prev);
    };

    window.addEventListener('open-voice-overlay', handleOpen);
    window.addEventListener('close-voice-overlay', handleClose);
    window.addEventListener('toggle-voice-overlay', handleToggle);

    return () => {
      window.removeEventListener('open-voice-overlay', handleOpen);
      window.removeEventListener('close-voice-overlay', handleClose);
      window.removeEventListener('toggle-voice-overlay', handleToggle);
    };
  }, [isReceptionist, isDoctor]);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const panelOpen = !isReceptionist && !isDoctor && isExpanded;
    document.body.classList.toggle('ai-chat-open', panelOpen);
    return () => {
      document.body.classList.remove('ai-chat-open');
    };
  }, [isExpanded, isReceptionist, isDoctor]);

  if (isDoctor) {
    return null;
  }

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
