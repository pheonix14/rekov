'use client';

import React from 'react';
import { Scanner } from '@yudiel/react-qr-scanner';

interface QrScannerBoxProps {
  onScan: (result: any) => void;
}

export function QrScannerBox({ onScan }: QrScannerBoxProps) {
  return <Scanner onScan={onScan} />;
}
