import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {siteLogo} from './site-logo.js';
test('Logo endpoint serves a PNG without retaining the holiday image in browser cache',async()=>{
 const r=await siteLogo.request('/');assert.equal(r.status,200);assert.equal(r.headers.get('content-type'),'image/png');assert.equal(r.headers.get('cache-control'),'no-store');assert.deepEqual(Buffer.from(await r.arrayBuffer()),readFileSync(new URL('../public/assets/cayman-crane-logo.png',import.meta.url)));
});
