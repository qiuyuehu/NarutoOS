import Foundation

extension LoginCredentialScript {
    // Runs in the same isolated world as the picker. Never reparent the site's controls.
    static let layout = #"""
    const root=document.createElement('div');
    root.style.cssText='all:initial;position:fixed;inset:0;pointer-events:none;z-index:2147483647;display:none';
    const shadow=root.attachShadow({mode:'closed'});
    const style=document.createElement('style');
    style.textContent=`
      *{box-sizing:border-box}
      .trigger,.box{position:absolute;pointer-events:auto;font:13px -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif;
        --paper:#fffaf1;--ink:#403832;--muted:#766455;--edge:#e4d5bc;--key:#ae371f;--key-bg:#fbe7d4;--over:#ffebd1}
      .trigger{display:grid;place-items:center;width:30px;border:0;padding:0;border-radius:5px;cursor:pointer;background:var(--key-bg);color:var(--key)}
      .trigger:hover,.trigger[aria-expanded=true]{background:var(--key);color:var(--paper)}
      .trigger:focus-visible{outline:2px solid var(--key);outline-offset:1px}
      .box{display:flex;flex-direction:column;padding:5px;gap:3px;background:var(--paper);color:var(--ink);border:1px solid var(--edge);border-radius:11px;box-shadow:0 8px 24px #39271629}
      .box[hidden],.tight .heading{display:none}
      .heading{display:flex;align-items:center;justify-content:space-between;padding:4px 7px;font-size:12px;font-weight:600;color:var(--muted)}
      .body{overflow:auto;overscroll-behavior:contain}
      .item{display:flex;width:100%;align-items:center;gap:8px;min-height:41px;padding:5px 7px;border:0;border-radius:7px;cursor:pointer;background:none;color:inherit;text-align:left;font:inherit}
      .item:hover,.item[aria-selected=true]{background:var(--over)}
      .avatar{width:26px;height:26px;display:grid;place-items:center;flex:none;border-radius:50%;background:#ffddaa;color:#35241d;font-size:12px;font-weight:700}
      .name{overflow-wrap:anywhere;min-width:0;flex:1;line-height:16px}
      .slim .item{font-size:12.5px;gap:6px;padding:5px 6px}
      .item:nth-child(4n+2) .avatar{background:#ecbdb0}
      .item:nth-child(4n+3) .avatar{background:#c9ddcb}
      .item:nth-child(4n+4) .avatar{background:#c9d9ef}
      mark{color:var(--key);background:transparent;font-weight:700}
      .item::after{content:'→';color:var(--key)}
      .note{padding:8px;color:var(--muted);font-size:12px;line-height:1.4}
      @media(prefers-color-scheme:dark){
        .trigger,.box{--paper:#292621;--ink:#eee5d8;--muted:#d1bcaa;--edge:#514538;--key:#ffc063;--key-bg:#593f2e;--over:#553d29}
      }
    `;
    const button=document.createElement('button');
    button.type='button';button.className='trigger';bind(button,'password.trigger','aria-label');
    button.setAttribute('aria-haspopup','listbox');button.setAttribute('aria-expanded','false');
    button.innerHTML='<svg width="17" height="17" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="7" cy="7" r="4"/><path d="M10 10l7 7m-4-4 2-2m0 4 2-2"/></svg>';
    const box=document.createElement('div');box.className='box';box.hidden=true;
    box.setAttribute('role','group');bind(box,'password.siteAccounts','aria-label');
    const heading=document.createElement('div');heading.className='heading';
    const title=document.createElement('span'),count=document.createElement('span');
    bind(title,'password.savedAccounts');heading.append(title,count);
    const body=document.createElement('div');body.className='body';body.id='accounts';
    body.setAttribute('role','listbox');bind(body,'password.savedAccounts','aria-label');
    button.setAttribute('aria-controls',body.id);count.setAttribute('aria-live','polite');
    box.append(heading,body);shadow.append(style,button,box);document.documentElement.append(root);

    let reservation,ownStyle;
    function restore(replacement){
      if(!reservation)return;
      const {input,properties}=reservation;
      reservation=null;
      // cloneNode copies our inline reservation along with the site's input styles.
      const cloned=replacement&&replacement!==input&&!input.isConnected&&input.isEqualNode(replacement);
      for(const field of cloned?[input,replacement]:[input]){
        for(const [key,entry] of properties){
          if(field.style.getPropertyValue(key)===entry.applied&&field.style.getPropertyPriority(key)==='important')
            field.style.setProperty(key,entry.value,entry.priority);
        }
      }
      ownStyle=(cloned?replacement:input).getAttribute('style');
    }
    // Leave the last 32px for WebKit's autofill affordance and any site-owned suffix.
    function reserve(input,r){
      if(reservation?.input===input)return true;
      restore();
      const css=getComputedStyle(input);
      const padding=parseFloat(css.paddingRight),needed=Math.max(68,padding+34);
      const properties=new Map();
      if(r.width-needed-parseFloat(css.paddingLeft)<48||r.height<26)return false;
      reservation={input,properties,inset:needed-34};
      function apply(key,value){
        const s=input.style;
        properties.set(key,{value:s.getPropertyValue(key),priority:s.getPropertyPriority(key),applied:value});
        s.setProperty(key,value,'important');
        properties.get(key).applied=s.getPropertyValue(key);
      }
      if(css.boxSizing==='content-box')apply('width',(parseFloat(css.width)-needed+padding)+'px');
      apply('padding-right',needed+'px');
      const next=input.getBoundingClientRect();
      if(Math.abs(next.width-r.width)>.5||Math.abs(next.height-r.height)>.5){
        restore();return false;
      }
      ownStyle=input.getAttribute('style');
      return true;
    }
    function viewport(){
      const v=window.visualViewport,x=v?.offsetLeft||0,y=v?.offsetTop||0;
      return {left:x+5,top:y+5,right:x+(v?.width||innerWidth)-5,bottom:y+(v?.height||innerHeight)-5};
    }
    function locate(pair){
      if(reservation&&(reservation.width!==pair.user.offsetWidth||
          reservation.parentWidth!==pair.user.parentElement.clientWidth))restore();
      const r=pair.user.getBoundingClientRect(),v=viewport();
      if(!reserve(pair.user,r))return false;
      reservation.width=pair.user.offsetWidth;
      reservation.parentWidth=pair.user.parentElement.clientWidth;
      const scale=r.width/pair.user.offsetWidth;
      const left=r.right-reservation.inset*scale-30,top=r.top+Math.max(2,(r.height-26)/2);
      const height=Math.min(26,r.height-4);
      if(scale<.98||left<v.left||left+30>v.right||top<v.top||top+height>v.bottom)return false;
      // Ignore the overlay itself during hit testing, including while scrolling.
      button.style.pointerEvents=box.style.pointerEvents='none';
      const clear=[left+1,left+15,left+29].every(x=>document.elementFromPoint(x,top+height/2)===pair.user);
      button.style.pointerEvents=box.style.pointerEvents='';
      if(!clear)return false;
      Object.assign(button.style,{left:left+'px',top:top+'px',height:height+'px'});
      return true;
    }
    function positionList({user,pass}){
      const v=viewport(),r=user.getBoundingClientRect(),p=pass.getBoundingClientRect();
      const width=Math.min(Math.max(r.width,220),v.right-v.left);
      if(width<150)return false;
      const left=Math.max(v.left,Math.min(r.left,v.right-width));
      const group={top:Math.min(r.top,p.top),bottom:Math.max(r.bottom,p.bottom),
                   left:Math.min(r.left,p.left),right:Math.max(r.right,p.right)};
      const controls=[];
      for(const node of document.querySelectorAll('input,button,select,textarea,a,label,[role=button],[role=link],[tabindex],h1,h2,h3')){
        const b=node.getBoundingClientRect();
        if(!b.width||!b.height||b.bottom<v.top||b.top>v.bottom||getComputedStyle(node).visibility==='hidden')continue;
        controls.push(b);
        if(b.right>=r.left-12&&b.left<=r.right+12&&b.top<=p.bottom+60&&b.bottom>=r.top-12){
          group.top=Math.min(group.top,b.top);group.bottom=Math.max(group.bottom,b.bottom);
          group.left=Math.min(group.left,b.left);group.right=Math.max(group.right,b.right);
        }
      }
      // Find free vertical intervals. Include links outside the form, e.g. server selection.
      const choices=[];
      function slots(x,top,bottom,side){
        if(x<v.left||x+width>v.right)return;
        const blocks=controls.filter(b=>b.left<x+width&&b.right>x).sort((a,b)=>a.top-b.top);
        const add=end=>{if(end-top>=58)choices.push({x,top,bottom:end,side,space:end-top})};
        for(const b of blocks){
          if(b.bottom<=top||b.top>=bottom)continue;
          add(b.top-6);top=Math.max(top,b.bottom+6);
        }
        add(bottom);
      }
      slots(left,group.bottom+7,v.bottom,'below');
      slots(left,v.top,group.top-7,'above');
      slots(group.right+8,v.top,v.bottom,'right');
      slots(group.left-8-width,v.top,v.bottom,'left');
      const choice=choices.find(c=>c.side==='below'&&c.space>=160)||
        choices.find(c=>c.side==='above'&&c.space>=160)||choices.sort((a,b)=>b.space-a.space)[0];
      if(!choice)return false;
      const {x,top,bottom,space,side}=choice;
      box.classList.toggle('slim',width<252);
      box.dataset.side=side;box.classList.toggle('tight',space<100);
      Object.assign(box.style,{width:width+'px',maxHeight:Math.min(space,250)+'px',left:x+'px'});
      const height=box.getBoundingClientRect().height;
      box.style.top=(side==='above'?bottom-height:side==='below'?top:Math.max(top,Math.min(bottom-height,r.top)))+'px';
      return true;
    }
    """#
}
