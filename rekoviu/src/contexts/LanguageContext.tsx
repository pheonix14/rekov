'use client';

import React, { createContext, useContext, useState, useEffect, useRef, useCallback } from 'react';
import { usePathname } from 'next/navigation';
import {
  Language,
  SUPPORTED_LANGUAGES,
  CORE_TRANSLATIONS,
  translateUiPhrase,
} from '@/data/i18n';

export type { Language };
export { SUPPORTED_LANGUAGES };

interface LanguageContextProps {
  lang: Language;
  setLang: (lang: Language) => void;
  t: (key: string, forceLang?: Language) => string;
}

const LanguageContext = createContext<LanguageContextProps>({
  lang: 'EN',
  setLang: () => {},
  t: (key: string) => key,
});

const SUPPORTED_SET = new Set<string>(SUPPORTED_LANGUAGES.map((l) => l.code));
const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'CODE', 'PRE', 'SVG', 'TEXTAREA']);

export const LanguageProvider = ({ children }: { children: React.ReactNode }) => {
  const pathname = usePathname();
  const [lang, setLangState] = useState<Language>('EN');
  const langRef = useRef<Language>('EN');
  const origTextMapRef = useRef<WeakMap<Text, string>>(new WeakMap());
  const translatedByUsRef = useRef<WeakSet<Text>>(new WeakSet());
  const origAttrsMapRef = useRef<WeakMap<Element, { placeholder?: string; title?: string }>>(new WeakMap());
  const isApplyingRef = useRef(false);
  const rafRef = useRef<number | null>(null);

  const hasNoTranslateAttr = (el: Element | null): boolean => {
    let cur: Element | null = el;
    while (cur) {
      if (cur.getAttribute('data-no-translate') === 'true') return true;
      cur = cur.parentElement;
    }
    return false;
  };

  const shouldSkipElement = (el: Element | null): boolean => {
    let cur: Element | null = el;
    while (cur) {
      if (SKIP_TAGS.has(cur.tagName)) return true;
      if (cur.getAttribute('data-no-translate') === 'true') return true;
      cur = cur.parentElement;
    }
    return false;
  };

  const applyDomTranslations = useCallback((targetLang: Language) => {
    if (typeof document === 'undefined' || !document.body) return;
    isApplyingRef.current = true;
    try {
      const origTexts = origTextMapRef.current;
      const translatedSet = translatedByUsRef.current;
      const origAttrs = origAttrsMapRef.current;

      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      let node: Text | null;
      while ((node = walker.nextNode() as Text | null)) {
        const parent = node.parentElement;
        if (!parent || shouldSkipElement(parent)) continue;

        const currentVal = node.nodeValue || '';
        if (!currentVal.trim()) continue;
        if (parent.classList.contains('kb-key') && currentVal.trim().length <= 1) continue;

        if (targetLang === 'EN') {
          if (translatedSet.has(node)) {
            const orig = origTexts.get(node);
            if (orig !== undefined && currentVal !== orig) {
              node.nodeValue = orig;
            }
            translatedSet.delete(node);
          }
          continue;
        }

        // If React re-rendered fresh English text into a previously translated node, refresh source
        let baseEnglish = translatedSet.has(node) ? origTexts.get(node) : currentVal;
        if (baseEnglish === undefined) baseEnglish = currentVal;
        if (translatedSet.has(node) && currentVal !== baseEnglish && translateUiPhrase(currentVal, targetLang)) {
          baseEnglish = currentVal;
          origTexts.set(node, baseEnglish);
        }

        const translated = translateUiPhrase(baseEnglish, targetLang);
        if (translated) {
          origTexts.set(node, baseEnglish);
          translatedSet.add(node);
          if (currentVal !== translated) {
            node.nodeValue = translated;
          }
        }
      }

      const attrEls = document.querySelectorAll('input[placeholder], textarea[placeholder], [title]');
      for (let i = 0; i < attrEls.length; i++) {
        const el = attrEls[i];
        if (hasNoTranslateAttr(el)) continue;
        let saved = origAttrs.get(el);
        if (!saved) {
          saved = {
            placeholder: el.getAttribute('placeholder') ?? undefined,
            title: el.getAttribute('title') ?? undefined,
          };
          origAttrs.set(el, saved);
        }

        if (saved.placeholder !== undefined) {
          const nextPh =
            targetLang === 'EN'
              ? saved.placeholder
              : translateUiPhrase(saved.placeholder, targetLang) || saved.placeholder;
          if (el.getAttribute('placeholder') !== nextPh) {
            el.setAttribute('placeholder', nextPh);
          }
        }
        if (saved.title !== undefined) {
          const nextTitle =
            targetLang === 'EN'
              ? saved.title
              : translateUiPhrase(saved.title, targetLang) || saved.title;
          if (el.getAttribute('title') !== nextTitle) {
            el.setAttribute('title', nextTitle);
          }
        }
      }
    } finally {
      isApplyingRef.current = false;
    }
  }, []);

  useEffect(() => {
    try {
      const saved = localStorage.getItem('rekov_lang') as Language | null;
      if (saved && SUPPORTED_SET.has(saved)) {
        langRef.current = saved;
        setLangState(saved);
        document.documentElement.lang = saved.toLowerCase();
      } else if (saved && !SUPPORTED_SET.has(saved)) {
        localStorage.setItem('rekov_lang', 'EN');
      }
    } catch {
      // ignore storage errors
    }
  }, []);

  useEffect(() => {
    langRef.current = lang;
    if (typeof document !== 'undefined') {
      document.documentElement.lang = lang.toLowerCase();
    }
    applyDomTranslations(lang);
    const tId = setTimeout(() => applyDomTranslations(lang), 80);
    return () => clearTimeout(tId);
  }, [lang, pathname, applyDomTranslations]);

  useEffect(() => {
    if (typeof document === 'undefined' || !document.body) return;
    if (lang === 'EN') return;

    const scheduleApply = () => {
      if (isApplyingRef.current || langRef.current === 'EN') return;
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      rafRef.current = requestAnimationFrame(() => {
        rafRef.current = null;
        applyDomTranslations(langRef.current);
      });
    };

    const observer = new MutationObserver(scheduleApply);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    return () => {
      observer.disconnect();
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [lang, applyDomTranslations]);

  const applySetLang = useCallback((newLang: Language, syncVoice: boolean = true) => {
    const valid = SUPPORTED_SET.has(newLang) ? newLang : 'EN';
    langRef.current = valid;
    setLangState(valid);
    try {
      localStorage.setItem('rekov_lang', valid);
      window.dispatchEvent(new CustomEvent('rekov-lang-change', { detail: valid }));
      if (syncVoice && (valid === 'HI' || valid === 'EN')) {
        window.dispatchEvent(
          new CustomEvent('rekov-sync-speech-lang', {
            detail: valid === 'HI' ? 'hi-IN' : 'en-IN',
          }),
        );
      }
    } catch {
      // ignore
    }
    if (typeof document !== 'undefined') {
      document.documentElement.lang = valid.toLowerCase();
    }
    requestAnimationFrame(() => applyDomTranslations(valid));
  }, [applyDomTranslations]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onRequestLang = (e: Event) => {
      const detail = (e as CustomEvent)?.detail;
      if (typeof detail === 'string') {
        const up = detail.toUpperCase() as Language;
        if (SUPPORTED_SET.has(up) && langRef.current !== up) {
          applySetLang(up, false);
        }
      }
    };
    window.addEventListener('rekov-request-lang', onRequestLang as EventListener);
    return () => window.removeEventListener('rekov-request-lang', onRequestLang as EventListener);
  }, [applySetLang]);

  const setLang = (newLang: Language) => {
    applySetLang(newLang, true);
  };

  const t = (key: string, forceLang?: Language) => {
    const activeLang = forceLang || lang;
    return CORE_TRANSLATIONS[activeLang]?.[key] || CORE_TRANSLATIONS.EN[key] || key;
  };

  return (
    <LanguageContext.Provider value={{ lang, setLang, t }}>
      {children}
    </LanguageContext.Provider>
  );
};

export const useLanguage = () => useContext(LanguageContext);
