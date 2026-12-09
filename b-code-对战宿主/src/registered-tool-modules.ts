import type {ToolModule} from '../contracts/tool-sdk.js';
import battle from '../../b-code-对战视频/host/tool-module.js';
import host from './host-tool-module.js';
import {createToolRegistry} from './tool-registry.js';

/** The sole composition point for tool modules. */
export const registeredToolModules:ToolModule[]=[host,battle];
export const toolRegistry=createToolRegistry(registeredToolModules);
