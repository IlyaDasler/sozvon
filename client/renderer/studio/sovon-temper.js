// A single gesture spans dynamically mounted mascots. The main process owns
// the click threshold and lifetime. This overlay never sends window:close.
(() => {
  const bridge=window.desktop;
  if (!bridge?.sovonTap || !bridge.sovonPunch) return;
  const selector='.sovon,.studio-owl-icon,#rail-home,#net-overlay.boot-wait #net-icon,img[src="studio/owl-icon.png"],img[src="studio/owl.png"],img[src="logo-owl.png"]';
  const clamp=x=>Math.min(1,Math.max(0,x));
  const ease=x=>(x=clamp(x),x*x*(3-2*x));
  const mix=(a,b,t)=>a+(b-a)*t;
  function closeTarget() {
    // macOS hiddenInset has native buttons but no Windows overlay rectangle.
    if (bridge.platform==='darwin') return bridge.closeButtonCenter?.() || {x:20,y:20};
    const close=document.getElementById('win-close')?.getBoundingClientRect();
    if (close?.width) return {x:close.left+close.width/2,y:close.top+close.height/2};
    const bounds=navigator.windowControlsOverlay?.getTitlebarAreaRect?.();
    const height=bounds?.height || 32;
    return {x:bounds?.x>0?bounds.x*.23:innerWidth-height*.71,y:height/2};
  }
  const reduced=()=>document.documentElement.classList.contains('calm') || matchMedia('(prefers-reduced-motion: reduce)').matches;
  const arms = `
    <div class="st-chain">
      <div class="st-arm"><i class="st-part"></i></div>
      <div class="st-fore"><i class="st-part"></i></div>
      <div class="st-fist st-part"></div>
    </div>`.repeat(2);
  function create() {
    const layer=document.createElement('div');
    layer.className='sovon-temper';
    layer.setAttribute('aria-hidden','true');
    layer.innerHTML=`
      <div class="st-shade"></div>
      <div class="st-actor">
        <div class="st-aura"></div>
        <div class="st-flare"></div><div class="st-ring"></div>
        <div class="st-expression">
          <div class="st-brows"><i class="st-brow"></i><i class="st-brow"></i></div>
          <svg class="st-face" viewBox="0 0 1254 1254">
            <defs><radialGradient id="st-blush"><stop stop-color="#ff543d"/><stop offset="1" stop-color="#ff4057" stop-opacity="0"/></radialGradient></defs>
            <g class="st-cheeks" fill="url(#st-blush)"><ellipse cx="371" cy="698" rx="143" ry="76"/><ellipse cx="893" cy="695" rx="144" ry="76"/></g>
          </svg>
          ${'<i class="st-cloud"></i>'.repeat(10)}
        </div>
        <div class="st-rig">
          <div class="st-ground"></div>
          <div class="st-part st-body"></div>
          <div class="st-leg"></div><div class="st-leg"></div>
          <div class="st-foot"></div><div class="st-foot"></div>
          <div class="st-part st-head"><div class="st-hat"></div></div>
          <div class="st-scarf"></div>
          ${arms}
        </div>
      </div>
      <svg class="st-burst" viewBox="-120 -120 240 240">${Array.from({length:16},(_,i)=>`<path transform="rotate(${i*22.5})" d="M-6 -19L${i%2?7:-5} -${i%2?110:74}L6 -19Z" fill="${i%2?'#ffcd70':'#efffb2'}"/>`).join('')}<circle r="26" fill="#ffffdf"/></svg>`;
    return layer;
  }
  let layer,source,box,raf,hit,taps=0,heat=0,last=0,finalAt=0,fired=false,epoch=0;
  function rect(n) {
    const r=n.getBoundingClientRect();
    const winterIcon=n.matches('.studio-owl-icon,#rail-home') && document.documentElement.classList.contains('new-year');
    const size=Math.min(r.width,r.height)*(winterIcon ? .86 : 1);
    return {x:r.x+r.width/2,y:r.bottom-size/2,size};
  }
  function release() {
    if (!source) return;
    source.classList.remove('st-origin','st-poked');
    for (const key of ['--lid','--cheek','--slant','--fold','--look','scale','--st-visibility']) source.style.removeProperty(key);
  }
  function cleanup() {
    epoch++;
    cancelAnimationFrame(raf);
    release();
    layer?.remove();
    layer=source=box=null;
    raf=finalAt=taps=heat=0;
    fired=false;
  }
  function render(now) {
    raf=0;
    const quiet=reduced(),dt=Math.max(0,now-hit),t=finalAt?Math.max(0,now-finalAt):0;
    const amount=taps/100;
    const target=finalAt?1:amount*(1-ease((dt-1350)/2650));
    heat+=(target-heat)*(1-Math.exp(-Math.max(1,now-last)/108));
    last=now;
    if (!finalAt && (dt>=4200 || !source.isConnected || !source.getClientRects().length)) return cleanup();
    if (!finalAt) box=rect(source);
    // Closing a dialog leaves it in the DOM but hides its descendants. Keep
    // the final strike visible if the tour closes or another panel opens.
    const host=document.querySelector('dialog:modal') || document.body;
    if (layer.parentNode!==host) host.append(layer);
    if (!box?.size || document.hidden) return cleanup();
    const q=s=>layer.querySelector(s),all=s=>layer.querySelectorAll(s);
    const at=(x,y)=>'translate3d('+x+'px,'+y+'px,0)';
    const rotate=r=>' rotate('+r+'deg)';
    const scale=(x,y=x)=>' scale('+x+','+y+')';
    const pose=(node,value)=>node.style.transform=value;
    const alpha=(node,value)=>node.style.opacity=clamp(value);
    const beat=(start,length)=>ease((t-start)/length);
    const pulse=(start,length)=>quiet?0:Math.sin(clamp((t-start)/length)*Math.PI)**2;
    const focused=ease((heat-.08)/.85);
    const breath=quiet?0:Math.sin(now*.0065)*focused;
    const power=t>=600?1:0,rise=beat(490,510);
    // Give the actor a held pose between the change of silhouette and the dash.
    const crouch=pulse(65,920),flex=pulse(625,570),launch=pulse(1230,465);
    const run=clamp((t-1450)/1580),travel=ease(run);
    const stride=(.46*run+.54*travel)*8*Math.PI;
    const weight=quiet?0:beat(1390,285)*(1-beat(2760,310));
    const landing=pulse(2910,350),wind=beat(3080,420),strike=beat(3500,180);
    const push=wind-strike,impact=beat(3650,110),rebound=beat(3740,310);
    const cross=finalAt?closeTarget():{x:innerWidth,y:0};
    const dir=cross.x>innerWidth/2?1:-1;
    const big=Math.min(275,innerHeight*.39,innerWidth*.25),small=Math.min(164,big*.76);
    const size=mix(mix(box.size,big,rise),small,travel);
    const k=size/200;
    const homeX=mix(box.x,Math.max(big*.76,Math.min(innerWidth-big*.76,box.x)),rise);
    const homeY=mix(box.y,Math.max(big*.82,Math.min(innerHeight-big*.62,box.y)),rise);
    // Both feet leave the ground between contacts. The dash follows a shallow
    // arc and the last stride brakes before the opposite arm counterbalances.
    const lift=(1-Math.cos(2*stride))*.5*weight;
    const x=mix(homeX,cross.x-dir*small*.69,travel)+dir*k*(17*strike-16*push-12*launch-8*rebound+7*landing);
    const y=mix(homeY,small*.76,travel)+k*(19*crouch-20*flex+15*launch-16*lift+13*landing+11*push-19*strike+7*rebound)
      -weight*Math.sin(travel*Math.PI)*Math.min(58,homeY*.15);
    pose(q('.st-actor'),at(x-100,y-100)+scale(k));
    alpha(q('.st-shade'),beat(170,600)*.5);
    alpha(q('.st-aura'),(beat(230,420)*.65+flex*.35)*(1-travel*.78));
    const flare=beat(380,207)*(1-beat(615,205));
    alpha(q('.st-flare'),quiet?0:flare);
    pose(q('.st-flare'),scale(.56+beat(360,320)*.8));
    const ring=beat(580,565);
    alpha(q('.st-ring'),quiet?0:beat(530,115)*(1-ring));
    pose(q('.st-ring'),scale(.62+1.18*ring));
    alpha(q('.st-expression'),1-power);
    alpha(q('.st-rig'),power);
    source.classList.toggle('st-origin',power>.98);
    source.classList.add('st-poked');
    source.style.setProperty('--st-visibility',1-power*power);
    const glare=focused*(1-power);
    source.style.setProperty('--lid',(-157+glare*108+breath*3)+'px');
    source.style.setProperty('--slant',glare*21+'deg');
    source.style.setProperty('--cheek',(145-glare*50)+'px');
    source.style.setProperty('--fold',-glare*26+'deg');
    source.style.setProperty('--look',(quiet?0:heat*Math.sin(now*.003)*7)+'px');
    const jolt=quiet?0:Math.sin(Math.PI*clamp(dt/340))*Math.exp(-dt/185);
    const squeeze=.16*crouch+.13*launch+.12*landing-.06*flex;
    source.style.scale=(1+.035*jolt+squeeze)+' '+(1-.055*jolt-squeeze);
    pose(q('.st-expression'),rotate(7)+scale(1+.035*jolt+squeeze,1-.055*jolt-squeeze));
    alpha(q('.st-cheeks'),glare*.84);
    alpha(q('.st-brows'),ease((heat-.12)/.5));
    all('.st-brow').forEach((el,i)=>{
      const lift=(i?1:-1)*Math.sin(heat*Math.PI)*2;
      pose(el,at(0,-4+glare*16+lift+breath)+rotate(-42+glare*34)+scale(.8+.34*glare,.63+.54*glare));
    });
    all('.st-cloud').forEach((cloud,i)=>{
      const phase=quiet ? .52 : ((now/1100+i*.19)%1);
      const side=i<5?-1:1;
      pose(cloud,at(100+side*(85+32*phase+Math.sin(phase*5)*5),72-45*phase+5*Math.sin(i))+scale(.35+phase*1.14));
      alpha(cloud,ease((heat-.65)*4)*Math.sin(Math.PI*phase)*.7);
    });
    if (!finalAt) {
      raf=requestAnimationFrame(render);
      return;
    }
    const sway=Math.sin(stride)*weight;
    const turn=beat(1150,335),dip=pulse(1170,300);
    const lean=dir*(weight*19-17*push+12*strike-5*rebound-10*launch-13*landing);
    const chestX=dir*(7*weight-11*push+11*strike-6*rebound);
    pose(q('.st-ground'),at(100,191+lift*9)+scale(1-.25*lift));
    pose(q('.st-body'),at(chestX,3*breath)+rotate(lean)+scale(1+squeeze+.05*flex,1-squeeze));
    const head=q('.st-head');
    head.classList.toggle('st-profile',turn>.5);
    pose(head,at(chestX+dir*(10*weight-4*push+5*strike+5*turn),-2+2*breath+28*squeeze+4*lift+7*dip)+
      rotate(lean*.56-4*sway+3*flex-dir*turn*(12+13*push+7*strike))+
      scale((turn>.5?dir:1)*(1+squeeze*.45-.09*dip),1-squeeze-.06*dip));
    pose(q('.st-hat'),at(11*turn,0)+rotate(-6*flex+Math.sin(stride-.6)*weight*7+launch*8+9*landing-8*push+6*strike));
    pose(q('.st-scarf'),at(chestX,2*breath+3*lift)+rotate(lean*.6+3*sway));
    all('.st-foot').forEach((foot,i)=>{
      const side=i?1:-1,phase=stride+i*Math.PI;
      const forward=Math.cos(phase)*weight,up=Math.max(0,-Math.sin(phase))*weight;
      const far=side===dir;
      const fx=100+side*(29+9*flex-17*weight)+dir*(forward*42-5*weight);
      const fy=189-12*up+9*lift-6*landing;
      const leg=all('.st-leg')[i];
      leg.style.zIndex=foot.style.zIndex=far && weight>.15?'-1':'0';
      const dx=fx-(100+side*22),dy=fy-168;
      pose(leg,at(fx-dx/2,fy-dy/2)+rotate(Math.atan2(dy,dx)*180/Math.PI)+scale((Math.hypot(dx,dy)+16)/40,1));
      pose(foot,at(fx,fy)+rotate(dir*(-24*forward+28*up-14*landing))+
        scale((turn>.5?dir:side)*(1.08-(far ? .14 : 0)*weight),1.08));
    });
    // Pose each wrist first. Solve the shoulder and elbow together so the
    // cuff stays attached when the stance changes or the window resizes.
    all('.st-chain').forEach((chain,i)=>{
      const side=i?1:-1,lead=dir===side,phase=stride+i*Math.PI;
      const swing=Math.cos(phase-.25)*weight;
      chain.style.zIndex=lead && weight>.2?'-1':'auto';
      const reach=lead?strike-.22*rebound:0;
      const sx=100+chestX+side*(47-19*weight),sy=131+breath*2+side*lean*.72;
      const guardX=100+side*(54+37*rise+12*flex-35*weight-7*landing)+chestX-dir*(77*swing+11*launch);
      const guardY=156-48*rise-37*flex+26*swing+8*weight-8*launch+(lead?33:-22)*push;
      const fx=mix(guardX,100+(cross.x-x)/k,reach);
      const fy=mix(guardY,100+(cross.y-y)/k,reach);
      const dx=fx-sx,dy=fy-sy,d=Math.max(.01,Math.hypot(dx,dy));
      const bend=Math.sqrt(Math.max(0,42**2-(d/2)**2))*(1-reach);
      const ex=sx+dx*.5+mix(-side*dy/d,-dir*.62,weight)*bend;
      const ey=sy+dy*.5+mix(side*dx/d,.85,weight)*bend;
      function bone(selector,ax,ay,bx,by){
        const angle=Math.atan2(by-ay,bx-ax)*180/Math.PI;
        const length=Math.hypot(bx-ax,by-ay);
        const thickness=selector==='.st-arm' ? .91 : .94;
        pose(chain.querySelector(selector),at((ax+bx)/2,(ay+by)/2)+rotate(angle)+scale((length+39)/88,side*thickness));
      }
      bone('.st-arm',sx,sy,ex,ey);
      bone('.st-fore',ex,ey,fx,fy);
      const fist=.82+.17*flex-.14*swing+.32*reach;
      const twist=side*(-16+10*flex+21*swing+38*reach+25*push);
      pose(chain.querySelector('.st-fist'),at(fx,fy)+rotate(twist)+scale(-side*fist,fist));
    });
    const spark=q('.st-burst');
    pose(spark,at(cross.x-89,cross.y-89)+rotate(22*impact)+scale(.12+impact*1.6));
    alpha(spark,impact*(1-beat(3760,300)));
    if (t>=4070 && !fired) {
      fired=true;
      bridge.sovonPunch().catch(()=>false);
    }
    if (t>4400) return cleanup();
    raf=requestAnimationFrame(render);
  }
  function pressed(node,origin,n) {
    if (!n || finalAt || document.hidden) return;
    if (!layer) layer=create();
    if (source!==node) {
      release();
      source=node;
    }
    box=origin;
    taps=n;
    hit=performance.now();
    if (n===100) finalAt=hit;
    if (!raf) {last=hit;raf=requestAnimationFrame(render);}
  }
  document.addEventListener('click',event=>{
    if (!event.isTrusted || event.button!==0 || !event.detail || finalAt) return;
    const node=event.target.closest(selector);
    if (!node) return;
    const origin=rect(node),version=epoch;
    bridge.sovonTap().then(count=>{
      if(version===epoch) pressed(node,origin,count);
    }).catch(()=>{});
  },true);
  document.addEventListener('visibilitychange',()=>{if(document.hidden)cleanup();});
})();
