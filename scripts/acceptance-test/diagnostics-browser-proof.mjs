import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
// Isolated proof: a new in-memory database and browser context for every run.
const root = fileURLToPath(new URL('../../', import.meta.url));
if (!process.env.DAKZO_BROWSER_TOOLING || !process.env.CHROME_BIN)
  throw new Error('Set DAKZO_BROWSER_TOOLING to a temporary npm prefix and CHROME_BIN to the Chrome executable.');
const requireFixtureTool = createRequire(path.join(path.resolve(process.env.DAKZO_BROWSER_TOOLING), 'package.json'));
const { PGlite } = requireFixtureTool('@electric-sql/pglite');
const { chromium } = requireFixtureTool('playwright-core');
const load = file => import(pathToFileURL(path.join(root,file)));
const { createApiServer } = await load('apps/api/src/server.ts');
const { grantRuntimePrivileges } = await load('packages/database/src/grants.ts');
const { runMigrations } = await load('packages/database/src/migrations.ts');
const { capture, query } = await load('packages/core/tests/obd-fixtures.ts');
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
const register = async (suffix) => {
  const payload = { email:`${suffix}@fixture.invalid`,password:'Synthetic-only browser password 49!',displayName:'Synthetic Operator',garageName:'Synthetic Garage ' + suffix };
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
  return { api, cookie:cookies, garageId:info.garages[0].id, actor:info.user.id };
};
const owner=await register('phase7');
const other=await register('unrelated');
const base=`/api/v1/garages/${owner.garageId}`;
const create = async (entity, values) => {
  const result=await owner.api('POST',base+'/workshop/'+entity,{operationId:randomUUID(),...values});
  assert.equal(result.status,201,JSON.stringify(result.data));
  return result.data.id;
};
const customerId=await create('customers',{displayName:'Synthetic Customer'});
const vehicleId=await create('vehicles',{customerId,make:'Fixture',model:'Only',modelYear:2020});
const jobId=await create('jobs',{vehicleId,complaint:'Synthetic only'});
const buildCapture=async (day, fault) => {
  const startedAt=`2026-12-${day}T08:00:00.000Z`, capturedAt=`2026-12-${day}T08:00:01.000Z`, endedAt=`2026-12-${day}T08:00:02.000Z`;
  const c = { ...capture(), id:randomUUID(), vehicle:{id:vehicleId,make:'Fixture',model:'Only',modelYear:2020,vin:null},jobId,startedAt,endedAt,outcome:'partial',issue:'no_vehicle_response',queries:[{...query('0100',[0x41,0,0x80,0,0,0]),capturedAt},{...query('03',fault?[0x43,1,4,0x20]:[0x43,0]),capturedAt}] };
  const res=await owner.api('POST',base+'/diagnostics',{ operationId:randomUUID(),capture:c });
  assert.equal(res.status,201,JSON.stringify(res.data));return c;
};
await buildCapture('14',true); const newer=await buildCapture('15',false);
const evidencePath=base+'/diagnostics/'+newer.id+'/evidence';
assert.equal((await other.api('GET',evidencePath)).status,404);
const browser=await chromium.launch({executablePath:process.env.CHROME_BIN,headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
try {
  const context=await browser.newContext({acceptDownloads:true});
  const eq=owner.cookie.indexOf('=');
  await context.addCookies([{name:owner.cookie.slice(0,eq),value:owner.cookie.slice(eq+1),url:origin,httpOnly:true,sameSite:'Lax'}]);
  await context.route('**/*',async route=>{
    const req=route.request(), url=new URL(req.url());
    if(url.origin!==origin) return route.abort();
    if(url.pathname.startsWith('/api/')){
      const headers=await req.allHeaders();
      const res=await request(req.method(),url.pathname+url.search,req.postData(),headers);
      return route.fulfill(res);
    }
    const file=path.join(root,'apps/web/dist',url.pathname==='/'?'index.html':url.pathname);
    const type=file.endsWith('.js')?'application/javascript':file.endsWith('.css')?'text/css':file.endsWith('.html')?'text/html':'application/octet-stream';
    return route.fulfill({status:200,contentType:type,body:await readFile(file)});
  });
  const page=await context.newPage();
  page.on('pageerror', console.error);
  await page.goto(origin);
  await page.getByRole('button',{name:'Diagnostics',exact:true}).click();
  await page.getByTestId('diagnostics-vehicle').selectOption(vehicleId);
  await page.getByTestId('vehicle-service-timeline').locator('summary').click();
  assert.match(await page.getByTestId('vehicle-service-timeline').innerText(), /JOB/);
  await page.getByTestId('diagnostics-history').getByRole('button',{name:/Fixture Only/}).first().click();
  await page.getByTestId('diagnostics-comparison').locator('select').selectOption({index:1});
  await page.getByTestId('diagnostics-comparison').getByText(/P0420/).waitFor();
  const report = page.waitForEvent('download');
  await page.getByTestId('diagnostics-download').click();
  assert.match(await readFile(await (await report).path(),'utf8'), /DAKZO Auto/);
  const evidence=page.getByTestId('diagnostics-evidence');
  await evidence.locator('input').setInputFiles({name:'reference.txt',mimeType:'text/plain',buffer:Buffer.from('Synthetic attachment')});
  await evidence.getByRole('button',{name:'Attach file'}).click();
  await evidence.getByText('reference.txt').waitFor();
  const attachment=page.waitForEvent('download');
  await evidence.getByRole('button',{name:'Download',exact:true}).click();
  assert.equal(await readFile(await (await attachment).path(),'utf8'),'Synthetic attachment');
  await admin.query("UPDATE garage_memberships SET role = 'viewer' WHERE user_id = $1 AND garage_id = $2", [owner.actor, owner.garageId]);
  assert.equal((await owner.api('POST',evidencePath,{id:randomUUID(),filename:'denied.txt',content:'Synthetic'})).status,403);
  await admin.query("UPDATE garage_memberships SET role = 'owner' WHERE user_id = $1 AND garage_id = $2", [owner.actor, owner.garageId]);
  page.once('dialog',dialog=>dialog.accept());
  await evidence.getByRole('button',{name:'Remove',exact:true}).click();
  await evidence.getByText('reference.txt').waitFor({state:'detached'});
  const stored=await admin.query('SELECT filename, content, removed_at FROM diagnostic_text_evidence');
  assert.equal(stored.rows.length,1); assert.equal(stored.rows[0].content,null); assert.ok(stored.rows[0].removed_at);
  const audit=await admin.query("SELECT action FROM audit_events WHERE entity_type = 'diagnostic_text_evidence' ORDER BY action");
  assert.deepEqual(audit.rows.map(r=>r.action),['evidence_added','evidence_removed']);
  console.log('PASS: signed-in Chromium report, same-vehicle comparison, persisted service timeline, attach/download/remove, foreign garage denial, tombstone and audit; in-process migrated PostgreSQL');
} finally { await browser.close(); await db.close(); }
