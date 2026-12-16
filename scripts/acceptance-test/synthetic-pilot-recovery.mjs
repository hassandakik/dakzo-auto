import { PGlite } from '@electric-sql/pglite';
import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
const root = process.argv[2];
const load = file => import(pathToFileURL(path.join(root,file)));
const { createApiServer } = await load('apps/api/src/server.ts');
const { grantRuntimePrivileges } = await load('packages/database/src/grants.ts');
const { runMigrations } = await load('packages/database/src/migrations.ts');
const db = new PGlite();
const wrap = client => ({ query: async (sql, params = []) => {
  const result = await (params.length === 0 && sql.includes(';') ? client.exec(sql).then(a=>a.at(-1)) : client.query(sql,[...params]));
  return { ...result, rowCount: result.rows.length || result.affectedRows || 0 };
}});
const admin = { query: wrap(db).query, transaction: f => db.transaction(tx => f(wrap(tx))) };
await runMigrations(admin);
await db.exec('CREATE ROLE fixture_app LOGIN NOSUPERUSER NOBYPASSRLS NOINHERIT');
await grantRuntimePrivileges(admin,'fixture_app');
const asRuntime = work => db.transaction(async tx => { await tx.query('SET LOCAL ROLE fixture_app'); return work(wrap(tx)); });
const database = {
  transaction: asRuntime,
  query: (sql, params) => asRuntime(c=>c.query(sql,params)),
  withGarage: (garage, work) => asRuntime(async c => { await c.query("SELECT set_config('dakzo.garage_id', $1, true)", [garage]); return work(c); }),
  assertRuntimeRole: async () => {
    const r = await asRuntime(c=>c.query("SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname=current_user"));
    assert.deepEqual(r.rows,[{rolsuper:false,rolbypassrls:false}]);
  },
};
const origin='http://localhost:5173';
const server = createApiServer({ database, allowedOrigins:[origin], allowDiagnosticFixtures:true, registrationEnabled:true, onUnexpectedError:error=>console.error(error) });
const request = (method,url,body,headers={}) => new Promise(resolve => {
  const req = Readable.from(body ? [Buffer.from(body)] : []);
  Object.assign(req,{method,url,headers,socket:{remoteAddress:'127.0.0.1'}});
  const responseHeaders = {};
  const response = {statusCode:0,setHeader:(k,v)=>{responseHeaders[k.toLowerCase()]=v;},end:s=>resolve({status:response.statusCode,headers:responseHeaders,body:s})};
  server.emit('request',req,response);
});
const register = async (suffix, invitation) => {
  const payload = { email:`${suffix}@fixture.invalid`,password:'Synthetic-only browser password 49!',displayName:'Synthetic Operator',...(invitation ? {invitation} : {garageName:'Synthetic Garage ' + suffix}) };
  const reg = await request('POST','/api/v1/auth/register',JSON.stringify(payload),{'content-type':'application/json',origin});
  assert.equal(reg.status,201,reg.body);
  const info=JSON.parse(reg.body);
  let cookie = reg.headers['set-cookie'];
  if(Array.isArray(cookie)) cookie=cookie[0];
  const cookies = cookie.split(';')[0];
  const api = async (method,url,body) => {
    const seq = await request(method,url,body===undefined?undefined:JSON.stringify(body),{cookie:cookies,origin,'x-csrf-token':info.csrfToken,'content-type':'application/json'});
    return {status:seq.status,data:JSON.parse(seq.body)};
  };
  return { api, cookie:cookies, garageId:info.garages[0].id };
};
const owner=await register('owner');
const other=await register('other');
const base='/api/v1/garages/'+owner.garageId;
const invite=await owner.api('POST',base+'/invitations',{email:'tech@fixture.invalid',role:'technician'});
assert.equal(invite.status,201,JSON.stringify(invite.data));
const worker=await register('tech',{garageId:owner.garageId,token:invite.data.token});
assert.equal(worker.garageId,owner.garageId);
assert.equal((await other.api('GET',base+'/workshop')).status,404);

const browser=await chromium.launch({executablePath:process.env.DAKZO_CHROMIUM,headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
try {
  const open=async actor=>{
    const context=await browser.newContext();
    const eq=actor.cookie.indexOf('=');
    await context.addCookies([{name:actor.cookie.slice(0,eq),value:actor.cookie.slice(eq+1),url:origin,httpOnly:true,sameSite:'Lax'}]);
    await context.route('**/*',async route=>{
      const req=route.request(), url=new URL(req.url());
      if(url.origin!==origin) return route.abort();
      if(url.pathname.startsWith('/api/')){
        const res=await request(req.method(),url.pathname+url.search,req.postData(),await req.allHeaders());
        return route.fulfill(res);
      }
      const file=path.join(root,'apps/web/dist',url.pathname==='/'?'index.html':url.pathname);
      const type=file.endsWith('.js')?'application/javascript':file.endsWith('.css')?'text/css':'text/html';
      return route.fulfill({status:200,contentType:type,body:await readFile(file)});
    });
    const page=await context.newPage();
    await page.goto(origin);
    return {context,page};
  };
  const a=await open(owner);
  await a.page.getByRole('heading',{name:'Set up this garage'}).waitFor();
  const next=a.page.getByRole('button',{name:'Add a customer',exact:true});
  await next.focus();
  assert.equal(await next.evaluate(el=>document.activeElement===el),true);
  await a.page.keyboard.press('Enter');
  await a.page.getByRole('heading',{name:'Customers',exact:true}).waitFor();
  await a.page.getByRole('button',{name:'Overview',exact:true}).click();
  await a.page.getByLabel('Language').selectOption('ar');
  await a.page.getByRole('heading',{name:'إعداد هذا المرأب'}).waitFor();
  assert.equal(await a.page.locator('html').getAttribute('dir'),'rtl');
  await a.context.close();
  const b=await open(worker);
  await b.page.getByRole('button',{name:'Overview',exact:true}).waitFor();
  await b.page.getByRole('heading',{name:'Overview',exact:true}).waitFor();
  await b.page.getByRole('heading',{name:'Recent jobs',exact:false}).waitFor();
  assert.equal(await b.page.getByRole('heading',{name:'Set up this garage'}).count(),0);
  await b.context.close();
} finally { await browser.close(); }
await db.exec("INSERT INTO garages (id,name) VALUES ('10000000-0000-0000-0000-000000000001','Synthetic Alpha'), ('10000000-0000-0000-0000-000000000002','Synthetic Beta');\nINSERT INTO customers (garage_id,display_name) SELECT id,name FROM garages WHERE name IN ('Synthetic Alpha','Synthetic Beta');\nINSERT INTO vehicles (garage_id,customer_id,make,model,model_year) SELECT garage_id,id,'Synthetic','Reference',2020 FROM customers;\nINSERT INTO jobs (garage_id,vehicle_id,reference) SELECT garage_id,id,'DRILL-1' FROM vehicles;\nINSERT INTO invoices (garage_id,job_id,reference) SELECT garage_id,id,'INV-DRILL-1' FROM jobs;\nINSERT INTO invoice_lines (garage_id,invoice_id,description,quantity,unit_price_cents) SELECT garage_id,id,'Rehearsal labor',1,12500 FROM invoices;\nUPDATE invoices SET status='issued', total_cents=12500, issued_at=clock_timestamp(),\n  customer_snapshot='{ \"name\":\"Synthetic customer\" }', vehicle_snapshot='{ \"model\":\"Synthetic Reference\" }';\nINSERT INTO payments (garage_id,invoice_id,amount_cents,idempotency_key) SELECT garage_id,id,2500,'REHEARSAL' FROM invoices;\nINSERT INTO parts (garage_id,sku,name) SELECT id,'PART-DRILL','Synthetic part' FROM garages WHERE name IN ('Synthetic Alpha','Synthetic Beta');\nINSERT INTO stock_movements (garage_id,part_id,delta,reason,idempotency_key) SELECT garage_id,id,3,'Synthetic opening fixture','OPEN-DRILL' FROM parts;");
const totals="SELECT (SELECT sum(total_cents)::int FROM invoices) AS invoice, (SELECT sum(amount_cents)::int FROM payments) AS payment, (SELECT sum(delta)::int FROM stock_movements) AS stock";
const beforeTotals=(await admin.query(totals)).rows;
assert.deepEqual(beforeTotals,[{invoice:25000,payment:5000,stock:6}]);
const before=await admin.query("SELECT name FROM garages ORDER BY name");
const archive=await db.dumpDataDir('gzip',true);
assert.ok(archive.size>0);
await admin.query("INSERT INTO garages(name) VALUES ('Synthetic post-backup sentinel')");
const restored=new PGlite({loadDataDir:archive});
try {
  assert.deepEqual((await restored.query("SELECT name FROM garages ORDER BY name")).rows,before.rows);
  const replay=await runMigrations({query:wrap(restored).query,transaction:f=>restored.transaction(tx=>f(wrap(tx)))});
  assert.equal(replay.applied.length,0);
  assert.deepEqual((await restored.query(totals)).rows,beforeTotals);
  assert.ok(replay.existing.length>=3);
  assert.equal((await restored.query("SELECT count(*)::int AS member_count FROM garage_memberships")).rows[0].member_count,3);
  assert.equal((await admin.query("SELECT count(*)::int AS n FROM garages WHERE name='Synthetic post-backup sentinel'")).rows[0].n,1);
  console.log(JSON.stringify({synthetic:true,keyboardNavigation:true,arabicRtl:true,technicianGuideHidden:true,foreignGarageDenied:true,archiveBytes:archive.size, restoredTotals:beforeTotals[0],restoreMigrationCount:replay.existing.length,postBackupSourcePreserved:true}));
} finally { await restored.close(); await db.close(); }

