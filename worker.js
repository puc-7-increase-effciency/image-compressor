// 圧縮の本体（別スレッド）。画像はここへ渡され、端末の中だけで処理される。外部へ送る処理は持たない
import {inspect,strip,addExif,quantize,indexedPng,crc32} from './image.js?v=94f76c47ab';
const MIME={jpg:'image/jpeg',png:'image/png',webp:'image/webp'},MAX_PIXELS=1e8;
const codec={};                                                        // 使う形式のものだけを読み込む
const jpg=()=>codec.jpg??=import('./lib/mozjpeg_enc.js').then(m=>m.default({noInitialRun:true}));
const webp=()=>codec.webp??=import('./lib/webp_enc_simd.js').then(m=>m.default({noInitialRun:true}));
const oxi=()=>codec.oxi??=import('./lib/squoosh_oxipng.js').then(async m=>{await m.default();return m});
const JPG={baseline:false,arithmetic:false,progressive:true,optimize_coding:true,smoothing:0,color_space:3,quant_table:3,trellis_multipass:false,trellis_opt_zero:false,trellis_opt_table:false,trellis_loops:1,auto_subsample:true,chroma_subsample:2,separate_chroma_quality:false,chroma_quality:75};
const WEBP={target_size:0,target_PSNR:0,method:4,sns_strength:50,filter_strength:60,filter_sharpness:0,filter_type:1,partitions:0,segments:4,pass:1,show_compressed:0,preprocessing:0,autofilter:0,partition_limit:0,alpha_compression:1,alpha_filtering:1,alpha_quality:100,lossless:0,exact:0,image_hint:0,emulate_jpeg_size:0,thread_level:0,low_memory:0,near_lossless:100,use_delta_palette:0,use_sharp_yuv:0};
class Stop extends Error{constructor(code){super(code);this.code=code}}  // code は翻訳表の番号

const ctxOf=(w,h)=>{
  const g=new OffscreenCanvas(w,h).getContext('2d',{willReadFrequently:true});
  if(!g)throw new Stop(48);
  g.fillStyle='#fff';g.fillRect(w-1,h-1,1,1);                          // 端末の上限を超えたキャンバスは、エラーにならず何も描けないことがある
  if(!g.getImageData(w-1,h-1,1,1).data[3])throw new Stop(48);
  g.clearRect(w-1,h-1,1,1);g.imageSmoothingQuality='high';
  return g;
};
// ブラウザが写真の向き（EXIF）を自動で直すかを、2×1画素の画像で一度だけ確かめる
let auto;
const autoRotates=()=>auto??=(async()=>{
  const g=ctxOf(2,1);g.fillRect(0,0,2,1);
  const b=new Uint8Array(await(await g.canvas.convertToBlob({type:'image/jpeg'})).arrayBuffer());
  const x=new Uint8Array([0x49,0x49,42,0,8,0,0,0,1,0,0x12,1,3,0,1,0,0,0,6,0,0,0,0,0,0,0]);
  const bmp=await createImageBitmap(new Blob([b.subarray(0,2),new Uint8Array([255,0xE1,0,34,69,120,105,102,0,0]),x,b.subarray(2)],{type:'image/jpeg'}));
  return bmp.width===1;
})();

function draw(src,W,H,w,h,o,white){ // W×H の元画像を w×h の画素にする。o は手で直す向き（1なら直さない）
  let img=src,cw=W,ch=H;
  if(o>1){
    const g=ctxOf(W,H);g.setTransform(...{2:[-1,0,0,1,W,0],3:[-1,0,0,-1,W,H],4:[1,0,0,-1,0,H],5:[0,1,1,0,0,0],6:[0,1,-1,0,W,0],7:[0,-1,-1,0,W,H],8:[0,-1,1,0,0,H]}[o]);
    g.drawImage(src,0,0);img=g.canvas;
  }
  while(cw>w*2&&ch>h*2){const nw=cw>>1,nh=ch>>1,g=ctxOf(nw,nh);g.drawImage(img,0,0,nw,nh);img=g.canvas;cw=nw;ch=nh}   // 半分ずつ縮めて、ぎざぎざを防ぐ
  const g=ctxOf(w,h);
  if(white){g.fillStyle='#fff';g.fillRect(0,0,w,h)}
  g.drawImage(img,0,0,w,h);
  return g.getImageData(0,0,w,h);
}

const level=p=>p.width*p.height>4e6?1:2;
async function lossless(p){return(await oxi()).optimise_raw(p.data,p.width,p.height,level(p),false,true)}
async function reduced(p,K){
  const q=quantize(p.data,p.width,p.height,K),o=await oxi(),out=o.optimise(indexedPng(q,p.width,p.height),level(p),false,false);
  if(q.exact||K<256||p.width*p.height>1.5e6)return out;
  const l=await lossless(p);return l.length<=out.length?l:out;           // 減色しないほうが小さい画像もある
}
async function encode(p,fmt,q){
  if(fmt==='png')return q>=100?lossless(p):reduced(p,q>=75?256:Math.max(4,Math.round(256*(q/75)**1.5)));
  const m=await(fmt==='jpg'?jpg():webp());
  const out=m.encode(p.data,p.width,p.height,fmt==='jpg'?{...JPG,quality:q}:{...WEBP,quality:q});
  if(!out?.length)throw new Error('encode');
  return out.slice();                                                  // WASMのメモリーから写し取る
}

async function fit(p,fmt,max,keep){ // 縦横はそのままで max バイト以下にする。返り値 [収まった結果 か null, 試した中の最小]。keep なら画質を限界まで下げる
  if(fmt==='png'){
    let r=p.width*p.height<=4e6?await lossless(p):null;
    if(r&&r.length<=max)return[r,r];
    let min=r;
    for(const K of keep?[256,128,64,32,16,8,4,2]:[256,128,64,32]){r=await reduced(p,K);if(r.length<=max)return[r,r];if(!min||r.length<min.length)min=r;if(!keep&&r.length>max*3)break}
    return[null,min];
  }
  let lo=keep?1:30,hi=95,best=await encode(p,fmt,lo);
  if(best.length>max)return[null,best];
  for(let i=0;i<7&&hi-lo>1&&best.length<max*.96;i++){
    const q=lo+hi>>1,r=await encode(p,fmt,q);
    if(r.length<=max){lo=q;if(r.length>best.length)best=r}else hi=q;
  }
  return[best,best];
}

async function run(file,o){
  let b;try{b=new Uint8Array(await file.arrayBuffer())}catch{throw new Stop(47)}
  const s=inspect(b);
  if(!s)throw new Stop(46);
  if(s.animated)throw new Stop(49);
  let bmp;try{bmp=await createImageBitmap(new Blob([b],{type:MIME[s.type]}))}catch{throw new Stop(47)}
  try{
    const turn=s.type==='jpg'&&s.orient>1&&!await autoRotates()?s.orient:1;
    const W=turn>4?bmp.height:bmp.width,H=turn>4?bmp.width:bmp.height;
    if(W*H>MAX_PIXELS)throw new Stop(48);
    const k=o.rs==='pct'?o.pct/100:o.rs==='box'?Math.min(o.w?o.w/W:1,o.h?o.h/H:1):1,scale=Math.min(1,k);
    const w=Math.max(1,Math.round(W*scale)),h=Math.max(1,Math.round(H*scale)),fmt=o.fmt==='same'?s.type:o.fmt;
    const pixels=(x,y)=>draw(bmp,W,H,x,y,turn,fmt==='jpg');
    const th=Math.min(1,128/Math.min(W,H)),tg=draw(bmp,W,H,Math.max(1,Math.round(W*th)),Math.max(1,Math.round(H*th)),turn,false),tc=ctxOf(tg.width,tg.height);
    tc.putImageData(tg,0,0);const thumb=await tc.canvas.convertToBlob({type:'image/png'});
    const done=(out,nw,nh,note=0)=>({blob:new Blob([out],{type:MIME[fmt]}),crc:crc32(out),fmt,W,H,w:nw,h:nh,note,thumb});
    // 形式も縦横も変えないときは、画質を落とさない「元のまま（付加情報だけ除く）」も候補にする
    const orig=fmt===s.type&&w===W&&h===H?(o.strip?strip(b,s):b):null,exif=!o.strip&&s.exif;
    const wrap=(out,x,y)=>exif?addExif(out,fmt,exif,x,y):out;
    if(o.mode==='q'){
      // PNGの100は、画素に触れずファイルの詰め方だけを変える（色プロファイルも半透明の色もそのまま）
      const pure=orig&&fmt==='png'&&o.q>=100;
      const out=pure?(await oxi()).optimise(orig,W*H>4e6?1:2,false,false):wrap(await encode(pixels(w,h),fmt,o.q),w,h);
      return orig&&orig.length<=out.length?done(orig,w,h,44):done(out,w,h);
    }
    const max=o.kb*1000;                                                // 1KB=1000バイト（画面の表示も同じ。1024で数える提出先でも必ず収まる）
    if(orig&&orig.length<=max)return done(orig,w,h,44);
    const room=max-(exif?exif.length+64:0);
    let x=w,y=h,small;
    for(let i=0;i<14&&room>0;i++){
      const[r,least]=await fit(pixels(x,y),fmt,room,o.keep);
      if(r)return done(wrap(r,x,y),x,y);
      small=[least,x,y];
      if(o.keep)break;                                                 // 縦横を変えない指定なら、ここまで
      const f=Math.min(.9,Math.max(.25,Math.sqrt(room/least.length)*.85)),nx=Math.max(1,Math.round(w*(x/w)*f)),ny=Math.max(1,Math.round(h*nx/w));
      if(nx<16||ny<8||nx===x)break;
      x=nx;y=ny;
    }
    if(!small)small=[await encode(pixels(w,h),fmt,o.keep?1:30),w,h];
    return done(wrap(...small),small[1],small[2],50);
  }finally{bmp.close()}
}
onmessage=async({data:{id,file,o}})=>{
  try{postMessage({id,res:await run(file,o)})}
  catch(e){postMessage({id,err:e.code||48,dead:!e.code})}               // 想定外の失敗（メモリー不足など）では、呼び出し側がこのスレッドを作り直す
};
