import type {ViewerAction,PanelPage} from '../contracts/panel.js';
export const actionLabels:Record<ViewerAction,string>={reset:'回到初始视野',viewGlobe:'全球轨道',viewEurope:'欧洲轨道',alignNorth:'回正北向',view1:'1×',view100:'100×',view10000:'10,000×',frontPlay:'播放',frontDeclareWar:'开战',frontRecord:'开始录制',frontReset:'重置交战',frontFocus:'定位交战区',frontOverview:'交战全景',frontLeave:'结束交战 · 恢复国界',frontSave:'下载时间指令JSON',frontSaveScript:'下载战局代码 (.nomos)'};
export const pages:[PanelPage,string][]=[['home','主界面'],['battleTools','工具目录'],['data','数据显示'],['about','简介与说明书']];
