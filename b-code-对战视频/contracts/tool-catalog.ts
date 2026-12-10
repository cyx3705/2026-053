import {battleToolGroups} from './tool-groups.js';

// IDs refer to controls or contextual map operations exposed by the battle viewer.
// The module registry also uses these descriptions for the control panel and MCP directory.
type Tool = readonly [id:string, name:string, instructions:string, contextual?:true];
export const battleToolCatalog: Record<keyof typeof battleToolGroups, {tab:string; tools:Tool[]}> = {
 scene:{tab:'播放与场景',tools:[
  ['load','载入场景','选择一个剧本，有同名 .assets.json 附件时一起选入。'],
  ['live','共享推演','加入宿主的共享战局，再点一次返回本地地图。'],
 ]},
 playback:{tab:'播放与场景',tools:[
  ['record','开始 / 结束录制','未开战即可在播放与场景启动录制并固定初始镜头，录制期间可随时在外交系统开战。'],
  ['frontPlay','播放 / 暂停','已有录制时间轴、剧本或战局时切换播放状态。'],
  ['frontSpeed','交战播放速度','在 0.5× 到 2× 之间调节；共享战局使用同一倍速。'],
  ['seek','交战时间','拖动时间轴回看，从选定时刻继续播放。'],
  ['frontReset','重置交战','回到当前战局起点。'],
  ['frontLeave','结束交战','结束本地交战；共享模式下退出当前推演。'],

 ]},
 output:{tab:'播放与场景',tools:[
  ['export','导出视频','载入战局后，按当前剧本生成 MP4。'],
  ['bili','存 B 站草稿','导出成功后，将本次视频保存到已登录账号的草稿。'],
 ]},
 orders:{tab:'战线控制',tools:[
  ['single','战线控制','右键选择红方或蓝方，左键点击一次目标即可画箭头。Esc 退出绘制。'],
  ['front','全线推进','点选己方区域，沿当前战线分散选点。'],
  ['pincer','钳形合围','点击目标一方的地图位置，下达合围指令。'],
  ['spearhead','纵深闪击','在地图上拖出突击方向。'],
  ['fortify','筑垒防线','沿己方区域拖出折线，形成多段防线。'],
  ['city','城市进攻','开战后点击城市名称或圆点，下达分阶段进攻。'],
 ]},
 field:{tab:'战线控制',tools:[
  ['frontFocus','定位交战区','将镜头移至当前战区。'],
  ['frontFieldStrength','战线场强度','调节地理场对战线的影响强度。'],
  ['frontSurgeKm','最大涌动距离','设置温度在半个振荡周期内造成的最大地面行程。'],
  ['temperature','战线温度','分别拖动下限和上限，调整战线温度区间。'],
 ]},
 fractal:{tab:'战线样式',tools:[
  ['frontGlowStyle','战线发光样式','在熔金锋刃、余烬环境光、铜版墨金、阵营光谱与定向激波之间切换前沿发光方案，需要 WebGL。'],
  ['situationBoxStyle','事件标注样式','在铜版羊皮札记、玄墨烫金战报、折角军邮铭牌与磨砂战术微标之间切换战线与外交事件的地图文本框样式，需要 WebGL。'],
  ['bendStrength','波动范围','调整轮廓的位移范围。'],
  ['fractalIntensity','波动强度','调整细部曲折的强弱。'],
  ['sourceStrength','源数据参考','调整地理数据对轮廓形态的影响比例。'],
 ]},
 diplomacy:{tab:'外交系统',tools:[
  ['warStart','开战','红蓝双方各选好至少一国后在外交系统单独开战；若已在战前录制中，将自当前录制时刻正式进入交战。'],
  ['faction','联盟编组、入盟与改盟','开战前编排红蓝名单。交战中可一次指定多个国家的目标阵营，同一时刻生效。',true],
  ['peace','单独媾和 / 投降','右键参战国发起停战草案，确认后生效。',true],
  ['armistice','停战仲裁','交战期间冻结战局，打开仲裁草案。'],
 ]},
 draft:{tab:'外交系统',tools:[
  ['province','按省','以省为单位选择割让地块。'],
  ['county','按县','以县为单位选择割让地块。'],
  ['parcel','割让 / 改派 / 撤销','右键可割让地块，选择受让国或取消已有割让。',true],
  ['split','分县','先按县右键选中目标县，再指定两个边界点和划走一侧的内部点。',true],
  ['enclaves','吞并飞地','预览将飞地并入受让方的结果。'],
  ['annex','预览整国吞并','指定割让方和敌对阵营的接收国，预览国界。',true],
  ['clear','清空选地','清除草案里的地块选择。'],
  ['copy','复制草案链接','复制指向当前仲裁草案的链接。'],
  ['finish','确认或取消草案','在外交面板检查选地和国家去向，点击确认国界签署，或点击取消仲裁放弃草案。'],
 ]},
};
