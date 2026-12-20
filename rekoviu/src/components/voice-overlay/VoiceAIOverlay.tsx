'use client';

import React, { useState, useEffect } from 'react';
import { VoiceAIMicButton } from './VoiceAIMicButton';
import { VoiceAIChatModal } from './VoiceAIChatModal';

export const VoiceAIOverlay: React.FC = () => {
  const [isExpanded, setIsExpanded] = useState(false);

  // Allow external triggers (such as home page cards or nav buttons) to toggle or open overlay
  useEffect(() => {
    const handleOpen = () => setIsExpanded(true);
    const handleClose = () => setIsExpanded(false);
    const handleToggle = () => setIsExpanded(prev => !prev);

    window.addEventListener('open-voice-overlay', handleOpen);
    window.addEventListener('close-voice-overlay', handleClose);
    window.addEventListener('toggle-voice-overlay', handleToggle);

    return () => {
      window.removeEventListener('open-voice-overlay', handleOpen);
      window.removeEventListener('close-voice-overlay', handleClose);
      window.removeEventListener('toggle-voice-overlay', handleToggle);
    };
  }, []);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    document.body.classList.toggle('ai-chat-open', isExpanded);
    return () => {
      document.body.classList.remove('ai-chat-open');
    };
  }, [isExpanded]);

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
