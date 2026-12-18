// Dedicated, disabled-by-default DMS report ingestion Worker.
// Never add credentials, report rows or Gmail attachments to a repository.
import { firebase, databaseUrl, serviceAccount } from './firebase-service.mjs';

const TYPES = ['Morning', 'Noon', 'Afternoon', 'Evening', 'Night'];
const MONTHS = ['JAN','FEB','MAR','APR','MAY','JUN','JUL','AUG','SEP','OCT','NOV','DEC'];
const SENDER = 'bi.reports@nagad.com.bd';
const LIMIT = 6 * 1024 * 1024;
const STAMP = {'.sv':'timestamp'};
const PROJECT = 'visit-report-ea224';
const DATABASE = 'https://visit-report-ea224-default-rtdb.firebaseio.com';
const encoder = new TextEncoder();
const reply = (status, data) => new Response(JSON.stringify(data), {
  status, headers: {'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'}
});
class Rejected extends Error {
  constructor(code,status=400){super(code);this.status=status;}
}
const reject = (code,status) => {throw new Rejected(code,status);};
export const normalizeHeader = v => String(v??'').normalize('NFKC').trim().toLowerCase().replace(/[^a-z0-9]/g,'');
const wallet = v => String(v??'').trim().replace(/^0/,'').replace(/\.0+$/,'');
const localDate = ms => new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Dhaka',year:'numeric',month:'2-digit',day:'2-digit'}).format(ms);
function isoDate(yy,mm,dd){
  const s=String(yy)+'-'+String(mm).padStart(2,'0')+'-'+String(dd).padStart(2,'0');
  const d=new Date(s+'T00:00:00Z');
  if(!Number.isFinite(+d)||d.toISOString().slice(0,10)!==s)reject('INVALID_REPORT_DATE');
  return s;
}
function fileInfo(name){
  const m=/^([0-9]{10,11})_(\d{2})_([A-Z]{3})_(\d{4})\.xlsx$/i.exec(name);
  if(!m||!MONTHS.includes(m[3].toUpperCase()))reject('INVALID_FILENAME');
  return {dh:wallet(m[1]),date:isoDate(m[4],MONTHS.indexOf(m[3].toUpperCase())+1,m[2])};
}
const previousDay = date => new Date(Date.parse(date+'T00:00:00Z')-86400000).toISOString().slice(0,10);
const normDSO = v => {
  const n=wallet(v);
  return /^(?:1332517)?8(?:0[1-9]|[1-3][0-9]|4[0-6])$/.test(n)?n.slice(-3):'';
};
function amount(v){
  const raw=String(v??'').normalize('NFKC').trim();
  if(!raw||/^[-–—]$/.test(raw))return 0;
  let s=raw.replace(/[০-৯]/g,d=>String(d.charCodeAt(0)-0x09e6)).replace(/[,৳\s]/g,'').replace(/^−/,'-');
  if(/^\(\d[\d.]*\)$/.test(s))s='-'+s.slice(1,-1);
  const n=/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(s)?Number(s):NaN;
  if(!Number.isFinite(n))reject('INVALID_NUMERIC_VALUE');
  return n;
}
const sha256 = async data => new Uint8Array(await crypto.subtle.digest('SHA-256',encoder.encode(data)));
const hex = ar => Array.from(ar,b=>b.toString(16).padStart(2,'0')).join('');
async function allowed(req, env){
  const secret=String(env.DMS_AUTO_REPORT_TOKEN||'');
  const match=/^Bearer ([^\s]+)$/.exec(req.headers.get('Authorization')||'');
  if(secret.length<43||!match||match[1].length>256)return false;
  const [a,b]=await Promise.all([sha256(secret),sha256(match[1])]);
  let diff=0;for(let i=0;i<a.length;i++)diff|=a[i]^b[i];
  return diff===0;
}
function column(headers,name){
  let i=headers.map(normalizeHeader).indexOf(normalizeHeader(name));
  if(i<0)reject('MISSING_COLUMN_'+name.replace(/[^A-Z0-9]/gi,'_').toUpperCase());
  return i;
}
function stringCell(value){
  if(value===null||value===undefined)return '';
  if(!['string','number','boolean'].includes(typeof value))reject('INVALID_CELL');
  if(typeof value==='number'&&!Number.isFinite(value))reject('INVALID_CELL');
  const s=String(value);
  if(s.length>2048)reject('CELL_TOO_LONG');
  return s;
}
function numericTime(value) {
  return typeof value==='number'&&Number.isSafeInteger(value)&&value>0?value:NaN;
}
export function validateReport(input, env, now=Date.now()){
  if(!input||Array.isArray(input)||typeof input!=='object')reject('INVALID_PAYLOAD');
  const type=input.type;
  if(!TYPES.includes(type))reject('INVALID_REPORT_TYPE');
  const key=type==='Morning'?'morning':'afternoon';
  const dh=wallet(env.DMS_AUTO_REPORT_DH_WALLET||'');
  if(!/^1[0-9]{9}$/.test(dh))reject('DH_CONFIGURATION_REQUIRED',503);
  const info=fileInfo(String(input.fileName||''));
  if(info.dh!==dh)reject('WRONG_DH');
  // Today only. Historical/backfill requests require a separate, Admin-reviewed process.
  if(info.date!==localDate(now))reject('STALE_OR_FUTURE_REPORT');
  if(String(input.sender||'').trim().toLowerCase()!==SENDER)reject('UNEXPECTED_SENDER');
  const subject=String(input.subject||'').trim();
  const prefix='Auto Mail-Daily '+type+' Report ';
  if(!subject.toLowerCase().startsWith(prefix.toLowerCase())||wallet(subject.split('|').at(-1))!==dh)reject('UNEXPECTED_SUBJECT');
  if(!/^[A-Za-z0-9_-]{5,128}$/.test(input.messageId||''))reject('INVALID_MAIL_ID');
  const receivedAt=numericTime(input.receivedAt);
  if(!Number.isFinite(receivedAt)||receivedAt>now+5*60*1000||localDate(receivedAt)!==info.date)reject('INVALID_MAIL_TIMESTAMP');
  if(!Array.isArray(input.headers)||input.headers.length<8||input.headers.length>120)reject('INVALID_HEADERS');
  const headers=input.headers.map(stringCell).map(v=>v.trim());
  const normalized=headers.map(normalizeHeader);
  if(normalized.some(h=>!h)||new Set(normalized).size!==normalized.length)reject('EMPTY_OR_DUPLICATE_HEADERS');
  const c={dh:column(headers,'DHWALLET'),dso:column(headers,'DSO'),agent:column(headers,'AGENT'),name:column(headers,'AGENTNAME'),balance:column(headers,'BALANCE')};
  if(key==='morning'){
    Object.assign(c,{status:column(headers,'UDDOKTA_ACCOUNT_STATUS'),txn:column(headers,'MTD_TXN'),last:column(headers,'LAST_DAY_TXN'),ci:column(headers,'MTD_CASH_IN'),co:column(headers,'MTD_CASH_OUT'),islamic:column(headers,'MTD ISLAMIC CICO'),b2br:column(headers,'MTD_B2BR'),b2bs:column(headers,'MTD_B2BS')});
  }else{
    Object.assign(c,{date:column(headers,'REPORT_DATE'),txn:column(headers,'TOTAL_TXN'),ci:column(headers,'CASH_IN'),co:column(headers,'CASH_OUT'),b2br:column(headers,'B2BR_AMT'),b2bs:column(headers,'B2BS_AMT')});
  }
  if(!Array.isArray(input.rows)||input.rows.length<1||input.rows.length>20000)reject('INVALID_ROW_COUNT');
  const groups={},metrics={ci:{},co:{},islamic:{},five:{}}, shards={}, seen=new Set();
  let count=0, active=0;
  const rows=input.rows.map(row=>{
    if(!Array.isArray(row)||row.length!==headers.length)reject('INVALID_ROW_WIDTH');
    const r=row.map(stringCell);
    if(wallet(r[c.dh])!==dh)reject('MIXED_OR_WRONG_DH');
    const d=normDSO(r[c.dso]);
    // Match the existing DMS snapshot logic: preserve all rows (including any
    // other valid DH wallet assignment), but only known DSO ranges contribute
    // to by_dso shards and achievement tracking.
    const a=wallet(r[c.agent]);
    if(!/^1[0-9]{9}$/.test(a))reject('INVALID_AGENT_WALLET');
    if(seen.has(a))reject('DUPLICATE_AGENT');
    seen.add(a);
    if(!r[c.name].trim())reject('MISSING_AGENT_NAME');
    if(key==='afternoon'&&!r[c.date].trim().startsWith(info.date))reject('ROW_DATE_MISMATCH');
    const txn=amount(r[c.txn]),ci=amount(r[c.ci]),co=amount(r[c.co]);
    amount(r[c.balance]);amount(r[c.b2br]);amount(r[c.b2bs]);
    if(d){
      count++;(shards[d]??=[]).push(r);
      if(key==='morning'){
        amount(r[c.last]);const isl=amount(r[c.islamic]);
        groups[d]=(groups[d]||0)+txn;
        metrics.ci[d]=(metrics.ci[d]||0)+ci;
        metrics.co[d]=(metrics.co[d]||0)+co;
        metrics.islamic[d]=(metrics.islamic[d]||0)+isl;
        metrics.five[d]=(metrics.five[d]||0)+Number(txn>=500000);
      }
    }
    if(key==='morning'&&r[c.status].normalize('NFKC').trim().toUpperCase()==='ACTIVE')active++;
    return r;
  });
  if(!count||key==='morning'&&!active)reject('NO_VALID_DSO_OR_ACTIVE_ROWS');
  // Refuse suspiciously incomplete uploads after a normal report has been saved.
  const sheetName=String(input.sheetName||'Sheet1').slice(0,128);
  return {type,key,reportDate:info.date,asOf:previousDay(info.date),headers,rows,shards,groups,metrics,fileName:String(input.fileName),sheetName,receivedAt,messageId:input.messageId};
}
function currentDate(meta, key){
  if(!meta)return '';
  if(meta.autoMail?.reportDate)return meta.autoMail.reportDate;
  if(meta.reportDate)return meta.reportDate;
  try{return fileInfo(String(meta.fileName||'')).date}catch{return Number.isFinite(meta.uploadedAt)?localDate(meta.uploadedAt):'';}
}
function skipped(code){return {ok:true,uploaded:false,reason:code};}
export function checkCurrent(meta, report, hash){
  if(!meta)return null;
  const date=currentDate(meta,report.key);
  if(date>report.reportDate)return skipped('NEWER_REPORT_ALREADY_PRESENT');
  if(date===report.reportDate){
    if(meta.autoMail?.contentHash===hash)return skipped('DUPLICATE_CONTENT');
    if(meta.autoMail?.messageId===report.messageId)return skipped('DUPLICATE_MESSAGE');
    if(meta.autoMail){
      if(TYPES.indexOf(meta.autoMail.type)>TYPES.indexOf(report.type)||meta.autoMail.receivedAt>=report.receivedAt)return skipped('NEWER_REPORT_ALREADY_PRESENT');
    }else if(!Number.isFinite(meta.uploadedAt)||meta.uploadedAt>=report.receivedAt){
      return skipped('MANUAL_REPORT_ALREADY_PRESENT');
    }
  }
  const priorRows=Number(meta.rowCount||meta.rows?.length||0);
  if(priorRows>0&&report.rows.length<Math.ceil(priorRows*0.7))reject('REPORT_ROW_COUNT_DROPPED',409);
  return null;
}
export function buildPatch(report,hash){
  const {key,type,reportDate,asOf,headers,rows,shards,groups,metrics,fileName,sheetName,receivedAt,messageId}=report;
  const uploadId='auto_'+reportDate.replace(/-/g,'')+'_'+type.toLowerCase()+'_'+hash.slice(0,24);
  const chunkRoot=key+'_report_chunks/'+uploadId, chunks=[];
  for(let i=0;i<rows.length;i+=400)chunks.push(rows.slice(i,i+400));
  const meta={headers,rows:[],fileName,sheetName,uploadedBy:'Auto Mail',uploadedAt:STAMP,
    reportDate,chunked:true,chunkRoot,chunkCount:chunks.length,rowCount:rows.length,schemaVersion:3,dsoShards:true,
    autoMail:{type,reportDate,receivedAt,messageId,contentHash:hash}};
  const patch={};
  chunks.forEach((chunk,index)=>patch[chunkRoot+'/chunk_'+index]=chunk);
  Object.entries(shards).forEach(([d,own])=>patch[chunkRoot+'/by_dso/'+d]=own);
  if(key==='morning'){
    meta.asOf=asOf;
    patch['morning_report_chunks/by_date/'+asOf]=meta;
    patch['dms_target_tracking/'+asOf.slice(0,7)+'/history/'+asOf]=groups;
    for(const [metric,values] of Object.entries(metrics))patch['dms_target_tracking/'+asOf.slice(0,7)+'/metrics/'+metric+'/history/'+asOf]=values;
  }
  patch[key+'_report_current']=meta;
  patch['dms_live_update_signal']={type:key,revision:STAMP,uploadId};
  return {patch,meta};
}

const DRIVE_SCOPE='https://www.googleapis.com/auth/drive.readonly';
const EXPECTED_SERVICE_ACCOUNT='firebase-adminsdk-fbsvc@visit-report-ea224.iam.gserviceaccount.com';
const jwtPart = obj => bytesB64(encoder.encode(JSON.stringify(obj)));
function bytesB64(bytes){return btoa(String.fromCharCode(...bytes)).replace(/=/g,'').replace(/\+/g,'-').replace(/\//g,'_');}
// Checked only after authenticating the dedicated upload token. Return a fixed,
// allowlisted status, never a key, account payload, Google response or report row.
async function verifiedServiceCredential(env){
  let credential;
  try{credential=serviceAccount(env);}catch(error){
    const known=['SERVICE_ACCOUNT_INVALID_JSON','SERVICE_ACCOUNT_WRONG_PROJECT_OR_FIELDS','SERVICE_ACCOUNT_PRIVATE_KEY_INVALID'];
    reject(known.includes(error?.message)?error.message:'SERVICE_ACCOUNT_KEY_PARSE_FAILED',503);
  }
  try{await credential.key;}catch{reject('SERVICE_ACCOUNT_KEY_IMPORT_FAILED',503);}
  return credential;
}
async function probeFirebase(env,db){
  await verifiedServiceCredential(env);
  let response;
  try{response=await db(env,'morning_report_current');}catch(error){
    reject(error?.message==='GOOGLE_SERVICE_ACCOUNT_AUTH_FAILED'?'GOOGLE_SERVICE_ACCOUNT_AUTH_FAILED':'FIREBASE_READ_CONNECTION_FAILED',503);
  }
  if(!response.ok)reject('FIREBASE_READ_PERMISSION_FAILED',503);
  // Do not return, log or process the live metadata.
  if(response.body)await response.body.cancel();
  return {ok:true,firebaseReadReady:true};
}
async function driveToken(env,request=fetch){
  const credential=await verifiedServiceCredential(env);
  if(credential.account.client_email!==EXPECTED_SERVICE_ACCOUNT)reject('DRIVE_SERVICE_ACCOUNT_MISMATCH',503);
  const now=Math.floor(Date.now()/1000);
  const assertionBody=jwtPart({alg:'RS256',typ:'JWT'})+'.'+jwtPart({iss:credential.account.client_email,scope:DRIVE_SCOPE,aud:'https://oauth2.googleapis.com/token',iat:now,exp:now+3600});
  const sig=await crypto.subtle.sign('RSASSA-PKCS1-v1_5',await credential.key,encoder.encode(assertionBody));
  const result=await request('https://oauth2.googleapis.com/token',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'urn:ietf:params:oauth:grant-type:jwt-bearer',assertion:assertionBody+'.'+bytesB64(new Uint8Array(sig))})});
  if(!result.ok)reject('DRIVE_TOKEN_FAILED',503);
  const data=await result.json();if(typeof data.access_token!=='string'||!data.access_token)reject('DRIVE_TOKEN_FAILED',503);
  return data.access_token;
}
export async function probeDrive(env,request=fetch){
  const token=await driveToken(env,request);
  const folder=String(env.DMS_DRIVE_QUEUE_FOLDER_ID||'');
  if(folder&&!/^[A-Za-z0-9_-]{10,150}$/.test(folder))reject('DRIVE_FOLDER_INVALID',503);
  const endpoint=folder
    ? 'https://www.googleapis.com/drive/v3/files/'+encodeURIComponent(folder)+'?fields=id,mimeType,trashed'
    : 'https://www.googleapis.com/drive/v3/files?'+new URLSearchParams({q:"'root' in parents and trashed=false",fields:'files(id)',pageSize:'1'});
  const response=await request(endpoint,{headers:{Authorization:'Bearer '+token}});
  if(!response.ok){
    let reason='DRIVE_API_UNAVAILABLE';try{const error=await response.json();if(error?.error?.errors?.some(x=>x.reason==='accessNotConfigured')||error?.error?.details?.some(x=>x.reason==='SERVICE_DISABLED'))reason='DRIVE_API_DISABLED';else if(response.status===404)reason='DRIVE_FOLDER_NOT_ACCESSIBLE';}catch{}
    reject(reason,503);
  }
  const data=await response.json();
  if(folder&&(data.mimeType!=='application/vnd.google-apps.folder'||data.trashed===true||data.id!==folder))reject('DRIVE_FOLDER_INVALID',503);
  return {ok:true,driveApiReady:true,folderVerified:!!folder};
}

async function body(req){
  if(!req.headers.get('content-type')?.toLowerCase().startsWith('application/json'))reject('JSON_REQUIRED',415);
  const size=Number(req.headers.get('content-length')||0);
  if(size>LIMIT)reject('PAYLOAD_TOO_LARGE',413);
  const reader=req.body?.getReader();
  if(!reader)reject('EMPTY_BODY');
  let total=0;const parts=[];
  try {while(true){const {value,done}=await reader.read();if(done)break;total+=value.byteLength;if(total>LIMIT){await reader.cancel();reject('PAYLOAD_TOO_LARGE',413);}parts.push(value);}}
  finally {reader.releaseLock();}
  const merged=new Uint8Array(total);let offset=0;
  for(const p of parts){merged.set(p,offset);offset+=p.byteLength;}
  try{return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(merged));}catch{reject('INVALID_JSON');}
}
export function createHandler(db=firebase,clock=Date.now){
  return {async fetch(req,env){
    try {
      const url=new URL(req.url);
      if(!['/report/upload','/report/drive-probe','/report/connection-check'].includes(url.pathname))return reply(404,{ok:false,error:'NOT_FOUND'});
      if(req.method!=='POST')return reply(405,{ok:false,error:'POST_REQUIRED'});
      if(!await allowed(req,env))return reply(401,{ok:false,error:'UNAUTHORIZED'});
      if((env.FIREBASE_PROJECT_ID||PROJECT)!==PROJECT||databaseUrl(env)!==DATABASE)reject('WRONG_PROJECT',503);
      if(url.pathname==='/report/drive-probe')return reply(200,await probeDrive(env));
      if(url.pathname==='/report/connection-check')return reply(200,await probeFirebase(env,db));
      const input=await body(req);
      const report=validateReport(input,env,clock());
      const hash=hex(await sha256(JSON.stringify([report.reportDate,report.headers,report.rows])));
      const currentPath=report.key+'_report_current';
      // Only the current metadata path is read. All permitted writes are compiled
      // in buildPatch; requests cannot provide arbitrary database paths.
      const latest=await db(env,currentPath);
      if(!latest.ok)reject('DATABASE_READ_FAILED',503);
      const current=await latest.json();
      const skip=checkCurrent(current,report,hash);
      if(skip)return reply(200,skip);
      const {patch,meta}=buildPatch(report,hash);
      if(input.dryRun===true)return reply(200,{ok:true,uploaded:false,dryRun:true,reportType:report.type,reportDate:report.reportDate,rows:report.rows.length});
      if(env.DMS_AUTO_REPORT_ENABLED!=='true')reject('UPLOAD_DISABLED',503);
      // Recheck before the atomic multi-location update. The Gmail producer
      // must hold a single ScriptLock; disable auto sync for concurrent manual uploads.
      const recheck=await db(env,currentPath);
      if(!recheck.ok)reject('DATABASE_READ_FAILED',503);
      if(JSON.stringify(await recheck.json())!==JSON.stringify(current))reject('REPORT_CHANGED_RETRY',409);
      const saved=await db(env,'',{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify(patch)});
      if(!saved.ok)reject('DATABASE_WRITE_FAILED',503);
      const check=await db(env,currentPath);
      if(!check.ok)reject('PUBLISH_VERIFICATION_FAILED',503);
      const verified=await check.json();
      if(verified?.chunkRoot!==meta.chunkRoot||verified?.rowCount!==meta.rowCount||verified?.autoMail?.contentHash!==hash)reject('PUBLISH_VERIFICATION_FAILED',409);
      return reply(200,{ok:true,uploaded:true,reportType:report.type,reportDate:report.reportDate,rows:report.rows.length});
    }catch(e){
      if(e instanceof Rejected)return reply(e.status,{ok:false,error:e.message});
      return reply(503,{ok:false,error:'UPLOAD_SERVICE_UNAVAILABLE'});
    }
  }};
}
export default createHandler();
