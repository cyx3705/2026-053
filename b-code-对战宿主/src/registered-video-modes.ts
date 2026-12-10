import {battleVideoMode} from '../../b-code-对战视频/host/video-mode.js';
import type {VideoHostMode} from './video-mode-host.js';

export const defaultVideoModeId=battleVideoMode.id;
export const registeredModes:ReadonlyMap<string,VideoHostMode>=new Map([[battleVideoMode.id,battleVideoMode]]);
