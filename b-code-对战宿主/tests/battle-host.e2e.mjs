import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { build } from 'esbuild';
import { chromium } from 'playwright';

const ROOT = resolve(import.meta.dirname, '../..');
const SERVER_JS = resolve(ROOT, 'b-code-对战宿主/dist/server.js');

async function freePort() {
  const srv = createServer();
  srv.listen(0, '127.0.0.1');
  await once(srv, 'listening');
  const { port } = srv.address();
  await new Promise(r => srv.close(r));
  return port;
}

test('NomosBattle host e2e: base runtime, battle solvers, engine routes, and MCP', { timeout: 60000 }, async t => {
  const port = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const runtimeDir = await mkdtemp(resolve(tmpdir(), 'nomos-battle-e2e-'));

  const proc = spawn(process.execPath, [SERVER_JS], {
    cwd: ROOT,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      NOMOS_PORT: String(port),
      NOMOS_RUNTIME_DIR: runtimeDir,
    },
  });

  let stderr = '';
  proc.stderr.on('data', chunk => { stderr += chunk.toString(); });
  t.after(async () => {
    if (proc.exitCode === null && proc.signalCode === null) proc.kill();
    await rm(runtimeDir, { recursive: true, force: true, maxRetries: 5 });
  });

  let health;
  for (let i = 0; i < 100; i++) {
    if (proc.exitCode !== null) assert.fail(`Server exited early (${proc.exitCode}): ${stderr}`);
    const r = await fetch(`${baseUrl}/health`, { signal: AbortSignal.timeout(500) }).catch(() => null);
    if (r?.ok) { health = await r.json(); break; }
    await new Promise(r => setTimeout(r, 100));
  }
  assert.ok(health, `Host did not become healthy: ${stderr}`);
  assert.equal(health.engine, 'Nomos Battle Host');
  assert.ok(health.instance);
  assert.ok(health.base);
  assert.ok(health.battleField);

  // Battle native field endpoints (b-code-求解器/NomosBattleField.exe)
  const landscapeRes = await fetch(`${baseUrl}/frontline-landscape`);
  assert.equal(landscapeRes.status, 200);
  const landscapeBuf = new Uint8Array(await landscapeRes.arrayBuffer());
  assert.equal(landscapeBuf.byteLength, 128 * 64);

  const gridRes = await fetch(`${baseUrl}/compute-frontline-field?x0=500000&y0=5800000&x1=1500000&y1=6800000&width=32&height=32`);
  assert.equal(gridRes.status, 200);
  const gridBuf = await gridRes.arrayBuffer();
  assert.equal(gridBuf.byteLength, 32 * 32 * 4);
  const gridFloats = new Float32Array(gridBuf);
  assert.ok(gridFloats.every(Number.isFinite));

  // Core engine routes used by Battle
  const codesRes = await fetch(`${baseUrl}/_engine/regions/codes`);
  assert.equal(codesRes.status, 200);
  const codesJson = await codesRes.json();
  assert.ok(codesJson.countryCodes && typeof codesJson.countryCodes === 'object' && Object.keys(codesJson.countryCodes).length > 50);

  const fpRes = await fetch(`${baseUrl}/_engine/regions/footprint/DEU`);
  assert.equal(fpRes.status, 200);
  const fpJson = await fpRes.json();
  assert.ok(fpJson);

  const polyRes = await fetch(`${baseUrl}/_engine/regions/polygons/DEU/1`);
  assert.equal(polyRes.status, 200);
  const polyJson = await polyRes.json();
  assert.ok(Array.isArray(polyJson.features) && polyJson.features.length > 0);

  for (const path of ['/combat-country-codes', '/administrative-footprint/DEU', '/region-polygons/DEU/1', '/frontline-trajectory', '/frontline-demo', '/frontline.html', '/frontline-page.js', '/frontline-terrain.png']) {
    const response = await fetch(baseUrl + path);
    assert.equal(response.status, 404, path);
  }

  const catalogRes = await fetch(`${baseUrl}/api/map/catalog`);
  assert.equal(catalogRes.status, 200);
  const catalog = await catalogRes.json();
  assert.equal(catalog.fields.height, true);
  assert.equal(catalog.fields.water, true);

  const cities2000Res = await fetch(`${baseUrl}/_engine/cities/history?year=2000`);
  assert.equal(cities2000Res.status, 200);
  const cities2000 = await cities2000Res.json();
  assert.equal(cities2000.year, 2000);
  assert.ok(cities2000.cities.some(city => city.name === 'Thessaloniki'));
  assert.ok(cities2000.cities.some(city => city.name === 'Tokyo' && Number.isFinite(city.x) && Number.isFinite(city.y)));
  for (const path of ['/_engine/cities/europe', '/_engine/cities/global']) {
    assert.equal((await fetch(baseUrl + path)).status, 404, path);
  }

  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const mapCatalog = page.waitForResponse(response => response.url() === cities2000Res.url && response.ok());
    await page.goto(baseUrl);
    await page.waitForFunction(() => Boolean(window.nomos));
    await page.evaluate(() => window.nomos.execute({ kind: 'setting', key: 'cities', value: true }));
    const mapCities = await (await mapCatalog).json();

    const lookupBundle = await build({
      stdin: {
        resolveDir: ROOT,
        contents: `
          export { loadStaticBattleAssets } from './b-code-对战视频/viewer/battle-compiler-runtime.ts';
          export { resolveTargetCity } from './b-code-对战视频/viewer/battle-orders.ts';
        `,
      },
      bundle: true, format: 'esm', platform: 'node', packages: 'external', write: false,
    });
    const moduleUrl = 'data:text/javascript;base64,' + Buffer.from(lookupBundle.outputFiles[0].contents).toString('base64');
    const { loadStaticBattleAssets, resolveTargetCity } = await import(moduleUrl);
    const directorAssets = await loadStaticBattleAssets((path, options) => fetch(baseUrl + path, options));
    const picked = mapCities.cities.find(city => city.name === 'Thessaloniki');
    const resolved = resolveTargetCity(picked.name, directorAssets.cities);
    assert.deepEqual([resolved.name, resolved.x, resolved.y], [picked.name, picked.x, picked.y]);
  } finally {
    await browser.close();
  }

  const fieldCatRes = await fetch(`${baseUrl}/_engine/fields/catalog`);
  assert.equal(fieldCatRes.status, 200);

  const transportRes = await fetch(`${baseUrl}/_engine/transport/latest.json`);
  assert.equal(transportRes.status, 200);

  // Battle HTTP & worker routing
  const solverRes = await fetch(`${baseUrl}/frontline-solver.js`, { redirect: 'manual' });
  assert.equal(solverRes.status, 307);

  const liveRes = await fetch(`${baseUrl}/live/state`);
  assert.equal(liveRes.status, 200);

  // Static pages & workflow endpoints
  for (const path of ['/', '/control-panel', '/tasks', '/viewer-settings', '/frontline-fractal']) {
    const r = await fetch(`${baseUrl}${path}`);
    assert.equal(r.status, 200, `${path} failed`);
  }

  // MCP JSON-RPC initialize & tools/list
  const initRes = await fetch(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
  });
  assert.equal(initRes.status, 200);

  const listRes = await fetch(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
  });
  assert.equal(listRes.status, 200);
  const listJson = await listRes.json();
  const toolNames = new Set((listJson.result?.tools ?? []).map(t => t.name));
  for (const required of ['nomos_battle', 'nomos_compile_video', 'nomos_generate_cover', 'nomos_publish_bilibili', 'nomos_system_status']) {
    assert.ok(toolNames.has(required), `Missing MCP tool ${required}`);
  }

  // Clean shutdown via /host/stop
  const exited = once(proc, 'exit');
  const stopRes = await fetch(`${baseUrl}/host/stop`, {
    method: 'POST',
    headers: { 'X-Nomos-Instance': health.instance },
  });
  assert.equal(stopRes.status, 200);
  const [code] = await exited;
  assert.equal(code, 0);
});
