const KEY='loandesk_v2';
const TPL_EN="Hello {name}, this is a reminder from {biz}. Your loan balance is {bal} and your last payment was on {last}. Please pay {emi} today. Thank you.";
const TPL_TA="வணக்கம் {name}, {biz} சார்பாக நினைவூட்டல். உங்கள் கடன் நிலுவை {bal}. கடைசியாக {last} அன்று செலுத்தியுள்ளீர்கள். தயவுசெய்து இன்று {emi} செலுத்தவும். நன்றி.";
const DEF={biz:'VSM Finance',cc:'91',gap:3,skipSun:true,tpl:TPL_EN,theme:'auto',lockMin:5};
const $=s=>document.querySelector(s);
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const r2=x=>Math.round((x+Number.EPSILON)*100)/100;
const clone=o=>JSON.parse(JSON.stringify(o));
const money=x=>'₹'+new Intl.NumberFormat('en-IN',{maximumFractionDigits:2}).format(x);
const pad=n=>String(n).padStart(2,'0');
const iso=d=>d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate());
const today=()=>iso(new Date());
const P=s=>{const[y,m,d]=s.split('-').map(Number);return new Date(y,m-1,d)};
const addD=(s,n)=>{const d=P(s);d.setDate(d.getDate()+n);return iso(d)};
const days=(a,b)=>Math.round((Date.UTC(...a.split('-').map((x,i)=>i==1?x-1:+x))-Date.UTC(...b.split('-').map((x,i)=>i==1?x-1:+x)))/864e5);
const fd=s=>{if(!s)return'';const[y,m,d]=s.split('-');return d+'/'+m+'/'+y};
const MON=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
const fs=s=>{const[y,m,d]=s.split('-');return +d+' '+MON[m-1]};
const fmtKey=(d,a)=>d+'|'+r2(a);
/* ---------- storage, sanitising, state ---------- */
const MEM={};let persisted=null,storeOk=true,locked=false,lastAct=Date.now();
const stGet=k=>{try{return localStorage.getItem(k)}catch(e){storeOk=false;return MEM[k]??null}};
function stPut(k,v){try{localStorage.setItem(k,v);return true}catch(e){storeOk=false;MEM[k]=v;return false}}
const BAD=/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u202A-\u202E\u2066-\u2069\u200E\u200F\u061C]/g;
const cs=(v,n=200)=>String(v??'').replace(BAD,'').replace(/\s+/g,' ').trim().slice(0,n);
const cn=(v,n=1000)=>String(v??'').replace(BAD,'').replace(/\r\n?/g,'\n').trim().slice(0,n);
const okNum=x=>Number.isFinite(x)&&x>0&&x<1e10;
const MAXF=20e6;
function cleanLoan(o){if(!o||typeof o!=='object')return null;const id=cs(o.id,45);if(!/^V.{1,44}$/.test(id))return null;const principal=r2(Number(o.principal));const start=toISO(o.start);const name=cs(o.name,80);
 if(!okNum(principal)||!start||!name)return null;
 const pays=(Array.isArray(o.pays)?o.pays:[]).slice(0,5000).map(p=>Array.isArray(p)?[toISO(p[0]),r2(Number(p[1]))]:null).filter(p=>p&&p[0]&&okNum(p[1])).sort((x,y)=>x[0]<y[0]?-1:x[0]>y[0]?1:0);
 return{id,sheet:cs(o.sheet||id.slice(1),31),no:cs(o.no||id.slice(1),30),name,work:cs(o.work,80),native:cs(o.native,80),address:cs(o.address,200),phone:cs(o.phone,20).replace(/[^\d+]/g,''),notes:cn(o.notes,500),principal,start,pays}}
function cleanState(o){if(!o||typeof o!=='object'||!Array.isArray(o.loans))return null;const seen=new Set(),loans=[];
 o.loans.slice(0,3000).forEach(x=>{const l=cleanLoan(x);if(l&&!seen.has(l.id)){seen.add(l.id);loans.push(l)}});
 const base={};if(o.base&&typeof o.base==='object')Object.keys(o.base).slice(0,3000).forEach(k=>{const l=cleanLoan(o.base[k]);if(l&&l.id===k)base[k]=l});
 const del=(Array.isArray(o.del)?o.del:[]).map(x=>cs(x,45)).filter(x=>/^V.{1,44}$/.test(x)).slice(0,3000);
 const log=(Array.isArray(o.log)?o.log:[]).slice(-400).map(g=>g&&({id:cs(g.id,45),ch:cs(g.ch,30),date:toISO(g.date)})).filter(g=>g&&g.id&&g.date);
 const audit=(Array.isArray(o.audit)?o.audit:[]).slice(-150).map(g=>g&&({t:cs(g.t,20),m:cs(g.m,160)})).filter(g=>g&&g.m);
 const st=o.settings&&typeof o.settings==='object'?o.settings:{};const settings={biz:cs(st.biz,60)||DEF.biz,cc:String(st.cc||'').replace(/\D/g,'').slice(0,4)||'91',gap:Math.min(60,Math.max(1,parseInt(st.gap,10)||3)),skipSun:st.skipSun!==false,tpl:cn(st.tpl,1000)||TPL_EN,theme:['auto','light','dark'].includes(st.theme)?st.theme:'auto',lockMin:[0,1,5,15].includes(+st.lockMin)?+st.lockMin:5};
 const x=o.xl&&typeof o.xl==='object'?{name:cs(o.xl.name,100),mtime:Number(o.xl.mtime)||0,size:Number(o.xl.size)||0,at:cs(o.xl.at,40),write:o.xl.write!==false}:null;
 const q=o.sec&&typeof o.sec==='object'&&typeof o.sec.salt==='string'&&typeof o.sec.hash==='string'&&o.sec.salt.length<64&&o.sec.hash.length<128?{salt:o.sec.salt,hash:o.sec.hash,iter:Math.min(2e6,Math.max(1e5,Number(o.sec.iter)||2e5)),fails:Number(o.sec.fails)||0,until:Number(o.sec.until)||0}:null;
 const bk=Number(o.bk)>0&&Number(o.bk)<9e15?Number(o.bk):0;
 return{v:2,loans,base,del,log,audit,settings,xl:x,sec:q,bk}}
let S=null;try{S=cleanState(JSON.parse(stGet(KEY)))}catch(e){S=null}
if(!S){S=cleanState({loans:[],base:{}});
 try{const o=JSON.parse(stGet('loandesk_v1'));if(o&&o.settings){const s=o.settings;S.settings.cc=String(s.cc||'91').replace(/\D/g,'').slice(0,4)||'91';S.settings.gap=Math.min(60,Math.max(1,parseInt(s.gap,10)||3));if(s.tplL)S.settings.tpl=cn(s.tplL,1000)||TPL_EN;if(s.biz)S.settings.biz=cs(s.biz,60)||DEF.biz}}catch(e){}save()}
locked=!!S.sec;
function save(){if(!stPut(KEY,JSON.stringify(S))&&!save.w){save.w=1;setTimeout(()=>toast('Browser storage is blocked here. Changes live only until you close this page. Download a backup.'),50)}}
function toast(t){const e=$('#toast');e.textContent=t;e.style.display='block';clearTimeout(toast.t);toast.t=setTimeout(()=>e.style.display='none',3600)}
function aud(m){const d=new Date();S.audit.push({t:iso(d)+' '+pad(d.getHours())+':'+pad(d.getMinutes()),m:cs(m,160)});S.audit=S.audit.slice(-150)}
function applyTheme(){const t=S.settings.theme;if(t==='light'||t==='dark')document.documentElement.dataset.theme=t;else delete document.documentElement.dataset.theme}
/* ---------- loan maths ---------- */
function calc(l){const pays=l.pays;const paid=r2(pays.reduce((a,p)=>a+p[1],0));const out=r2(Math.max(l.principal-paid,0));
 const c={};pays.forEach(p=>c[p[1]]=(c[p[1]]||0)+1);let usual=0,mx=0;for(const k in c)if(c[k]>mx||(c[k]===mx&&+k>usual)){mx=c[k];usual=+k}
 usual=Math.min(usual||Math.round(l.principal/100)||1,out||usual||1);
 const last=pays.length?pays[pays.length-1][0]:null;const closed=paid>=l.principal;const t=today();
 let missed=0;if(!closed){const ref=last||l.start;let k=Math.max(days(t,ref),0);let su=0;if(S.settings.skipSun){for(let i=1;i<=k;i++)if(P(addD(ref,i)).getDay()===0)su++}missed=Math.max(k-su,0)}
 let bal=l.principal;const rows=pays.map((p,i)=>{bal=r2(bal-p[1]);return{i,d:p[0],a:p[1],bal}});
 return{paid,out,usual,last,closed,missed,rows,due:!closed&&missed>=S.settings.gap,paidOn:d=>pays.filter(p=>p[0]===d).reduce((a,p)=>a+p[1],0)}}
const status=(l,c)=>c.closed?'<span class="tag ok">Closed</span>':c.last===today()?'<span class="tag ok">Paid today</span>':c.missed>=S.settings.gap?`<span class="tag over">${c.missed} days missed</span>`:c.missed>0?`<span class="tag soon">${c.missed} day${c.missed>1?'s':''} missed</span>`:'<span class="tag mut">On track</span>';
/* ---------- phones & WhatsApp ---------- */
function num(p){let d=String(p||'').replace(/\D/g,'').replace(/^0+/,'');const cc=String(S.settings.cc).replace(/\D/g,'');if(d.length===10)d=cc+d;return d}
function validPhone(p){const d=num(p);if(d.length<11||d.length>15)return false;const cc=String(S.settings.cc).replace(/\D/g,'');if(cc==='91'&&d.startsWith('91'))return /^91[6-9]\d{9}$/.test(d);return true}
const waUrl=(p,t)=>'https://wa.me/'+num(p)+'?text='+encodeURIComponent(t);
function waOpen(l,msg,kind){if(!validPhone(l.phone)){toast(l.phone?'The number for '+l.name+' looks invalid. Edit it first.':'No WhatsApp number for '+l.name+'. Add one first.');return false}
 const w=window.open(waUrl(l.phone,msg),'_blank');if(!w){toast('Pop-up blocked. Allow pop-ups for this page, then try again.');return false}try{w.opener=null}catch(e){}
 S.log.push({id:l.id,ch:kind||'WhatsApp',date:today()});S.log=S.log.slice(-400);save();return true}
function fill(l,c){const m={name:l.name,no:l.no,biz:S.settings.biz,bal:money(c.out),emi:money(c.usual),last:c.last?fd(c.last):'not yet',total:money(l.principal),paid:money(c.paid)};return S.settings.tpl.replace(/\{(\w+)\}/g,(a,k)=>k in m?m[k]:a)}
function stmt(l){const c=calc(l);const r=c.rows.slice(-5).map(x=>`• ${fd(x.d)}  ${money(x.a)}`).join('\n');
 return `*${S.settings.biz} – Loan statement*\nLoan No: ${l.no}\nName: ${l.name}\nLoan amount: ${money(l.principal)}\nPaid so far: ${money(c.paid)} (${c.rows.length} payments)\n*Balance: ${money(c.out)}*\n`+(r?`\nRecent payments:\n${r}\n`:'')+(c.closed?'\nLoan fully repaid. Thank you!':'\nThank you.')}
function receipt(l,date,amt){const c=calc(l);return `*${S.settings.biz} – Payment received*\n${l.name} (Loan ${l.no})\nAmount: ${money(amt)}\nDate: ${fd(date)}\n*Balance: ${money(c.out)}*\n`+(c.closed?'Loan fully repaid. Thank you!':'Thank you.')}
/* ---------- excel read / write (ExcelJS) ---------- */
function cv(c){let v=c&&c.value;if(v&&typeof v==='object'&&!(v instanceof Date)){if('result' in v)v=v.result;else if(v.richText)v=v.richText.map(t=>t.text).join('');else if(v.text!==undefined)v=v.text;else v=null;if(v&&typeof v==='object'&&!(v instanceof Date))v=null}return v===undefined?null:v}
function toISO(v){if(v==null||v==='')return'';if(v instanceof Date)return isNaN(v)?'':v.getUTCFullYear()+'-'+pad(v.getUTCMonth()+1)+'-'+pad(v.getUTCDate());
 if(typeof v==='number'&&v>20000&&v<80000)return toISO(new Date(Date.UTC(1899,11,30)+Math.round(v)*864e5));
 const s=String(v).trim();let m=s.match(/^(\d{4})[-\/.](\d{1,2})[-\/.](\d{1,2})/);if(m)return ck(m[1],m[2],m[3]);m=s.match(/^(\d{1,2})[-\/.](\d{1,2})[-\/.](\d{4})/);return m?ck(m[3],m[2],m[1]):''}
function ck(y,mo,d){y=+y;mo=+mo;d=+d;const t=new Date(y,mo-1,d);return t.getFullYear()===y&&t.getMonth()===mo-1&&t.getDate()===d?y+'-'+pad(mo)+'-'+pad(d):''}
const pn=v=>{if(typeof v==='number')return v;const x=parseFloat(String(v??'').replace(/[^0-9.\-]/g,''));return x};
const utc=s=>{const[y,m,d]=s.split('-').map(Number);return new Date(Date.UTC(y,m-1,d))};
function parseLoans(wb){if(wb.worksheets.length>300)throw new Error('too many sheets');const loans=[],skipped=[];wb.eachSheet(ws=>{const h={};for(let c=1;c<=12;c++){const v=cv(ws.getCell(1,c));if(v!=null)h[String(v).trim().toLowerCase()]=c}
 if(!('no' in h)||!('name' in h)){skipped.push(ws.name+': not a loan sheet');return}
 const g=k=>{const c=h[k];return c?cv(ws.getCell(2,c)):null};const T=v=>v==null?'':String(v).trim();
 let ph=g('mobile')??g('phone')??g('whatsapp');ph=typeof ph==='number'?String(Math.round(ph)):T(ph);
 const l={id:'V'+ws.name,sheet:ws.name,no:T(g('no'))||ws.name,name:T(g('name')),work:T(g('work')),native:T(g('native')),address:T(g('address')),notes:T(g('notes')),phone:ph.replace(/[^\d+]/g,''),principal:pn(g('amount')),start:toISO(g('date')),pays:[]};
 for(let r=5;r<=Math.min(ws.rowCount,1500);r++){const d=toISO(cv(ws.getCell(r,2))),a=pn(cv(ws.getCell(r,3)));const raw=cv(ws.getCell(r,2));if(d&&a>0)l.pays.push([d,r2(a)])}
 l.pays.sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0);if(!l.start&&l.pays.length)l.start=l.pays[0][0];
 const cl=cleanLoan(l);if(!cl){skipped.push(ws.name+': missing name, amount or date');return}loans.push(cl)});return{loans,skipped}}
const FIELDS=['no','name','work','native','address','phone','notes','principal','start'];
const ms=pays=>{const m=Object.create(null);pays.forEach(p=>{const k=fmtKey(p[0],p[1]);m[k]=(m[k]||0)+1});return m};
const fromMs=m=>{const o=[];for(const k in m)for(let i=0;i<m[k];i++){const[d,a]=k.split('|');o.push([d,+a])}return o.sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0)};
function sameMs(a,b){const A=ms(a),B=ms(b);const ks=new Set([...Object.keys(A),...Object.keys(B)]);for(const k of ks)if((A[k]||0)!==(B[k]||0))return false;return true}
function isDirty(l){const b=S.base[l.id];return!b||FIELDS.some(f=>l[f]!==b[f])||!sameMs(l.pays,b.pays)}
const pending=()=>S.loans.filter(isDirty).length+S.del.length;
function mergeLoan(B,L,N){const m={...N};FIELDS.forEach(f=>{if(!B)m[f]=N[f]||L[f];else if(L[f]===B[f]||N[f]!==B[f])m[f]=N[f];else m[f]=L[f]});
 const nm=ms(N.pays);if(!B){const lm=ms(L.pays);for(const k in lm)nm[k]=Math.max(nm[k]||0,lm[k])}
 else{const bm=ms(B.pays),lm=ms(L.pays);const ks=new Set([...Object.keys(nm),...Object.keys(bm),...Object.keys(lm)]);
  for(const k of ks){const rem=Math.max((bm[k]||0)-(lm[k]||0),0),add=Math.max((lm[k]||0)-(bm[k]||0),0),xtra=Math.max((nm[k]||0)-(bm[k]||0),0);nm[k]=Math.max((nm[k]||0)-rem,0)+Math.max(add-xtra,0)}}
 m.pays=fromMs(nm);m.sheet=N.sheet;m.id=N.id;return m}
function applyIncoming(inc){const rep={added:0,changed:0,removed:0,newPays:0};const ids=new Set(inc.map(l=>l.id));const next=[];
 inc.forEach(N=>{const L=S.loans.find(x=>x.id===N.id),B=S.base[N.id];
  if(S.del.includes(N.id)){return}
  if(!L){next.push(clone(N));rep.added++}else{const m=mergeLoan(B,L,N);if(B&&(FIELDS.some(f=>m[f]!==L[f])||!sameMs(m.pays,L.pays))){rep.changed++;rep.newPays+=Math.max(m.pays.length-L.pays.length,0)}next.push(m)}});
 S.loans.forEach(L=>{if(ids.has(L.id))return;const B=S.base[L.id];if(B&&!isDirty(L)){rep.removed++;return}next.push(L)});
 S.del=S.del.filter(id=>ids.has(id));S.base={};inc.forEach(N=>S.base[N.id]=clone(N));S.loans=sortLoans(next);return rep}
const sortLoans=a=>a.slice().sort((x,y)=>(parseFloat(x.no)||0)-(parseFloat(y.no)||0)||x.no.localeCompare(y.no));
const sty=(c,p)=>{c.style=Object.assign({},JSON.parse(JSON.stringify(c.style||{})),p)};
const STY={hdr:{font:{name:'Arial',bold:true},fill:{type:'pattern',pattern:'solid',fgColor:{argb:'FFC9DAF8'}},alignment:{horizontal:'center'}},ctr:{font:{name:'Arial'},alignment:{horizontal:'center'}}};
function initSheet(ws){['No','Name','Work','Native','Amount','Date','Mobile','Address','Notes'].forEach((t,i)=>{const c=ws.getCell(1,i+1);c.value=t;c.style=clone(STY.hdr)});
 [5,16,16,16,10,12,14,24,24].forEach((w,i)=>ws.getColumn(i+1).width=w);['Date','Amount','Balance'].forEach((t,i)=>{const c=ws.getCell(4,i+2);c.value=t;c.style={font:{name:'Arial',bold:true},alignment:{horizontal:'center'}}});
 for(let i=1;i<=100;i++){const c=ws.getCell(4+i,1);c.value=i;c.style=clone(STY.ctr)}
 for(let r=5;r<=104;r++){ws.getCell(r,2).style={font:{name:'Arial'},numFmt:'dd/mm/yyyy',alignment:{horizontal:'center'}};ws.getCell(r,3).style={font:{name:'Arial'},fill:{type:'pattern',pattern:'solid',fgColor:{argb:'FFFFE599'}}}}
 const gs={font:{name:'Arial',bold:true},fill:{type:'pattern',pattern:'solid',fgColor:{argb:'FFB6D7A8'}}};ws.getCell('D5').value={formula:'SUM(E2-C106)',result:0};ws.getCell('D5').style=clone(gs);
 ws.getCell('C106').value={formula:'SUM(C5:C104)',result:0};ws.getCell('C106').style=clone(gs)}
function totalRow(ws){for(let r=5;r<=Math.max(ws.rowCount,106);r++){const v=ws.getCell(r,3).value;if(v&&typeof v==='object'&&/^SUM\(C5:C\d+\)$/i.test(v.formula||''))return r}return 106}
function writeSheet(wb,l){let ws=wb.getWorksheet(l.sheet||l.no);if(!ws){ws=wb.addWorksheet(String(l.sheet||l.no));initSheet(ws)}l.sheet=ws.name;
 const hc={};for(let c=1;c<=12;c++){const v=cv(ws.getCell(1,c));if(v!=null)hc[String(v).trim().toLowerCase()]=c}
 const col=(k,def,title)=>{if(hc[k])return hc[k];hc[k]=def;const c=ws.getCell(1,def);c.value=title;if(ws.getCell(1,6).style)c.style=clone(ws.getCell(1,6).style);return def};
 const set=(c,v)=>{ws.getCell(2,c).value=v};set(hc.no||1,isNaN(+l.no)?l.no:+l.no);set(hc.name||2,l.name);set(hc.work||3,l.work);set(hc.native||4,l.native);set(hc.amount||5,l.principal);
 const dc=ws.getCell(2,hc.date||6);dc.value=utc(l.start);if(dc.numFmt!=='dd/mm/yyyy')sty(dc,{numFmt:'dd/mm/yyyy'});
 ws.getCell(2,col('mobile',7,'Mobile')).value=l.phone?(/^\d{8,15}$/.test(l.phone)?+l.phone:l.phone):null;ws.getCell(2,col('address',8,'Address')).value=l.address||null;ws.getCell(2,col('notes',9,'Notes')).value=l.notes||null;
 let tr=totalRow(ws);const n=l.pays.length;if(n>tr-5){const nt=5+n+1;for(let c=2;c<=4;c++){const o=ws.getCell(tr,c),d=ws.getCell(nt,c);d.value=o.value;d.style=clone(o.style);o.value=null}tr=nt;ws.getCell('D5').value={formula:'SUM(E2-C'+tr+')',result:0};ws.getCell(tr,3).value={formula:'SUM(C5:C'+(tr-1)+')',result:0}}
 for(let i=0;i<tr-5;i++){const r=5+i;if(!ws.getCell(r,1).value){ws.getCell(r,1).value=i+1;sty(ws.getCell(r,1),{alignment:{horizontal:'center'}})}
  const b=ws.getCell(r,2),c=ws.getCell(r,3);if(i<n){b.value=utc(l.pays[i][0]);if(b.numFmt!=='dd/mm/yyyy')sty(b,{numFmt:'dd/mm/yyyy',alignment:{horizontal:'center'}});c.value=l.pays[i][1]}else{b.value=null;c.value=null}}
 const t=calc(l);const d5=ws.getCell('D5').value;if(d5&&d5.formula)ws.getCell('D5').value={formula:d5.formula,result:t.out};const tv=ws.getCell(tr,3).value;if(tv&&tv.formula)ws.getCell(tr,3).value={formula:tv.formula,result:t.paid}}
async function patchBuffer(buf){const wb=new ExcelJS.Workbook();if(buf)await wb.xlsx.load(buf);return wb}
async function applyDirty(wb,all){S.loans.filter(l=>all||isDirty(l)).forEach(l=>writeSheet(wb,l));S.del.forEach(id=>{const ws=wb.getWorksheet(id.slice(1));if(ws)wb.removeWorksheet(ws.id)});wb.calcProperties={fullCalcOnLoad:true}}
/* ---------- IndexedDB ---------- */
const idb=new Promise(res=>{try{const r=indexedDB.open('loandesk',1);r.onupgradeneeded=()=>r.result.createObjectStore('k');r.onsuccess=()=>res(r.result);r.onerror=()=>res(null)}catch(e){res(null)}});
const idbGet=async k=>{const d=await idb;return d?new Promise(r=>{const q=d.transaction('k').objectStore('k').get(k);q.onsuccess=()=>r(q.result);q.onerror=()=>r(null)}):null};
const idbSet=async(k,v)=>{const d=await idb;return d?new Promise(r=>{const t=d.transaction('k','readwrite');t.objectStore('k').put(v,k);t.oncomplete=()=>r(true);t.onerror=()=>r(false)}):false};
/* ---------- sync with the Excel file ---------- */
let H=null,perm={r:false,w:false},busy=false,lastTry=0,xlErr='',needRefresh=false;
const FSA=!!window.showOpenFilePicker;
async function chkPerm(){if(!H)return;try{perm.r=(await H.queryPermission({mode:'read'}))==='granted';perm.w=(await H.queryPermission({mode:'readwrite'}))==='granted'}catch(e){perm={r:false,w:false}}}
async function connectXl(){if(!FSA)return toast('This browser cannot link a file. Use Upload Excel instead (Chrome or Edge on a computer can link live).');
 try{const[h]=await showOpenFilePicker({types:[{description:'Excel workbook',accept:{'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':['.xlsx']}}]});H=h;await idbSet('h',h);
  try{await h.requestPermission({mode:'readwrite'})}catch(e){}await chkPerm();S.xl={name:h.name,mtime:0,size:0,at:'',write:true};save();await pullXl(true)}catch(e){if(e.name!=='AbortError')toast('Could not open the file: '+e.message)}}
async function reconnectXl(){if(!H)return;try{await H.requestPermission({mode:'readwrite'})}catch(e){try{await H.requestPermission({mode:'read'})}catch(e2){}}await chkPerm();await pullXl(true);render()}
async function disconnectXl(){H=null;S.xl=null;await idbSet('h',null);save();render();toast('Excel link removed. Your data stays in the app.')}
async function pullXl(force){if(!H||busy)return;busy=true;try{const f=await H.getFile();if(f.size>MAXF)throw new Error('file larger than 20 MB');if(!force&&S.xl&&f.lastModified===S.xl.mtime&&f.size===S.xl.size){busy=false;return}
  const buf=await f.arrayBuffer();const wb=await patchBuffer(buf);const{loans,skipped}=parseLoans(wb);if(!loans.length)throw new Error('no loan sheets found in this workbook');
  const rep=applyIncoming(loans);S.xl={...S.xl,mtime:f.lastModified,size:f.size,at:new Date().toISOString()};xlErr='';if(rep.added+rep.changed+rep.removed)aud(`Excel sync: ${rep.changed} changed, ${rep.added} new, ${rep.removed} removed`);save();await idbSet('last',buf);refresh();
  const ch=rep.added+rep.changed+rep.removed;if(force||ch)toast(force?`Synced ${loans.length} loans from ${S.xl.name}.`:`Excel updated: ${rep.changed} changed, ${rep.added} new, ${rep.removed} removed.`);
  if(skipped.length&&force)setTimeout(()=>toast('Skipped: '+skipped.slice(0,3).join('; ')),3300)}catch(e){xlErr='Could not read Excel ('+(e.message||e.name)+'). Will retry.';if(force)toast(xlErr)}busy=false;if(pending()&&S.xl&&S.xl.write)pushXl()}
async function pushXl(){if(!H||busy||!S.xl||!S.xl.write||!pending())return;await chkPerm();if(!perm.w){xlErr='Excel is read-only until you allow editing.';return}
 busy=true;lastTry=Date.now();try{const f=await H.getFile();if(f.size>MAXF)throw new Error('file larger than 20 MB');const buf=await f.arrayBuffer();const wb=await patchBuffer(buf);const{loans}=parseLoans(wb);applyIncoming(loans);
  const snaps=(await idbGet('snaps'))||[];if(!snaps.length||Date.now()-snaps[snaps.length-1].t>6e5){snaps.push({t:Date.now(),buf});await idbSet('snaps',snaps.slice(-5))}
  await applyDirty(wb);const out=await wb.xlsx.writeBuffer();const f1=await H.getFile();if(f1.lastModified!==f.lastModified||f1.size!==f.size){busy=false;lastTry=0;await pullXl(true);return}const w=await H.createWritable();await w.write(out);await w.close();const f2=await H.getFile();
  S.xl.mtime=f2.lastModified;S.xl.size=f2.size;S.xl.at=new Date().toISOString();S.loans.forEach(l=>{if(isDirty(l))S.base[l.id]=clone(l)});S.del.forEach(id=>delete S.base[id]);S.del=[];xlErr='';save();await idbSet('last',out);refresh();toast('Saved to '+S.xl.name)}
 catch(e){xlErr=(e.name==='NoModificationAllowedError'||e.name==='NotReadableError'||/lock|busy|in use/i.test(e.message))?'Excel could not be saved because the file is open or locked. Changes are kept in the app and will save when it is free.':'Could not save to Excel: '+(e.message||e.name);toast(xlErr)}busy=false;refresh()}
async function tick(){if(!H||document.hidden)return;await chkPerm();if(!perm.r){render();return}try{const f=await H.getFile();if(!S.xl||f.lastModified!==S.xl.mtime||f.size!==S.xl.size)await pullXl(false);else if(pending()&&S.xl.write&&Date.now()-lastTry>15000)await pushXl()}catch(e){}}
let pt;function touched(){save();refresh();clearTimeout(pt);pt=setTimeout(pushXl,700)}
async function uploadXl(file){if(!file)return;if(file.size>MAXF)return toast('That file is larger than 20 MB.');try{const buf=await file.arrayBuffer();const wb=await patchBuffer(buf);const{loans,skipped}=parseLoans(wb);if(!loans.length)return toast('No loan sheets found. Sheets need No, Name, Work, Native, Amount, Date in row 1.');
  const rep=applyIncoming(loans);aud(`Excel upload: ${rep.changed} changed, ${rep.added} new, ${rep.removed} removed`);await idbSet('last',buf);save();refresh();toast(`Imported ${loans.length} loans: ${rep.added} new, ${rep.changed} updated, ${rep.removed} removed.`+(skipped.length?' Skipped '+skipped.length+'.':''))}catch(e){toast('Could not read that file. Use an .xlsx workbook.')}}
async function buildXl(){const buf=H?await(await H.getFile()).arrayBuffer():await idbGet('last');const wb=await patchBuffer(buf||null);await applyDirty(wb,!buf);return wb.xlsx.writeBuffer()}
async function downloadXl(){try{dlBuf(await buildXl(),'VSM_Finance_'+today()+'.xlsx');S.bk=Date.now();save();render()}catch(e){toast('Could not build the Excel file: '+e.message)}}
async function shareXl(){try{const b=await buildXl();const f=new File([b],'VSM_Finance_'+today()+'.xlsx',{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'});if(navigator.canShare&&navigator.canShare({files:[f]}))await navigator.share({files:[f],title:S.settings.biz});else dlBuf(b,f.name);S.bk=Date.now();save();render()}catch(e){if(e.name!=='AbortError')toast('Could not share: '+e.message)}}
function dlBuf(b,name){const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([b]));a.download=name;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),5000)}
function dl(name,txt,type){dlBuf(new Blob([txt],{type}),name)}
function refresh(){if($('#dlg').open){needRefresh=true;return}render()}
/* ---------- UI ---------- */
let tab='dash',U={q:'',f:'active',sort:'no',cd:today(),cq:'',edit:null};
const T=[['dash','◧','Home'],['col','＋','Collect'],['loans','☰','Loans'],['rem','✉','Remind'],['set','⚙','Excel']];
function xlChip(){if(!S.xl)return`<span class="chip" data-a="goset"><i></i>Excel not linked</span>`;if(H&&!perm.r)return`<span class="chip warn" data-a="reconnect"><i></i>Tap to reconnect Excel</span>`;
 const p=pending();return`<span class="chip ${xlErr?'warn':'live'}" data-a="goset"><i></i>${esc(S.xl.name)}${p?' · '+p+' to save':' · synced'}</span>`}
function render(){if(locked){showLock();return}hideLock();$('#nav').innerHTML=`<div class="brand">VSM Finance<small>Loan Desk</small></div>`+T.map(t=>`<button class="${tab===t[0]?'on':''}" data-a="tab" data-t="${t[0]}"><span class="ico">${t[1]}</span>${t[2]}</button>`).join('');
 const title={dash:'Today',col:'Collect payments',loans:'Loans',rem:'Reminders',set:'Excel & settings'}[tab];
 $('#m').innerHTML=`<div class="top"><h1>${title}</h1><span class="sp">${xlChip()}</span></div>`+(storeOk?'':'<div class="box over">Browser storage is blocked in this mode. Changes are kept only until you close the page. Download a backup from the Excel tab, or open the app in a normal browser tab.</div>')+({dash,col,loans,rem,set})[tab]()}
function agg(){const t=today(),ym=t.slice(0,7);const I=S.loans.map(l=>({l,c:calc(l)}));const act=I.filter(x=>!x.c.closed);
 const all=S.loans.flatMap(l=>l.pays);return{I,act,lent:r2(S.loans.reduce((a,l)=>a+l.principal,0)),paid:r2(I.reduce((a,x)=>a+x.c.paid,0)),out:r2(act.reduce((a,x)=>a+x.c.out,0)),
 td:r2(all.filter(p=>p[0]===t).reduce((a,p)=>a+p[1],0)),mo:r2(all.filter(p=>p[0].slice(0,7)===ym).reduce((a,p)=>a+p[1],0)),paidToday:act.filter(x=>x.c.last===t||x.c.paidOn(t)>0).length,due:act.filter(x=>x.c.due)}}
function chart(){const days_=[];for(let i=29;i>=0;i--)days_.push(addD(today(),-i));const all=S.loans.flatMap(l=>l.pays);const v=days_.map(d=>all.filter(p=>p[0]===d).reduce((a,p)=>a+p[1],0));const mx=Math.max(...v,1);
 return`<svg viewBox="0 0 300 90" width="100%" role="img" aria-label="Collections, last 30 days">${v.map((x,i)=>`<rect x="${i*10+1}" y="${80-x/mx*72}" width="8" height="${Math.max(x/mx*72,x?1:0)}" rx="1.5" fill="${days_[i]===today()?'var(--acc)':'var(--yel)'}"><title>${fs(days_[i])}: ${money(x)}</title></rect>`).join('')}<line x1="0" x2="300" y1="80.5" y2="80.5" stroke="var(--line)"/><text x="0" y="89" font-size="6.5" fill="var(--mut)">${fs(days_[0])}</text><text x="300" y="89" font-size="6.5" text-anchor="end" fill="var(--mut)">Today</text></svg>`}
function welcome(){return`<div class="box"><h2 style="margin-top:0">Welcome to ${esc(S.settings.biz)}</h2><p class="mut">Your loans live only on this phone. Bring your book in once, then collect every day.</p>
 <div class="row"><button class="p" data-a="upload">Import Excel workbook</button><button data-a="rs">Restore a backup</button><button data-a="newloan">Add a loan by hand</button></div>
 <p class="mut" style="margin-bottom:0">Excel: one sheet per loan with No, Name, Work, Native, Amount, Date in row 1, the values in row 2, and payments (date, amount) from row 5, the same layout as your current workbook.</p></div>`}
function bkAge(){return S.bk?Math.floor((Date.now()-S.bk)/864e5):null}
function bkNudge(){if(!S.loans.length)return'';const n=bkAge();if(n!==null&&n<7)return'';
 return`<div class="box" style="border-color:var(--soon)"><b class="soon">${n===null?'No backup yet.':'Last backup '+n+' days ago.'}</b> <span class="mut">If this phone is lost or the app is cleared, your loans go with it. Keep a copy somewhere else.</span><div class="row" style="margin-top:10px"><button class="p" data-a="sharexl">Share Excel</button><button data-a="bkenc">Encrypted backup</button></div></div>`}
function dash(){if(!S.loans.length)return welcome();const a=agg();const pct=a.act.length?Math.round(a.paidToday/a.act.length*100):0;const rec=S.loans.flatMap(l=>l.pays.map(p=>({l,p}))).sort((x,y)=>y.p[0].localeCompare(x.p[0])).slice(0,6);
 return bkNudge()+`<div class="hero"><div class="box" style="margin:0"><span class="mut">Collected today</span><div class="big num">${money(a.td)}</div><div class="mut" style="margin:6px 0">${a.paidToday} of ${a.act.length} active loans paid</div><div class="bar"><i style="width:${pct}%"></i></div><div class="row" style="margin-top:12px"><button class="p" data-a="tab" data-t="col">Collect payments</button><button class="w" data-a="summary">Send summary on WhatsApp</button></div></div>
 <div class="box" style="margin:0"><span class="mut">Last 30 days</span>${chart()}</div></div>
 <div class="grid"><div class="stat"><span>Total lent</span><b class="num">${money(a.lent)}</b></div><div class="stat g"><span>Collected to date</span><b class="num">${money(a.paid)}</b></div><div class="stat y"><span>Outstanding</span><b class="num">${money(a.out)}</b></div><div class="stat"><span>This month</span><b class="num">${money(a.mo)}</b></div><div class="stat"><span>Active / closed</span><b class="num">${a.act.length} / ${S.loans.length-a.act.length}</b></div><div class="stat r"><span>Need a reminder</span><b class="num">${a.due.length}</b></div></div>
 <div class="row"><h2 style="margin:0">Needs attention</h2><button class="sp s" data-a="tab" data-t="rem">All reminders</button></div><div style="height:10px"></div>
 ${a.due.length?`<div class="box">${a.due.sort((x,y)=>y.c.missed-x.c.missed).slice(0,8).map(x=>loanRow(x.l,x.c)).join('')}</div>`:'<div class="box empty">Nobody is behind. Good.</div>'}
 <h2>Recent payments</h2><div class="box tw"><table>${rec.map(r=>`<tr><td>${fs(r.p[0])}</td><td><a href="#" data-a="open" data-id="${esc(r.l.id)}" style="color:inherit">${esc(r.l.name)}</a> <span class="mut">#${esc(r.l.no)}</span></td><td class="r num">${money(r.p[1])}</td></tr>`).join('')||'<tr><td class="mut">No payments yet.</td></tr>'}</table></div>`}
function loanRow(l,c){const pct=Math.min(100,Math.round(c.paid/l.principal*100));return`<div class="loan"><div><span class="n" data-a="open" data-id="${esc(l.id)}">${esc(l.name)}</span> <span class="mut">#${esc(l.no)}</span><br><span class="mut" style="font-size:13px">${esc([l.work,l.native].filter(Boolean).join(' · '))}</span><div class="mob num">Balance <b>${money(c.out)}</b> ${status(l,c)}</div></div>
 <div class="hide num"><span class="mut" style="font-size:12px">Balance</span><br><b>${money(c.out)}</b></div><div class="hide"><div class="bar" style="margin-bottom:4px"><i style="width:${pct}%"></i></div><span class="mut" style="font-size:12px">${pct}% of ${money(l.principal)}</span></div>
 <div class="hide">${status(l,c)}<br><span class="mut" style="font-size:12px">last ${c.last?fs(c.last):'never'}</span></div>
 <div class="row" style="gap:6px">${c.closed?'':`<button class="s w" data-a="remind" data-id="${esc(l.id)}" title="WhatsApp reminder">WhatsApp</button>`}<button class="s" data-a="open" data-id="${esc(l.id)}">Open</button></div></div>`}
function loans(){const q=U.q.toLowerCase();let I=S.loans.map(l=>({l,c:calc(l)}));
 const F={active:x=>!x.c.closed,due:x=>x.c.due,closed:x=>x.c.closed,all:()=>true};I=I.filter(F[U.f]).filter(x=>!q||[x.l.name,x.l.no,x.l.work,x.l.native,x.l.phone,x.l.address,x.l.notes].join(' ').toLowerCase().includes(q));
 const so={no:(a,b)=>(parseFloat(a.l.no)||0)-(parseFloat(b.l.no)||0),bal:(a,b)=>b.c.out-a.c.out,miss:(a,b)=>b.c.missed-a.c.missed,name:(a,b)=>a.l.name.localeCompare(b.l.name)};I.sort(so[U.sort]);
 const cnt=k=>S.loans.map(l=>({l,c:calc(l)})).filter(F[k]).length;
 return`<div class="row" style="margin-bottom:12px"><input id="q" placeholder="Search name, number, work, place, phone" value="${esc(U.q)}" style="max-width:340px"><select id="so" style="width:auto"><option value="no" ${U.sort==='no'?'selected':''}>Sort: loan no</option><option value="bal" ${U.sort==='bal'?'selected':''}>Sort: balance</option><option value="miss" ${U.sort==='miss'?'selected':''}>Sort: days missed</option><option value="name" ${U.sort==='name'?'selected':''}>Sort: name</option></select><button class="p sp" data-a="newloan">Add loan</button></div>
 <div class="bar2">${[['active','Active'],['due','Behind'],['closed','Closed'],['all','All']].map(f=>`<button class="fchip ${U.f===f[0]?'on':''}" data-a="filter" data-f="${f[0]}">${f[1]} ${cnt(f[0])}</button>`).join('')}</div>
 <div class="box" id="list">${I.length?I.map(x=>loanRow(x.l,x.c)).join(''):'<div class="empty">No loans match.</div>'}</div>`}
function col(){const d=U.cd,q=U.cq.toLowerCase();const I=S.loans.map(l=>({l,c:calc(l)})).filter(x=>(!x.c.closed||x.c.paidOn(d)>0)&&(!q||(x.l.name+' '+x.l.no).toLowerCase().includes(q)));
 I.sort((a,b)=>(a.c.paidOn(d)>0)-(b.c.paidOn(d)>0)||(parseFloat(a.l.no)||0)-(parseFloat(b.l.no)||0));const tot=r2(S.loans.flatMap(l=>l.pays).filter(p=>p[0]===d).reduce((a,p)=>a+p[1],0));
 return`<div class="row" style="margin-bottom:12px"><label style="max-width:170px">Date<input type="date" id="cd" value="${d}" max="${addD(today(),0)}"></label><label style="max-width:300px;flex:1">Find borrower<input id="cq" placeholder="Name or number" value="${esc(U.cq)}"></label><div class="sp"><span class="mut">Collected on this date</span><br><b class="num" style="font:700 22px var(--h)">${money(tot)}</b></div></div>
 <div class="box" id="clist">${I.length?I.map(({l,c})=>{const p=c.paidOn(d);return`<div class="col"><div><span class="n" style="cursor:pointer;font-weight:600" data-a="open" data-id="${esc(l.id)}">${esc(l.name)}</span> <span class="mut">#${esc(l.no)}</span><br><span class="mut" style="font-size:12.5px">Balance ${money(c.out)}${c.last?' · last '+fs(c.last):''}</span></div><div class="hide mut num">usual ${money(c.usual)}</div>
 ${p?`<div class="ok num" style="font-weight:600">✓ ${money(p)}</div><div class="row" style="gap:6px;justify-content:flex-end"><button class="s w" data-a="receipt" data-id="${esc(l.id)}" data-d="${esc(d)}" title="Send receipt on WhatsApp">Receipt</button><button class="s d" data-a="undo" data-id="${esc(l.id)}" data-d="${esc(d)}">Undo</button></div>`:`<input type="number" min="1" step="any" inputmode="decimal" placeholder="${c.usual}" id="ca_${esc(l.id)}" data-id="${esc(l.id)}" class="ci"><button class="s p" data-a="quickpay" data-id="${esc(l.id)}">Add</button>`}</div>`}).join(''):'<div class="empty">No active loans.</div>'}</div><p class="mut">Leave the box empty and press Add to record the usual amount. Payments are written to your Excel automatically when it is linked.</p>`}
function rem(){const a=agg();const rows=a.due.sort((x,y)=>y.c.missed-x.c.missed);
 return`<p class="mut" style="margin-top:0">Active loans with ${S.settings.gap} or more collection days without a payment${S.settings.skipSun?' (Sundays skipped)':''}. WhatsApp opens with the message ready; you press send.</p>
 ${rows.length?rows.map(({l,c})=>{const sent=S.log.filter(g=>g.id===l.id).slice(-1)[0];const ok=validPhone(l.phone);return`<div class="box"><div class="row"><b>${esc(l.name)}</b><span class="mut">#${esc(l.no)}</span>${status(l,c)}<span class="num mut">Balance ${money(c.out)} · last paid ${c.last?fd(c.last):'never'}</span>
 <span class="sp row" style="gap:6px"><button class="w" data-a="remind" data-id="${esc(l.id)}" ${ok?'':'disabled'}>WhatsApp</button>${ok?'':`<button data-a="edit" data-id="${esc(l.id)}">Add number</button>`}${ok?`<a class="btn" href="tel:+${num(l.phone)}">Call</a>`:''}<button data-a="copy" data-id="${esc(l.id)}">Copy</button></span></div><div class="msg">${esc(fill(l,c))}</div>${sent?`<div class="ok" style="font-size:12.5px;margin-top:4px">Last sent ${fd(sent.date)} via ${sent.ch}</div>`:''}</div>`}).join('')+`<div class="row"><button class="w" data-a="queue">Send to all, one by one</button><button data-a="copyall">Copy all messages</button></div>`:'<div class="box empty">Nobody is behind right now.</div>'}`}
function set(){const s=S.settings,x=S.xl;const opt=(v,o)=>o.map(([k,t])=>`<option value="${k}" ${String(v)===String(k)?'selected':''}>${t}</option>`).join('');
return`<div class="box"><h3>Excel link</h3><p class="mut">${x?`Linked to <b>${esc(x.name)}</b>${x.at?'. Last sync '+new Date(x.at).toLocaleTimeString():''}. Save in Excel and this page updates within seconds. Changes made here are written back to the file.`:(FSA?'Link your Excel file so this page updates every time you save it, and edits here go back into the file.':'This browser cannot link files live (Android and Safari cannot). After each Excel change, press Upload Excel now. To get your app changes back into Excel, use Share Excel or Download updated Excel.')}</p>
 ${xlErr?`<p class="over">${esc(xlErr)}</p>`:''}<div class="row">${FSA?`<button class="p" data-a="connect">${x?'Link a different file':'Link Excel file'}</button>`:''}${H&&!perm.r?'<button class="p" data-a="reconnect">Reconnect</button>':''}<button ${FSA?'':'class="p"'} data-a="upload">Upload Excel now</button><button data-a="dlxl">Download updated Excel</button>${navigator.share?'<button data-a="sharexl">Share Excel</button>':''}${x?'<button data-a="pullnow">Sync now</button><button class="d" data-a="disc">Unlink</button>':''}</div>
 ${x?`<label style="margin-top:12px;display:flex;gap:8px;align-items:center"><input type="checkbox" style="width:auto;min-height:0" id="s_write" ${x.write?'checked':''}> Write changes made in the app back into the Excel file</label>`:''}
 <p class="mut" style="margin-bottom:0">${pending()} change${pending()===1?'':'s'} waiting to reach Excel. Before saving, the app keeps a copy of your previous Excel in this browser.</p><div id="snaps"></div></div>
 <div class="box"><h3 style="margin-bottom:10px">Settings</h3><div class="f"><label>Business name<input id="s_biz" maxlength="60" value="${esc(s.biz)}"></label><label>Country code<input id="s_cc" inputmode="numeric" value="${esc(s.cc)}"></label><label>Remind after this many days without payment<input id="s_gap" type="number" min="1" max="60" value="${s.gap}"></label><label>Appearance<select id="s_theme">${opt(s.theme,[['auto','Match phone / computer'],['light','Light'],['dark','Dark']])}</select></label><label style="display:flex;gap:8px;align-items:center;margin-top:20px"><input type="checkbox" style="width:auto;min-height:0" id="s_sun" ${s.skipSun?'checked':''}>Do not count Sundays</label></div>
 <label style="margin-top:12px">Reminder message. Use {name} {no} {biz} {bal} {emi} {last} {paid} {total}<textarea id="s_tpl" rows="4" maxlength="1000">${esc(s.tpl)}</textarea></label><div class="row" style="margin-top:10px"><button class="p" data-a="saveset">Save settings</button><button data-a="tplen">Use English message</button><button data-a="tplta">Use Tamil message</button></div></div>
 <div class="box"><h3 style="margin-bottom:10px">Security</h3>${!subtle?'<p class="mut">PIN lock and encryption need a secure page. They are not available in this mode.</p>':S.sec?`<p class="ok" style="margin-top:0">PIN lock is on.</p><div class="row"><button data-a="locknow">Lock now</button><button data-a="pinchg">Change PIN</button><button class="d" data-a="pinrm">Remove PIN</button></div><label style="margin-top:12px;max-width:260px">Auto-lock after<select id="s_lock">${opt(s.lockMin,[[1,'1 minute'],[5,'5 minutes'],[15,'15 minutes'],[0,'Never']])}</select></label><p class="mut">Press Save settings to apply the auto-lock time.</p>`:'<p class="mut" style="margin-top:0">Protect the app with a PIN. It locks automatically when idle.</p><button class="p" data-a="pinset">Set PIN</button>'}
 <p class="mut" style="margin-bottom:0">The PIN locks the screen. It does not encrypt what the browser stores. Use the encrypted backup for copies you keep or send.</p></div>
 <div class="box"><h3 style="margin-bottom:10px">Backup and export</h3><p class="mut" style="margin-top:0">Last backup: ${S.bk?new Date(S.bk).toLocaleString():'never'}. Storage: ${persisted===true?'kept by the phone (will not be cleared automatically)':persisted===false?'the browser may clear it if the phone runs low on space; install the app and keep backups':'unknown'}.</p><div class="row"><button class="p" data-a="bkenc">Encrypted backup</button><button data-a="bk">Plain backup (.json)</button><button data-a="rs">Restore backup</button><button data-a="csv">Export CSV</button></div><p class="mut" style="margin-bottom:0">Plain backups and CSV files contain borrower names, phone numbers and balances. Keep them private.</p></div>
 <div class="box"><h3 style="margin-bottom:8px">Recent activity</h3>${S.audit.slice(-12).reverse().map(a=>`<div class="mut" style="font-size:13px">${esc(a.t)} · ${esc(a.m)}</div>`).join('')||'<span class="mut">Nothing yet.</span>'}</div>`}
function paintSnaps(){idbGet('snaps').then(s=>{const e=$('#snaps');if(!e||!s||!s.length)return;e.innerHTML='<p class="mut" style="margin:8px 0 4px">Previous Excel copies:</p>'+s.map((x,i)=>`<button class="s" data-a="snap" data-i="${i}">${new Date(x.t).toLocaleString()}</button> `).reverse().join('')})}
/* ---------- dialogs ---------- */
const D=()=>$('#dlg');
let hist=false,popping=false,lastBack=0;
function openDlg(h){const d=D();d.innerHTML=h;if(!d.open){d.showModal();try{history.pushState({dlg:1},'');hist=true}catch(e){hist=false}}}
function closeDlg(){const d=D();if(d.open)d.close()}
D().addEventListener('close',()=>{U.edit=null;if(hist&&!popping){lastBack=Date.now();try{history.back()}catch(e){}}hist=false;popping=false;if(needRefresh){needRefresh=false;render()}});
window.addEventListener('popstate',()=>{if(D().open&&Date.now()-lastBack>500){popping=true;D().close()}});
function etaLine(l,c){if(c.closed||!c.out)return'';const n=Math.ceil(c.out/c.usual);const cal=S.settings.skipSun?n+Math.floor(n/6):n;return`<p class="mut" style="margin:0 0 10px">At ${money(c.usual)} per collection day: about ${n} more payments, finishing around ${fd(addD(today(),cal))}.</p>`}
function detail(id){const l=S.loans.find(x=>x.id===id);if(!l)return closeDlg();const c=calc(l);const pct=Math.min(100,Math.round(c.paid/l.principal*100));const same=S.loans.filter(x=>x.id!==l.id&&x.name.trim().toLowerCase()===l.name.trim().toLowerCase());const ok=validPhone(l.phone);
 openDlg(`<div class="row"><h2 style="margin:0">${esc(l.name)} <span class="mut" style="font-size:15px">#${esc(l.no)}</span></h2>${status(l,c)}<button class="sp" data-a="close">Close</button></div>
 <p class="mut" style="margin:6px 0">${esc([l.work,l.native,l.address].filter(Boolean).join(' · '))}${l.phone?` · <a href="tel:+${num(l.phone)}" style="color:inherit">${esc(l.phone)}</a>`:' · no phone number'} · started ${fd(l.start)}</p>
 <div class="grid" style="margin:10px 0"><div class="stat"><span>Loan</span><b class="num">${money(l.principal)}</b></div><div class="stat g"><span>Paid (${c.rows.length})</span><b class="num">${money(c.paid)}</b></div><div class="stat y"><span>Balance</span><b class="num">${money(c.out)}</b></div><div class="stat"><span>Usual payment</span><b class="num">${money(c.usual)}</b></div></div><div class="bar" style="margin-bottom:12px"><i style="width:${pct}%"></i></div>${etaLine(l,c)}${l.notes?`<div class="msg" style="margin:0 0 10px">${esc(l.notes)}</div>`:''}
 ${same.length?`<p class="mut" style="margin:0 0 10px">Also has: ${same.map(x=>`<a href="#" data-a="open" data-id="${esc(x.id)}" style="color:var(--acc)">#${esc(x.no)} (${calc(x).closed?'closed':'active'})</a>`).join(', ')}</p>`:''}
 <div class="row" style="align-items:flex-end;margin-bottom:12px"><label style="width:150px">Date<input type="date" id="pd" value="${today()}"></label><label style="width:130px">Amount<input type="number" id="pa" min="1" step="any" inputmode="decimal" placeholder="${c.usual}"></label><button class="p" data-a="addpay" data-id="${esc(l.id)}">Add payment</button></div>
 <div class="row" style="margin-bottom:12px"><button class="w" data-a="remind" data-id="${esc(l.id)}" ${ok&&!c.closed?'':'disabled'}>Reminder</button><button class="w" data-a="stmt" data-id="${esc(l.id)}" ${ok?'':'disabled'}>Statement</button><button class="w" data-a="receipt" data-id="${esc(l.id)}" ${ok&&c.last?'':'disabled'}>Last receipt</button>${ok?`<a class="btn" href="tel:+${num(l.phone)}">Call</a>`:''}<button data-a="edit" data-id="${esc(l.id)}">Edit loan</button><button class="d sp" data-a="del" data-id="${esc(l.id)}">Delete</button></div>
 <div class="tw pb" style="max-height:42vh;overflow:auto"><table><tr><th>#</th><th>Date</th><th class="r">Paid</th><th class="r">Balance</th><th></th></tr>${c.rows.slice().reverse().map(x=>U.edit&&U.edit.id===l.id&&U.edit.i===x.i?`<tr><td>${x.i+1}</td><td><input type="date" id="ed" value="${x.d}" style="width:150px"></td><td><input type="number" id="ea" value="${x.a}" style="width:100px"></td><td></td><td><button class="s p" data-a="savepay" data-id="${esc(l.id)}" data-i="${x.i}">Save</button> <button class="s" data-a="canceledit" data-id="${esc(l.id)}">Cancel</button></td></tr>`:`<tr><td>${x.i+1}</td><td>${fd(x.d)}</td><td class="r num amt">${money(x.a)}</td><td class="r num bal">${money(x.bal)}</td><td><button class="s" data-a="editpay" data-id="${esc(l.id)}" data-i="${x.i}">Edit</button> <button class="s d" data-a="delpay" data-id="${esc(l.id)}" data-i="${x.i}">Remove</button></td></tr>`).join('')||'<tr><td colspan="5" class="mut">No payments yet.</td></tr>'}</table></div>`)}
function form(id,back){const l=S.loans.find(x=>x.id===id)||{no:String(Math.max(100,...S.loans.map(x=>parseInt(x.no)||0))+1),name:'',work:'',native:'',address:'',phone:'',notes:'',principal:'',start:today()};
 openDlg(`<h2 style="margin-top:0">${id?'Edit loan':'Add loan'}</h2><div class="f"><label>Loan no<input id="f_no" value="${esc(l.no)}"></label><label>Borrower name<input id="f_name" value="${esc(l.name)}"></label><label>Work<input id="f_work" value="${esc(l.work)}"></label><label>Native / place<input id="f_native" value="${esc(l.native)}"></label><label>WhatsApp number<input id="f_phone" inputmode="tel" value="${esc(l.phone)}" placeholder="10 digits"></label><label>Address<input id="f_address" value="${esc(l.address)}"></label><label style="grid-column:1/-1">Notes<textarea id="f_notes" rows="2" maxlength="500">${esc(l.notes||'')}</textarea></label><label>Loan amount<input id="f_pr" type="number" min="1" step="any" value="${l.principal}"></label><label>Loan date<input id="f_st" type="date" value="${l.start}"></label></div>
 <div class="row" style="margin-top:14px"><button class="p" data-a="saveloan" data-id="${esc(id||'')}">Save loan</button><button data-a="${id?'open':'close'}" data-id="${esc(id||'')}">Cancel</button></div>`)}
function saveLoan(id){const g=k=>$('#f_'+k).value;const o={no:cs(g('no'),30),name:cs(g('name'),80),work:cs(g('work'),80),native:cs(g('native'),80),address:cs(g('address'),200),notes:cn(g('notes'),500),phone:cs(g('phone'),20).replace(/[^\d+]/g,''),principal:r2(+g('pr')),start:toISO(g('st'))};
 const cur=id?S.loans.find(x=>x.id===id):null;
 if(!o.no)return toast('Enter a loan number.');if(!/^[A-Za-z0-9_-]{1,20}$/.test(o.no)&&!(cur&&cur.no===o.no))return toast('Loan number can use letters, digits, - and _ only (max 20 characters).');
 if(!o.name)return toast('Enter the borrower name.');if(!okNum(o.principal))return toast('Enter a loan amount above zero.');if(!o.start)return toast('Choose the loan date.');
 if(o.phone&&!validPhone(o.phone))return toast('That phone number does not look valid. Use 10 digits, or include the country code.');
 if(S.loans.some(x=>x.id!==id&&String(x.no)===o.no))return toast('Loan number '+o.no+' is already used.');
 if(cur){Object.assign(cur,o);aud(`Edited loan #${o.no} ${o.name}`)}else{if(S.del.includes('V'+o.no)||S.loans.some(x=>x.id==='V'+o.no))return toast('Loan number '+o.no+' is already used.');S.loans.push({...o,id:'V'+o.no,sheet:o.no,pays:[]});S.loans=sortLoans(S.loans);aud(`Added loan #${o.no} ${o.name} ${money(o.principal)}`)}
 const lid=id||'V'+o.no;touched();detail(lid);toast('Loan saved.')}
function addPay(id,d,a){const l=S.loans.find(x=>x.id===id);a=pn(a);if(!l)return false;if(!toISO(d)||!okNum(a))return toast('Enter a date and an amount above zero.');if(d>today())return toast('That date is in the future.');
 const c=calc(l);if(c.closed)return toast('This loan is already fully paid.');if(d<l.start&&!confirm('This date is before the loan date ('+fd(l.start)+'). Add it anyway?'))return false;
 if(a>c.out+0.001&&!confirm(`${money(a)} is more than the balance ${money(c.out)}. Add it anyway?`))return false;
 l.pays.push([d,r2(a)]);l.pays.sort((x,y)=>x[0]<y[0]?-1:x[0]>y[0]?1:0);aud(`Payment ${money(a)} · ${l.name} #${l.no} · ${fd(d)}`);touched();return true}
function copyTxt(t,m){(navigator.clipboard?navigator.clipboard.writeText(t):Promise.reject()).then(()=>toast(m)).catch(()=>prompt('Copy:',t))}
function queue(){const rows=agg().due.sort((x,y)=>y.c.missed-x.c.missed).filter(x=>validPhone(x.l.phone));if(!rows.length)return toast('Nobody behind has a valid WhatsApp number.');let k=0;
 const step=()=>{if(k>=rows.length){closeDlg();toast('Done. Reminders sent: '+rows.length);return}const{l,c}=rows[k];
  openDlg(`<h2 style="margin-top:0">${k+1} of ${rows.length}: ${esc(l.name)}</h2><p class="mut">${esc(l.phone)} · balance ${money(c.out)}</p><textarea id="qm" rows="5">${esc(fill(l,c))}</textarea><div class="row" style="margin-top:12px"><button class="w" id="qs">Open WhatsApp and next</button><button id="qk">Skip</button><button id="qc">Stop</button></div>`);
  $('#qs').onclick=()=>{if(waOpen(l,$('#qm').value)){k++;step()}};$('#qk').onclick=()=>{k++;step()};$('#qc').onclick=()=>closeDlg()};step()}
/* ---------- security: lock, crypto ---------- */
const subtle=window.crypto&&window.crypto.subtle;
const rnd=n=>crypto.getRandomValues(new Uint8Array(n));
function b64e(buf){const u=new Uint8Array(buf);let s='';for(let i=0;i<u.length;i+=8192)s+=String.fromCharCode.apply(null,u.subarray(i,i+8192));return btoa(s)}
const b64d=s=>Uint8Array.from(atob(s),c=>c.charCodeAt(0));
const eq=(a,b)=>{if(a.length!==b.length)return false;let r=0;for(let i=0;i<a.length;i++)r|=a.charCodeAt(i)^b.charCodeAt(i);return r===0};
async function pinHash(p,salt,iter){const k=await subtle.importKey('raw',new TextEncoder().encode(String(p).normalize('NFKC')),'PBKDF2',false,['deriveBits']);return b64e(await subtle.deriveBits({name:'PBKDF2',salt,iterations:iter,hash:'SHA-256'},k,256))}
async function aesKey(pass,salt,iter){const k=await subtle.importKey('raw',new TextEncoder().encode(String(pass).normalize('NFKC')),'PBKDF2',false,['deriveKey']);return subtle.deriveKey({name:'PBKDF2',salt,iterations:iter,hash:'SHA-256'},k,{name:'AES-GCM',length:256},false,['encrypt','decrypt'])}
async function encJSON(obj,pass){const salt=rnd(16),iv=rnd(12),iter=310000;const key=await aesKey(pass,salt,iter);const ct=await subtle.encrypt({name:'AES-GCM',iv},key,new TextEncoder().encode(JSON.stringify(obj)));return JSON.stringify({app:'loandesk',enc:1,kdf:'PBKDF2-SHA256',iter,salt:b64e(salt),iv:b64e(iv),data:b64e(ct)})}
async function decJSON(o,pass){const iter=Number(o.iter);if(!(iter>=1e5&&iter<=2e6))throw new Error('bad kdf');const salt=b64d(String(o.salt)),iv=b64d(String(o.iv));if(salt.length!==16||iv.length!==12)throw new Error('bad header');const key=await aesKey(pass,salt,iter);return JSON.parse(new TextDecoder().decode(await subtle.decrypt({name:'AES-GCM',iv},key,b64d(String(o.data)))))}
const exportState=()=>({v:2,loans:S.loans,base:S.base,del:S.del,log:S.log,audit:S.audit,settings:S.settings});
function showLock(){$('#nav').innerHTML='';$('#m').innerHTML='';if(D().open)D().close();$('#toast').style.display='none';$('#lock').hidden=false;document.querySelector('.app').inert=true;setTimeout(()=>{const i=$('#lpin');i&&i.focus()},60)}
function hideLock(){if(!$('#lock').hidden){$('#lock').hidden=true;document.querySelector('.app').inert=false}}
function lockNow(){if(!S.sec)return;locked=true;render()}
function autoLock(){if(S.sec&&!locked&&S.settings.lockMin>0&&Date.now()-lastAct>S.settings.lockMin*60000)lockNow()}
async function unlock(){const i=$('#lpin'),m=$('#lmsg'),sec=S.sec;if(!sec||!subtle)return;const w=sec.until-Date.now();if(w>0){m.textContent='Too many attempts. Wait '+Math.ceil(w/1000)+' seconds.';return}
 const h=await pinHash(i.value,b64d(sec.salt),sec.iter);if(eq(h,sec.hash)){sec.fails=0;sec.until=0;save();locked=false;lastAct=Date.now();i.value='';m.textContent='Enter your PIN';render()}
 else{sec.fails++;if(sec.fails>=5)sec.until=Date.now()+Math.min(30000*2**(sec.fails-5),9e5);save();i.value='';m.textContent=sec.fails>=5?'Wrong PIN. Locked for a while.':'Wrong PIN. '+(5-sec.fails)+' tries before a delay.'}}
function pinDlg(m){openDlg(`<h2 style="margin-top:0">${m==='rm'?'Remove PIN':m==='chg'?'Change PIN':'Set PIN'}</h2>${m!=='set'?'<label>Current PIN<input id="pn0" type="password" inputmode="numeric" maxlength="8" autocomplete="off"></label>':''}${m!=='rm'?'<label style="margin-top:10px">New PIN (4 to 8 digits)<input id="pn1" type="password" inputmode="numeric" maxlength="8" autocomplete="off"></label><label style="margin-top:10px">Repeat new PIN<input id="pn2" type="password" inputmode="numeric" maxlength="8" autocomplete="off"></label>':''}<div class="row" style="margin-top:12px"><button class="p" data-a="pinsave" data-m="${m}">Save</button><button data-a="close">Cancel</button></div>`)}
function askPass(title,again){return new Promise(res=>{openDlg(`<h2 style="margin-top:0">${esc(title)}</h2><label>Passphrase<input id="pp1" type="password" autocomplete="off"></label>${again?'<label style="margin-top:10px">Repeat passphrase<input id="pp2" type="password" autocomplete="off"></label><p class="mut">Use at least 8 characters. If you forget it, the backup cannot be opened.</p>':''}<div class="row" style="margin-top:12px"><button class="p" id="ppo">OK</button><button id="ppc">Cancel</button></div>`);
 let done=false;const fin=v=>{if(done)return;done=true;D().removeEventListener('close',oc);res(v)};const oc=()=>fin(null);D().addEventListener('close',oc);
 $('#ppo').onclick=()=>{const a=$('#pp1').value;if(again){if(a.length<8)return toast('Use at least 8 characters.');if(a!==$('#pp2').value)return toast('The two passphrases do not match.')}else if(!a)return;fin(a);closeDlg()};$('#ppc').onclick=()=>closeDlg()})}
/* ---------- actions ---------- */
const A={tab:d=>{tab=d.t;render()},goset:()=>{tab='set';render()},open:d=>detail(d.id),close:closeDlg,filter:d=>{U.f=d.f;render()},newloan:()=>form(),edit:d=>form(d.id),saveloan:d=>saveLoan(d.id),
 reconnect:reconnectXl,connect:connectXl,disc:disconnectXl,upload:()=>$('#fx').click(),dlxl:downloadXl,pullnow:()=>pullXl(true),
 summary:()=>{const a=agg();const t=`*${S.settings.biz} – Daily summary (${fd(today())})*\nCollected today: ${money(a.td)} (${a.paidToday} of ${a.act.length} loans)\nThis month: ${money(a.mo)}\nOutstanding: ${money(a.out)} on ${a.act.length} active loans\nBehind: ${a.due.length}`+(a.due.length?'\n'+a.due.slice(0,15).map(x=>`- ${x.l.name} (#${x.l.no}): ${x.c.missed} days, ${money(x.c.out)}`).join('\n'):'');
  if(!window.open('https://wa.me/?text='+encodeURIComponent(t),'_blank'))toast('Pop-up blocked. Allow pop-ups, then try again.')},
 remind:d=>{const l=S.loans.find(x=>x.id===d.id);if(waOpen(l,fill(l,calc(l)))){refresh()}},stmt:d=>{const l=S.loans.find(x=>x.id===d.id);waOpen(l,stmt(l),'WhatsApp statement')},
 receipt:d=>{const l=S.loans.find(x=>x.id===d.id);const c=calc(l);const dt=d.d||c.last;const a=d.d?c.paidOn(d.d):c.rows[c.rows.length-1].a;waOpen(l,receipt(l,dt,a),'WhatsApp receipt')},
 copy:d=>{const l=S.loans.find(x=>x.id===d.id);copyTxt(fill(l,calc(l)),'Message copied.')},copyall:()=>copyTxt(agg().due.map(x=>`${x.l.name} (${x.l.phone||'no number'})\n${fill(x.l,x.c)}`).join('\n\n'),'All messages copied.'),queue,
 quickpay:d=>{const l=S.loans.find(x=>x.id===d.id);const v=document.getElementById('ca_'+d.id).value;if(addPay(d.id,U.cd,v===''?calc(l).usual:v))toast(money(v===''?calc(l).usual:+v)+' added for '+l.name)},
 undo:d=>{const l=S.loans.find(x=>x.id===d.id);const i=l.pays.map(p=>p[0]).lastIndexOf(d.d);if(i<0)return;if(!confirm('Remove the payment of '+money(l.pays[i][1])+' on '+fd(d.d)+' for '+l.name+'?'))return;l.pays.splice(i,1);touched()},
 addpay:d=>{if(addPay(d.id,$('#pd').value,$('#pa').value)){detail(d.id);const l=S.loans.find(x=>x.id===d.id);toast('Payment added.')}},
 editpay:d=>{U.edit={id:d.id,i:+d.i};detail(d.id)},canceledit:d=>{U.edit=null;detail(d.id)},
 savepay:d=>{const l=S.loans.find(x=>x.id===d.id);const dt=$('#ed').value,a=pn($('#ea').value);if(!dt||!(a>0))return toast('Enter a date and an amount above zero.');l.pays[+d.i]=[dt,r2(a)];l.pays.sort((x,y)=>x[0]<y[0]?-1:x[0]>y[0]?1:0);U.edit=null;touched();detail(d.id)},
 delpay:d=>{const l=S.loans.find(x=>x.id===d.id);const p=l.pays[+d.i];if(!confirm('Remove the payment of '+money(p[1])+' on '+fd(p[0])+'?'))return;l.pays.splice(+d.i,1);touched();detail(d.id)},
 del:d=>{const l=S.loans.find(x=>x.id===d.id);const inX=!!S.base[l.id];if(!confirm(`Delete ${l.name} (#${l.no}) and all payments?`+(inX?(S.xl&&S.xl.write?'\nThe sheet will also be removed from your Excel file.':'\nThe sheet will be removed from Excel when you next save or download it.'):'')+'\nThis cannot be undone.'))return;
  S.loans=S.loans.filter(x=>x.id!==l.id);if(inX)S.del.push(l.id);S.log=S.log.filter(g=>g.id!==l.id);closeDlg();touched()},
 saveset:()=>{const s=S.settings;s.biz=$('#s_biz').value.trim()||DEF.biz;s.cc=($('#s_cc').value.replace(/\D/g,''))||'91';s.gap=Math.max(1,parseInt($('#s_gap').value,10)||3);s.skipSun=$('#s_sun').checked;s.tpl=$('#s_tpl').value.trim()||TPL_EN;save();render();toast('Settings saved.')},
 tplen:()=>{$('#s_tpl').value=TPL_EN},tplta:()=>{$('#s_tpl').value=TPL_TA;toast('Tamil message added. Review it, then Save settings.')},
 bk:()=>dl('loan-desk-backup-'+today()+'.json',JSON.stringify(S),'application/json'),rs:()=>{const i=document.createElement('input');i.type='file';i.accept='.json';i.onchange=()=>{const r=new FileReader();r.onload=()=>{try{const o=JSON.parse(r.result);if(!Array.isArray(o.loans))throw 0;if(!confirm('Replace all current data with this backup?'))return;S=o;S.settings=Object.assign({},DEF,S.settings);S.del=S.del||[];S.base=S.base||{};S.log=S.log||[];save();render();toast('Backup restored.')}catch(e){toast('That file is not a valid backup.')}};r.readAsText(i.files[0])};i.click()},
 csv:()=>{const q=v=>'"'+String(v??'').replace(/"/g,'""')+'"';const rows=S.loans.map(l=>{const c=calc(l);return[l.no,l.name,l.work,l.native,l.phone,l.address,l.start,l.principal,c.paid,c.out,c.last||''].map(q).join(',')});dl('loans-'+today()+'.csv',['No,Name,Work,Native,Mobile,Address,Date,Amount,Paid,Balance,Last payment',...rows].join('\n'),'text/csv')},
 snap:async d=>{const s=await idbGet('snaps');if(s&&s[+d.i])dlBuf(s[+d.i].buf,'VSM_Finance_previous_'+new Date(s[+d.i].t).toISOString().slice(0,16).replace(/[:T]/g,'-')+'.xlsx')}};
Object.assign(A,{
 undo:d=>{const l=S.loans.find(x=>x.id===d.id);const i=l.pays.map(p=>p[0]).lastIndexOf(d.d);if(i<0)return;if(!confirm('Remove the payment of '+money(l.pays[i][1])+' on '+fd(d.d)+' for '+l.name+'?'))return;aud(`Removed payment ${money(l.pays[i][1])} · ${l.name} #${l.no} · ${fd(d.d)}`);l.pays.splice(i,1);touched()},
 savepay:d=>{const l=S.loans.find(x=>x.id===d.id);const dt=toISO($('#ed').value),a=pn($('#ea').value);if(!dt||!okNum(a))return toast('Enter a date and an amount above zero.');if(dt>today())return toast('That date is in the future.');aud(`Edited payment ${money(a)} · ${l.name} #${l.no} · ${fd(dt)}`);l.pays[+d.i]=[dt,r2(a)];l.pays.sort((x,y)=>x[0]<y[0]?-1:x[0]>y[0]?1:0);U.edit=null;touched();detail(d.id)},
 delpay:d=>{const l=S.loans.find(x=>x.id===d.id);const p=l.pays[+d.i];if(!p)return;if(!confirm('Remove the payment of '+money(p[1])+' on '+fd(p[0])+'?'))return;aud(`Removed payment ${money(p[1])} · ${l.name} #${l.no} · ${fd(p[0])}`);l.pays.splice(+d.i,1);touched();detail(d.id)},
 del:d=>{const l=S.loans.find(x=>x.id===d.id);const inX=!!S.base[l.id];if(!confirm(`Delete ${l.name} (#${l.no}) and all payments?`+(inX?(S.xl&&S.xl.write?'\nThe sheet will also be removed from your Excel file.':'\nThe sheet will be removed from Excel when you next save or download it.'):'')+'\nThis cannot be undone.'))return;
  aud(`Deleted loan #${l.no} ${l.name}`);S.loans=S.loans.filter(x=>x.id!==l.id);if(inX)S.del.push(l.id);S.log=S.log.filter(g=>g.id!==l.id);closeDlg();touched()},
 saveset:()=>{const s=S.settings;s.biz=cs($('#s_biz').value,60)||DEF.biz;s.cc=($('#s_cc').value.replace(/\D/g,'').slice(0,4))||'91';s.gap=Math.min(60,Math.max(1,parseInt($('#s_gap').value,10)||3));s.skipSun=$('#s_sun').checked;s.tpl=cn($('#s_tpl').value,1000)||TPL_EN;s.theme=$('#s_theme').value;const lk=$('#s_lock');if(lk)s.lockMin=+lk.value;applyTheme();save();render();toast('Settings saved.')},
 bk:()=>{dl('loan-desk-backup-'+today()+'.json',JSON.stringify(exportState()),'application/json');S.bk=Date.now();save();render()},
 bkenc:async()=>{if(!subtle)return toast('Encryption needs a secure page. Use the plain backup here.');const p=await askPass('Encrypt backup',true);if(!p)return;try{dl('loan-desk-backup-'+today()+'.enc.json',await encJSON(exportState(),p),'application/json');aud('Encrypted backup downloaded');S.bk=Date.now();save();render();toast('Encrypted backup downloaded.')}catch(e){toast('Could not encrypt: '+e.message)}},
 rs:()=>{const i=document.createElement('input');i.type='file';i.accept='.json,application/json';i.onchange=async()=>{const f=i.files[0];if(!f)return;if(f.size>MAXF)return toast('That file is too large.');try{let o=JSON.parse(await f.text());if(o&&o.enc===1){if(!subtle)throw new Error('no crypto');const p=await askPass('Backup passphrase',false);if(!p)return;try{o=await decJSON(o,p)}catch(e){return toast('Wrong passphrase, or the file is damaged.')}}
  const n=cleanState(o);if(!n)throw new Error('invalid');if(!confirm(`Replace all current data with this backup (${n.loans.length} loans)?`))return;n.sec=S.sec;n.xl=S.xl;n.bk=Date.now();S=n;aud('Backup restored');save();applyTheme();render();toast('Backup restored.')}catch(e){toast('That file is not a valid backup.')}};i.click()},
 csv:()=>{const q=v=>{let t=String(v??'');if(/^[=+\-@\t\r]/.test(t))t="'"+t;return'"'+t.replace(/"/g,'""')+'"'};const rows=S.loans.map(l=>{const c=calc(l);return[l.no,l.name,l.work,l.native,l.phone,l.address,l.notes,l.start,l.principal,c.paid,c.out,c.last||''].map(q).join(',')});dl('loans-'+today()+'.csv','\uFEFF'+['No,Name,Work,Native,Mobile,Address,Notes,Date,Amount,Paid,Balance,Last payment',...rows].join('\r\n'),'text/csv;charset=utf-8')},
 sharexl:shareXl,locknow:lockNow,pinset:()=>pinDlg('set'),pinchg:()=>pinDlg('chg'),pinrm:()=>pinDlg('rm'),
 pinsave:async d=>{const m=d.m;if(m!=='set'){const h=await pinHash($('#pn0').value,b64d(S.sec.salt),S.sec.iter);if(!eq(h,S.sec.hash))return toast('Current PIN is wrong.')}
  if(m==='rm'){S.sec=null;aud('PIN removed');save();closeDlg();render();return toast('PIN removed.')}
  const a=$('#pn1').value;if(!/^\d{4,8}$/.test(a))return toast('PIN must be 4 to 8 digits.');if(a!==$('#pn2').value)return toast('The two PINs do not match.');
  const salt=rnd(16);S.sec={salt:b64e(salt),iter:200000,hash:await pinHash(a,salt,200000),fails:0,until:0};aud('PIN set');save();closeDlg();render();toast('PIN saved.')}});
document.addEventListener('click',e=>{const b=e.target.closest('[data-a]');if(!b)return;e.preventDefault();const f=A[b.dataset.a];if(f)f(b.dataset)});
document.addEventListener('input',e=>{const t=e.target;if(t.id==='q'){U.q=t.value;const I=$('#list');const pos=t.selectionStart;render();const n=$('#q');n.focus();n.setSelectionRange(pos,pos)}
 else if(t.id==='cq'){U.cq=t.value;const pos=t.selectionStart;render();const n=$('#cq');n.focus();n.setSelectionRange(pos,pos)}});
document.addEventListener('change',e=>{const t=e.target;if(t.id==='so'){U.sort=t.value;render()}else if(t.id==='cd'){if(t.value){U.cd=t.value;render()}}else if(t.id==='s_write'&&S.xl){S.xl.write=t.checked;save();if(t.checked)pushXl()}else if(t.id==='fx'){uploadXl(t.files[0]);t.value=''}});
document.addEventListener('keydown',e=>{if(e.key==='Enter'&&e.target.classList.contains('ci')){const b=e.target.parentElement.querySelector('[data-a=quickpay]');b&&b.click()}if(e.key==='Enter'&&(e.target.id==='pa'||e.target.id==='pd')){const b=document.querySelector('[data-a=addpay]');b&&b.click()}});
['dragover','drop'].forEach(n=>document.addEventListener(n,e=>{e.preventDefault();if(n==='drop'&&e.dataTransfer.files[0])uploadXl(e.dataTransfer.files[0])}));
document.addEventListener('visibilitychange',()=>{if(!document.hidden){autoLock();tick()}});
const _r=render;render=function(){_r();if(tab==='set')paintSnaps()};
/* ---------- boot ---------- */
stPut('loandesk_probe','1');applyTheme();
(async()=>{try{if(navigator.storage&&navigator.storage.persist){persisted=(await navigator.storage.persisted())||(await navigator.storage.persist());if(tab==='set')render()}}catch(e){}})();
if('serviceWorker' in navigator&&(location.protocol==='https:'||location.hostname==='localhost'||location.hostname==='127.0.0.1')){
 navigator.serviceWorker.register('sw.js').then(reg=>{reg.addEventListener('updatefound',()=>{const w=reg.installing;if(!w)return;w.addEventListener('statechange',()=>{if(w.state==='installed'&&navigator.serviceWorker.controller)toast('A new version is ready. Close and reopen the app to use it.')})})}).catch(()=>{});
}
$('#lgo').onclick=unlock;$('#lpin').addEventListener('keydown',e=>{if(e.key==='Enter')unlock()});
['pointerdown','keydown','touchstart'].forEach(ev=>document.addEventListener(ev,()=>{lastAct=Date.now()},{passive:true,capture:true}));setInterval(autoLock,5000);
window.addEventListener('beforeunload',e=>{if(pending()&&(!S.xl||!S.xl.write||xlErr)){e.preventDefault();e.returnValue=''}});
render();
(async()=>{try{const h=await idbGet('h');if(h&&S.xl){H=h;await chkPerm();render();if(perm.r)tick()}}catch(e){}setInterval(tick,3000)})();
