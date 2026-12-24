import {test} from 'node:test';
import assert from 'node:assert/strict';
import {holidayLogoActive,siteLogo} from './site-logo.js';
test('Christmas site logo ends precisely at Cayman midnight after December 30',()=>{
 assert.equal(holidayLogoActive(Date.parse('2026-12-09T04:59:59Z')),false);
 assert.equal(holidayLogoActive(Date.parse('2026-12-09T05:00:00Z')),true);
 assert.equal(holidayLogoActive(Date.parse('2026-12-31T04:59:59Z')),true);
 assert.equal(holidayLogoActive(Date.parse('2026-12-31T05:00:00Z')),false);
 assert.equal(holidayLogoActive(Date.parse('2027-12-25T12:00:00Z')),false);
});
test('Logo endpoint serves a PNG without retaining the holiday image in browser cache',async()=>{
 const r=await siteLogo.request('/');assert.equal(r.status,200);assert.equal(r.headers.get('content-type'),'image/png');assert.equal(r.headers.get('cache-control'),'no-store');assert.deepEqual([...new Uint8Array(await r.arrayBuffer()).slice(0,8)],[137,80,78,71,13,10,26,10]);
});
