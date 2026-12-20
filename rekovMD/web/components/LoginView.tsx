import { type FC, type FormEvent, useState } from 'react';
import { ArrowRight, Eye, EyeOff, Lock, ShieldCheck, Stethoscope, UserCog } from 'lucide-react';
import { Spinner } from './Spinner';
import { loginStaff } from '../services/api';
import { saveStaffSession, type AuthLoginResult } from '../services/auth';

interface LoginViewProps {
  onSuccess: (res: AuthLoginResult) => void;
}

export const LoginView: FC<LoginViewProps> = ({ onSuccess }) => {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const submitCredentials = async (u: string, p: string) => {
    setError('');
    setLoading(true);
    try {
      const res = await loginStaff(u, p);
      saveStaffSession(res);
      onSuccess(res);
    } catch (err: any) {
      setError(err?.message || 'Sign-in failed. Verify username and password.');
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    submitCredentials(username, password);
  };

  const handleQuickFill = (u: string, p: string) => {
    setUsername(u);
    setPassword(p);
    submitCredentials(u, p);
  };

  return (
    <div className="rmd-login-wrap">
      <div className="rmd-login-card">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <div className="rmd-brand" aria-label="rekovMD">
            <img src="./panda-logo.png" alt="rekovMD" className="rmd-panda-logo" style={{ height: 32 }} />
            <span>REKOVMD</span>
            <span className="fluid-ui-tag">XTREME · AI</span>
          </div>
          <span className="rmd-badge rmd-badge-crimson">Staff Portal</span>
        </div>

        <div>
          <span className="xtreme-section-label">◈ Clinical Access</span>
          <h1 className="rmd-page-heading" style={{ marginTop: 6, fontSize: 36 }}>
            REKOVMD <em style={{ fontFamily: 'var(--md-font-serif)', fontStyle: 'italic', color: 'var(--md-primary)' }}>PORTAL</em>
          </h1>
          <p className="rmd-muted" style={{ marginTop: 4 }}>
            Doctor consultation desk &amp; receptionist operations workspace.
          </p>
        </div>

        <div>
          <span className="rmd-label">Tester quick access</span>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
            <button
              type="button"
              className="rmd-btn rmd-btn-sm"
              disabled={loading}
              onClick={() => handleQuickFill('rekovm', 'rekovm')}
            >
              <UserCog size={14} strokeWidth={1.6} />
              <span>Manager · rekovm</span>
            </button>
            <button
              type="button"
              className="rmd-btn rmd-btn-sm"
              disabled={loading}
              onClick={() => handleQuickFill('rekovd', 'rekovd')}
            >
              <Stethoscope size={14} strokeWidth={1.6} />
              <span>Doctor · rekovd</span>
            </button>
          </div>
        </div>

        {error && (
          <div role="alert" className="rmd-banner rmd-banner-err">
            <span>[ERR] {error}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div>
            <label htmlFor="rmd-username" className="rmd-label">
              Username
            </label>
            <input
              id="rmd-username"
              type="text"
              className="rmd-input"
              autoComplete="username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="rekovd or rekovm"
              required
            />
          </div>

          <div>
            <label htmlFor="rmd-password" className="rmd-label">
              Password
            </label>
            <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
              <input
                id="rmd-password"
                type={showPassword ? 'text' : 'password'}
                className="rmd-input"
                autoComplete="current-password"
                style={{ paddingRight: 42 }}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter staff password"
                required
              />
              <button
                type="button"
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                onClick={() => setShowPassword((prev) => !prev)}
                className="rmd-icon-btn"
                style={{
                  position: 'absolute',
                  right: 4,
                  width: 30,
                  height: 30,
                  minWidth: 30,
                  minHeight: 30,
                  border: 'none',
                }}
              >
                {showPassword ? <EyeOff size={15} strokeWidth={1.6} /> : <Eye size={15} strokeWidth={1.6} />}
              </button>
            </div>
          </div>

          <button type="submit" disabled={loading} className="rmd-btn rmd-btn-primary" style={{ width: '100%', minHeight: 40 }}>
            {loading ? <Spinner size="sm" label="Authenticating" /> : <Lock size={14} strokeWidth={1.8} />}
            <span>{loading ? 'Authenticating...' : 'Continue'}</span>
            {!loading && <ArrowRight size={14} strokeWidth={1.8} />}
          </button>
        </form>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 11.5, borderTop: '1px solid var(--md-border-subtle)', paddingTop: 12 }} className="rmd-mono rmd-muted">
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <span className="rmd-dot-live" aria-hidden="true" />
            <span>Engine Ready</span>
          </span>
          <span>rmd_doctor · rmd_receptionist</span>
        </div>
      </div>

      <a
        href="/"
        style={{
          marginTop: 18,
          color: 'var(--md-text-secondary)',
          fontSize: 12.5,
          textDecoration: 'none',
        }}
      >
        Open Patient Kiosk (`/`)
      </a>
    </div>
  );
};
