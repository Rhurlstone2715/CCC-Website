import {readFileSync} from 'node:fs';
import {Hono} from 'hono';
// Inclusive through December 30, using Cayman midnight regardless of server timezone.
export function holidayLogoActive(now=Date.now()){
 return now>=Date.parse('2026-12-09T00:00:00-05:00')&&now<Date.parse('2026-12-31T00:00:00-05:00');
}
const regular=readFileSync(new URL('../public/assets/cayman-crane-logo.png',import.meta.url));
const christmas=readFileSync(new URL('../public/assets/seasonal/christmas-logo-2026.png',import.meta.url));
export const siteLogo=new Hono().get('/',c=>{
 c.header('Content-Type','image/png');
 c.header('Cache-Control','no-store');
 return c.body(new Uint8Array(holidayLogoActive()?christmas:regular));
});
