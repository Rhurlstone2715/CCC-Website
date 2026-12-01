(()=>{
 const link=document.querySelector('#documentDownload'),status=document.querySelector('#downloadStatus');if(!link||!status)return;
 let file=null,busy=false;const name=link.dataset.filename||'Cayman-Crane-Document.pdf';
 async function load(){const r=await fetch(link.href,{credentials:'same-origin',cache:'no-store'});if(!r.ok||!r.headers.get('content-type')?.includes('application/pdf'))throw Error('Could not load the PDF. Use Back to booking and sign in again if needed.');return new File([await r.blob()],name,{type:'application/pdf'});}
 window.cccDocumentFilePromise=load().then(value=>{file=value;return value;});window.cccDocumentFilePromise.catch(error=>{status.textContent=error.message;});
 link.addEventListener('click',async event=>{
  event.preventDefault();if(busy)return;if(!file){status.textContent='The PDF is still loading. Please try Save / Share PDF again shortly.';return;}
  busy=true;link.setAttribute('aria-busy','true');
  try{
   if(navigator.canShare?.({files:[file]})&&navigator.share){await navigator.share({files:[file],title:document.title});status.textContent='Share sheet closed. You can return using Back to booking above.';}
   else{const url=URL.createObjectURL(file),a=document.createElement('a');a.href=url;a.download=name;a.target='_blank';a.rel='noopener';a.style.display='none';document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),60000);status.textContent='Download requested. On iPhone, choose Save to Files from the share sheet. Back to booking remains available above.';}
  }catch(error){status.textContent=error.name==='AbortError'?'Save cancelled. Your document and Back to booking are still available.':'Could not open the save menu. Try again, or use Safari to save this PDF.';}
  finally{busy=false;link.removeAttribute('aria-busy');}
 });
})();
