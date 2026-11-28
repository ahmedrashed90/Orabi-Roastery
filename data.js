/* Firestore-only backend. No Cloud Functions, Storage, or paid services. */
'use strict';
window.OrabiData=({db,firebase,users,getUser,dateKey})=>{
const ref=(c,id)=>db.collection(c).doc(id),stamp=()=>firebase.firestore.FieldValue.serverTimestamp(),snap=s=>s.exists?s.data():null;
const fail=(message,code='failed-precondition')=>{throw Object.assign(new Error(message),{code})};
const integer=(n,min=0,max=100000000)=>{if(!Number.isSafeInteger(n)||n<min||n>max)fail('رقم خارج النطاق','invalid-argument');return n};
const ratio=(a,b,c)=>Number((BigInt(a)*BigInt(b)+BigInt(Math.floor(c/2)))/BigInt(c));
const costValue=(c,qty)=>c?.rateQty>0?ratio(c.rateValue,qty,c.rateQty):0;
const quote=(p,l)=>{const q=integer(l.qty,1),u=l.unit;let pr=p.price,b=q;if(p.kind==='weight'&&u==='g'){}else if(p.kind==='piece'&&u==='piece'){}else if(p.kind==='carton'&&u==='carton')b=integer(q*p.pack,1);else if(p.kind==='carton'&&u==='piece')pr=p.piecePrice;else fail('وحدة بيع غير صالحة');integer(pr,1);return {base:b,price:pr,total:integer(ratio(pr,q,u==='g'?1000:1),1,100000000000)};};
const pick=(p)=>({name:p.name,category:p.category,barcode:p.barcode,kind:p.kind,pack:p.pack,price:p.price,piecePrice:p.piecePrice,active:p.active});
const name=uid=>users[uid]?.name||'';
const isAdmin=()=>users[getUser()]?.role==='admin';
const mustAdmin=()=>{if(!isAdmin())fail('غير مصرح','permission-denied')};
const get=(c,id)=>ref(c,id).get({source:'server'});
async function saveProduct(d){mustAdmin();const pr=ref('catalog',d.id),cr=ref('productCosts',d.id);return db.runTransaction(async t=>{const [ps,cs]=await Promise.all([t.get(pr),t.get(cr)]),p=snap(ps),c=snap(cs);if((p?.version||0)!==d.expectedVersion)fail('تم تعديل الصنف؛ افتحه من جديد');if(p&&(!c||p.kind!==d.kind||p.pack!==d.pack))fail('لا يمكن تغيير الوحدة بعد إنشاء الصنف');const stock=p?.stock??integer(d.initialStock),version=(p?.version||0)+1,stockRev=p?.stockRev||1,costRev=p?.costRev||1;if(d.kind==='carton'&&!d.piecePrice&&stock%d.pack)fail('يوجد رصيد حبات مفردة');const pp={...pick(d),imageUrl:d.imageUrl,stock,version,stockRev,costRev,updatedAt:stamp()};let cc=c?{...c,purchasePrice:d.purchasePrice}:{purchasePrice:d.purchasePrice,rateValue:integer(d.initialValue,0,100000000000),rateQty:stock||1};if(stock&&!p&&!d.initialValue)fail('أدخل تكلفة الرصيد الافتتاحي');t.set(pr,pp);t.set(cr,cc);t.set(ref('versions',d.id+'_'+version),{...pick(d),version});if(!p){t.set(ref('costHistory',d.id+'_'+costRev),cc);if(stock)t.set(db.collection('movements').doc(),{productId:d.id,name:d.name,delta:stock,valueDelta:d.initialValue,kind:'opening',note:'رصيد افتتاحي',uid:getUser(),createdAt:stamp()});}return {id:d.id,version};});}
async function moveStock(d){mustAdmin();return db.runTransaction(async t=>{const pr=ref('catalog',d.productId),cr=ref('productCosts',d.productId),mr=ref('movements',d.id);const [ps,cs,ms]=await Promise.all([t.get(pr),t.get(cr),t.get(mr)]);if(ms.exists)return {id:d.id};const p=snap(ps),c=snap(cs);if(!p||!c)fail('الصنف غير موجود');if(!['purchase','adjust-in','adjust-out'].includes(d.kind))fail('حركة غير صالحة');let b;if(p.kind==='weight'&&d.unit==='g'||p.kind==='piece'&&d.unit==='piece'||p.kind==='carton'&&d.unit==='piece'&&p.piecePrice)b=integer(d.qty,1);else if(p.kind==='carton'&&d.unit==='carton')b=integer(d.qty*p.pack,1);else fail('وحدة غير صالحة');const out=d.kind==='adjust-out',delta=out?-b:b,stock=integer(p.stock+delta),oldValue=costValue(c,p.stock),vd=out?-costValue(c,b):integer(d.cost,1,100000000000);let costRev=p.costRev;if(!out){costRev++;const cc={purchasePrice:d.kind==='purchase'?ratio(d.cost,p.kind==='weight'?1000:p.kind==='carton'?p.pack:1,b):c.purchasePrice,rateValue:integer(oldValue+vd,0,100000000000),rateQty:stock};t.set(cr,cc);t.set(ref('costHistory',d.productId+'_'+costRev),cc);}t.update(pr,{stock,stockRev:p.stockRev+1,costRev,updatedAt:stamp()});t.set(mr,{productId:d.productId,name:p.name,delta,valueDelta:vd,kind:d.kind,note:d.note||'',uid:getUser(),createdAt:stamp()});return {id:d.id};});}
function validate(d){if(!Array.isArray(d.lines)||d.lines.length<1||d.lines.length>9||new Set(d.lines.map(l=>l.productId)).size!==d.lines.length)fail('الفاتورة تتطلب 1 إلى 9 أصناف مختلفة','invalid-argument');const total=integer(d.lines.reduce((s,l)=>s+integer(l.total,1,100000000000),0),1,100000000000);integer(d.tender,total,100000000000);integer(d.createdMs,1,4102444800000);return total;}
async function submit(d,owner,approve=false){const total=validate(d),rr=ref('receipts',d.id),rv=ref('reviews',d.id);return db.runTransaction(async t=>{const [rs,vs]=await Promise.all([t.get(rr),t.get(rv)]),old=snap(rs),review=snap(vs);if(old){if(old.uid!==owner||old.total!==total||old.tender!==d.tender||old.clientCreatedMs!==d.createdMs)fail('معرف فاتورة مستخدم','already-exists');return {status:'posted',id:d.id,stocks:[]};}if(review&&!approve)return {status:review.status==='pending'?'review':review.status,id:d.id,reason:review.reason};if(approve&&(!review||review.status!=='pending'))fail('المراجعة غير متاحة');const products=await Promise.all(d.lines.map(l=>t.get(ref('catalog',l.productId))));const prices=approve?await Promise.all(d.lines.map(l=>t.get(ref('versions',l.productId+'_'+l.version)))):products;const items=[],stocks=[];for(let i=0;i<d.lines.length;i++){const l=d.lines[i],p=snap(products[i]),v=snap(prices[i]);if(!p||!v||(!approve&&(!p.active||p.version!==l.version)))fail('تغير سعر أو حالة الصنف: '+(p?.name||l.productId));if(v.kind!==p.kind||v.pack!==p.pack)fail('تغيرت الوحدة');const z=quote(v,l);if(z.total!==l.total||z.base>p.stock)fail('تغير السعر أو الرصيد غير كافٍ: '+p.name);items.push({productId:l.productId,name:v.name,unit:l.unit,qty:l.qty,version:l.version,costRev:p.costRev,stockRev:p.stockRev+1,...z});stocks.push({productId:l.productId,stock:p.stock-z.base,stockRev:p.stockRev+1});}for(let i=0;i<stocks.length;i++){const {productId,stock,stockRev}=stocks[i];t.update(ref('catalog',productId),{stock,stockRev,lastSaleId:d.id,lastSaleIndex:i,updatedAt:stamp()});}t.set(rr,{uid:owner,cashier:name(owner),items,total,tender:d.tender,change:d.tender-total,clientCreatedMs:d.createdMs,createdAt:stamp(),status:'posted'});if(approve)t.update(rv,{status:'approved',reviewer:getUser(),reviewedAt:stamp()});return {status:'posted',id:d.id,stocks};});}
async function postSale(d){const owner=getUser();if(!owner||!d.id.startsWith(owner+'_'))fail('معرف الفاتورة غير صالح','invalid-argument');try{return await submit(d,owner);}catch(e){if(!d.offline||e.code!=='failed-precondition')throw e;const rr=ref('receipts',d.id),rv=ref('reviews',d.id);return db.runTransaction(async t=>{const [rs,vs]=await Promise.all([t.get(rr),t.get(rv)]);if(rs.exists)return {status:'posted',id:d.id,stocks:[]};if(vs.exists)return {status:vs.data().status==='pending'?'review':vs.data().status,id:d.id};const total=validate(d);t.set(rv,{uid:owner,cashier:name(owner),request:d,total,reason:String(e.message).slice(0,250),status:'pending',createdAt:stamp()});return {status:'review',id:d.id,reason:e.message};});}}
async function reviewSale(d){mustAdmin();const rv=ref('reviews',d.id);if(d.action==='approve'){const r=snap(await get('reviews',d.id));if(!r||r.status!=='pending'||!users[r.uid]||r.request.id!==d.id)fail('المراجعة غير متاحة');return submit(r.request,r.uid,true);}return db.runTransaction(async t=>{const r=snap(await t.get(rv));if(!r||r.status!=='pending')fail('المراجعة غير متاحة');t.update(rv,{status:'rejected',reviewer:getUser(),rejectionReason:d.reason.slice(0,250),reviewedAt:stamp()});return {status:'rejected'};});}
async function saveSettings(d){mustAdmin();if(![58,80].includes(d.paper))fail('مقاس غير صحيح');await ref('settings','shop').set({paper:d.paper,phone:d.phone.slice(0,60),footer:d.footer.slice(0,200)});return {ok:true};}

// An immutable return document is keyed by original receipt + product.
// A whole invoice return is a single transaction, including each remaining line.
const returnId=(saleId,productId)=>saleId+'_'+productId;
async function returnSale(d){
 const actor=getUser();if(!actor||!users[actor])fail('غير مصرح','permission-denied');
 const reason=String(d.reason||'').trim();if(!reason||reason.length>250)fail('اكتب سبب المرتجع (حتى 250 حرفًا)','invalid-argument');
 if(!Array.isArray(d.indices)||!d.indices.length||d.indices.length>9||new Set(d.indices).size!==d.indices.length)fail('اختر بنود المرتجع','invalid-argument');
 return db.runTransaction(async t=>{
  const sale=snap(await t.get(ref('receipts',d.saleId)));
  if(!sale||sale.status!=='posted'||(!isAdmin()&&sale.uid!==actor))fail('الفاتورة غير متاحة','permission-denied');
  const selected=d.indices.map(i=>({i:integer(i,0,sale.items.length-1),l:sale.items[i]}));
  const prior=await Promise.all(selected.map(({l})=>t.get(ref('returns',returnId(d.saleId,l.productId)))));
  // Never pay twice. An ambiguous/retried transaction must be reopened from the server.
  if(prior.some(r=>r.exists))fail('تم إرجاع بند بالفعل. أعد فتح الفاتورة قبل رد أي مبلغ.','already-exists');
  const products=await Promise.all(selected.map(({l})=>t.get(ref('catalog',l.productId))));
  const rows=[],stocks=[];
  for(let n=0;n<selected.length;n++){
   const {i,l}=selected[n],p=snap(products[n]);if(!p)fail('الصنف غير موجود؛ راجع الأدمن');
   const id=returnId(d.saleId,l.productId),stock=integer(p.stock+l.base),stockRev=integer(p.stockRev+1,1,1000000000);
   rows.push({id,saleId:d.saleId,saleUid:sale.uid,uid:actor,cashier:name(actor),lineIndex:i,productId:l.productId,name:l.name,unit:l.unit,qty:l.qty,base:l.base,total:l.total,costRev:l.costRev,stockRev,reason,createdAt:stamp()});
   stocks.push({productId:l.productId,stock,stockRev});
  }
  for(let i=0;i<rows.length;i++){const {id,...r}=rows[i],x=stocks[i];t.set(ref('returns',id),r);t.update(ref('catalog',x.productId),{stock:x.stock,stockRev:x.stockRev,lastReturnId:id,updatedAt:stamp()});}
  return {stocks,total:rows.reduce((sum,r)=>sum+r.total,0),count:rows.length};
 });
}
// Cash-count figures are user declarations, never authoritative sales totals.
// Reports recompute the totals from immutable sales and refunds at the server timestamp.
async function saveCashCount(d){
 const actor=getUser();if(!actor||!users[actor]||!d.id.startsWith(actor+'_'))fail('غير مصرح','permission-denied');
 const opening=integer(d.opening,0,100000000000),actual=integer(d.actual,0,100000000000),note=String(d.note||'').trim().slice(0,250),cr=ref('cashCounts',d.id);
 await db.runTransaction(async t=>{const old=snap(await t.get(cr));if(old){if(old.uid!==actor||old.opening!==opening||old.actual!==actual||old.note!==note)fail('تم استخدام معرف المطابقة','already-exists');return;}t.set(cr,{uid:actor,cashier:name(actor),opening,actual,note,createdAt:stamp()});});
 return {id:d.id};
}
function cashTotals(sales,returns,actor,day,cutoff=Infinity,opening=0,actual=0){
 const inPeriod=r=>r.uid===actor&&r.createdAt?.toMillis&&r.createdAt.toMillis()<=cutoff&&dateKey(r.createdAt.toMillis())===day;
 const sold=sales.filter(inPeriod).reduce((n,r)=>n+r.total,0),refunded=returns.filter(inPeriod).reduce((n,r)=>n+r.total,0),expected=opening+sold-refunded;
 return {sold,refunded,expected,difference:actual-expected};
}

return {saveProduct,moveStock,postSale,reviewSale,saveSettings,costValue,returnSale,saveCashCount,cashTotals,returnId};
};
