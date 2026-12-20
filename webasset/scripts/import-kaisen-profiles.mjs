// node webasset/scripts/import-kaisen-profiles.mjs <KaisenPK root>
import {readFileSync,writeFileSync,copyFileSync,mkdirSync,renameSync,existsSync} from 'node:fs';
import {resolve,basename,sep} from 'node:path';
import {fileURLToPath} from 'node:url';

if (!process.argv[2]) throw Error('Specify KaisenPK root');
const src = resolve(process.argv[2]);
const dst = fileURLToPath(new URL('../hgame-assets-cn/raw/shared/profiles/',import.meta.url));
const read = path => readFileSync(resolve(src,path),'utf8');
const bank = JSON.parse(read('assets/audio/voice-refs/masters.json'));
const {lines} = JSON.parse(read('assets/audio/voice/manifest.json'));
const trials = JSON.parse(read('assets/voice-preview/manifest.json')).characters;
const roster = JSON.parse(read('roster-preview.html').match(/const ROSTER\s*=\s*(\[[\s\S]*?\]);/)[1]);
const assets = new Map();
const bios = JSON.parse(readFileSync(new URL('./kaisen-bios.json',import.meta.url),'utf8'));
const records = [];
// Catalog identities remain stable if a display name changes.
const catalog = {
  megumi:'character-a07156d2-4895-44ea-80ac-a80dbdc25e3d',
  toji:'character-b1100c4b-f1c2-4c42-bf54-a1327ba5c384',
  yuji:'character-3f000bbf-0bd3-456b-914f-ec17057c474c',
  gojo:'character-5577658c-385a-4956-bb60-f25f0169efb9',
  sukuna:'character-379b579e-4ceb-4bb1-ba95-c2616a41c5dc',
  yuta:'character-bead2cef-660d-4478-8a92-7dcf58897d72',
  'mob-brass':'character-024f0ea7-9d4a-4f8e-b7a7-61148169596c',
  'mob-womb-embryo':'mob-womb', 'mob-finger-lesser':'mob-gaunt'
};
// Keep retired design-only characters out of the library.
const live = new Set([...Object.keys(bios),...bank.characters.map(c=>c.id)]);
for (const id of live) {
  const master = bank.characters.find(c=>c.id===id);
  const {name,img} = roster.find(c=>c.id===id) || {};
  const profile = {id,characterId:catalog[id] || "kaisen-"+id,name:name || master?.name,...bios[id]};
  records.push(profile);
  function file(path) {
    const abs = resolve(src,path);
    if (!abs.startsWith(resolve(src,'assets')+sep) || !existsSync(abs)) throw Error(path);
    const key = 'KaisenPK/'+id+'/'+basename(abs);
    if (assets.has(key) && assets.get(key)!==abs) throw Error('File collision '+key);
    assets.set(key,abs);
    return '/api/hgame/shared/profiles/'+key;
  }
  if (img && !id.startsWith('mob-') && existsSync(resolve(src,img))) profile.portrait=file(img);
  if (!master) continue;
  const {cv,animeNote,seed,cfg_scale_speaker,speaker_kv_scale,refDisplayText,refKanaText,durationSec}=master;
  const tracks = [
    {group:'定稿',title:'定稿音色',text:refDisplayText,url:file(master.masterWav)},
    {group:'参考',title:'番剧参考',text:animeNote,url:file(master.animeRef)},
    ...lines.filter(l=>l.char===id).map(l=>({group:'游戏台词',title:l.zh||l.text,text:l.text,url:file(l.url),cue:l.cue})),
    ...(trials.find(c=>c.id===id)?.candidates||[]).flatMap(c=>c.samples.map(s=>({
      group:'试音',title:s.zh||s.tag,text:s.text,url:file(s.file),variant:c.label,style:s.style_caption,seed:s.usedSeed??s.seed
    })))
  ];
  profile.voice={model:bank.model,cv,seed,cfg_scale_speaker,speaker_kv_scale,refKanaText,durationSec,tracks};
}
for(const [key,abs] of assets) {
  mkdirSync(resolve(dst,key,'..'),{recursive:true});
  copyFileSync(abs,resolve(dst,key));
}
const manifest=resolve(dst,'KaisenPK.json');
writeFileSync(manifest+'.tmp',JSON.stringify({project:'咒术回战',records},null,2));
renameSync(manifest+'.tmp',manifest);
const tracks = records.flatMap(r=>r.voice?.tracks||[]);
console.log(records.length,'profiles',assets.size,'files',tracks.length,'tracks');
