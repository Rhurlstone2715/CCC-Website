import './test-env.js';
import{test}from'node:test';import assert from'node:assert/strict';
import{assistantDay,liftPrefill,searchEquipment,type AssistantProduct}from'./rental-assistant.js';
const products=[{id:'mixer',name:'9 cu ft Diesel Cement Mixer',spec:'Towable concrete mixer',desc:'Concrete mixing',category:'Tools',rates:{daily:40}},{id:'g100',name:'Wacker Neuson G100',spec:'Diesel generator',desc:'Site power generator',category:'Power Generation',rates:{daily:100}},{id:'plumwall',name:'ICF Wall Bracing',spec:'Wall braces',desc:'ICF braces',category:'Tools',rates:{daily:2}}] as AssistantProduct[];
test('assistant search tolerates common spelling and maps real equipment synonyms',()=>{
 assert.equal(searchEquipment('cement mixre',products)[0].p.id,'mixer');assert.equal(searchEquipment('I need a generator',products)[0].p.id,'g100');assert.equal(searchEquipment('75 ICF braces for two weeks',products)[0].p.id,'plumwall');assert.equal(searchEquipment('capital of France',products).length,0);
});
test('assistant lift handoff uses numeric bounded values without making a recommendation',()=>{
 const url=liftPrefill('10,000 lb load, 50 feet high, radius 30 feet');const parsed=new URL(url,'https://example.com');assert.equal(parsed.searchParams.get('chatLoadLb'),'10000');assert.equal(parsed.searchParams.get('chatHeightFt'),'50');assert.equal(parsed.searchParams.get('chatRadiusFt'),'30');assert.equal(parsed.hash,'#crane-selector');
 assert.equal(new URL(liftPrefill('1000 kg, radius 9999 feet'),'https://example.com').searchParams.has('chatRadiusFt'),false);
 assert.equal(assistantDay(Date.parse('2026-11-29T03:00:00Z')),'2026-11-28');
});
