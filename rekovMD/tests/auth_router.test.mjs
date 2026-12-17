import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const AUTH_TS = path.join(ROOT, 'web', 'services', 'auth.ts');

async function loadAuthMod() {
  const built = await esbuild.build({
    entryPoints: [AUTH_TS],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'browser',
    target: 'es2020',
  });
  const code = built.outputFiles[0].text;
  const b64 = Buffer.from(code, 'utf8').toString('base64');
  return import(`data:text/javascript;base64,${b64}`);
}

test('resolveHashRoute redirects unauthenticated or empty sessions to #/login', async () => {
  const mod = await loadAuthMod();
  assert.equal(mod.resolveHashRoute('', null), '#/login');
  assert.equal(mod.resolveHashRoute('#/doctor-desk', null), '#/login');
  assert.equal(mod.resolveHashRoute('#/receptionist', null), '#/login');
  assert.equal(
    mod.resolveHashRoute('#/doctor-desk', { token: '', role: 'DOCTOR', userId: 'doc_5', userName: 'Tester' }),
    '#/login',
  );
  assert.equal(
    mod.resolveHashRoute('#/doctor-desk', { token: 'tok123', role: 'INVALID', userId: 'x', userName: 'x' }),
    '#/login',
  );
});

test('resolveHashRoute enforces role desk isolation and redirects #/login when signed in', async () => {
  const mod = await loadAuthMod();
  const docSession = { token: 'tok_doc', role: 'DOCTOR', userId: 'doc_5', userName: 'Dr. Rekov Tester' };
  const recSession = { token: 'tok_rec', role: 'RECEPTIONIST', userId: 'rec_5', userName: 'Rekov Manager Tester' };

  assert.equal(mod.resolveHashRoute('#/login', docSession), '#/doctor-desk');
  assert.equal(mod.resolveHashRoute('#/receptionist', docSession), '#/doctor-desk');
  assert.equal(mod.resolveHashRoute('#/doctor-desk', docSession), '#/doctor-desk');

  assert.equal(mod.resolveHashRoute('#/login', recSession), '#/receptionist');
  assert.equal(mod.resolveHashRoute('#/doctor-desk', recSession), '#/receptionist');
  assert.equal(mod.resolveHashRoute('#/receptionist', recSession), '#/receptionist');
});

test('saveStaffSession, clearStaffSession, and getStaffHeaders sync localStorage cleanly', async () => {
  const mod = await loadAuthMod();
  const store = new Map();
  globalThis.window = {
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    },
    dispatchEvent: () => true,
  };
  globalThis.Event = class MockEvent {
    constructor(type) {
      this.type = type;
    }
  };

  try {
    const saved = mod.saveStaffSession({
      token: 'hextoken1234',
      role: 'RECEPTIONIST',
      user_id: 'rec_5',
      name: 'Rekov Manager Tester',
    });
    assert.equal(saved.role, 'RECEPTIONIST');
    assert.equal(mod.readStaffSession()?.userId, 'rec_5');
    assert.deepEqual(mod.getStaffHeaders({ 'Content-Type': 'application/json' }), {
      'Content-Type': 'application/json',
      'X-Staff-Role': 'RECEPTIONIST',
      Authorization: 'Bearer hextoken1234',
    });

    mod.clearStaffSession();
    assert.equal(mod.readStaffSession(), null);
    assert.deepEqual(mod.getStaffHeaders(), {});
  } finally {
    delete globalThis.window;
    delete globalThis.Event;
  }
});
