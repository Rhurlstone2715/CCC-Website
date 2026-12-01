// Minimal mobile menu + footer year for the 404 preview pages (no cart, no catalog).
(function(){
  var nav=document.getElementById("mobileNav"),btn=document.getElementById("menuButton");
  function setMenu(open){
    nav.classList.toggle("open",open);
    btn.setAttribute("aria-expanded",String(open));
    btn.setAttribute("aria-label",open?"Close menu":"Open menu");
    var label=btn.querySelector(".menu-label");if(label)label.textContent=open?"Close":"Menu";
  }
  if(nav&&btn){
    btn.addEventListener("click",function(){setMenu(!nav.classList.contains("open"))});
    document.addEventListener("keydown",function(e){if(e.key==="Escape"&&nav.classList.contains("open")){setMenu(false);btn.focus()}});
    document.addEventListener("click",function(e){if(nav.classList.contains("open")&&!e.target.closest(".site-header"))setMenu(false)});
  }
  var year=document.getElementById("year");if(year)year.textContent=String(new Date().getFullYear());
})();
