import type {ViewerSettings} from './panel.js';
type Key=keyof ViewerSettings;
export interface Control<K extends string=Key> {key:K;label:string;kind:'check'|'range'|'select'|'number';min?:number;max?:number;step?:number;options?:[string,string][];help?:string;commitOnChange?:boolean}
export const controls:Control[]=[
 {key:'projection',label:'空间投影',kind:'select',options:[['globe','三维球体'],['flat','平面投影']]},
 {key:'globeLighting',label:'球面光照',kind:'select',options:[['studio','制图光照'],['solar','真实晨昏']]},
 {key:'globeAtmosphere',label:'大气光晕',kind:'check'},
 {key:'globePitch',label:'俯仰倾角 (°)',kind:'range',min:0,max:62,step:1},
 {key:'sunLon',label:'太阳经度 (°)',kind:'range',min:-180,max:180,step:1},
 {key:'terrainFractal',label:'地形分形',kind:'check',help:'为山坡和山脊补充细部纹理，极平坦处保持平滑。'},
 {key:'heightOverlay',label:'高度场',kind:'check'},
 {key:'landscapeOverlay',label:'景观场',kind:'check'},
 {key:'economyOverlay',label:'经济场',kind:'check'},
 {key:'boundaryOverlay',label:'边界可能场',kind:'check'},
 {key:'frontfieldOverlay',label:'战线场',kind:'check'},
 {key:'trafficOverlay',label:'交通场',kind:'check',help:'道路数据 © OpenStreetMap contributors'},
 ...([['cities','重要城市'],['combatVisible','交战图层'],['borders','区域场'],['waterOverlay','水系场'],['contourDetail','分形轮廓'],['grid','坐标网格'],['roi','固定积分区域']] as [Key,string][]).map(([key,label])=>({key,label,kind:'check' as const})),
 {key:'regionYear',label:'地图年份',kind:'range',min:0,max:2000,step:1},
 {key:'displayQuality',label:'细节显示精度',kind:'range',min:.5,max:2.5,step:.05,help:'调节输出像素、地形山脉细致度、取样密度和区域场折线的细节档位。'},
 {key:'bendStrength',label:'共享分形波动范围',kind:'range',min:0,max:4,step:.05},
 {key:'fractalIntensity',label:'波动强度',kind:'range',min:0,max:2,step:.05},
 {key:'sourceStrength',label:'源数据参考',kind:'range',min:0,max:1,step:.05,help:'0为纯分形；平缓海岸减弱扰动，破碎海岸保留曲折。'},
 {key:'phaseShift',label:'相图景观偏移',kind:'range',min:-.5,max:.5,step:.01},
 {key:'frontSpeed',label:'交战播放速度',kind:'range',min:.5,max:2,step:.05},
 {key:'frontFieldStrength',label:'战线场强度',kind:'range',min:0,max:2.5,step:.05,commitOnChange:true},
 {key:'frontSurgeKm',label:'最大涌动距离',kind:'range',min:0,max:101,step:1,commitOnChange:true,help:'温度在半个振荡周期内造成的最大地面行程。0 公里关闭涌动，最右端不限。'},
 {key:'frontTemperature',label:'战线温度',kind:'range',min:0,max:5,step:.1},
 {key:'frontGlowStyle',label:'战线发光样式',kind:'select',options:[['1','熔金锋刃'],['2','余烬环境光'],['3','铜版墨金'],['4','阵营光谱'],['5','定向激波']]},
 {key:'situationBoxStyle',label:'事件标注样式',kind:'select',options:[['1','铜版羊皮札记'],['2','玄墨烫金战报'],['3','折角军邮铭牌'],['4','磨砂战术微标']]},
 {key:'arrows',label:'交战箭头',kind:'check'},
 {key:'frontLayer',label:'战线场显示',kind:'select',options:[['control','三层控制区'],['evidence','综合吸引场'],['river','河流吸引场'],['divide','分水岭吸引场'],['city','城市吸引场'],['mobility','机动率（亮色更快）'],['speed','速度诊断（探针）']]}
];
