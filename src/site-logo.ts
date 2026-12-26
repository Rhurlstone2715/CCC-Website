import {readFileSync} from 'node:fs';
import {Hono} from 'hono';
const regular=readFileSync(new URL('../public/assets/cayman-crane-logo.png',import.meta.url));
export const siteLogo=new Hono().get('/',c=>{
 c.header('Content-Type','image/png');
 c.header('Cache-Control','no-store');
 return c.body(new Uint8Array(regular));
});
