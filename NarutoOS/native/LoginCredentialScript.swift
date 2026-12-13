import Foundation

enum LoginCredentialScript {
    static func source(strings: [String: String]) -> String {
        let data = (try? JSONSerialization.data(withJSONObject: strings, options: [.sortedKeys])) ?? Data("{}".utf8)
        let localized = String(data: data, encoding: .utf8) ?? "{}"
        return #"""
        (()=>{
          const allowed=location.protocol==='https:'&&['naruto.narutowebgame.com','naruto.oasgames.com'].includes(location.hostname)&&/^\/pt\/serverlist(?:\/s\d{1,6})?\/?$/.test(location.pathname);
          const fixture=location.protocol==='http:'&&location.hostname==='127.0.0.1'&&/^\/pt\/serverlist(?:\/s\d{1,6})?\/?$/.test(location.pathname);
          if((!allowed&&!fixture)||window.top!==window)return;
          let strings=__NARUTO_I18N__;
          const copy=key=>strings[key]||key;
          function note(key){const el=document.createElement('div');el.className='note';el.dataset.copy=key;el.textContent=copy(key);return el;}
          function bind(el,key,attribute){el.setAttribute(attribute?'data-copy-aria':'data-copy',key);if(attribute)el.setAttribute(attribute,copy(key));else el.textContent=copy(key);}
          window.__narutoSetLanguage=value=>{strings=value;for(const el of shadow.querySelectorAll('[data-copy]'))el.textContent=copy(el.dataset.copy);for(const el of shadow.querySelectorAll('[data-copy-aria]'))el.setAttribute('aria-label',copy(el.dataset.copyAria));};
          const documentId=Array.from(crypto.getRandomValues(new Uint8Array(16)),x=>x.toString(16).padStart(2,'0')).join('');
          const post=message=>window.webkit.messageHandlers.narutoCredentials.postMessage({...message,documentId});
          \#(layout)
          let request=0,pending=null,currentPair=null,filled=null,timer,frame;
          let active=-1,composing=false,choosingWithEnter=false;
          function visible(input){
            const r=input.getBoundingClientRect(),s=getComputedStyle(input);
            return r.width>=36&&r.height>=18&&s.display!=='none'&&s.visibility==='visible'&&Number(s.opacity)>0&&
              r.bottom>0&&r.top<innerHeight&&r.right>0&&r.left<innerWidth;
          }
          function pairFor(){
            const pass=Array.from(document.querySelectorAll('input[type=password]')).find(x=>
              visible(x)&&!x.disabled&&!x.readOnly&&x.autocomplete!=='new-password');
            if(!pass)return null;
            const scope=pass.form||pass.closest('.login,.login_box,.loginbox,[role=dialog]')||document;
            const fields=Array.from(scope.querySelectorAll('input')).filter(x=>
              x.form===pass.form&&visible(x)&&!x.disabled&&!x.readOnly&&['text','email','tel',''].includes(x.type));
            const user=fields.find(x=>/username|email|account|login|user|conta/i.test(x.name+' '+x.id+' '+x.autocomplete))||fields[0];
            return user?{user,pass,form:pass.form}:null;
          }
          function same(a,b){return !!a&&!!b&&a.user===b.user&&a.pass===b.pass&&a.form===b.form;}
          function hide(){
            clearTimeout(timer);timer=0;pending=null;active=-1;
            body.replaceChildren();count.textContent='';box.hidden=true;
            button.setAttribute('aria-expanded','false');
          }
          function place(){
            const pair=pairFor();
            if(filled&&pair?.pass===filled.pass&&pair.form===filled.form){
              if(pair.user.value!==filled.username)clearFilled();
              else filled.user=pair.user;
            }
            if(!same(pair,currentPair)){
              hide();restore(pair?.user);composing=false;
              resize.disconnect();
              if(pair){resize.observe(pair.user);resize.observe(pair.pass);resize.observe(pair.user.parentElement);}
              currentPair=pair;
            }
            if(!pair||document.hidden||!locate(pair)){
              hide();restore();root.style.display='none';return false;
            }
            root.style.display='block';
            if(!box.hidden&&!positionList(pair)){hide();return false;}
            return true;
          }
          function schedule(){
            if(!frame)frame=requestAnimationFrame(()=>{frame=0;place();});
          }
          function query(all=false,direction=0){
            hide();
            if(!place()||composing)return;
            const pair=currentPair,value=pair.user.value,query=all?'':value;
            if(query.length>320&&typeof Intl.Segmenter==='function'){
              let length=0;
              for(const _ of new Intl.Segmenter().segment(query))if(++length>320)return;
            }
            const requestId='p'+(++request);
            pending={...pair,requestId,value,query,href:location.href,stage:'list',all,direction};
            box.hidden=false;button.setAttribute('aria-expanded','true');body.replaceChildren(note('password.reading'));
            if(!positionList(pair)){hide();return;}
            post({type:'query',requestId,query});
          }
          // The key asks for an unfiltered list. Still bind replies to the actual field contents.
          function matches(data,stage){
            if(!pending||pending.stage!==stage||!data||data.documentId!==documentId||
               data.requestId!==pending.requestId||!Number.isSafeInteger(data.page)||data.page<=0||
               (stage!=='list'&&data.page!==pending.page))return false;
            if(document.hidden||location.href!==pending.href||!same(pairFor(),pending)||
               pending.user.value!==pending.value){hide();return false;}
            return true;
          }
          function failed(key){
            pending=null;active=-1;count.textContent='';body.replaceChildren(note(key));place();
          }
          function highlight(direction){
            const rows=body.children,n=rows.length;
            if(!n||pending?.stage!=='offered'||!pending.data.accounts.length)return;
            rows[active]?.setAttribute('aria-selected','false');
            active=active<0?(direction>0?0:n-1):(active+direction+n)%n;
            const row=rows[active];
            row.setAttribute('aria-selected','true');
            const r=row.getBoundingClientRect(),b=body.getBoundingClientRect();
            if(r.top<b.top)body.scrollTop+=r.top-b.top;
            if(r.bottom>b.bottom)body.scrollTop+=r.bottom-b.bottom;
          }
          function choose(data,item){
            if(!matches(data,'offered'))return;
            pending.stage='fill';pending.before=pending.pass.value;
            post({type:'select',requestId:data.requestId,page:data.page,id:item.id});
          }
          function option(data,item){
            const row=document.createElement('button');row.type='button';row.className='item';row.tabIndex=-1;
            row.setAttribute('role','option');row.setAttribute('aria-selected','false');
            const avatar=document.createElement('span');avatar.className='avatar';avatar.setAttribute('aria-hidden','true');
            avatar.textContent=Array.from(item.username.trim())[0]?.toLocaleUpperCase()||'·';
            const name=document.createElement('span');name.className='name';
            const start=item.username.toLowerCase().indexOf(data.query.toLowerCase());
            if(data.query&&start>=0){
              const mark=document.createElement('mark');mark.textContent=item.username.slice(start,start+data.query.length);
              name.append(item.username.slice(0,start),mark,item.username.slice(start+data.query.length));
            }else if(item.username.includes('@')){
              const split=item.username.indexOf('@');
              name.append(item.username.slice(0,split),document.createElement('wbr'),item.username.slice(split));
            }else name.textContent=item.username;
            row.append(avatar,name);
            row.addEventListener('mousedown',event=>event.preventDefault());
            row.addEventListener('click',event=>{if(event.isTrusted)choose(data,item);});
            return row;
          }
          window.__narutoCredentialResponse=data=>{
            if(!matches(data,'list')||data.type!=='list')return;
            if(data.errorKey){failed(data.errorKey);return;}
            if(data.query!==pending.query)return;
            pending.page=data.page;pending.stage='offered';pending.data=data;
            count.textContent=String(data.accounts.length);
            body.replaceChildren();body.scrollTop=0;
            if(!data.accounts.length)body.append(note(data.query?'password.noMatchShort':'password.noneSite'));
            else for(const item of data.accounts)body.append(option(data,item));
            if(place()&&pending?.direction)highlight(pending.direction);
          };

          button.addEventListener('click',event=>{
            if(!event.isTrusted||composing)return;
            const close=!box.hidden&&pending?.all;
            currentPair?.user.focus({preventScroll:true});
            if(close)hide();else query(true);
          });
          document.addEventListener('keydown',event=>{
            if(!event.isTrusted||composing||event.isComposing||event.altKey||event.ctrlKey||event.metaKey)return;
            if(event.key==='Tab'){hide();return;}
            if(event.key==='Escape'&&(!box.hidden||timer)){
              event.preventDefault();event.stopPropagation();hide();return;
            }
            if(event.key==='Enter'&&choosingWithEnter&&event.repeat){
              event.preventDefault();event.stopPropagation();return;
            }
            if(event.target!==currentPair?.user&&event.target!==root)return;
            if(event.key==='ArrowDown'||event.key==='ArrowUp'){
              const direction=event.key==='ArrowDown'?1:-1;
              if(box.hidden)query(event.target===root,direction);
              else if(pending?.stage==='list')pending.direction=direction;
              else highlight(direction);
              if(!box.hidden){event.preventDefault();event.stopPropagation();}
            }else if(event.key==='Enter'&&pending?.stage==='offered'&&active>=0){
              choosingWithEnter=true;
              event.preventDefault();event.stopPropagation();choose(pending.data,pending.data.accounts[active]);
            }
          },true);
          document.addEventListener('focusin',event=>{
            if(event.target===root)return;
            if(event.target!==currentPair?.user)hide();
            if(event.target instanceof HTMLInputElement)place();
          },true);
          function outside(event){
            if(event.target!==root&&event.target!==currentPair?.user)hide();
          }
          document.addEventListener('pointerdown',outside,true);
          document.addEventListener('click',outside,true);
          document.addEventListener('keyup',event=>{if(event.key==='Enter')choosingWithEnter=false;},true);
          window.addEventListener('blur',()=>{choosingWithEnter=false;composing=false;hide();});

          function clearFilled(){
            const previous=filled;filled=null;
            if(previous&&previous.pass.isConnected&&previous.pass.form===previous.form&&
               previous.pass.type==='password'&&previous.pass.value===previous.value){
              previous.pass.value='';previous.pass.dispatchEvent(new Event('input',{bubbles:true}));
            }
          }
          function edited(event){
            const field=event.target;
            if(field===filled?.pass)filled=null;
            if(filled&&field.value!==filled.username){
              const pair=pairFor();
              if(field===filled.user||(field===pair?.user&&pair.pass===filled.pass&&pair.form===filled.form))
                clearFilled();
            }
            if(field===currentPair?.pass){hide();return;}
            if(field!==currentPair?.user)return;
            hide();
            if(event.isTrusted&&!event.isComposing&&!composing)deferQuery();
          }
          function deferQuery(){
            clearTimeout(timer);
            const pair=currentPair,value=pair.user.value;
            timer=setTimeout(()=>{
              timer=0;
              if(same(pair,pairFor())&&pair.user.value===value)query();
            },120);
          }
          document.addEventListener('input',edited,true);
          document.addEventListener('compositionstart',event=>{
            if(event.target===currentPair?.user){composing=true;hide();}
          },true);
          document.addEventListener('compositionend',event=>{
            if(event.target===currentPair?.user){composing=false;if(event.isTrusted)deferQuery();}
          },true);
          function clear(){
            hide();clearFilled();restore();composing=false;choosingWithEnter=false;
          }
          window.__narutoClearCredentialState=id=>{if(id===documentId)clear();};
          window.addEventListener('pagehide',clear);
          document.addEventListener('visibilitychange',()=>{if(document.hidden){hide();composing=false;}else schedule();});
          window.addEventListener('pageshow',event=>{if(event.persisted){post({type:'ready'});schedule();}});
          const resize=new ResizeObserver(schedule);
          new MutationObserver(records=>{
            for(const record of records){
              if(record.target===root)continue;
              if(record.target===currentPair?.user&&record.attributeName==='style'&&
                 record.target.getAttribute('style')===ownStyle)continue;
              if(record.target===currentPair?.user&&record.type==='attributes')restore();
              schedule();
            }
          }).observe(document.documentElement,{childList:true,subtree:true,attributes:true,
            attributeFilter:['class','style','hidden','type','disabled','readonly','form','autocomplete']});
          window.addEventListener('resize',()=>{restore();schedule();});
          window.addEventListener('scroll',schedule,true);
          window.visualViewport?.addEventListener('scroll',schedule);
          window.visualViewport?.addEventListener('resize',schedule);
          place();post({type:'ready'});

          window.__narutoCredentialFill=data=>{
            if(!matches(data,'fill')||data.type!=='fill')return;
            if(data.errorKey){failed(data.errorKey);return;}
            const selection=pending,{user,pass,href,before}=selection;
            if(pass.value!==before){hide();return;}
            const set=(input,value)=>{
              Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,value);
              input.dispatchEvent(new Event('input',{bubbles:true}));
              input.dispatchEvent(new Event('change',{bubbles:true}));
            };
            hide();
            // A second deliberate selection supersedes the previous fill. Clear only
            // our own untouched password before dispatching the site's username handlers.
            const replacing=filled?.pass===pass&&filled.form===selection.form&&pass.value===filled.value;
            if(replacing)clearFilled();
            const original=replacing?'':before;
            if(pass.value!==original)return;
            if(!same(pairFor(),selection)||user.value!==selection.value||location.href!==href||document.hidden)return;
            set(user,data.username);
            // Site handlers may replace the form, edit the password or redirect during the first write.
            if(document.hidden||location.href!==href||!same(pairFor(),selection)||user.value!==data.username||
               pass.value!==original)return;
            set(pass,data.password);
            if(pass.value===data.password){
              filled={user,pass,form:selection.form,username:data.username,value:data.password};
              if(user.value!==data.username||!same(pairFor(),selection)||document.hidden||location.href!==href)clearFilled();
            }
          };
        })();
        """#.replacingOccurrences(of: "__NARUTO_I18N__", with: localized)
    }
}
