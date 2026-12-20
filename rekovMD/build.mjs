import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild';

export const ROOT_DIR = path.dirname(fileURLToPath(import.meta.url));
export const WEB_DIR = path.join(ROOT_DIR, 'web');
export const DIST_DIR = path.join(ROOT_DIR, 'dist');
export const DEV_PROXY_PREFIXES = ['/api/', '/receipt', '/mobile-form'];

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.map': 'application/json; charset=utf-8',
};

function copyHtmlShell() {
  const srcHtml = path.join(WEB_DIR, 'index.html');
  const dstHtml = path.join(DIST_DIR, 'index.html');
  if (fs.existsSync(srcHtml)) {
    fs.mkdirSync(DIST_DIR, { recursive: true });
    fs.copyFileSync(srcHtml, dstHtml);
  }
  const assetsDir = path.join(WEB_DIR, 'assets');
  if (fs.existsSync(assetsDir)) {
    for (const fileName of fs.readdirSync(assetsDir)) {
      const srcAsset = path.join(assetsDir, fileName);
      if (fs.statSync(srcAsset).isFile()) {
        fs.copyFileSync(srcAsset, path.join(DIST_DIR, fileName));
      }
    }
  }
}

export function getBuildOptions({ serve = false } = {}) {
  return {
    entryPoints: [path.join(WEB_DIR, 'main.tsx')],
    bundle: true,
    outdir: DIST_DIR,
    entryNames: 'app',
    format: 'esm',
    platform: 'browser',
    target: ['es2020'],
    jsx: 'automatic',
    sourcemap: serve,
    minify: !serve,
    logLevel: 'info',
    define: {
      'process.env.NODE_ENV': JSON.stringify(serve ? 'development' : 'production'),
    },
  };
}

export async function buildBundle({ serve = false } = {}) {
  fs.mkdirSync(DIST_DIR, { recursive: true });
  const opts = getBuildOptions({ serve });
  if (!serve) {
    const result = await esbuild.build(opts);
    copyHtmlShell();
    return result;
  }

  const ctx = await esbuild.context(opts);
  await ctx.rebuild();
  copyHtmlShell();
  await ctx.watch();

  const port = Number(process.env.REKOVMD_PORT || 3005);
  const apiOrigin = new URL(process.env.REKOV_API_ORIGIN || 'http://127.0.0.1:3000');

  const server = http.createServer((req, res) => {
    const rawUrl = req.url || '/';
    const urlPath = rawUrl.split('?')[0] || '/';

    if (DEV_PROXY_PREFIXES.some((prefix) => urlPath === prefix.replace(/\/$/, '') || urlPath.startsWith(prefix))) {
      const proxyReq = http.request(
        {
          hostname: apiOrigin.hostname,
          port: apiOrigin.port || 80,
          path: rawUrl,
          method: req.method,
          headers: { ...req.headers, host: apiOrigin.host },
        },
        (proxyRes) => {
          res.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
          proxyRes.pipe(res, { end: true });
        },
      );
      proxyReq.on('error', (err) => {
        res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ detail: `rekovMD dev proxy error: ${err.message}` }));
      });
      req.pipe(proxyReq, { end: true });
      return;
    }

    const cleanRel = urlPath === '/' || urlPath === '/rekovmd' || urlPath === '/rekovmd/'
      ? 'index.html'
      : urlPath.replace(/^\/rekovmd\//, '').replace(/^\/+/, '');
    const safeResolved = path.resolve(DIST_DIR, cleanRel);
    if (!safeResolved.startsWith(path.resolve(DIST_DIR))) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }

    let targetFile = safeResolved;
    if (!fs.existsSync(targetFile) || fs.statSync(targetFile).isDirectory()) {
      if (path.extname(cleanRel)) {
        res.writeHead(404);
        res.end('Asset not found');
        return;
      }
      targetFile = path.join(DIST_DIR, 'index.html');
    }

    const ext = path.extname(targetFile).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
    fs.createReadStream(targetFile).pipe(res);
  });

  server.listen(port, '127.0.0.1', () => {
    console.log(`[rekovMD] Dev server listening on http://127.0.0.1:${port}/ (proxying ${DEV_PROXY_PREFIXES.join(', ')} -> ${apiOrigin.origin})`);
  });

  return { ctx, server };
}

const isEntrypoint = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isEntrypoint) {
  const serve = process.argv.includes('--serve');
  buildBundle({ serve }).catch((err) => {
    console.error('[rekovMD] Build failed:', err);
    process.exit(1);
  });
}
