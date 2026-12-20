import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('rekovMD package.json defines React 18 and esbuild without Next.js or Vite', () => {
  const pkgPath = path.join(ROOT, 'package.json');
  assert.equal(fs.existsSync(pkgPath), true, 'rekovMD/package.json must exist');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  assert.equal(pkg.name, 'rekovmd');
  assert.equal(pkg.dependencies?.react, '^18.3.1');
  assert.equal(pkg.dependencies?.['react-dom'], '^18.3.1');
  assert.ok(pkg.devDependencies?.esbuild, 'esbuild must be in devDependencies');
  for (const forbidden of ['next', 'vite', 'tailwindcss']) {
    assert.equal(pkg.dependencies?.[forbidden], undefined, `must not depend on ${forbidden}`);
    assert.equal(pkg.devDependencies?.[forbidden], undefined, `must not devDepend on ${forbidden}`);
  }
});

test('rekovMD tsconfig.json has zero rekoviu coupling', () => {
  const tsPath = path.join(ROOT, 'tsconfig.json');
  assert.equal(fs.existsSync(tsPath), true, 'rekovMD/tsconfig.json must exist');
  const raw = fs.readFileSync(tsPath, 'utf8');
  assert.equal(raw.includes('rekoviu'), false, 'tsconfig.json must not reference rekoviu');
  const cfg = JSON.parse(raw);
  assert.equal(cfg.compilerOptions?.noEmit, true);
  assert.equal(cfg.compilerOptions?.jsx, 'react-jsx');
});

test('rekovMD build.mjs configures proxy prefixes and emits dist assets', async () => {
  const buildPath = path.join(ROOT, 'build.mjs');
  assert.equal(fs.existsSync(buildPath), true, 'rekovMD/build.mjs must exist');
  const mod = await import(`file://${buildPath.replace(/\\/g, '/')}`);
  assert.ok(Array.isArray(mod.DEV_PROXY_PREFIXES), 'DEV_PROXY_PREFIXES must be exported');
  for (const prefix of ['/api/', '/receipt', '/mobile-form']) {
    assert.equal(mod.DEV_PROXY_PREFIXES.includes(prefix), true, `missing proxy prefix ${prefix}`);
  }
  await mod.buildBundle({ serve: false });
  for (const outName of ['index.html', 'app.js', 'app.css']) {
    assert.equal(fs.existsSync(path.join(ROOT, 'dist', outName)), true, `dist/${outName} must be emitted`);
  }
});
