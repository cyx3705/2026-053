import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createReadStream, existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { extname, join, relative, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createMapBaseRuntime } from '../../../2026-052-NomosCore/b-code-底座服务/src/base-runtime.js';
import { createBattleHttp } from '../../b-code-对战视频/host/http.js';
import { BattleFieldClient } from './battle-field-client.js';
import { getBilibiliQrPath, readPublishingSummaries } from './bilibili.js';
import { UnifiedNomosMcp, type RpcRequest } from './mcp-surface.js';
import { COMPUTE, CORE_ROOT, CORE_SCRIPTS, DATA, DEFAULT_PORT, EXPORTS, HOST, ROOT, RUNTIME, WEB } from './paths.js';
import { Tasks } from './tasks.js';
import { readViewerSettings, updateViewerSettings } from './viewer-settings.js';
import { workflowCommands as command } from '../contracts/workflow-commands.js';
import { workflowHandlers } from './workflow-commands.js';

const port = Number(process.env.NOMOS_PORT || DEFAULT_PORT);
const mode = process.env.NOMOS_FRONTLINE === '1' ? 'frontline' : 'full';
const instance = randomUUID();
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw Error('Invalid port');

const url = 'http://127.0.0.1:' + port;
const mapBase = await createMapBaseRuntime({
  instance,
  dataDir: DATA,
  runtimeDir: RUNTIME,
  computeBin: COMPUTE,
  scriptsDir: CORE_SCRIPTS,
});
const battleField = new BattleFieldClient();
const tasks = new Tasks(url);
await tasks.restore();

const mcpSurface = new UnifiedNomosMcp({
  tasks,
  hostUrl: url,
  countryDirectory: async () => mapBase.getCountryDirectory(),
});

const mime: Record<string, string> = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.mp4': 'video/mp4',
  '.nomos': 'text/plain; charset=utf-8',
  '.png': 'image/png',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json',
};

function json(res: ServerResponse, status: number, value: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(value));
}

function file(res: ServerResponse, path: string) {
  if (!existsSync(path)) {
    json(res, 404, { error: 'Data unavailable' });
    return;
  }
  res.setHeader('Content-Type', mime[extname(path)] || 'application/octet-stream');
  const stream = createReadStream(path);
  stream.on('error', e => res.destroy(e));
  stream.pipe(res);
}

async function body(req: IncomingMessage, limit = 1048576) {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw Error('Request body too large');
    chunks.push(c);
  }
  return JSON.parse(Buffer.concat(chunks).toString() || '{}');
}

const battleHttp = createBattleHttp({
  url,
  port,
  live: mcpSurface.live!,
  body,
  json,
  file,
});

function rewriteEngineUrl(u: URL): URL | null {
  const path = u.pathname;
  const exactMap: Record<string, string> = {
    '/combat-country-codes': '/_engine/regions/codes',
    '/combat-countries-detail': '/_engine/regions/detail',
    '/region-sources': '/_engine/regions/sources',
    '/historical-regions/catalog': '/_engine/regions/catalog',
    '/historical-countries': '/_engine/regions/snapshot',
    '/historical-cities/catalog': '/_engine/cities/catalog',
    '/historical-cities': '/_engine/cities/history',
    '/water-field.json': '/_engine/water/descriptor',
    '/water-tiles.bin': '/_engine/water/tiles.bin',
    '/water-coast-index.bin': '/_engine/water/coast-index.bin',
    '/water-coast.bin': '/_engine/water/coast.bin',
    '/water-lines.json': '/_engine/water/lines.json',
    '/water-lines.bin': '/_engine/water/lines.bin',
    '/water-ranks.bin': '/_engine/water/ranks.bin',
    '/water-lakes.bin': '/_engine/water/lakes.bin',
    '/water-lake-ranks.bin': '/_engine/water/lake-ranks.bin',
    '/global-divides.json': '/_engine/divides/index.json',
    '/global-divides.bin': '/_engine/divides/data.bin',
    '/global-cities': '/_engine/cities/global',
    '/europe-cities': '/_engine/cities/europe',
    '/global-field-window/catalog': '/_engine/fields/catalog',
    '/global-field-catalog': '/_engine/fields/catalog',
    '/global-meta': '/_engine/fields/catalog',
    '/global-field-window/overview': '/_engine/tiles/overview.bin',
    '/global-field-window': '/_engine/fields/window',
    '/global-vector-window': '/_engine/vectors/window',
    '/global-tiles/index.json': '/_engine/tiles/index.json',
  };
  if (path === '/combat-countries') {
    const mapped = new URL('/_engine/regions/snapshot', url);
    mapped.searchParams.set('year', '2000');
    mapped.searchParams.set('format', u.searchParams.get('format') === 'bin' ? 'bin' : 'json');
    return mapped;
  }
  if (exactMap[path]) {
    const mapped = new URL(exactMap[path], url);
    mapped.search = u.search;
    return mapped;
  }
  const footprint = /^\/administrative-footprint\/([A-Z]{3})$/.exec(path);
  if (footprint) return new URL(`/_engine/regions/footprint/${footprint[1]}`, url);

  const polygons = /^\/region-polygons\/([A-Z]{3})\/([12])$/.exec(path);
  if (polygons) return new URL(`/_engine/regions/polygons/${polygons[1]}/${polygons[2]}`, url);

  if (path.startsWith('/transport/')) {
    return new URL('/_engine/transport/' + path.slice('/transport/'.length), url);
  }
  if (path.startsWith('/global-fields/')) {
    return new URL('/_engine/fields/' + path.slice('/global-fields/'.length), url);
  }
  if (path.startsWith('/global-tiles/')) {
    const mapped = new URL('/_engine/tiles/' + path.slice('/global-tiles/'.length), url);
    mapped.search = u.search;
    return mapped;
  }
  return null;
}

let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  battleHttp.close();
  await mcpSurface.close().catch(() => {});
  tasks.close();
  battleField.close();
  mapBase.close();
  server.close();
  setTimeout(() => process.exit(process.exitCode || 0), 4500).unref();
  server.closeIdleConnections();
  setTimeout(() => server.closeAllConnections(), 1000).unref();
}

const server = createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  try {
    const u = new URL(req.url || '/', url);
    const path = u.pathname;

    if (mapBase.matches(path)) {
      if (path.startsWith('/api/map/') && req.method === 'POST' && req.headers.origin && req.headers.origin !== url) {
        json(res, 403, { error: 'Origin mismatch' });
        return;
      }
      await mapBase.handle(req, res, u);
      return;
    }

    const aliasedEngine = rewriteEngineUrl(u);
    if (aliasedEngine) {
      await mapBase.handle(req, res, aliasedEngine);
      return;
    }

    if (battleHttp.matches(req.method, path)) {
      await battleHttp.handle(req, res, u);
      return;
    }

    if (path === '/health') {
      json(res, 200, {
        engine: 'Nomos Battle Host',
        version: '1.0.0',
        protocol: 1,
        mode,
        ...battleHttp.health(),
        instance,
        pid: process.pid,
        root: ROOT,
        coreRoot: CORE_ROOT,
        mcp: '/mcp',
        base: mapBase.status(),
        battleField: battleField.status,
      });
      return;
    }

    if (path === '/mcp') {
      if (req.headers.origin && req.headers.origin !== url) throw Error('Origin mismatch');
      if (req.method === 'DELETE') { res.writeHead(204); res.end(); return; }
      if (req.method !== 'POST') { json(res, 405, { error: 'POST required for Streamable HTTP MCP' }); return; }
      const rpcPayload = await body(req, 64 * 1024 * 1024) as RpcRequest;
      const rpcResp = await mcpSurface.handleRpc(rpcPayload);
      if (rpcResp === null) { res.writeHead(202); res.end(); return; }
      json(res, 200, rpcResp);
      return;
    }

    if (path === '/host/stop' && req.method === 'POST') {
      if (req.headers['x-nomos-instance'] !== instance) { json(res, 403, { error: 'Instance mismatch' }); return; }
      json(res, 200, { stopping: true });
      void stop();
      return;
    }

    if (path === '/tasks' && req.method === 'GET') {
      json(res, 200, workflowHandlers[command.taskStatus](tasks));
      return;
    }
    if (path.startsWith('/tasks/') && !path.endsWith('/cancel') && req.method === 'GET') {
      const id = decodeURIComponent(path.slice('/tasks/'.length));
      const item = await workflowHandlers[command.taskStatus](tasks, id);
      if (!item) { json(res, 404, { error: 'Task not found' }); return; }
      json(res, 200, item);
      return;
    }
    if ((path === '/tasks/export' || path === '/tasks/bilibili') && req.method === 'POST') {
      if (req.headers.origin && req.headers.origin !== url) throw Error('Origin mismatch');
      const config = await body(req, 64 * 1024 * 1024);
      const task = workflowHandlers[path === '/tasks/export' ? command.exportVideo : command.publish](tasks, config);
      json(res, 202, task);
      return;
    }
    if (path.startsWith('/tasks/') && path.endsWith('/cancel') && req.method === 'POST') {
      json(res, 200, workflowHandlers[command.cancelTask](tasks, decodeURIComponent(path.split('/')[2])));
      return;
    }
    if (path === '/exports-list' && req.method === 'GET') {
      json(res, 200, await readPublishingSummaries(await workflowHandlers[command.listExports](EXPORTS, false)));
      return;
    }
    if (path === '/bilibili/status' && req.method === 'GET') {
      json(res, 200, await workflowHandlers[command.accountStatus](u.searchParams.get('verify') === '1', u.searchParams.get('account') || undefined));
      return;
    }
    if (path === '/bilibili/qr.png' && req.method === 'GET') {
      const qr = await getBilibiliQrPath();
      if (!qr) { json(res, 404, { error: 'No active QR' }); return; }
      file(res, qr);
      return;
    }
    if (path === '/bilibili/login' && req.method === 'POST') {
      if (req.headers.origin && req.headers.origin !== url) throw Error('Origin mismatch');
      const refresh = u.searchParams.get('refresh') === '1';
      void workflowHandlers[command.login](undefined, undefined, refresh).catch(() => {});
      json(res, 202, await workflowHandlers[command.accountStatus](false));
      return;
    }
    if (path === '/bilibili/logout' && req.method === 'POST') {
      if (req.headers.origin && req.headers.origin !== url) throw Error('Origin mismatch');
      json(res, 200, await workflowHandlers[command.logout](u.searchParams.get('account') || undefined));
      return;
    }

    if (path === '/viewer-settings') {
      if (req.method === 'GET') { json(res, 200, await readViewerSettings()); return; }
      if (req.method === 'POST') {
        if (req.headers.origin && req.headers.origin !== url) throw Error('Origin mismatch');
        const patch = await body(req);
        if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
          json(res, 400, { error: 'Invalid viewer settings' });
          return;
        }
        json(res, 200, await updateViewerSettings(patch, u.searchParams.get('defaults') === '1'));
        return;
      }
    }

    if (req.method !== 'GET') {
      json(res, 405, { error: 'GET required' });
      return;
    }

    if (path === '/frontline-landscape') {
      const abort = new AbortController();
      res.on('close', () => abort.abort());
      const atlas = await battleField.frontlineLandscape(abort.signal);
      if (abort.signal.aborted) return;
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': atlas.length });
      res.end(atlas);
      return;
    }

    if (path === '/compute-frontline-field') {
      const abort = new AbortController();
      res.on('close', () => abort.abort());
      const grid = await battleField.frontlineGrid(Object.fromEntries(u.searchParams), abort.signal);
      if (abort.signal.aborted) return;
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': grid.length });
      res.end(grid);
      return;
    }

    if (path === '/frontline-fractal') {
      json(res, 200, {
        bounds: [-3757032.814272983, 2504688.542848654, 6261721.357121639, 12523442.714243278],
        gridResolution: [512, 512],
        seed: 47,
      });
      return;
    }

    const panelFiles: Record<string, string> = {
      '/control-panel': 'control-panel.html',
      '/control-panel.js': 'control-panel.js',
      '/control-panel.css': 'control-panel.css',
    };
    if (panelFiles[path]) {
      res.setHeader('Content-Security-Policy', "frame-ancestors 'self'");
      file(res, resolve(HOST, 'dist/ui', panelFiles[path]));
      return;
    }

    if (path.startsWith('/exports/')) {
      const rel = decodeURIComponent(path.slice('/exports/'.length));
      const expTarget = resolve(EXPORTS, rel);
      if (relative(EXPORTS, expTarget).startsWith('..')) {
        json(res, 403, { error: 'Invalid export path' });
        return;
      }
      file(res, expTarget);
      return;
    }

    const aliases: Record<string, string> = {
      '/': mode === 'frontline' ? 'frontline.html' : 'index.html',
      '/index.html': mode === 'frontline' ? 'frontline.html' : 'index.html',
      '/frontline-demo': 'frontline.html',
    };
    const mapPage = path === '/' || path === '/index.html';
    const battleRender = u.searchParams.has('render') && (u.searchParams.get('mode') ?? 'battle') === 'battle';
    if (mapPage || path === '/battle-viewer.js' || path === '/frontline-demo' || battleRender) {
      mapBase.prewarm();
    }

    const name = aliases[path] || decodeURIComponent(path.slice(1));
    const target = resolve(WEB, name);
    if (relative(WEB, target).startsWith('..')) {
      json(res, 403, { error: 'Invalid path' });
      return;
    }
    file(res, target);
  } catch (e) {
    console.error('[HTTP error]', req.url, (e as Error).message);
    if (!res.headersSent) {
      const msg = (e as Error).message;
      json(res, msg === 'Superseded' ? 409 : msg.includes('queue') ? 503 : 400, { error: msg });
    } else {
      res.destroy();
    }
  }
});

server.on('error', e => {
  console.error(e);
  process.exitCode = 1;
  void stop();
});

server.listen(port, '127.0.0.1', async () => {
  await mkdir(RUNTIME, { recursive: true });
  await writeFile(join(RUNTIME, 'instance-' + port + '.json'), JSON.stringify({ instance, pid: process.pid, port, root: ROOT }));
  console.log(url);
});

process.on('SIGINT', () => void stop());
process.on('SIGTERM', () => void stop());
process.on('uncaughtException', error => { console.error(error); process.exitCode = 1; void stop(); });
process.on('unhandledRejection', error => { console.error(error); process.exitCode = 1; void stop(); });
