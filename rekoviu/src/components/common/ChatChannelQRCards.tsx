'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { BotChannelsResponse, getBotChannels } from '@/services/api';

const FALLBACK_CHANNELS: BotChannelsResponse = {
  whatsapp: {
    enabled: true,
    provider: 'wasenderapi',
    bot_phone: '',
    bot_display_phone: '',
    invite_id: 'WA-READY',
    wa_link: '',
    qr_url: 'https://wa.me/',
  },
  telegram: {
    enabled: true,
    bot_username: 'MediVERSE_Robot',
    invite_id: 'TG-READY',
    start_param: 'reg_tg',
    bot_link: 'https://t.me/MediVERSE_Robot',
    qr_url: 'https://t.me/MediVERSE_Robot',
  },
};

export function ChatChannelQRCards() {
  const [channels, setChannels] = useState<BotChannelsResponse>(FALLBACK_CHANNELS);
  const [refreshing, setRefreshing] = useState(false);

  const loadChannels = useCallback(async () => {
    setRefreshing(true);
    try {
      const data = await getBotChannels();
      if (data && data.whatsapp && data.telegram) {
        setChannels(data);
      }
    } catch {
      if (typeof window !== 'undefined') {
        const origin = window.location.origin;
        setChannels((prev) => ({
          ...prev,
          whatsapp: {
            ...prev.whatsapp,
            qr_url: prev.whatsapp.bot_phone
              ? `https://wa.me/${prev.whatsapp.bot_phone}?text=hi`
              : `${origin}/api/v1/bot/whatsapp/connect`,
          },
        }));
      }
    } finally {
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    loadChannels();
  }, [loadChannels]);

  const cards = [
    {
      key: 'whatsapp',
      title: 'WHATSAPP BOT',
      subtitle: 'Register & get User PDF',
      badge: channels.whatsapp.bot_display_phone || 'WhatsApp PDF Bot',
      inviteId: channels.whatsapp.invite_id,
      qrValue: channels.whatsapp.qr_url,
      accent: '#25D366',
      border: 'rgba(37, 211, 102, 0.38)',
      bgTint: 'rgba(37, 211, 102, 0.1)',
      actionLabel: 'OPEN WHATSAPP',
    },
    {
      key: 'telegram',
      title: 'TELEGRAM BOT',
      subtitle: channels.telegram.bot_username
        ? `@${channels.telegram.bot_username}`
        : 'Chat & upload docs + PDF',
      badge: `ID: ${channels.telegram.invite_id}`,
      inviteId: channels.telegram.invite_id,
      qrValue: channels.telegram.qr_url,
      accent: '#2AABEE',
      border: 'rgba(42, 171, 238, 0.38)',
      bgTint: 'rgba(42, 171, 238, 0.1)',
      actionLabel: 'OPEN TELEGRAM',
    },
  ];

  return (
    <div
      data-testid="chat-channel-qr-panel"
      style={{
        width: '100%',
        background: 'var(--bg-card)',
        border: '1px solid var(--border-color)',
        borderRadius: 20,
        padding: '12px 14px',
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
        boxShadow: '0 8px 24px rgba(0,0,0,0.45)',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <span
          style={{
            fontFamily: "'Bebas Neue', sans-serif",
            fontSize: 18,
            letterSpacing: '.06em',
            color: 'var(--text-primary)',
            lineHeight: 1,
          }}
        >
          QUICK CHAT REGISTRATION QR
        </span>
        <button
          type="button"
          onClick={loadChannels}
          disabled={refreshing}
          title="Generate fresh WhatsApp & Telegram registration IDs"
          style={{
            background: 'rgba(255,255,255,0.05)',
            border: '1px solid var(--border-color)',
            color: 'var(--text-secondary)',
            borderRadius: 6,
            padding: '3px 8px',
            fontFamily: "'Space Grotesk', sans-serif",
            fontSize: 10.5,
            fontWeight: 700,
            cursor: 'pointer',
          }}
        >
          {refreshing ? '...' : 'NEW IDs'}
        </button>
      </div>

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
          gap: 10,
        }}
      >
        {cards.map((card) => (
          <div
            key={card.key}
            data-testid={`qr-card-${card.key}`}
            style={{
              background: 'rgba(0,0,0,0.42)',
              border: `1px solid ${card.border}`,
              borderRadius: 14,
              padding: '10px 10px 11px',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              textAlign: 'center',
              gap: 6,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span
                style={{
                  width: 7,
                  height: 7,
                  borderRadius: '50%',
                  background: card.accent,
                  boxShadow: `0 0 8px ${card.accent}`,
                  display: 'inline-block',
                }}
              />
              <span
                style={{
                  fontFamily: "'Bebas Neue', sans-serif",
                  fontSize: 17,
                  letterSpacing: '.06em',
                  color: '#fff',
                  lineHeight: 1,
                }}
              >
                {card.title}
              </span>
            </div>

            <div
              style={{
                background: '#ffffff',
                padding: 6,
                borderRadius: 10,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <QRCodeSVG value={card.qrValue || 'loading'} size={86} />
            </div>

            <div style={{ minHeight: 28, display: 'flex', flexDirection: 'column', justifyContent: 'center', gap: 2 }}>
              <span
                style={{
                  fontFamily: "'Space Grotesk', sans-serif",
                  fontSize: 10.5,
                  color: 'var(--text-secondary)',
                  lineHeight: 1.2,
                }}
              >
                {card.subtitle}
              </span>
              <span
                style={{
                  fontFamily: "'Space Grotesk', sans-serif",
                  fontSize: 10,
                  fontWeight: 700,
                  color: card.accent,
                  letterSpacing: '.04em',
                }}
              >
                ID: {card.inviteId}
              </span>
            </div>

            <a
              href={card.qrValue}
              target="_blank"
              rel="noopener noreferrer"
              style={{
                width: '100%',
                padding: '6px 8px',
                borderRadius: 8,
                background: card.bgTint,
                border: `1px solid ${card.border}`,
                color: card.accent,
                fontFamily: "'Space Grotesk', sans-serif",
                fontSize: 10.5,
                fontWeight: 800,
                letterSpacing: '.05em',
                textDecoration: 'none',
                display: 'inline-block',
              }}
            >
              {card.actionLabel} &rarr;
            </a>
          </div>
        ))}
      </div>
    </div>
  );
}
