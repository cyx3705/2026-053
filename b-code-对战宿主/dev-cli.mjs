import {callDevCheck,callDevTry} from './src/dev-tools.ts';

const [op,...args]=process.argv.slice(2);
if(op==='check'&&args.length<=1||op==='try'&&args.length===3){
 const result=op==='check'?await callDevCheck(args[0]):await callDevTry(...args);
 console.log(JSON.stringify(result,null,2));
 process.exitCode=result.ok?0:1;
}else{
 console.error('用法：npm run module:dev -- check [moduleId] | try <moduleId> <methodId> <exampleId>');
 process.exitCode=2;
}
