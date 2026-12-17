import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const code=fs.readFileSync(new URL('./dms-auto-mail.gs', import.meta.url),'utf8');
const date='2026-12-18';
const trusted='mx.google.com; dkim=pass header.i=@nagad.com.bd header.s=selector2; spf=pass smtp.mailfrom=bi.reports@nagad.com.bd; dmarc=pass (policy) header.from=nagad.com.bd';
const wallet='01999999999';
const msg=(type,id,time,auth=trusted)=>({id,internalDate:String(Date.parse(date+'T'+time+'+06:00')),payload:{headers:[{name:'From',value:'bi.reports@nagad.com.bd'},{name:'Subject',value:'Auto Mail-Daily '+type+' Report Test | '+wallet},{name:'Authentication-Results',value:auth}],parts:[{filename:wallet+'_18_DEC_2026.xlsx',body:{attachmentId:'demo'}}]}});
function context(messages=[]){
 const idMap=new Map(messages.map(m=>[m.id,m]));
 const c=vm.createContext({Date,console,Utilities:{formatDate:(d,tz,format)=>format==='dd_MMM_yyyy'?'18_Dec_2026':date},Gmail:{Users:{Messages:{list:()=>({messages:messages.map(m=>({id:m.id}))}),get:(_,id)=>idMap.get(id)}}}});
 vm.runInContext(code,c);return c;
}
test('Gmail rejects spoofed sender authentication',()=>{
 const c=context();
 assert.equal(c.dmsAuthenticated_([{name:'Authentication-Results',value:trusted}]),true);
 assert.equal(c.dmsAuthenticated_([{name:'Authentication-Results',value:'mx.google.com; dkim=fail header.i=@nagad.com.bd; dmarc=fail header.from=nagad.com.bd'}]),false);
 assert.equal(c.dmsAuthenticated_([{name:'Authentication-Results',value:'evil.example; '+trusted}]),false);
});
test('Select latest Morning and highest eligible intraday report',()=>{
 const c=context([msg('Morning','m1','08:00:00'),msg('Morning','m2','08:30:00'),msg('Afternoon','m3','15:30:00'),msg('Evening','m4','18:20:00'),msg('Noon','m5','19:00:00'),msg('Night','spoof','21:30:00','mx.google.com; dkim=fail')]);
 const result=c.dmsCandidates_({dh:'1999999999'});
 assert.deepEqual(Array.from(result,m=>m.id),['m2','m4']);
});
