export const battleMcpTool='nomos_battle';

// A battle MCP operation can expose several map commands through its arguments.
// The map's IDs identify those individual operations, including actions in a draft.
export const battleMcpCommands={
 orders:'nomos_issue_commands',
 timeline:'nomos_step_or_seek',
 faction:'nomos_switch_faction',
 peace:'nomos_separate_peace',
 provinces:'nomos_redraw_provinces',
 counties:'nomos_redraw_counties',
 cut:'nomos_cut_county',
 finish:'nomos_finish_settlement',
} as const;

const {orders,timeline,faction,provinces,counties,cut}=battleMcpCommands;
export const battleCommandTools:Readonly<Record<string,readonly string[]>>={
 city:[orders],
 pincer:[orders],
 seek:[timeline],
 frontReset:[timeline],
 faction:[faction],
 peace:[battleMcpCommands.peace],
 armistice:[provinces],
 province:[provinces],
 county:[counties],
 parcel:[provinces,counties],
 split:[cut],
 annex:[provinces],
 clear:[provinces],
 finish:[battleMcpCommands.finish],
};

/** Parameter choices narrowing a batch tool to the operation named in a table row. */
export const battleCommandHints:Readonly<Record<string,string>>={
 city:'在 cityAdvances 中填写城市名，可指定一方、力度和持续时间。',
 pincer:'在 commands 中填写 point 和 pressure，并设置 mode 为 pincer。',
 seek:'seekTo 指定要回看的战局秒数，保留后续指令。',
 frontReset:'共享战局使用 rewindTo: 0，回到起点并截断后续编辑。',
 faction:'使用 action="assign"，red、blue 填本次要归入两方的国家 ID，未列出的国家保持原阵营。战中整批同时生效。declaration 指定同步宣战的发起方，双方都须列出。带割地条件的改盟使用 begin、preview，再用 nomos_finish_settlement 定稿。',
 peace:'country 指定参战国，reason 可选 peace 或 surrender。用 nomos_settlement_status 查看草案，nomos_finish_settlement 确认或取消。',
 armistice:'用 nomos_redraw_provinces 打开省级停战草案。',
 province:'provinces 可传 {label, to} 并带本次图片回执的 view，或使用 {point, level:1, to}。空数组预览零割地。',
 county:'province 和 counties 可用 {label} 加图片回执的 view，也可用 {point, level}。编辑县时可用上次回执的省内坐标作为 province。',
 parcel:'省用 provinces，县用 counties，mode 为 add 或 remove。改派时指定新的 to。',
 split:'county 可传 {label} 加图片回执的 view，或使用 {point, level:2}。切线 start、end 和 inside 均为 EPSG:3857 米。',
 annex:'nomos_redraw_provinces 的 annex 指定 from 和 to，预览整国吞并。',
 clear:'在已有草案上传 provinces: []，用空选择替换省、县、分县及吞并预览。草案仍可编辑。',
 finish:'action 选 confirm 签署或 cancel 放弃。session、revision 取自最近一次草案回执，expectedRevision 对应共享战局版本。默认返回文字回执。',
};
