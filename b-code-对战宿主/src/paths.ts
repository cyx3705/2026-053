import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
export const CORE_ROOT = resolve(process.env.NOMOS_CORE_DIR || resolve(ROOT, '../2026-052-NomosCore'));
export const HOST = resolve(ROOT, 'b-code-对战宿主');
export const WEB = resolve(HOST, 'web-dist');
export const DATA = resolve(process.env.NOMOS_DATA_DIR || resolve(ROOT, 'b-Data'));
export const COMPUTE = resolve(CORE_ROOT, 'b-code-内核/build/NomosCompute.exe');
export const LAUNCHER = resolve(CORE_ROOT, 'b-code-内核/build/NomosHost.exe');
export const CORE_SCRIPTS = resolve(CORE_ROOT, 'b-code-底座服务/scripts');
export const BATTLE_FIELD_BIN = resolve(ROOT, 'b-code-求解器/build/NomosBattleField.exe');
export const RUNTIME = resolve(process.env.NOMOS_RUNTIME_DIR || resolve(HOST, 'runtime'));
export const EXPORTS = resolve(ROOT, 'z-剧本与视频导出');
export const BGM = resolve(ROOT, 'z-BGM');
export const DEFAULT_PORT = Number(process.env.NOMOS_PORT || 8053);
