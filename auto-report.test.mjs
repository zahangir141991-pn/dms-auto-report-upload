import { test } from 'node:test';
import assert from 'node:assert/strict';
import {createHandler,validateReport,buildPatch,checkCurrent} from './dms-auto-report-worker.mjs';
const NOW=Date.parse('2026-12-18T09:40:00+06:00');
const env={FIREBASE_PROJECT_ID:'visit-report-ea224',FIREBASE_DATABASE_URL:'https://visit-report-ea224-default-rtdb.firebaseio.com',DMS_AUTO_REPORT_DH_WALLET:'01999999999',DMS_AUTO_REPORT_TOKEN:'fake-test-token-not-a-real-token-xxxxxxxxxxxxxxx',DMS_AUTO_REPORT_ENABLED:'true'};
const dh='1999999999', morning={
 type:'Morning',fileName:'0'+dh+'_18_DEC_2026.xlsx',messageId:'abcdef123456',receivedAt:NOW-60000,
 sender:'bi.reports@nagad.com.bd',subject:'Auto Mail-Daily Morning Report Test | 0'+dh,sheetName:'Sheet1',
 headers:['DHWALLET','DSO','AGENT','AGENTNAME','UDDOKTA_ACCOUNT_STATUS','MTD_TXN','LAST_DAY_TXN','MTD_CASH_IN','MTD_CASH_OUT','MTD ISLAMIC CICO','MTD_B2BR','MTD_B2BS','BALANCE'],
 rows:[[dh,'801','1999999991','Demo shop A','ACTIVE','550000','2000','250000','300000','25000','0','1','500'],[dh,'801','1999999992','Demo shop B','INACTIVE','1000','20','500','500','0','1','0','0'],[dh,'802','1999999993','Demo shop C','ACTIVE','499999','12','400000','99999','20000','1','0','1']]
};
const evening={...morning,type:'Evening',subject:'Auto Mail-Daily Evening Report Test | 0'+dh,messageId:'efghij123456',
 headers:['REPORT_DATE','DHWALLET','DSO','AGENT','AGENTNAME','BALANCE','CASH_IN','CASH_OUT','TOTAL_TXN','B2BS_AMT','B2BR_AMT'],
 rows:[['2026-12-18 18:05:00',dh,'801','1999999991','Demo shop A','100','100','100','200','2','3']]
};
function mock(initial=null){
 let current=initial, writes=[];
 return {writes,db:async (env,path,opts={})=>{
  if(opts.method==='PATCH'){
    const p=JSON.parse(opts.body);writes.push(p);current=p.morning_report_current||p.afternoon_report_current;
    return Response.json({ok:true});
  }
  return Response.json(current);
 }};
}
const request=(input,token=env.DMS_AUTO_REPORT_TOKEN)=>new Request('https://example.workers.dev/report/upload',{method:'POST',headers:{Authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify(input)});
test('Morning creates exact DMS snapshot through previous day',()=>{
 const report=validateReport(morning,env,NOW),{patch,meta}=buildPatch(report,'a'.repeat(64));
 assert.equal(meta.rowCount,3);
 assert.equal(meta.asOf,'2026-12-17');
 assert.equal(patch['dms_target_tracking/2026-12/history/2026-12-17']['801'],551000);
 assert.equal(patch['dms_target_tracking/2026-12/metrics/five/history/2026-12-17']['801'],1);
 assert.equal(patch['dms_target_tracking/2026-12/metrics/islamic/history/2026-12-17']['802'],20000);
 assert.deepEqual(patch[meta.chunkRoot+'/by_dso/801'],morning.rows.slice(0,2));
 assert.deepEqual(patch['morning_report_chunks/by_date/2026-12-17'],meta);
 assert.ok(!Object.keys(patch).some(k=>/bank|kyc|user_auth|salary|attendance/.test(k)));
});
test('All four intraday report types use shared Afternoon/Evening storage without altering Morning',()=>{
 for (const type of ['Noon','Afternoon','Evening','Night']){
  const e={...evening,type,subject:'Auto Mail-Daily '+type+' Report Test | 0'+dh};
  const {patch,meta}=buildPatch(validateReport(e,env,NOW),'b'.repeat(64));
  assert.equal(meta.autoMail.type,type);
  assert.ok(patch.afternoon_report_current);
  assert.ok(!Object.keys(patch).some(k=>k.startsWith('morning')||k.startsWith('dms_target_tracking')));
 }
});
test('Dry run and disabled API cannot write',async ()=>{
 const m=mock(),handler=createHandler(m.db,()=>NOW);
 const r=await handler.fetch(request({...morning,dryRun:true}),{...env,DMS_AUTO_REPORT_ENABLED:'false'});
 assert.equal(r.status,200);assert.equal((await r.json()).dryRun,true);assert.equal(m.writes.length,0);
 const blocked=await handler.fetch(request(morning),{...env,DMS_AUTO_REPORT_ENABLED:'false'});
 assert.equal(blocked.status,503);assert.equal(m.writes.length,0);
});
test('Bad auth, wrong DH, stale day, duplicate or malformed rows, wrong sender rejected before writes',async()=>{
 const m=mock(),handler=createHandler(m.db,()=>NOW);
 assert.equal((await handler.fetch(request(morning,'wrong'),env)).status,401);
 const bad=[{...morning,sender:'fake@example.com'}, {...morning,fileName:dh+'_17_DEC_2026.xlsx'}, {...morning,fileName:'01888888888_18_DEC_2026.xlsx'}, {...morning,rows:[morning.rows[0],morning.rows[0]]},{...morning,headers:morning.headers.slice(0,-1)},{...morning,rows:[['wrong',...morning.rows[0].slice(1)]]}];
 for(const input of bad)assert.ok((await handler.fetch(request(input),env)).status>=400);
 assert.equal(m.writes.length,0);
});
test('Publish and verify atomically, duplicate no write',async()=>{
 const m=mock(),handler=createHandler(m.db,()=>NOW);
 const r=await handler.fetch(request(morning),env);
 assert.equal(r.status,200);
 assert.equal((await r.json()).uploaded,true);
 assert.equal(m.writes.length,1);
 const duplicate=await handler.fetch(request(morning),env);
 const x=await duplicate.json();
 assert.equal(x.uploaded,false);assert.equal(x.reason,'DUPLICATE_CONTENT');
 assert.equal(m.writes.length,1);
});
test('Late intraday snapshot cannot replace Night; suspicious row count rejected',()=>{
 const report=validateReport(evening,env,NOW);
 assert.equal(checkCurrent({reportDate:report.reportDate,autoMail:{type:'Night',receivedAt:report.receivedAt-1},rowCount:1},report,'hash').reason,'NEWER_REPORT_ALREADY_PRESENT');
 assert.throws(()=>checkCurrent({reportDate:'2026-12-17',rowCount:100},report,'hash'),/REPORT_ROW_COUNT_DROPPED/);
});
