import React, { createContext, useContext, useEffect, useState } from 'react';
import { getApiBase } from './api';

export type Currency = 'INR' | 'USD' | 'EUR' | 'GBP' | 'JPY';

interface CurrencyContextType {
  currency: Currency;
  symbol: string;
  setCurrency: (c: Currency) => void;
  formatPrice: (amount: number | string) => string;
}

const SYMBOL_MAP: Record<Currency, string> = {
  INR: '₹',
  USD: '$',
  EUR: '€',
  GBP: '£',
  JPY: '¥',
};

const CurrencyContext = createContext<CurrencyContextType>({
  currency: 'INR',
  symbol: '₹',
  setCurrency: () => {},
  formatPrice: (a) => `₹${a}`,
});

export function CurrencyProvider({ children }: { children: React.ReactNode }) {
  const [currency, setCurrencyState] = useState<Currency>('INR');

  useEffect(() => {
    try {
      const saved = (localStorage.getItem('rekov_currency') ||
        localStorage.getItem('MediVERSE_currency')) as Currency | null;
      if (saved && SYMBOL_MAP[saved]) {
        setCurrencyState(saved);
      } else {
        setCurrencyState('INR');
        localStorage.setItem('rekov_currency', 'INR');
      }
    } catch {}

    fetch(`${getApiBase()}/settings/currency`)
      .then((res) => res.json())
      .then((d) => {
        if (d?.currency && SYMBOL_MAP[d.currency as Currency]) {
          setCurrencyState(d.currency as Currency);
          try {
            localStorage.setItem('rekov_currency', d.currency);
            localStorage.setItem('MediVERSE_currency', d.currency);
          } catch {}
        }
      })
      .catch(() => {});
  }, []);

  const setCurrency = (newCurrency: Currency) => {
    if (!SYMBOL_MAP[newCurrency]) return;
    setCurrencyState(newCurrency);
    try {
      localStorage.setItem('rekov_currency', newCurrency);
      localStorage.setItem('MediVERSE_currency', newCurrency);
    } catch {}

    fetch(`${getApiBase()}/settings/currency`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ currency: newCurrency }),
    }).catch(() => {});
  };

  const symbol = SYMBOL_MAP[currency] || '₹';

  const formatPrice = (amount: number | string): string => {
    const val = typeof amount === 'string' ? parseFloat(amount) : amount;
    if (Number.isNaN(val)) return `${symbol}0`;
    return `${symbol}${val % 1 === 0 ? val : val.toFixed(2)}`;
  };

  return (
    <CurrencyContext.Provider value={{ currency, symbol, setCurrency, formatPrice }}>
      {children}
    </CurrencyContext.Provider>
  );
}

export const useCurrency = () => useContext(CurrencyContext);
