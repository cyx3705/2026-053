import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '../..');
const CODE_DIRS = ['b-code-求解器', 'b-code-对战视频', 'b-code-对战宿主'];
const SOURCE_EXT = new Set(['.ts', '.tsx', '.js', '.mjs', '.cjs', '.cpp', '.hpp', '.cu', '.py', '.ps1', '.html', '.css', '.json']);
const EXCLUDE_DIRS = new Set(['build', 'dist', 'web-dist', 'runtime', 'node_modules', '__pycache__', 'tests']);

async function walkSourceFiles(dir) {
  const out = [];
  if (!existsSync(dir)) return out;
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (EXCLUDE_DIRS.has(entry.name)) continue;
      out.push(...await walkSourceFiles(join(dir, entry.name)));
    } else {
      const dot = entry.name.lastIndexOf('.');
      if (dot >= 0 && SOURCE_EXT.has(entry.name.slice(dot))) {
        out.push(join(dir, entry.name));
      }
    }
  }
  return out;
}

test('zero legacy 2026-047-Nomos and experiment tokens across battle source layers', async () => {
  const forbidden = [
    '2026-047-Nomos',
    'BoundaryExperiment',
    'BoundaryLibrary',
    'EuropeMediterranean',
    'NomosExperiment',
    'b-code-工作流宿主',
  ];
  for (const dirName of CODE_DIRS) {
    const files = await walkSourceFiles(join(ROOT, dirName));
    for (const file of files) {
      const text = await readFile(file, 'utf8');
      for (const token of forbidden) {
        assert.equal(
          text.includes(token),
          false,
          `Forbidden legacy token "${token}" found in ${file}`,
        );
      }
    }
  }
});

test('no duplicated NomosCore engine sources inside 2026-053-NomosBattle', () => {
  const mustNotExist = [
    'b-code-对战宿主/viewer/gpu.ts',
    'b-code-对战宿主/viewer/globe.ts',
    'b-code-对战宿主/src/base-runtime.ts',
    'b-code-对战宿主/src/map-service.ts',
    'b-code-求解器/src/engine.cpp',
    'b-code-求解器/build/NomosCompute.exe',
  ];
  for (const rel of mustNotExist) {
    assert.equal(existsSync(join(ROOT, rel)), false, `Core duplicate must not exist: ${rel}`);
  }
});

test('manifest activeRoots match visible a-/b-/z- directories', async () => {
  const manifest = JSON.parse(await readFile(join(ROOT, 'project.manifest.json'), 'utf8'));
  const entries = (await readdir(ROOT, { withFileTypes: true }))
    .filter(e => (e.isDirectory() || e.isSymbolicLink()) && /^(a-|b-|z-)/.test(e.name))
    .map(e => e.name)
    .sort();
  assert.deepEqual([...manifest.paths.activeRoots].sort(), entries);
});
