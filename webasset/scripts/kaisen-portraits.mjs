// node scripts/kaisen-portraits.mjs <KaisenPK root> [--apply]
// Extract pixel regions from original art without resampling. All coordinates
// are in source pixels. Headshots use [horizontal center, top, side].
import sharp from 'sharp';
import {createHash} from 'node:crypto';
import {readFile,writeFile,mkdir,rename} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {resolve,join} from 'node:path';
import assert from 'node:assert/strict';

const root=fileURLToPath(new URL('../hgame-assets-cn/raw/shared/',import.meta.url));
const index=join(root,'index.json');
const before=await readFile(index,'utf8');
const rows=JSON.parse(before);
const apply=process.argv.includes('--apply');
assert(process.argv[2] && !process.argv[2].startsWith('--'),'Specify the KaisenPK root');
const project=resolve(process.argv[2]);
// Each headshot is [center X, top, side] or an existing battle portrait ID.
const art=JSON.parse(await readFile(new URL('./kaisen-art.json',import.meta.url),'utf8'));
const hash=b=>createHash('sha256').update(b).digest('hex');
const png=(bytes,[left,top,width,height=width])=>sharp(bytes).extract({left,top,width,height}).png().toBuffer();
async function bounds(bytes){
  const {data,info:{width,height}}=await sharp(bytes).ensureAlpha().raw().toBuffer({resolveWithObject:true});
  let x0=width,y0=height,x1=-1,y1=-1;
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    if(!data[4*(y*width+x)+3]) continue;
    x0=Math.min(x0,x);y0=Math.min(y0,y);x1=Math.max(x1,x);y1=Math.max(y1,y);
  }
  assert(x1>=x0 && y1>=y0);
  return [x0,y0,x1-x0+1,y1-y0+1];
}
const cache=fileURLToPath(new URL('../.cache/anime-refs/',import.meta.url));
await mkdir(cache,{recursive:true});
const target=process.argv.find(arg=>arg.startsWith('--id='))?.slice(5);
if(target!==undefined) assert(Object.hasOwn(art,target),'Unknown character');
for(const id of target ? [target] : Object.keys(art)){
  const row=rows.find(r=>r.project==='KaisenPK' && r.kaisenId===id);
  assert(row,id);
  const {source,head,sourceSha256}=art[id];
  const official=source.startsWith('https://jujutsukaisen.jp/images/');
  let bytes;
  if(official){
    const cacheName=source.includes('chara_category4/') ? source.split('/').slice(-2).join('-') : id+'.png';
    try { bytes=await readFile(join(cache,cacheName)); }
    catch(err){
      if(err.code!=='ENOENT') throw err;
      const res=await fetch(source);
      assert(res.ok && res.headers.get('content-type')?.startsWith('image/png'),source);
      bytes=Buffer.from(await res.arrayBuffer());
    }
    const metadata=await sharp(bytes).metadata();
    assert(metadata.hasAlpha && metadata.width===750,id);
  } else {
    bytes=await readFile(join(root,source));
  }
  assert.equal(hash(bytes),sourceSha256,id+' source changed, review the artwork before updating the index');
  const rect=official ? await bounds(bytes) : art[id].rect;
  const full=await png(bytes,rect);
  const avatar=typeof head==='string'
    ? await sharp(join(project,'assets','mob-'+head+'-face.webp')).png().toBuffer()
    : await png(bytes,[head[0]-Math.floor(head[2]/2),head[1],head[2]]);
  async function save(kind,data){
    const {width,height}=await sharp(data).metadata();
    if(kind==='avatar') assert.equal(width,height);
    const sha256=hash(data);
    const name=kind+'-'+sha256.slice(0,12)+'.png';
    const path='character/'+row.id+'/display/'+name;
    const dest=apply?join(root,path):join(cache,id+'-'+kind+'.png');
    await mkdir(resolve(dest,'..'),{recursive:true});
    await writeFile(dest,data);
    assert.equal(hash(await readFile(dest)),sha256);
    return {name,path,sha256,size:[width,height]};
  }
  const front=await save('full',full);
  const icon=await save('avatar',avatar);
  const {name,form,origin,page,aliases=[]}=art[id];
  row.display={name,form,origin,page,aliases,source,sourceSha256:hash(bytes),rect,head,
    front:{...front,stage:'design',designStage:'front',caption:official?'动画官网立绘':'项目立绘'},
    avatar:icon};
  console.log(id,front.size.join('x'),icon.size[0]);
}
if(apply){
  assert.equal(await readFile(index,'utf8'),before,'Index changed during extraction');
  await writeFile(join(cache,'index-'+hash(before).slice(0,12)+'.json'),before);
  await writeFile(index+'.portrait-tmp',JSON.stringify(rows,null,2)+'\n');
  await rename(index+'.portrait-tmp',index);
}

