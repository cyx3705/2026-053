import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { build } from 'esbuild';
import { readdir, mkdir, copyFile, readFile, writeFile } from 'node:fs/promises';
import { resolve, relative, sep } from 'node:path';

const host = import.meta.dirname;
const root = resolve(host, '..');
const coreRoot = resolve(process.env.NOMOS_CORE_DIR || resolve(root, '../2026-052-NomosCore'));
const coreMapSrc = resolve(coreRoot, 'b-code-图引擎/src');
const coreServiceSrc = resolve(coreRoot, 'b-code-底座服务/src');
const battleViewer = resolve(root, 'b-code-对战视频/viewer');
const solverRoot = resolve(root, 'b-code-求解器');
const webOut = resolve(host, 'web-dist');

const cudaInputs = await Promise.all([
  'src/frontline_cuda.cu',
  'src/frontline_frame.hpp',
  'include/thread_pool.hpp',
  'Build-Cuda.ps1',
].map(name => readFile(resolve(solverRoot, name))));
const cudaHash = createHash('sha256').update(Buffer.concat(cudaInputs)).digest('hex');

if (process.platform === 'win32' && process.env.NOMOS_FRONT_SOLVER !== 'cpu') {
  execFileSync(
    'powershell.exe',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', resolve(solverRoot, 'Build-Cuda.ps1'), '-IfNeeded'],
    { stdio: 'inherit', windowsHide: true },
  );
}

await mkdir(webOut, { recursive: true });
for (const name of await readdir(resolve(host, 'viewer/public'))) {
  await copyFile(resolve(host, 'viewer/public', name), resolve(webOut, name));
}

await mkdir(resolve(host, 'dist/ui'), { recursive: true });
for (const name of await readdir(resolve(host, 'ui/public'))) {
  await copyFile(resolve(host, 'ui/public', name), resolve(host, 'dist/ui', name));
}
await build({
  entryPoints: [resolve(host, 'ui/control-panel.ts')],
  outdir: resolve(host, 'dist/ui'),
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2022',
  sourcemap: true,
});

const browserOptions = {
  outdir: webOut,
  bundle: true,
  format: 'esm',
  target: 'es2022',
  sourcemap: true,
  define: {
    NOMOS_MAPLAB_LOGO: JSON.stringify('data:image/svg+xml;base64,' +
      (await readFile(resolve(coreRoot, 'z-MapLab账号/logo.svg'))).toString('base64')),
  },
};
const split = await build({
  ...browserOptions,
  metafile: true,
  splitting: true,
  chunkNames: 'chunks/[name]-[hash]',
  entryPoints: {
    main: resolve(host, 'viewer/main.ts'),
    'battle-viewer': resolve(battleViewer, 'entry.ts'),
  },
});

const outputName = p => relative(browserOptions.outdir, resolve(p)).split(sep).join('/');
const graph = split.metafile.outputs;
const renderBundles = {};
for (const [entry, output] of Object.entries(graph)) {
  if (!output.entryPoint) continue;
  const reachable = new Set();
  function visit(path) {
    for (const dependency of graph[path].imports) {
      if (dependency.external || !graph[dependency.path] || reachable.has(dependency.path)) continue;
      if (
        dependency.kind === 'dynamic-import' &&
        graph[dependency.path].entryPoint &&
        !outputName(dependency.path).startsWith('chunks/')
      ) {
        continue;
      }
      reachable.add(dependency.path);
      visit(dependency.path);
    }
  }
  visit(entry);
  reachable.delete(entry);
  renderBundles[outputName(entry)] = Array.from(reachable, outputName).sort();
}
await writeFile(resolve(webOut, 'render-bundles.json'), JSON.stringify(renderBundles), 'utf8');

// Browser workers & standalone solver scripts (Core workers + Battle workers)
const browserEntries = Object.fromEntries([
  ...['coastline-worker', 'water-worker', 'region-worker', 'line-render-worker', 'field-worker', 'country-pack-worker', 'terrain-upscaler']
    .map(n => [n, resolve(coreMapSrc, n + '.ts')]),
  ...['combat-countries-worker', 'frontline-worker', 'frontline-export-worker']
    .map(n => [n, resolve(battleViewer, n + '.ts')]),
  ['record-worker', resolve(host, 'viewer/record-worker.ts')],
]);
await build({ ...browserOptions, entryPoints: browserEntries });

// Base Node workers required by createMapBaseRuntime
await mkdir(resolve(host, 'dist/base'), { recursive: true });
await build({
  entryPoints: {
    'coast-index-worker': resolve(coreServiceSrc, 'coast-index-worker.ts'),
    'map-geometry-worker': resolve(coreServiceSrc, 'map-geometry-worker.ts'),
  },
  outdir: resolve(host, 'dist/base'),
  bundle: true,
  packages: 'external',
  platform: 'node',
  format: 'esm',
  target: 'node24',
  sourcemap: true,
});

// Battle host Node entries
const nodeEntries = Object.fromEntries(
  ['server', 'cli', 'export', 'mcp', 'cuda-worker'].map(n => [
    n,
    n === 'cuda-worker' ? resolve(root, 'b-code-对战视频/host/cuda-worker.ts') : resolve(host, 'src', n + '.ts'),
  ]),
);
await build({
  entryPoints: nodeEntries,
  outdir: resolve(host, 'dist'),
  bundle: true,
  packages: 'external',
  platform: 'node',
  format: 'esm',
  target: 'node24',
  define: { NOMOS_CUDA_FILENAME: JSON.stringify('frontline-cuda-' + cudaHash + '.node') },
  sourcemap: true,
});
