// Run only in the owner's private Google Apps Script project.
// Advanced services: Gmail API v1 (read-only) and Drive API v3 (drive.file).
// Do not paste the API token, mailbox credentials or report data into GitHub/chat.
const DMS_SENDER='bi.reports@nagad.com.bd';
const DMS_TYPES=['Morning','Noon','Afternoon','Evening','Night'];
const DMS_TZ='Asia/Dhaka';
const DMS_XLSX='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

function dmsConfig_(){
  const p=PropertiesService.getScriptProperties();
  const url=p.getProperty('DMS_UPLOAD_URL')||'';
  // Pin the dedicated worker URL configured by the owner (HTTPS only, no query).
  if(!/^https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev\/report\/upload$/.test(url))throw Error('DMS_UPLOAD_URL is not configured.');
  const token=p.getProperty('DMS_AUTO_REPORT_TOKEN')||'',dh=p.getProperty('DMS_DH_WALLET')||'',mail=(p.getProperty('DMS_GMAIL_ADDRESS')||'').toLowerCase();
  if(token.length<43||!/^0?1[0-9]{9}$/.test(dh)||!/^[^\s@]+@gmail\.com$/.test(mail))throw Error('Missing private DMS configuration.');
  if(Gmail.Users.getProfile('me').emailAddress.toLowerCase()!==mail)throw Error('Wrong Gmail account.');
  return {p,url,token,dh:dh.replace(/^0/,''),mail,enabled:p.getProperty('DMS_ENABLED')==='true'};
}
function dmsToday_(){return Utilities.formatDate(new Date(),DMS_TZ,'yyyy-MM-dd');}
function dmsHeader_(headers,name){return (headers||[]).find(h=>h.name.toLowerCase()===name.toLowerCase())?.value||'';}
function dmsAuthenticated_(headers){
  // Gmail adds its own Authentication-Results at the top. Require aligned
  // Nagad DKIM and DMARC, not just the From field or arbitrary forwarded mail.
  const google=(headers||[]).filter(h=>h.name.toLowerCase()==='authentication-results').map(h=>h.value.replace(/\s+/g,' ')).find(v=>/^mx\.google\.com\s*;/i.test(v));
  return Boolean(google&&/\bdkim=pass\s+[^;]*\bheader\.(?:i=@|d=)nagad\.com\.bd(?:\s|;|$)/i.test(google)&&/\bdmarc=pass\b[^;]*\bheader\.from=nagad\.com\.bd(?:\s|;|$)/i.test(google));
}
function dmsCandidates_(cfg){
  const date=dmsToday_(),begin=Math.floor(new Date(date+'T00:00:00+06:00').getTime()/1000);
  const q='from:'+DMS_SENDER+' subject:"Auto Mail-Daily" has:attachment filename:xlsx after:'+begin+' -in:spam -in:trash';
  const candidates=[];
  let next;
  do{
    const result=Gmail.Users.Messages.list('me',{q,maxResults:100,pageToken:next});
    (result.messages||[]).forEach(ref=>{
      const m=Gmail.Users.Messages.get('me',ref.id,{format:'full'});
      const h=m.payload.headers||[];
      const from=dmsHeader_(h,'From').trim().toLowerCase();
      if(!(from===DMS_SENDER||from.endsWith('<'+DMS_SENDER+'>'))||!dmsAuthenticated_(h))return;
      const subject=dmsHeader_(h,'Subject').trim();
      const match=/^Auto Mail-Daily (Morning|Noon|Afternoon|Evening|Night) Report .+\|\s*(0?1[0-9]{9})$/i.exec(subject);
      if(!match||match[2].replace(/^0/,'')!==cfg.dh)return;
      const type=DMS_TYPES.find(t=>t.toLowerCase()===match[1].toLowerCase());
      if(!type)return;
      const receivedAt=Number(m.internalDate);
      if(!Number.isFinite(receivedAt)||Utilities.formatDate(new Date(receivedAt),DMS_TZ,'yyyy-MM-dd')!==date)return;
      const attachments=[];
      const visit=part=>{if(part.filename&&/\.xlsx$/i.test(part.filename)&&part.body)attachments.push(part);(part.parts||[]).forEach(visit);};
      visit(m.payload);
      if(attachments.length!==1)return;
      const part=attachments[0], expected=cfg.dh+'_'+Utilities.formatDate(new Date(receivedAt),DMS_TZ,'dd_MMM_yyyy').toUpperCase()+'.xlsx';
      if(part.filename.replace(/^0/,'').toUpperCase()!==expected.toUpperCase())return;
      candidates.push({id:m.id,type,subject,receivedAt,part});
    });
    next=result.nextPageToken;
  }while(next);
  // DMS has one Morning and one combined intraday report. The newest intraday
  // stage is authoritative. Do not send an old Noon snapshot after Night.
  const morning=candidates.filter(c=>c.type==='Morning').sort((a,b)=>b.receivedAt-a.receivedAt)[0];
  const other=candidates.filter(c=>c.type!=='Morning').sort((a,b)=>DMS_TYPES.indexOf(b.type)-DMS_TYPES.indexOf(a.type)||b.receivedAt-a.receivedAt)[0];
  return [morning,other].filter(Boolean);
}
function dmsReadWorkbook_(mail){
  const b=mail.part.body;
  const data=b.data||(b.attachmentId?Gmail.Users.Messages.Attachments.get('me',mail.id,b.attachmentId).data:null);
  if(!data)throw Error('ATTACHMENT_UNAVAILABLE');
  const bytes=Utilities.base64DecodeWebSafe(data);
  if(bytes.length<100||bytes.length>5*1024*1024)throw Error('ATTACHMENT_SIZE_NOT_ALLOWED');
  const blob=Utilities.newBlob(bytes,DMS_XLSX,mail.part.filename);
  let tempId;
  try{
    // Convert using an owner-private temporary Sheet, then permanently remove
    // only the temporary file created by this function; never touch the mail.
    const temp=Drive.Files.create({name:'DMS temporary report '+Utilities.getUuid(),mimeType:'application/vnd.google-apps.spreadsheet'},blob,{fields:'id'});
    tempId=temp.id;
    const sheet=SpreadsheetApp.openById(tempId).getSheets()[0];
    const lastRow=sheet.getLastRow(),lastColumn=sheet.getLastColumn();
    if(lastRow<2||lastRow>20001||lastColumn<8||lastColumn>120)throw Error('WORKBOOK_DIMENSIONS_NOT_ALLOWED');
    const values=sheet.getRange(1,1,lastRow,lastColumn).getValues();
    const headers=values.shift().map(v=>String(v).trim());
    const dataRows=values.filter(r=>r.some(v=>v!==''&&v!==null));
    const timezone=sheet.getParent().getSpreadsheetTimeZone();
    const rows=dataRows.map(r=>r.map(v=>v instanceof Date?Utilities.formatDate(v,timezone,'yyyy-MM-dd HH:mm:ss'):String(v??'')));
    return {headers,rows,sheetName:sheet.getName()};
  }finally{
    if(tempId)Drive.Files.remove(tempId);
  }
}
function dmsSend_(cfg, mail, dryRun){
  const workbook=dmsReadWorkbook_(mail);
  const payload={type:mail.type,sender:DMS_SENDER,subject:mail.subject,messageId:mail.id,receivedAt:mail.receivedAt,fileName:mail.part.filename,dryRun,...workbook};
  const r=UrlFetchApp.fetch(cfg.url,{method:'post',contentType:'application/json',headers:{Authorization:'Bearer '+cfg.token},payload:JSON.stringify(payload),followRedirects:false,muteHttpExceptions:true,validateHttpsCertificates:true});
  let result;try{result=JSON.parse(r.getContentText());}catch{throw Error('INVALID_UPLOAD_RESPONSE');}
  if(r.getResponseCode()!==200||result.ok!==true)throw Error(String(result.error||'UPLOAD_FAILED').replace(/[^A-Z0-9_]/g,'').slice(0,90));
  return result;
}
function dmsRun_(dryRun){
  const lock=LockService.getScriptLock();if(!lock.tryLock(1000))return;
  try{
    const cfg=dmsConfig_();
    if(!dryRun&&!cfg.enabled)return;
    const outcomes=[];
    for(const mail of dmsCandidates_(cfg)){
      const key='DMS_LAST_'+(mail.type==='Morning'?'MORNING':'INTRADAY'),processed=cfg.p.getProperty(key);
      if(!dryRun&&processed===mail.id)continue;
      const result=dmsSend_(cfg,mail,dryRun);
      // Persist only after verified upload or an explicitly safe server skip.
      if(!dryRun&&(result.uploaded||['DUPLICATE_CONTENT','DUPLICATE_MESSAGE','NEWER_REPORT_ALREADY_PRESENT','MANUAL_REPORT_ALREADY_PRESENT'].includes(result.reason)))cfg.p.setProperty(key,mail.id);
      outcomes.push({type:mail.type,uploaded:result.uploaded===true,dryRun:result.dryRun===true,reason:result.reason||'',rows:result.rows||0});
    }
    console.log(JSON.stringify(outcomes));
    return outcomes;
  }finally{lock.releaseLock();}
}
// Manually run dryRunDmsAutoMail first. It does not publish to DMS or record a
// message as processed. The upload switch must remain OFF during verification.
function dryRunDmsAutoMail(){return dmsRun_(true);}
function syncDmsAutoMail(){return dmsRun_(false);}
function installDmsAutoMailTrigger(){
  const cfg=dmsConfig_();
  if(!cfg.enabled)throw Error('Complete dry run and enable DMS_ENABLED first.');
  ScriptApp.getProjectTriggers().filter(t=>t.getHandlerFunction()==='syncDmsAutoMail').forEach(t=>ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('syncDmsAutoMail').timeBased().everyMinutes(10).create();
}
function pauseDmsAutoMail(){
  PropertiesService.getScriptProperties().setProperty('DMS_ENABLED','false');
  ScriptApp.getProjectTriggers().filter(t=>t.getHandlerFunction()==='syncDmsAutoMail').forEach(t=>ScriptApp.deleteTrigger(t));
}
