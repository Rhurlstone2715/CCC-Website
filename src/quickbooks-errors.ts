// Display error details only in authenticated admin/connector responses, never logs.
export function quickBooksErrorDetail(value:unknown){return String(value??'').replace(/[\u0000-\u001f\u007f]/g,' ').replace(/\b(password|token|ticket|authorization)\s*[:=]\s*[^\s;,]+/gi,'$1=[redacted]').replace(/\s+/g,' ').trim().slice(0,800);}
export function quickBooksReplyError(phase:string,code:unknown,message:unknown){const detail=quickBooksErrorDetail(message);return `QuickBooks rejected ${phase} (code ${quickBooksErrorDetail(code)||'unknown'}).${detail?' '+detail:''}`;}
// Desktop uses code 1 (and some queries use 500) for an empty query result.
// This is only acceptable for a read lookup with no returned objects, never Add.
export function emptyQuickBooksQuery(code:unknown,objects:number){return objects===0&&(code==='1'||code==='500');}
