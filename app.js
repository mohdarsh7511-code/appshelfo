/* AppShelfo common: dark mode, PWA install, service worker */
(function(){
  try{
    var saved=localStorage.getItem("appshelfo-theme");
    if(saved==="dark"||(!saved&&window.matchMedia&&matchMedia("(prefers-color-scheme: dark)").matches))
      document.documentElement.setAttribute("data-theme","dark");
  }catch(e){}
  function addButtons(){
    var header=document.querySelector("header.top")||document.querySelector("header");
    if(!header||document.getElementById("themeToggle"))return;
    var install=document.createElement("button");
    install.type="button";install.id="installBtn";install.className="install-btn";install.textContent="📲 Install karo";
    var toggle=document.createElement("button");
    toggle.type="button";toggle.id="themeToggle";toggle.className="theme-toggle";
    toggle.setAttribute("aria-label","Dark mode chalu/band karo");
    function icon(){toggle.textContent=document.documentElement.getAttribute("data-theme")==="dark"?"☀️":"🌙";}
    icon();
    toggle.addEventListener("click",function(){
      var dark=document.documentElement.getAttribute("data-theme")==="dark";
      if(dark)document.documentElement.removeAttribute("data-theme");
      else document.documentElement.setAttribute("data-theme","dark");
      try{localStorage.setItem("appshelfo-theme",dark?"light":"dark");}catch(e){}
      icon();
    });
    header.appendChild(install);header.appendChild(toggle);
    var deferred=null;
    window.addEventListener("beforeinstallprompt",function(e){e.preventDefault();deferred=e;install.classList.add("show");});
    install.addEventListener("click",async function(){
      if(!deferred)return;
      deferred.prompt();
      try{await deferred.userChoice;}catch(e){}
      deferred=null;install.classList.remove("show");
    });
    window.addEventListener("appinstalled",function(){install.classList.remove("show");});
  }
  if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",addButtons);
  else addButtons();
  if("serviceWorker" in navigator){
    window.addEventListener("load",function(){navigator.serviceWorker.register("/sw.js").catch(function(){});});
  }
})();
