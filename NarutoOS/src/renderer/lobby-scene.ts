// Draw the two print backgrounds only on initial load and on theme changes.
// All geometry is expressed in launcher points. Seeds keep the screen tones
// and the ink edges stable between renders.
export function preparePrint() {
  const $ = (id:string) => document.getElementById(id) as HTMLCanvasElement;
  function randomSequence(seed:number) {
    return () => {
      seed = (1664525 * seed + 1013904223) >>> 0;
      return seed / 4294967296;
    };
  }
  const rng = randomSequence(6982);
  const tile = document.createElement('canvas');
  tile.width = tile.height = 220;
  const context = tile.getContext('2d')!;
  const img = context.createImageData(tile.width, tile.height);
  for (let i = 0; i < img.data.length; i += 4) {
    const tone = rng() * 255;
    img.data.set([tone, tone, tone, 255], i);
  }
  context.putImageData(img, 0, 0);
  document.querySelector<HTMLElement>('.paper')!.style.backgroundImage = 'url(' + tile.toDataURL() + ')';

  function surface(id:string) {
    const ctx = $(id).getContext('2d')!;
    ctx.setTransform(2,0,0,2,0,0);
    ctx.clearRect(0,0,1000,700);
    return ctx;
  }
  function paint(ctx:CanvasRenderingContext2D, shape:string, color:string) {
    ctx.fillStyle = color;
    ctx.fill(new Path2D(shape));
  }
  function drawComic(dark:boolean) {
    const ctx=surface('burst');
    const ink=dark ? '#fffaec' : '#131511';
    const rand=randomSequence(411);

    // One continuous screen, with smaller dots around the face and controls.
    function halftone(x0:number,x1:number,y0:number,y1:number,pitch:number,color:string,radius:(x:number,y:number)=>number) {
      ctx.fillStyle=color;
      ctx.beginPath();
      for (let row=0,y=y0;y<y1;y+=pitch*.86,row++) {
        for(let x=x0+(row%2)*pitch*.5;x<x1;x+=pitch) {
          const r=radius(x,y);
          if(r<.19) continue;
          ctx.moveTo(x+r,y);
          ctx.arc(x,y,r,0,Math.PI*2);
        }
      }
      ctx.fill();
    }
    ctx.save();
    ctx.clip(new Path2D('M620 0H1000V700H460Z'));
    halftone(454,1006,-3,706,6.6,dark?'#933d198f':'#e3761885',(x,y)=>{
      const density = Math.hypot((x-696)*1.22,(y-212)*.59);
      const gap = Math.min(1,Math.hypot(x-940,y-32)/108);
      return Math.min(2.65, (density-89)/143)*gap;
    });
    // Small clusters taper inwards. Keep the area around the wordmark clear.
    const flick=(x:number,y:number,tx:number,ty:number,weight:number)=>{
      ctx.beginPath();ctx.moveTo(x,y-weight/2);ctx.lineTo(tx,ty);
      ctx.lineTo(x,y+weight/2);ctx.closePath();ctx.fill();
    };
    ctx.fillStyle='#c0591b';
    for(const [y,reach] of [[136,83],[146,46],[311,78],[317,29],[385,110],[448,69],[456,104],[462,43],[557,82]]){
      ctx.globalAlpha=.58;
      flick(1002,y,1002-reach,y+(218-y)*reach/302,2.6+rand()*2);
      ctx.globalAlpha=.45;
      flick(1002,y+4,1002-reach*.85,y+4+(218-y-6)*reach*.85/302,1.15);
    }
    ctx.restore();
    halftone(-6,169,409,706,6,dark?'#fff6da78':'#27251774',(x,y)=>
      2.3-Math.hypot((x+14)*1.42,(y-686)*.84)/94);
    ctx.save();
    ctx.fillStyle=ink;
    for(const [y,reach] of [[326,39],[430,55],[438,28],[526,34],[572,61],[675,156],[693,181],[723,231]]) {
      ctx.globalAlpha=.32;
      flick(-2,y,reach,y+(221-y)*reach/700,2.2);
      ctx.globalAlpha=.18;
      flick(-2,y+5,reach*.71,y+5+(.25*(210-y))*reach*.71/175,.88);
    }
    ctx.restore();
    const gutter = 'M0 159L601 82L599 90L0 167Z';
    paint(ctx,'M615 0H624L465 700H453Z '+gutter,ink);
    paint(ctx,'M1000 549L468 700H545L1000 585Z M1000 595L552 700H690L1000 641Z M1000 650L730 700H1000Z',ink);
    paint(ctx,'M1000 675L903 700H961L1000 692Z','#ffb829');
  }
  return drawComic;
}
