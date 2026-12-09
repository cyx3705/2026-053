import {workflowCommands as command} from '../contracts/workflow-commands.js';
import type {BilibiliPublishConfig,ExportConfig,TaskInfo} from '../contracts/index.js';
import type {Tasks} from './tasks.js';
import {getBilibiliStatus,logoutBilibili,startBilibiliLogin} from './bilibili.js';
import {listExportDirectory} from './export-directory.js';

function taskStatus(tasks:Tasks):TaskInfo[];
function taskStatus(tasks:Tasks,id:string,waitMs?:number):Promise<TaskInfo|undefined>;
function taskStatus(tasks:Tasks,id?:string,waitMs=0){
 return id===undefined?tasks.list():tasks.wait(id,waitMs);
}

// HTTP and MCP normalize their own inputs, then invoke the same host operation.
export const workflowHandlers={
 [command.exportVideo]:(tasks:Tasks,config:ExportConfig)=>tasks.create('export',config),
 [command.publish]:(tasks:Tasks,config:BilibiliPublishConfig)=>tasks.create('bilibili',config),
 [command.taskStatus]:taskStatus,
 [command.cancelTask]:(tasks:Tasks,id:string)=>tasks.cancel(id),
 [command.listExports]:listExportDirectory,
 [command.accountStatus]:getBilibiliStatus,
 [command.login]:startBilibiliLogin,
 [command.logout]:logoutBilibili,
};
