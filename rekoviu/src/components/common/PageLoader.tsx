'use client';

import { useEffect } from 'react';

export function PageLoader() {
  useEffect(() => {
    const dismiss = () => {
      const el = document.getElementById('loader');
      if (el) el.classList.add('done');
    };
    const timer = setTimeout(dismiss, 180);
    return () => clearTimeout(timer);
  }, []);

  return (
    <div id="loader">
      <div className="loader-logo">MediVERSE</div>
      <div className="loader-bar-wrap">
        <div className="loader-bar"></div>
      </div>
    </div>
  );
}
