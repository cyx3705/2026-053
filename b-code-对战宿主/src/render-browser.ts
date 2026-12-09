import {chromium} from 'playwright';
export type {Browser,JSHandle,Page} from 'playwright';

export function launchRenderBrowser(args:string[]){
 return chromium.launch({headless:true,args});
}
