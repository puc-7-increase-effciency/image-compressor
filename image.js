// 画像ファイルの中身を扱う部品（形式の判定、EXIFなどの付加情報、PNGの減色）。画面にも通信にも触らない。worker.js から使う
const u16=(b,p)=>b[p]<<8|b[p+1],u32=(b,p)=>(b[p]<<24|b[p+1]<<16|b[p+2]<<8|b[p+3])>>>0,l32=(b,p)=>(b[p]|b[p+1]<<8|b[p+2]<<16|b[p+3]<<24)>>>0;
const str=(b,p,n)=>String.fromCharCode(...b.subarray(p,p+n)),bytes=s=>Uint8Array.from(s,c=>c.charCodeAt(0));
export const concat=a=>{const o=new Uint8Array(a.reduce((n,x)=>n+x.length,0));let p=0;for(const x of a){o.set(x,p);p+=x.length}return o};
const CRC=new Uint32Array(256).map((_,n)=>{for(let k=0;k<8;k++)n=n&1?0xEDB88320^n>>>1:n>>>1;return n});
export const crc32=b=>{let c=-1;for(let i=0;i<b.length;i++)c=CRC[(c^b[i])&255]^c>>>8;return(c^-1)>>>0};

// ---- EXIF（TIFF形式の本体だけを扱う）
function orientAt(x){ // 向き（1〜8）と、その値の場所
  if(!x||x.length<14)return{v:1};
  const le=x[0]===0x49,g2=p=>le?x[p]|x[p+1]<<8:u16(x,p),g4=p=>le?l32(x,p):u32(x,p),d=g4(4);
  if(d+2>x.length)return{v:1};
  for(let i=0,n=g2(d);i<n;i++){const p=d+2+i*12;if(p+12>x.length)break;if(g2(p)===0x112){const v=g2(p+8);return{v:v>=1&&v<=8?v:1,p:p+8,le}}}
  return{v:1};
}
export const upright=x=>{const o=orientAt(x),c=x.slice();if(o.p){c[o.p]=o.le?1:0;c[o.p+1]=o.le?0:1}return c};   // 画素を回し終えたので向きを1にする
const onlyOrient=v=>new Uint8Array([0x49,0x49,42,0,8,0,0,0,1,0,0x12,1,3,0,1,0,0,0,v,0,0,0,0,0,0,0]);                // 向きだけのEXIF

// ---- JPEG
function jpegSegs(b){ // [印, 始め, 終わり] の並び。画像の終わり（EOI）より後ろの余分なデータは含めない
  const a=[];let p=2;
  while(p<b.length-1){
    if(b[p]!==255)return null;
    while(b[p+1]===255)p++;
    const m=b[p+1];
    if(m===0xD9){a.push([m,p,p+2]);return a}
    if(m===1||m>=0xD0&&m<=0xD8){a.push([m,p,p+2]);p+=2;continue}
    let e=p+2+u16(b,p+2);if(e>b.length)return null;
    if(m===0xDA)for(;;){
      e=b.indexOf(255,e);if(e<0||e>=b.length-1){e=b.length;break}
      const n=b[e+1];if(n===0||n>=0xD0&&n<=0xD7)e+=2;else if(n===255)e++;else break;
    }
    a.push([m,p,e]);p=e;
  }
  return a;
}
const app1=x=>concat([new Uint8Array([255,0xE1,x.length+8>>8,x.length+8&255]),bytes('Exif\0\0'),x]);
// ---- PNG
const SIG=new Uint8Array([137,80,78,71,13,10,26,10]);
function pngChunks(b){const a=[];let p=8;while(p+12<=b.length){const n=u32(b,p),e=p+12+n;if(e>b.length)break;const k=str(b,p+4,4);a.push([k,p,e]);if(k==='IEND')break;p=e}return a}
function chunk(k,d){const o=new Uint8Array(d.length+12),v=new DataView(o.buffer);v.setUint32(0,d.length);o.set(bytes(k),4);o.set(d,8);v.setUint32(d.length+8,crc32(o.subarray(4,d.length+8)));return o}
const PNG_KEEP=/^(IHDR|PLTE|IDAT|IEND|tRNS|gAMA|cHRM|sRGB|iCCP|cICP|sBIT|bKGD|pHYs)$/;
// ---- WebP
function riff(b){const a=[];let p=12;const end=Math.min(b.length,l32(b,4)+8);while(p+8<=end){const n=l32(b,p+4),e=p+8+n;if(e>end)break;a.push([str(b,p,4),p,e]);p=e+(n&1)}return a}
function chunkR(k,d){const o=new Uint8Array(8+d.length+(d.length&1));o.set(bytes(k));new DataView(o.buffer).setUint32(4,d.length,true);o.set(d,8);return o}
const webp=parts=>{const body=concat(parts),h=new Uint8Array(12);h.set(bytes('RIFF'));new DataView(h.buffer).setUint32(4,body.length+4,true);h.set(bytes('WEBP'),8);return concat([h,body])};

export function inspect(b){ // 拡張子ではなく中身で判定する。返り値 {type, animated, exif, orient}。対応外なら null
  let type,animated=false,exif=null;
  if(b[0]===255&&b[1]===0xD8&&b[2]===255){
    type='jpg';
    for(const[m,s]of jpegSegs(b)||[])if(m===0xE1&&str(b,s+4,6)==='Exif\0\0'){exif=b.slice(s+10,s+2+u16(b,s+2));break}
  }else if(SIG.every((v,i)=>b[i]===v)){
    type='png';
    for(const[k,s,e]of pngChunks(b)){if(k==='acTL')animated=true;if(k==='eXIf')exif=b.slice(s+8,e-4)}
  }else if(b.length>16&&str(b,0,4)==='RIFF'&&str(b,8,4)==='WEBP'){
    type='webp';
    for(const[k,s,e]of riff(b)){if(k==='ANIM'||k==='ANMF')animated=true;if(k==='EXIF')exif=b.slice(s+8+(str(b,s+8,4)==='Exif'?6:0),e)}
  }else return null;
  return{type,animated,exif,orient:orientAt(exif).v};
}

export function strip(b,s){ // 画質を変えずに付加情報だけを取り除く（色プロファイルと、表示に必要な向きは残す）
  const min=s.orient>1?onlyOrient(s.orient):null;
  if(s.type==='jpg'){
    const a=jpegSegs(b);if(!a)return null;
    const keep=a.filter(([m,p])=>m===0xE0?str(b,p+4,4)==='JFIF':m===0xE2?str(b,p+4,11)==='ICC_PROFILE':m===0xEE||!(m>=0xE0&&m<=0xEF||m===0xFE)).map(([,p,e])=>b.subarray(p,e));
    if(min)keep.splice(a[0]?.[0]===0xE0&&str(b,a[0][1]+4,4)==='JFIF'?1:0,0,app1(min));
    return concat([b.subarray(0,2),...keep]);
  }
  if(s.type==='png'){
    const keep=pngChunks(b).filter(([k])=>PNG_KEEP.test(k)).map(([,p,e])=>b.subarray(p,e));
    if(min)keep.splice(1,0,chunk('eXIf',min));
    return concat([SIG,...keep]);
  }
  const keep=riff(b).filter(([k])=>/^(VP8X|ICCP|ALPH|VP8 |VP8L)$/.test(k)).map(([k,p,e])=>{const d=b.slice(p+8,e);if(k==='VP8X')d[0]=d[0]&~0x0C|(min?8:0);return chunkR(k,d)});
  if(min)keep.push(chunkR('EXIF',min));
  return webp(keep);
}

export function addExif(b,type,x,w,h){ // 圧縮後のファイルに元のEXIFを入れる
  x=upright(x);
  if(type==='jpg'){
    if(x.length>65000)return b;
    const p=b[3]===0xE0?4+u16(b,4):2;                                    // JFIFの直後
    return concat([b.subarray(0,p),app1(x),b.subarray(p)]);
  }
  if(type==='png'){const p=8+25;return concat([b.subarray(0,p),chunk('eXIf',x),b.subarray(p)])}
  const a=riff(b),parts=a.map(([k,p,e])=>[k,b.slice(p+8,e)]);
  if(parts[0][0]==='VP8X')parts[0][1][0]|=8;
  else{const alpha=parts[0][0]==='VP8L'&&parts[0][1][4]>>4&1,W=w-1,H=h-1;parts.unshift(['VP8X',new Uint8Array([8|(alpha?16:0),0,0,0,W&255,W>>8&255,W>>16,H&255,H>>8&255,H>>16])])}
  parts.push(['EXIF',x]);
  return webp(parts.map(p=>chunkR(...p)));
}

// ---- PNGの減色：RGBA → K色以下のパレット画像。透明度つき（色は透明度を掛けた値で扱う）
const W=[.6,1,.45,1];                                                  // 目の感度に合わせた R,G,B,A の重み
export function quantize(d,w,h,K){
  const n=w*h,px=new Uint32Array(d.buffer,d.byteOffset,n),idx=new Uint8Array(n);
  // もともとK色以下なら、色を変えずにそのまま使う
  const seen=new Map();let ok=true,lastC=-1,lastI=0,clear=false;
  for(let i=0;i<n;i++){
    let c=px[i];if(c>>>24===0){c=0;clear=true}
    if(!ok)continue;
    if(c!==lastC){let j=seen.get(c);if(j===undefined){if(seen.size>=K){ok=false;continue}j=seen.size;seen.set(c,j)}lastC=c;lastI=j}
    idx[i]=lastI;
  }
  if(ok){const pal=new Uint8Array(seen.size*4);for(const[c,j]of seen)pal.set([c&255,c>>8&255,c>>16&255,c>>>24],j*4);return{pal,idx,exact:true}}
  // 色の分布を集計（不透明は各6ビット、半透明は各4ビットの升目）
  const M=262144+65536,cnt=new Float64Array(M),sum=[0,1,2,3].map(()=>new Float64Array(M));
  for(let i=0,p=0;i<n;i++,p+=4){
    const a=d[p+3];if(!a)continue;
    let r=d[p],g=d[p+1],b=d[p+2],k;
    if(a===255)k=(r>>2)<<12|(g>>2)<<6|b>>2;
    else{r=r*a/255;g=g*a/255;b=b*a/255;k=262144+((a>>4)<<12|(r>>4)<<8|(g>>4)<<4|b>>4)}
    cnt[k]++;sum[0][k]+=r;sum[1][k]+=g;sum[2][k]+=b;sum[3][k]+=a;
  }
  let N=0;for(let k=0;k<M;k++)if(cnt[k])N++;
  const c=[0,1,2,3].map(()=>new Float32Array(N)),wt=new Float32Array(N),ord=new Int32Array(N);
  for(let k=0,j=0;k<M;k++)if(cnt[k]){for(let x=0;x<4;x++)c[x][j]=sum[x][k]/cnt[k];wt[j]=cnt[k];ord[j]=j++}
  // ばらつきが最も大きい箱を、最も広がった軸の平均で二つに割っていく
  const box=(lo,hi)=>{
    let s=0;const m=[0,0,0,0],v=[0,0,0,0];
    for(let i=lo;i<hi;i++){const j=ord[i],q=wt[j];s+=q;for(let x=0;x<4;x++){const y=c[x][j];m[x]+=q*y;v[x]+=q*y*y}}
    let ax=0,best=-1;for(let x=0;x<4;x++){m[x]/=s;const e=(v[x]-s*m[x]*m[x])*W[x];if(e>best){best=e;ax=x}}
    return{lo,hi,m,ax,e:hi-lo>1?best:0};
  };
  const want=Math.max(1,K-(clear?1:0)),bx=[box(0,N)];
  while(bx.length<want){
    let t=0;for(let i=1;i<bx.length;i++)if(bx[i].e>bx[t].e)t=i;
    const{lo,hi,m,ax,e}=bx[t];if(e<=1e-3)break;
    let i=lo,j=hi-1;const col=c[ax],mid=m[ax];
    while(i<=j){if(col[ord[i]]<=mid)i++;else{const q=ord[i];ord[i]=ord[j];ord[j--]=q}}
    if(i===lo||i===hi){bx[t].e=0;continue}
    bx[t]=box(lo,i);bx.push(box(i,hi));
  }
  const k=bx.length,P=new Float32Array(k*4);bx.forEach((b,i)=>P.set(b.m,i*4));
  const near=(r,g,b,a)=>{let bi=0,bd=1e12;for(let i=0,p=0;i<k;i++,p+=4){const y=g-P[p+1];let e=y*y;if(e>=bd)continue;const x=r-P[p],z=b-P[p+2],q=a-P[p+3];e+=x*x*.6+z*z*.45+q*q;if(e<bd){bd=e;bi=i}}return bi};
  for(let it=N>60000?2:4;it--;){ // k平均法で色を整える
    const s=new Float64Array(k*5);
    for(let j=0;j<N;j++){const q=wt[j],i=near(c[0][j],c[1][j],c[2][j],c[3][j])*5;s[i]+=q;for(let x=0;x<4;x++)s[i+1+x]+=q*c[x][j]}
    for(let i=0;i<k;i++)if(s[i*5])for(let x=0;x<4;x++)P[i*4+x]=s[i*5+1+x]/s[i*5];
  }
  for(let i=0;i<k;i++){if(P[i*4+3]>=250)P[i*4+3]=255;for(let x=0;x<4;x++)P[i*4+x]=Math.round(P[i*4+x])}
  // 誤差拡散（行ごとに向きを変える）。最も近い色は、直前に調べた色なら表から引く
  const key=new Uint32Array(65536),val=new Uint8Array(65536),has=new Uint8Array(65536);
  let cur=new Float32Array((w+2)*4),nxt=new Float32Array((w+2)*4);const F=.85,cl=v=>v<0?0:v>255?255:v+.5|0;
  for(let y=0;y<h;y++){
    const rev=y&1,st=rev?-4:4;
    for(let q=0;q<w;q++){
      const x=rev?w-1-q:q,i=y*w+x,p=i*4,a=d[p+3],e=(x+1)*4;
      if(!a){idx[i]=k;continue}
      const f=a===255?1:a/255,r=cl(d[p]*f+cur[e]),g=cl(d[p+1]*f+cur[e+1]),b=cl(d[p+2]*f+cur[e+2]),A=a===255?255:cl(a+cur[e+3]);
      const c32=(r|g<<8|b<<16|A<<24)>>>0,H=Math.imul(c32,2654435761)>>>16;let j;
      if(has[H]&&key[H]===c32)j=val[H];else{j=near(r,g,b,A);has[H]=1;key[H]=c32;val[H]=j}
      idx[i]=j;
      const v=[r,g,b,A];
      for(let z=0;z<4;z++){const er=(v[z]-P[j*4+z])*F;if(!er)continue;cur[e+st+z]+=er*.4375;nxt[e-st+z]+=er*.1875;nxt[e+z]+=er*.3125;nxt[e+st+z]+=er*.0625}
    }
    [cur,nxt]=[nxt,cur];nxt.fill(0);
  }
  const pal=new Uint8Array((k+(clear?1:0))*4);                           // 最後の1色は完全な透明
  for(let i=0;i<k;i++){const a=P[i*4+3];for(let x=0;x<3;x++)pal[i*4+x]=a?cl(P[i*4+x]*255/a):0;pal[i*4+3]=a}
  return{pal,idx,exact:false};
}
export function indexedPng({pal,idx},w,h){ // パレットPNGを無圧縮で組み立てる（圧縮は OxiPNG に任せる）
  const n=pal.length/4,ih=new Uint8Array(13),v=new DataView(ih.buffer);v.setUint32(0,w);v.setUint32(4,h);ih[8]=8;ih[9]=3;
  const rgb=new Uint8Array(n*3),al=new Uint8Array(n);for(let i=0;i<n;i++){rgb.set(pal.subarray(i*4,i*4+3),i*3);al[i]=pal[i*4+3]}
  const raw=new Uint8Array((w+1)*h);for(let y=0;y<h;y++)raw.set(idx.subarray(y*w,y*w+w),y*(w+1)+1);
  const z=[new Uint8Array([0x78,1])];
  for(let p=0;p<raw.length;p+=65535){const l=Math.min(65535,raw.length-p);z.push(new Uint8Array([p+l>=raw.length?1:0,l&255,l>>8,~l&255,~l>>8&255]),raw.subarray(p,p+l))}
  let a=1,b=0;for(let i=0;i<raw.length;){const e=Math.min(raw.length,i+3800);for(;i<e;i++){a+=raw[i];b+=a}a%=65521;b%=65521}
  z.push(new Uint8Array([b>>8,b&255,a>>8,a&255]));
  return concat([SIG,chunk('IHDR',ih),chunk('PLTE',rgb),...(al.every(x=>x===255)?[]:[chunk('tRNS',al)]),chunk('IDAT',concat(z)),chunk('IEND',new Uint8Array(0))]);
}
