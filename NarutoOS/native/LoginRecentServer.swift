enum LoginRecentServer {
    static let reasons: Set<String> = ["armed", "manual", "guard", "layout", "title", "link"]
    static let source = #"""
    (()=>{
      if(!/^\/pt\/serverlist\/?$/.test(location.pathname))return;
      let stopped=false, timer, generation;
      const seen=new Set();
      function signal(reason){
        if(!generation||seen.has(reason))return;
        seen.add(reason);
        window.webkit.messageHandlers.narutoRecent.postMessage({reason,generation});
      }
      const visible=node=>{
        const r=node.getBoundingClientRect();
        if(!(r.width>0&&r.height>0&&r.bottom>0&&r.right>0&&r.top<innerHeight&&r.left<innerWidth))return false;
        for(let p=node;p;p=p.parentElement){
          const s=getComputedStyle(p);
          if(s.display==='none'||s.visibility!=='visible'||Number(s.opacity)===0)return false;
        }
        return true;
      };
      const shown=selector=>Array.from(document.querySelectorAll(selector)).filter(visible);
      function stop(){stopped=true;clearTimeout(timer);observer.disconnect();}
      function manual(event){
        // A user may already be typing a server number while the session restores.
        if(event.isTrusted&&!stopped){signal('manual');stop();}
      }
      for(const type of ['pointerdown','keydown','click'])window.addEventListener(type,manual,true);
      window.addEventListener('pagehide',stop);
      function schedule(){
        if(stopped||!generation||timer)return;
        timer=setTimeout(()=>{
          timer=0;
          const server=recent();
          if(!server)return;
          stop();
          window.webkit.messageHandlers.narutoRecent.postMessage({server,generation});
        },150);
      }
      const observer=new MutationObserver(schedule);
      window.armRecent=id=>{
        if(stopped)return;
        generation=id;
        signal('armed');
        observer.observe(document,{subtree:true,attributes:true,childList:true,characterData:true});
        window.addEventListener('resize',schedule);
        window.addEventListener('scroll',schedule,true);
        window.addEventListener('load',schedule,true);
        document.addEventListener('DOMContentLoaded',schedule);
        schedule();
      };
      function recent(){
        if(stopped||document.readyState==='loading'||!/^\/pt\/serverlist\/?$/.test(location.pathname))return;
        const panels=shown('.login_aft');
        if(!panels.length)return;
        if(/cloudflare|just a moment/i.test(document.title)||
           shown('input[type=password],input[name=oaspd],.login_btn,[id*=captcha i],[class*=captcha i],iframe[src*=challenge i],#challenge-form,.cf-turnstile').length)return signal('guard');
        if(panels.length!==1)return signal('layout');
        const titles=panels[0].querySelectorAll('.login_sv'), links=panels[0].querySelectorAll('.login_button a');
        if(titles.length!==1||links.length!==1||!titles[0].closest('.login_after_r')||
           titles[0].closest('.login_after_r')!==links[0].closest('.login_after_r')||
           !visible(titles[0])||!visible(links[0]))return signal('layout');
        if(!/^Meus\s+Servidores\s*:$/.test(titles[0].innerText.trim()))return signal('title');
        const href=links[0].href;
        if(!href.startsWith(location.origin+'/'))return signal('link');
        const match=/^\/pt\/serverlist\/(s[1-9]\d{0,5})\/?$/.exec(href.slice(location.origin.length));
        return match?.[1] || signal('link');
      };
    })();
    """#
}
