export function mergeProfiles(rows, bank) {
  if (!bank?.records) return rows;
  const result = [...rows];
  for (const profile of bank.records) {
    const id = 'project:KaisenPK:' + profile.id;
    let index = result.findIndex(c => c.id === id || (profile.characterId && c.id === profile.characterId));
    if (index < 0) index = result.findIndex(c => c.category === bank.project && c.name === profile.name);
    const row = result[index] ?? {id, name:profile.name, category:bank.project, readonly:true,
      packFiles:[], models:{}, assets:[], generatedAssets:[]};
    result[index < 0 ? result.length : index] = {...row, projectProfile:profile, avatarUrl:row.avatarUrl || profile.portrait};
  }
  return result;
}

function el(tag,text) {
  const item = document.createElement(tag);
  if (text) item.textContent = text;
  return item;
}

export function renderVoice(voice) {
  const card = el('article');
  card.className = 'asset-setting-card asset-setting-card--voice';
  const head = el('header');
  head.append(el('h3','角色音色'));
  card.append(head);
  if (!voice) {
    head.append(el('span','尚未生成'));
    return card;
  }
  head.append(el('span','原声 CV · '+voice.cv));
  const audio = el('audio');
  audio.controls = true;
  audio.preload = 'metadata';
  const caption = el('p');
  const notice = el('span');
  const source = el('div');
  source.className = 'voice-choices';
  const choices = new Map();
  let current;
  function select(track, play = false) {
    if (current === choices.get(track)) {
      if (audio.paused) audio.play().catch(() => { notice.textContent='播放失败'; });
      else audio.pause();
      return;
    }
    current?.setAttribute('aria-pressed','false');
    current = choices.get(track);
    current.setAttribute('aria-pressed','true');
    caption.textContent = [track.variant,track.text].filter(Boolean).join(' · ');
    notice.textContent = '';
    audio.src = track.url;
    if (play) audio.play().catch(err => { if (err.name !== 'AbortError') notice.textContent='播放失败'; });
  }
  audio.onerror = () => { notice.textContent='音频暂时无法读取'; };
  card.append(source, audio, caption, notice);
  notice.setAttribute('role','status');
  for (const [group,tracks] of Object.entries(Object.groupBy(voice.tracks,t=>t.group))) {
    let list = source;
    if (tracks.length > 1 || group === '试音' || group === '游戏台词') {
      const section = el('details');
      list = el('div');
      list.className = 'voice-choices';
      section.append(el('summary',group+' · '+tracks.length),list);
      card.append(section);
    }
    for (const [i,track] of tracks.entries()) {
      const b = el('button',(list===source?'':(i+1)+' · ')+track.title);
      b.type='button';
      b.setAttribute('aria-pressed','false');
      b.onclick = () => select(track,true);
      choices.set(track,b);
      list.append(b);
    }
  }
  select(voice.tracks[0]);
  const config = el('details');
  config.append(el('summary','生成参数'),el('p',voice.model+' · 种子 '+voice.seed),
    el('p','说话人引导 '+voice.cfg_scale_speaker+' · 音色权重 '+voice.speaker_kv_scale),el('p',voice.refKanaText));
  card.append(config);
  return card;
}

export function addProjectInfo(card,profile) {
  if (!profile) return;
  const info = el('div');
  info.className = 'project-traits';
  const title = profile.grade?.startsWith(profile.faction) ? profile.grade :
    [profile.faction,profile.grade].filter(Boolean).join(' · ');
  info.append(el('strong',title));
  if (profile.trait) info.append(el('p',profile.trait));
  if (profile.skills?.length) {
    const skills=el('details');
    skills.append(el('summary','技能 · '+profile.skills.length));
    for (const [key,name,desc] of profile.skills) skills.append(el('p',[key,name,desc].filter(Boolean).join(' · ')));
    info.append(skills);
  }
  card.append(info);
}
