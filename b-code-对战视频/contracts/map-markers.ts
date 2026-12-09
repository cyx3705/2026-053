export type BattleDiplomaticMarkerKind='war_decl'|'surrender'|'peace'|'coup'|'exile'|'mobilize'|'twist';
export type BattleFrontlineMarkerKind='front'|'attack'|'encircle'|'defend'|'siege';
export type BattleMapMarkerKind=BattleDiplomaticMarkerKind|BattleFrontlineMarkerKind;
export const BATTLE_DIPLOMATIC_MARKER_KINDS:readonly BattleDiplomaticMarkerKind[]=['war_decl','surrender','peace','coup','exile','mobilize','twist'];
export const BATTLE_FRONTLINE_MARKER_KINDS:readonly BattleFrontlineMarkerKind[]=['front','attack','encircle','defend','siege'];
export const BATTLE_MAP_MARKER_KINDS:readonly BattleMapMarkerKind[]=[...BATTLE_DIPLOMATIC_MARKER_KINDS,...BATTLE_FRONTLINE_MARKER_KINDS];
