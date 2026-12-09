import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

const entry=new URL('../../b-code-对战视频/contracts/terminator.ts',import.meta.url);
const {outputFiles}=await build({entryPoints:[fileURLToPath(entry)],platform:'node',format:'esm',bundle:true,write:false});
const {terminatorSunLon,TERMINATOR_DECLINATION_RAD,TERMINATOR_EARTH_R}=await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].contents).toString('base64'));

const R=TERMINATOR_EARTH_R;
const merc=(lon,lat)=>[R*lon*Math.PI/180,R*Math.log(Math.tan(Math.PI/4+lat*Math.PI/360))];
const boundsOf=(west,south,east,north)=>[...merc(west,south),...merc(east,north)];
const solarElevation=(lon,lat,sunLon)=>Math.sin(lat*Math.PI/180)*Math.sin(TERMINATOR_DECLINATION_RAD)
 +Math.cos(lat*Math.PI/180)*Math.cos(TERMINATOR_DECLINATION_RAD)*Math.cos((lon-sunLon)*Math.PI/180);

test('terminator puts the low countries in golden hour with night to their east',()=>{
 const bounds=boundsOf(2.5,49.5,7.2,53.6);
 const sunLon=terminatorSunLon(bounds);
 assert.ok(sunLon>-90&&sunLon<-76,`sun longitude ${sunLon}°`);
 assert.ok(solarElevation(7.2,53.6,sunLon)>0.2,'eastern edge of the theater stays inside daylight');
 assert.ok(solarElevation(7.2+30,53.6,sunLon)<0,'night falls east of the theater');
 assert.ok(solarElevation(7.2+30,53.6,sunLon)<solarElevation(7.2,53.6,sunLon),'sun sinks as longitude moves east');
});

test('terminator is derived from the script bounds and repeats exactly',()=>{
 const low=boundsOf(2.5,49.5,7.2,53.6);
 const wide=boundsOf(-10,35,30,60);
 assert.equal(terminatorSunLon(low),terminatorSunLon([...low]),'same bounds must repeat the same sun');
 assert.notEqual(terminatorSunLon(low),terminatorSunLon(wide),'a wider theater must move the sun');
 assert.ok(terminatorSunLon(wide)>terminatorSunLon(low),'an eastern shift moves the sun east too');
});
