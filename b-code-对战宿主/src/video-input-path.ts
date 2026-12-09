import {existsSync} from 'node:fs';
import {resolve} from 'node:path';
import {ROOT} from './paths.js';

export function isVideoFileInput(value:unknown):value is string{
 if(typeof value!=='string'||!value.trim())return false;
 return !/^(?:[#{@]|battle(?:\s|$)|param(?:\s|$))/.test(value.trimStart());
}

export function resolveInputPath(input:string,base=ROOT){
 const candidate=resolve(base,input);
 if(existsSync(candidate))return candidate;
 if(base===ROOT&&existsSync(resolve(input)))return resolve(input);
 return candidate;
}
