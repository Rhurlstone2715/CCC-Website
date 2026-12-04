import{collectPayments,paymentRequest,paymentResponse}from'../quickbooks-payments.js';
import{Hono}from'hono';import{bodyLimit}from'hono/body-limit';import{randomBytes}from'node:crypto';
import{prisma}from'../db.js';import{requireAdmin,currentUser,hashPassword,verifyPassword,type AppEnv}from'../auth.js';
import{AdminPage,pendingCount}from'../views/admin-page.js';import type{EstimateSnapshot}from'../estimates.js';
import{xml,parseXml,local,qbRequest,documentXml,customerName,digest,collectDocuments,qwc,credential,validateSnapshot}from'../quickbooks.js';
const path='/admin/quickbooks';
export const quickBooksAdmin=new Hono<AppEnv>();quickBooksAdmin.use('*',requireAdmin);
quickBooksAdmin.get('/',async c=>{
 const config=await prisma.quickBooksConnection.findUnique({where:{id:1}}),jobs=await prisma.quickBooksExport.findMany({orderBy:{id:'desc'},take:100});
 return c.html(<AdminPage title="QuickBooks Desktop" user={(await currentUser(c))!} pending={await pendingCount()}>
 <h1>QuickBooks Desktop</h1><section class="card"><h2>Connect your Windows computer</h2><p>Create and email estimates/invoices on the website, then sync them and confirmed manual payments into QuickBooks using Intuit Web Connector. Back up your company file before enabling transfers. Your website PDFs and customer emails keep their current appearance.</p><p>Open your upgraded QuickBooks Desktop 2024 company file and Web Connector on your Windows computer. Test the connection before enabling live transfers.</p>
 <p><b>Status:</b> {config?.enabledAt?'Automatic transfers enabled':'Transfers paused — setup and pairing required'}. Last connector contact: {config?.lastConnectedAt?.toLocaleString('en-US',{timeZone:'America/Cayman'})||'Not connected yet'}.</p>{config?.lastError?<p role="alert">{config.lastError}</p>:null}
 <p>Website amounts are entered in KYD. QuickBooks may have a different home currency; the connector will assign KYD to website customers and transactions. Configure an existing non-taxable Service item for website charges and the matching non-taxable sales tax code. Each website line exports its exact amount, including delivery, pickup and discounts. Quantities/durations and original rates stay in the line description. Manual KYD payments can be transferred after their invoice is issued and synced. Loyalty points remain managed on the website. This records money received; it does not charge cards or initiate bank transfers.</p>
 <form class="form-grid" method="post" action={`${path}/setup`}><label class="field">Exact QuickBooks company name<input type="text" name="companyName" required maxlength={159} value={config?.companyName||''}/></label><label class="field">Existing non-taxable Service item (full name)<input type="text" name="serviceItem" required maxlength={159} value={config?.serviceItem||''}/></label><label class="field">Non-taxable sales tax code<input type="text" name="taxCode" required maxlength={3} value={config?.taxCode||'NON'}/></label><label class="check" style="grid-column:1/-1"><input type="checkbox" name="currencyConfirmed" required/> I confirm all website amounts are recorded in KYD, and this item/code are non-taxable.</label><button class="button primary" type="submit">{config?'Save settings & replace connector password':'Create connector setup'}</button></form>
 {config?<><p><a class="button secondary" href={`${path}/connection.qwc`}>Download Web Connector file (.qwc)</a></p><ol><li>Back up your QuickBooks company file, then open it as the QuickBooks administrator.</li><li>Open File → Update Web Services (or install Intuit QuickBooks Web Connector).</li><li>Add the downloaded .qwc file. Approve access for this company file and enter the connector password shown when you created the setup.</li><li>Run Update Selected while transfers are paused. Check the contact time and any setup errors below.</li><li>After verifying settings, enable automatic transfers and test a single document before queuing history. Enable Auto-Run on your Windows computer for 15-minute syncs.</li></ol>
 <form method="post" action={`${path}/toggle`}><input type="hidden" name="enable" value={config.enabledAt?'no':'yes'}/><button class="button primary" type="submit">{config.enabledAt?'Pause automatic transfers':'Enable future estimates & invoices'}</button></form>
 <p>Existing QuickBooks customers are matched by exact company name. Individuals use a stable website-specific name. Check existing customer names before importing history to avoid separate records for the same person.</p><p>Only documents created after enabling are collected automatically. Existing documents are included only when you choose “Queue history”. Changed or ambiguous documents require review; existing QuickBooks transactions are never silently overwritten.</p><form method="post" action={`${path}/history`}><button class="button secondary" type="submit">Queue existing estimate & invoice history</button></form></>:null}
 </section>{config?<section class="card"><h2>Manual payment syncing</h2><p>When you confirm money received in a booking’s payment section, the connector can record the booking’s confirmed total against its issued invoice. Payments awaiting an invoice stay pending. Corrections after transfer require accounting review; they never create another payment automatically.</p><p><b>Payment transfers:</b> {config.paymentsEnabledAt?'Enabled for future confirmed payments':'Paused / not configured'}.</p><form class="form-grid" method="post" action={`${path}/payments`}><label class="field">Exact QuickBooks KYD bank account name<input type="text" name="depositAccount" required maxlength={159} value={config.depositAccount||''}/></label><label class="check"><input type="checkbox" name="enablePayments" checked={Boolean(config.paymentsEnabledAt)}/> Sync future manual KYD payments to this account after their invoice is synced</label><p>Copy Account Name from QuickBooks Edit Account, including any parent:subaccount hierarchy. Do not add a separate account number. QuickBooks must report an active Bank account in KYD. USD receipts remain held until a separate currency workflow is configured. Confirm the actual receipt currency in each booking; historical payments without a confirmed currency remain held.</p><button class="button primary" type="submit">Save payment settings</button></form><p>Saving payment settings keeps your connector password. All transfers also depend on the main connection being enabled. Already queued payments retain their saved bank account. Amount corrections, payment removals and payments entered separately in QuickBooks are held for review.</p>{config.paymentsEnabledAt?<form method="post" action={`${path}/payment-history`}><button class="button secondary" type="submit">Queue existing confirmed payment history</button><p>Use only after reconciling payments already entered in QuickBooks. The connector checks invoice balances and its own references, but cannot identify every differently referenced manual payment.</p></form>:null}</section>:null}<section class="card"><h2>Transfer history</h2><p>{c.req.query('notice')==='saved'?'Settings saved.':null}</p><div style="overflow:auto"><table><thead><tr><th>Document</th><th>Status</th><th>Details</th></tr></thead><tbody>{jobs.map(j=><tr><td>{j.kind==='PAYMENT'?'Booking payment':j.kind==='ESTIMATE'?'Estimate':'Invoice'} #{j.number}</td><td>{j.status}</td><td>{j.error||j.txnId||'Waiting for Web Connector'}{j.status==='ERROR'?<form method="post" action={`${path}/retry`}><input type="hidden" name="id" value={j.id}/><button type="submit">Retry safely</button></form>:null}</td></tr>)}</tbody></table></div></section><p>Need help? <a href="https://quickbooks.intuit.com/learn-support/en-us/help-article/install-products/set-quickbooks-web-connector/L4Vp7VI44_US_en_US" target="_blank" rel="noopener">Intuit Web Connector instructions</a></p>
 </AdminPage>);
});
quickBooksAdmin.post('/setup',async c=>{
 const f=await c.req.parseBody(),companyName=String(f.companyName||'').trim(),serviceItem=String(f.serviceItem||'').trim(),taxCode=String(f.taxCode||'').trim();
 if(!companyName||companyName.length>159||!serviceItem||serviceItem.length>159||!taxCode||taxCode.length>3||f.currencyConfirmed!=='on')return c.text('Complete the company, item, non-taxable code and KYD amount confirmation.',400);
 const creds=credential(),passwordHash=await hashPassword(creds.password);
 await prisma.$transaction(async tx=>{await tx.quickBooksConnection.upsert({where:{id:1},create:{id:1,username:creds.username,passwordHash,companyName,serviceItem,taxCode},update:{username:creds.username,passwordHash,companyName,serviceItem,taxCode,enabledAt:null,lastError:null,lastConnectedAt:null}});await tx.quickBooksTicket.deleteMany();});
 c.header('Cache-Control','no-store');return c.html(<AdminPage title="Connector password" user={(await currentUser(c))!} pending={await pendingCount()}><h1>Save your connector password</h1><p>Enter this password in QuickBooks Web Connector. It is shown only once. Do not use your QuickBooks administrator password.</p><p><code style="overflow-wrap:anywhere;user-select:all">{creds.password}</code></p><p><a class="button primary" href={`${path}/connection.qwc`}>Download .qwc file</a></p><a href={path}>Back to QuickBooks setup</a></AdminPage>);
});
quickBooksAdmin.get('/connection.qwc',async c=>{const config=await prisma.quickBooksConnection.findUnique({where:{id:1}});if(!config)return c.notFound();const base=process.env.PUBLIC_URL?.replace(/\/$/,'');if(!base?.startsWith('https://'))return c.text('Set the public HTTPS website URL first.',400);c.header('Content-Type','application/xml');c.header('Content-Disposition','attachment; filename="Cayman-Crane-QuickBooks.qwc"');return c.body(qwc(base,config.username));});
quickBooksAdmin.post('/toggle',async c=>{const f=await c.req.parseBody();await prisma.quickBooksConnection.update({where:{id:1},data:{enabledAt:f.enable==='yes'?new Date():null}});await prisma.quickBooksTicket.deleteMany();return c.redirect(path);});
quickBooksAdmin.post('/history',async c=>{await collectDocuments(new Date(0));return c.redirect(path);});
quickBooksAdmin.post('/payments',async c=>{const f=await c.req.parseBody(),depositAccount=String(f.depositAccount||'').trim();if(!depositAccount||depositAccount.length>159)return c.text('Enter the exact existing KYD bank account name.',400);const old=await prisma.quickBooksConnection.findUniqueOrThrow({where:{id:1}});await prisma.$transaction(async tx=>{await tx.quickBooksConnection.update({where:{id:1},data:{depositAccount,paymentsEnabledAt:f.enablePayments==='on'?(old.paymentsEnabledAt??new Date()):null}});await tx.quickBooksTicket.deleteMany();});return c.redirect(path);});
quickBooksAdmin.post('/payment-history',async c=>{await collectDocuments(new Date(0));await collectPayments(new Date(0));return c.redirect(path);});
quickBooksAdmin.post('/retry',async c=>{const f=await c.req.parseBody(),id=Number(f.id);if(Number.isSafeInteger(id))await prisma.quickBooksExport.updateMany({where:{id,status:'ERROR'},data:{status:'QUEUED',error:null}});return c.redirect(path);});
const SOAP='http://developer.intuit.com/';
const envelope=(method:string,result:string)=>`<?xml version="1.0" encoding="utf-8"?><soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body><${method}Response xmlns="${SOAP}"><${method}Result>${result}</${method}Result></${method}Response></soap:Body></soap:Envelope>`;
export const quickBooksSoap=new Hono();quickBooksSoap.use('*',bodyLimit({maxSize:512000}));
// QBWC can probe AppURL with a normal HTTPS request before registering the app.
quickBooksSoap.get('/',c=>{c.header('Cache-Control','no-store');return c.text('Cayman Crane QuickBooks Desktop Connector. Use QuickBooks Web Connector to connect.');});
let authFailures=0,authWindow=0;
quickBooksSoap.post('/',async c=>{
 c.header('Cache-Control','no-store');c.header('Content-Type','text/xml; charset=utf-8');
 let method='serverVersion';
 try{
 const $=parseXml(await c.req.text()),body=local($,'Body').first(),operation=body.children().first();method=operation.get(0)?.type==='tag'?(operation.get(0) as any).name.split(':').pop():'';
 if(!['serverVersion','clientVersion','authenticate','sendRequestXML','receiveResponseXML','getLastError','connectionError','closeConnection'].includes(method))return c.body('Unsupported SOAP method',400);
 const arg=(name:string)=>{const e=operation.children().filter((_,el)=>el.type==='tag'&&el.name.split(':').pop()===name);return e.text();};
 const respond=(s:string)=>c.body(envelope(method,s));
 if(method==='serverVersion')return respond(xml('Cayman Crane Desktop Connector 1.0'));
 if(method==='clientVersion')return respond('');
 const config=await prisma.quickBooksConnection.findUnique({where:{id:1}});
 if(method==='authenticate'){
  if(Date.now()-authWindow>60000){authWindow=Date.now();authFailures=0;}
  if(authFailures>=12||!config||arg('strUserName')!==config.username||!await verifyPassword(arg('strPassword'),config.passwordHash)){authFailures++;return respond('<string></string><string>nvu</string>');}
  const ticket=randomBytes(32).toString('hex');await prisma.$transaction(async tx=>{await tx.$queryRaw`SELECT "id" FROM "QuickBooksConnection" WHERE "id"=1 FOR UPDATE`;await tx.quickBooksTicket.deleteMany({where:{expiresAt:{lt:new Date()}}});const active=await tx.quickBooksTicket.count({where:{expiresAt:{gte:new Date()}}});if(active)throw Error('Another connector session is active. Retry in 15 minutes.');await tx.quickBooksTicket.create({data:{hash:digest(ticket),expiresAt:new Date(Date.now()+15*60000)}});await tx.quickBooksConnection.update({where:{id:1},data:{lastConnectedAt:new Date()}});});
  return respond(`<string>${ticket}</string><string>${xml(config.companyFile||'')}</string>`);
 }
 const ticket=await prisma.quickBooksTicket.findUnique({where:{hash:digest(arg('ticket'))}});if(!ticket||ticket.expiresAt<new Date()||!config)return c.body('Invalid or expired connector ticket',401);
 const fail=async(message:string)=>{await prisma.quickBooksTicket.update({where:{hash:ticket.hash},data:{error:message}});await prisma.quickBooksConnection.update({where:{id:1},data:{lastError:message}});if(ticket.jobId)await prisma.quickBooksExport.updateMany({where:{id:ticket.jobId,status:'QUEUED'},data:{status:'ERROR',error:message}});};
 if(method==='getLastError')return respond(xml(ticket.error||'No connector error recorded.'));
 if(method==='connectionError'){await fail('QuickBooks could not open the company file. Open the correct file on Windows and retry.');return respond('done');}
 if(method==='closeConnection'){await prisma.quickBooksTicket.delete({where:{hash:ticket.hash}});return respond('Connection closed.');}
 let job=ticket.jobId?await prisma.quickBooksExport.findUnique({where:{id:ticket.jobId}}):null;
 if(method==='sendRequestXML'){
  if(ticket.error)return respond('');
  const file=arg('strCompanyFileName');if(file){if(config.companyFile&&config.companyFile.toLowerCase()!==file.toLowerCase()){await fail('The QuickBooks company file path changed. Reopen the original authorized file; contact support before moving this connection to another file.');return respond('');}if(!config.companyFile)await prisma.quickBooksConnection.update({where:{id:1},data:{companyFile:file}});}
  if(ticket.phase==='company')return respond(xml(qbRequest('<CompanyQueryRq/>')));
  if(ticket.phase==='preferences')return respond(xml(qbRequest('<PreferencesQueryRq/>')));
  if(ticket.phase==='currency')return respond(xml(qbRequest('<CurrencyQueryRq/>')));
  if(ticket.phase==='tax')return respond(xml(qbRequest(`<SalesTaxCodeQueryRq><FullName>${xml(config.taxCode)}</FullName></SalesTaxCodeQueryRq>`)));
  if(ticket.phase==='item')return respond(xml(qbRequest(`<ItemServiceQueryRq><FullName>${xml(config.serviceItem)}</FullName></ItemServiceQueryRq>`)));
  if(!config.enabledAt)return respond('');
  if(ticket.phase==='pick'){
   await collectDocuments(config.enabledAt);if(config.paymentsEnabledAt)await collectPayments();job=await prisma.quickBooksExport.findFirst({where:{status:'QUEUED',...(config.paymentsEnabledAt?{}:{kind:{not:'PAYMENT'}})},orderBy:{id:'asc'}});if(!job)return respond('');
   await prisma.quickBooksTicket.update({where:{hash:ticket.hash},data:{jobId:job.id,phase:'customer',customerId:null}});
  }
  if(!job)return respond('');if(job.kind==='PAYMENT'){if(!config.paymentsEnabledAt)return respond('');try{return respond(xml(await paymentRequest(job,ticket)));}catch(e){await fail(e instanceof Error?e.message:'Payment transfer could not finish.');return respond('');}}const s=job.snapshot as unknown as EstimateSnapshot;validateSnapshot(s);const kind=job.kind==='ESTIMATE'?'Estimate':'Invoice';
  if(['pick','customer'].includes(ticket.phase))return respond(xml(qbRequest(`<CustomerQueryRq><FullName>${xml(customerName(s))}</FullName></CustomerQueryRq>`)));
  if(ticket.phase==='customer-add')return respond(xml(qbRequest(`<CustomerAddRq><CustomerAdd><Name>${xml(customerName(s))}</Name>${s.company?`<CompanyName>${xml(s.company.slice(0,41))}</CompanyName>`:''}<BillAddress><Addr1>${xml(s.customerName.slice(0,41))}</Addr1>${s.billingAddress?`<Addr2>${xml(s.billingAddress.slice(0,41))}</Addr2>`:''}</BillAddress>${s.phone?`<Phone>${xml(s.phone.slice(0,21))}</Phone>`:''}<Email>${xml(s.email)}</Email><SalesTaxCodeRef><FullName>${xml(config.taxCode)}</FullName></SalesTaxCodeRef>${ticket.kydCurrencyId?`<CurrencyRef><ListID>${xml(ticket.kydCurrencyId)}</ListID></CurrencyRef>`:''}</CustomerAdd></CustomerAddRq>`)));
  if(ticket.phase==='lookup')return respond(xml(qbRequest(`<${kind}QueryRq><RefNumber>${job.number}</RefNumber><IncludeLineItems>true</IncludeLineItems></${kind}QueryRq>`)));
  if(ticket.phase==='add'){const source=job.kind==='ESTIMATE'?await prisma.estimate.findUnique({where:{number:job.number},select:{snapshot:true}}):await prisma.finalInvoice.findUnique({where:{number:job.number},select:{snapshot:true,supersededAt:true}});if(!source||('supersededAt'in source&&source.supersededAt)||digest(JSON.stringify(source.snapshot))!==job.hash){await prisma.quickBooksExport.update({where:{id:job.id},data:{status:'REVIEW',error:'Source document changed or was replaced before transfer. Review required.'}});await fail('Source document changed. Review required.');return respond('');}return respond(xml(documentXml(job,ticket.customerId!,config.serviceItem,config.taxCode)));}
  return respond('');
 }
 if(method==='receiveResponseXML'){
  if(ticket.error)return respond('-1');
  if(arg('hresult')){await fail('QuickBooks reported an error. Check Web Connector and retry safely.');return respond('-1');}
  if(job?.kind==='PAYMENT'){if(!config.enabledAt||!config.paymentsEnabledAt){await fail('Payment transfers are paused. Review any in-flight payment before resuming.');return respond('-1');}try{const result=await paymentResponse(job,ticket,arg('response'));if(result==='done')await collectPayments();const remaining=await prisma.quickBooksExport.count({where:{status:'QUEUED'}});return respond(result==='done'&&!remaining?'100':'1');}catch(e){await fail(e instanceof Error?e.message:'Payment transfer could not finish.');return respond('-1');}}
  const response=parseXml(arg('response')),rs=response('QBXMLMsgsRs').children().first(),status=rs.attr('statusCode');
  if(status!=='0'&&!(status==='500'&&['customer','lookup'].includes(ticket.phase))){await fail(`QuickBooks rejected ${ticket.phase} (code ${status||'unknown'}). Check company, item, currency and non-taxable code settings.`);return respond('-1');}
  let phase='pick',customerId=ticket.customerId;
  if(ticket.phase==='company'){const name=response('CompanyRet CompanyName').first().text();if(name!==config.companyName){await fail('Company name does not match. Select the correct QuickBooks company file.');return respond('-1');}phase='preferences';}
  else if(ticket.phase==='preferences'){
   const currency=response('HomeCurrencyRef FullName').first().text().trim();
   // Setup requires the administrator's KYD confirmation. Some Desktop files omit
   // HomeCurrencyRef; that omission must not override the confirmed KYD workflow.
   if(!currency&&!response('PreferencesRet').length){await fail('QuickBooks did not return company preferences. Retry Update Selected.');return respond('-1');}
   phase=currency&&!/^(KYD|Cayman Islands Dollars?)$/i.test(currency)?'currency':'item';
  }
  else if(ticket.phase==='currency'){
   const matches=response('CurrencyRet').filter((_,el)=>response(el).children('CurrencyCode').text().trim().toUpperCase()==='KYD'&&response(el).children('IsActive').text()!=='false');
   const id=matches.first().children('ListID').text();
   if(matches.length!==1||!id){await fail('QuickBooks needs an active KYD currency for website transactions. Enable KYD in its Currency List, then retry. Your company home currency can stay unchanged.');return respond('-1');}
   await prisma.quickBooksTicket.update({where:{hash:ticket.hash},data:{kydCurrencyId:id}});phase='item';
  }
  else if(ticket.phase==='item'){if(response('ItemServiceRet').length!==1||response('ItemServiceRet IsActive').text()==='false'){await fail('Configured Service item is missing or inactive.');return respond('-1');}phase='tax';}
  else if(ticket.phase==='tax'){if(response('SalesTaxCodeRet').length!==1||response('SalesTaxCodeRet IsTaxable').text()!=='false'){await fail('Configured sales tax code must exist and be non-taxable.');return respond('-1');}}
  else if(['customer','customer-add'].includes(ticket.phase)){
   const customer=response('CustomerRet').first();if(!customer.length){phase='customer-add';}else{const currency=customer.find('CurrencyRef FullName').text().trim(),currencyId=customer.find('CurrencyRef ListID').text();if(ticket.kydCurrencyId?currencyId!==ticket.kydCurrencyId:Boolean(currency&&!/^(KYD|Cayman Islands Dollars?)$/i.test(currency))){await fail('Customer currency must be KYD. Review this customer in QuickBooks.');return respond('-1');}customerId=customer.find('ListID').first().text();phase='lookup';}
  }else if(['lookup','add'].includes(ticket.phase)&&job){
   const kind=job.kind==='ESTIMATE'?'Estimate':'Invoice',ret=response(kind+'Ret');
   if(!ret.length&&ticket.phase==='lookup')phase='add';
   else{
    const s=job.snapshot as unknown as EstimateSnapshot,doc=ret.first(),amount=Math.round(Number(doc.find('TotalAmount').text())*100),valid=ret.length===1&&doc.find('CustomerRef ListID').text()===customerId&&doc.find('RefNumber').text()===String(job.number)&&doc.find('Memo').text().includes(`CCC website ${job.key} ·`)&&amount===s.totalCents;
    if(!valid){await prisma.quickBooksExport.update({where:{id:job.id},data:{status:'REVIEW',error:'A transaction with this number exists or returned totals differ. Review it in QuickBooks; no overwrite was attempted.'}});await fail('Transaction needs review. No automatic overwrite.');return respond('-1');}
    await prisma.quickBooksExport.update({where:{id:job.id},data:{status:'SYNCED',txnId:doc.find('TxnID').text(),editSequence:doc.find('EditSequence').text(),exportedAt:new Date(),error:null}});
   }
  }else{await fail('Unexpected QuickBooks response.');return respond('-1');}
  await prisma.quickBooksTicket.update({where:{hash:ticket.hash},data:{phase,customerId,...(phase==='pick'?{jobId:null}:{})}});
  if(ticket.phase==='tax'){await prisma.quickBooksConnection.update({where:{id:1},data:{lastError:null}});if(config.enabledAt){await collectDocuments(config.enabledAt);if(config.paymentsEnabledAt)await collectPayments();}}
  if(job?.kind==='INVOICE'&&phase==='pick'&&config.paymentsEnabledAt)await collectPayments();
  const remaining=config.enabledAt?await prisma.quickBooksExport.count({where:{status:'QUEUED',...(config.paymentsEnabledAt?{}:{kind:{not:'PAYMENT'}})}}):0;return respond(phase==='pick'&&!remaining?'100':'1');
 }
 return respond('');
 }catch{if(method==='authenticate')return c.body(envelope(method,'<string></string><string>nvu</string>'));return c.body(envelope(method,method==='receiveResponseXML'?'-1':''));}
});
