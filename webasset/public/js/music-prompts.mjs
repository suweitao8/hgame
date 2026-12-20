// Cue IDs are independent of generated filenames. BPM and key are creative targets.
const rows = [];
function score(group, lines, proposed = false) {
  for (const line of lines.trim().split('\n')) {
    const [id,title,bpm,key,brief] = line.split('|');
    rows.push({id:'bgm.universal.'+id,title,genre:group,bpm:Number(bpm),key,brief,proposed,kind:'bgm'});
  }
}

score('街机与轻休闲', `
arcade_chiptune|跳台连跳|154|E major|Bright four-channel platformer chiptune. Pulse lead jumps up a sixth, then walks down three notes. Triangle bass answers on the offbeat. Swap pulse duty halfway, keeping noise drums short so coin sounds stay clear.
arcade_retro|霓虹闯关|144|G minor|Late eighties arcade funk. Slapped FM bass against a straight drum machine. Let a clipped synth brass chord answer every second bar. Switch the bass to octaves for the middle eight, then return to single notes.
citypop_chill|海滨夜路|112|A major|Coastal city pop for relaxed cruising. Clean muted guitar scratches, round electric bass and electric piano ninths. A soft sax plays two falling notes only on alternate four-bar turns. Thin to guitar and keys before the groove returns.
cozy_farm|清晨农场|98|G major|Pastoral farm routine. Alternate fingerpicked steel-string guitar and mandolin harmonics over a brushed suitcase beat. A small rising G-A-D phrase migrates to clarinet in the second half. Keep pickup sounds easy to hear.
cozy_lofi|窗边整理|86|D major|Low-key decorating game. Felt keys voice sixths over a soft kick and rubbery bass. A muted guitar repeats the last two notes a beat late. Remove the kick for four bars without changing the pulse. Clean room tone, no vinyl noise.
`);
score('战斗与解谜', `
cmb_battle|近身格斗|140|D minor|Street combat breakbeat with dry floor toms and palm-muted baritone guitar. Group the eighths 3+3+2. A low string answer follows every fourth bar. Leave the upper snare range clear for punches.
cmb_battle_v2|高速追击|136|F minor|Chase through tight alleys. Distorted bass eighths chase pizzicato cellos by half a beat. Move the accent to the last sixteenth in the B phrase. Keep a constant kick through the turn, no trailer impacts.
cmb_boss|首领对峙|155|C minor|Orchestral boss fight. Low horns trade C-G-Ab with bass trombone over rapid viola bows and restrained timpani. Hold the horns silent every other phrase so the player can hear attack tells. Let violas carry the return.
cmb_boss_v2|首领二阶段|158|E minor|Industrial boss escalation. Detuned bass synth doubles a seven-string muted riff. Alternate four bars of double-time hats with four of half-time toms. Reintroduce the opening E-F#-G figure over a sustained B pedal.
cmb_final_zone|终局缩圈|152|B minor|Last safe zone under pressure. Narrow synth pulse, dry rim and repeated bowed B in octaves. Raise the filter and add a triplet pickup every eight bars, then retract it. No siren or countdown sounds.
cmb_puzzle|机关推演|115|C major|Clockwork puzzle chamber. Marimba states C-E-D-G in short pairs, muted strings answer in inversion. Shift a single bass note under the same figure in the middle. Keep high chimes free for correct moves.
cmb_puzzle_v2|连锁消除|112|F major|Chain puzzle with buoyant minimal funk. Soft clavinet chords on the and of two, rounded mallet bass, brushes. Turn the chord rhythm into a two-bar call and response. Avoid bright reward-like arpeggios.
cmb_urgent|倒计时|148|A minor|Timed escape underscore. Narrow tremolo strings and ticking closed hats alternate over a dry kick. Shorten the string response from four beats to two and back. Sustain tension without a final crash or pitched alarm.
`);
score('探索与生存', `
wld_explore|旷野漫游|102|D major|Open grassland travel. Fingerpicked lute alternates D and A below a wide viola phrase. A wooden flute answers from a lower octave after eight bars. Let the last harmony hang on A with the same picking rhythm.
wld_explore_v2|遗迹远行|104|B minor|Ancient ruins in afternoon light. Rounded hand drum, harp harmonics and a low reed tracing B-D-C#. A second harp mirrors the pattern two beats later in the middle section. Leave space between phrases for footsteps.
dungeon_crypt|地下墓廊|90|F minor|Buried stone corridors. Bowed bass and bass clarinet hold an open fifth. Muted dulcimer taps a descending minor third once per two bars. Raise the bass a semitone briefly and return without a jump scare.
dungeon_tower|高塔攀登|124|D minor|Mechanical tower climb. A tightly bowed viola ostinato rises by steps against alternating D and A bass. At the midpoint invert the ostinato over soft drum rolls. Keep the eighth-note grid audible on landings.
stealth_pulse|潜入警戒|108|G minor|Stealth below a security patrol. Muted bass plucks on beats one and three, thin brushed metal subdivisions. Add a quiet second pulse a sixteenth late for eight bars. Keep the center sparse for whispered dialogue.
survival_frost|雪原求生|84|E minor|Cold expedition. Glass harmonics float above a dry, slow cello tread. Answer the E-B-F# cell with a distant low piano. Open the chord spacing gradually, leaving wind and weather to the game.
survival_night|守夜|112|C minor|Night survival watch. Damped frame drum and low string knocks in uneven groups across a straight meter. A grainy synth fifth grows for eight bars and recedes. Keep footsteps and distant enemies distinct.
dark_heart_of_mystery|暗线调查|78|C# minor|Noir investigation under continuous narration. A prepared piano plays C#-D-G# only between low viola lines. Delay the third note by one beat in the second half. Reserve the center for speech and avoid dramatic reveals.
`);
score('对白与情绪', `
emo_afterglow_l5|余韵|68|D major|After the confession. Felt piano holds D-A-E in open voicing, with one sustained viola harmonic above. Delay the F# resolution until the second phrase and let it drift back to the open fifth.
emo_ambiguous_l2|欲言又止|80|B minor|Unspoken attraction. Muted guitar plays a two-note question, soft piano answers on the weak beat. Alternate B minor and D add nine without a strong cadence. Leave a full bar between replies.
emo_climax_l4|情绪转折|96|D major|Emotional turning point. Three legato string voices climb D-E-F# above restrained piano octaves. Widen to a sixth in the middle, then return to a single line. Hold the dynamic below spoken dialogue.
emo_comedy|轻喜剧误会|128|Bb major|Dry situational comedy. Pizzicato bass walks in short pairs, bassoon answers slightly late and brushes mark beat four. Exchange bass and bassoon rhythms after eight bars. No cartoon gags or slide whistles.
emo_daily|日常对白|100|F major|Everyday conversation in a small cafe. Nylon guitar alternates thumb bass with soft chord fragments, brushes keep a quiet backbeat. Substitute a sixth chord in the second phrase, keeping the melody unobtrusive.
emo_intimate_l3|靠近|72|G major|Quiet trust. Close felt piano and muted viola pass a descending third between them. Let a soft bass G arrive one bar late. Give each answer a short natural decay before the next line.
emo_sad|失落|65|E minor|Restrained grief. Solo cello moves E-D-B in long notes above soft left-hand piano fifths. The second time, stay on D an extra measure. Maintain a steady pulse with no swelling finale.
emo_suspense|疑点浮现|88|A minor|A clue changes the story. Soft piano plays A-Bb-E over a low repeated string harmonic. Move the middle pitch up to B natural for four bars, then quietly restore Bb. Keep the reveal unresolved.
emo_sweet_l1|初遇|92|D major|First meeting. Muted upright piano introduces D-E-F# over a lazy acoustic guitar pattern. A soft glockenspiel doubles only the final note every eight bars. Leave unfilled beats for dialogue.
emo_warm_bond|伙伴与归途|76|G major|Reunion after a long trip. Warm bowed viola answers an acoustic guitar G-D-A pattern. Change to a gentle lower harmony during the second half and return to the same bass figure.
`);
score('国风与武侠', `
ink_first_glimpse_beyond_clouds|云海初见|76|D major|Mountain vista. Xiao plays a spacious D-E-A pentatonic arc over low guqin harmonics. Guzheng answers with a single measured sweep. Let the flute rest during the middle phrase.
ink_jianghu_explore|江湖行路|94|G major|Wandering through a riverside town. Pipa thumb strokes make a walking rhythm, dizi answers G-A-D over hand drum. Trade lead and accompaniment midway. Keep the flute mellow and short.
ink_return_first_breath|苏醒|64|A minor|A quiet return to consciousness. Guqin slides from E to A over soft bowed strings. Repeat with a delayed C ornament in the second phrase. Leave the midrange open for narration.
ink_return_wheel_opens|轮回开启|84|D minor|An ancient mechanism awakens. Low guzheng repeats D-A-C over resonant temple drums. Stagger pipa harmonics against the bass in the middle and close the pattern on A. No sound effects.
ink_wardrum_battle|阵前交锋|132|E minor|Martial arts duel. Alternating low drum strokes answer sharply damped pipa tremolo. A bowed erhu rises E-G-A on every fourth phrase. Spare the high frequencies for blade contact.
ink_winter_bedside|冬夜病榻|58|B minor|Winter bedside dialogue. Sparse guqin harmonics and a low erhu downbow share a descending B-A-F# thought. Shorten the response the second time. Keep the room quiet and avoid a final cadence.
`);
score('动态分层', `
layer_battle_calm|交战底层|134|D minor|Combat base stem. Four-bar harmony Dm-Bb-F-C, one bar per chord. Quarter-note muted bass and a dry kick on one and three. A D-F-E guitar figure every eight bars. Keep the upper percussion range empty.
layer_battle_intense|交战加层|134|D minor|Combat intensity overdub for the supplied battle base. Match its Dm-Bb-F-C cycle and D-F-E motif exactly. Add upper toms, short viola sixteenths and high guitar harmonics only. Leave out kick, bass and the original guitar.
layer_explore_calm|探索底层|110|G major|Travel base stem. Four-bar harmony G-D-Em-C, one bar each. Soft electric piano arpeggio, rounded bass and a G-A-D motif in a low reed every eight bars. Reserve the upper strings and percussion.
layer_explore_intense|探索加层|110|G major|Travel tension overdub for the supplied exploration base. Preserve G-D-Em-C and the G-A-D rhythm. Add pizzicato upper strings and light frame drum only. No replacement piano or bass. Leave the downbeat clear.
`);
score('科幻', `
scifi_cyber_explore|雨夜都市|106|F# minor|Cyberpunk street exploration. Soft FM keys play broken ninths over a short syncopated synth bass. Pass a two-note motif through a filtered delay every eight bars. Avoid rain, chatter and traffic samples.
scifi_lab_menu|实验室终端|100|C minor|Research terminal menu. Clean modular synth pulses move C-G-Eb beneath a steady soft sub. Revoice the pulse an octave up halfway without adding volume. Avoid UI-like beeps.
scifi_synthwave_battle|机甲交战|136|A minor|Synthwave mech battle. Side-stepping octave bass and gated drums drive a bright saw motif A-C-B. Switch to a clipped square-wave answer in the second half. Keep the low end short for explosions.
`);
score('菜单与系统', `
sys_draft|卡牌选秀|116|D minor|Draft table strategy. Palm-muted nylon guitar, wooden blocks and a nimble upright bass. Repeat D-A-F-E in displaced accents, then simplify to two pitches. Maintain concentration while cards are read.
sys_gacha_wait|抽取等待|110|E major|Anticipation before a reward. Celesta rolls E-B-F# above soft string tremolo. Lift the harmony briefly to A then return to an open fifth. Never play the actual reward fanfare.
sys_lobby|组队大厅|95|Bb major|Friendly multiplayer lobby. Soft funk guitar and warm electric piano trade a two-bar riff over restrained bass. Give the guitar eight bars off while keeping the same rhythm on keys. Leave room for voice chat.
sys_result_defeat|失败结算|72|B minor|Retry screen after a close defeat. Muted piano falls B-A-F# over a quiet cello pulse. Introduce a small D major coloring in the reply, letting the player feel ready for another try.
sys_result_victory|胜利结算|108|D major|Victory results after the initial sting. Light brass carries D-F#-A in short phrases over pizzicato strings. Move the tune to flute in the second half. No repeated triumph crashes.
sys_shop|商店|118|F major|Playful shop swing. Muted trumpet and brushed snare leave gaps between walking bass phrases. Let vibraphone echo only the last two notes of each turn. Avoid register or coin sounds.
sys_title_fantasy|奇幻标题|95|Eb major|Fantasy title screen. Horn sings a long rising fifth above harp triplets and low strings. Bring in a soft woodwind counterline halfway, then return to the opening harp bed without a grand finish.
sys_title_modern|现代标题|105|E minor|Contemporary urban title. A tight electric guitar E-G-F# hook circles a muted synth bass. Replace guitar with filtered keys for eight bars, then restore it on the same rhythmic pickup.
sys_town_camp|营地整备|96|C major|Camp between missions. Dulcimer and fingerpicked guitar alternate C-G-D shapes over a quiet frame drum. A low clarinet plays a brief response every fourth phrase. Relaxed but still moving.
`);

score('竞速与体育', `
race_circuit|赛道冲刺|174|F minor|Circuit racing drum and bass. Tight rolling breaks over a two-note F-Ab reese bass. Reverse the bass syncopation for eight bars and restore the first pattern. Keep engine revs and tire noise out.
race_drift|夜间漂移|132|C minor|Night drift electro. A bent synth note slides down a fifth between clipped four-on-the-floor kicks. Let a high muted guitar answer only on the turn. Leave space for gear shifts.
sport_arena|球场攻防|124|G minor|Fast court sports funk. Snappy kick and syncopated electric bass, brass stabs on the offbeats. Exchange a two-bar question with rhythm guitar. No crowd chants, whistles or claps.
sport_skate|滑板连招|168|A major|Skate park pop punk. Bright downstroke guitars, melodic picked bass and a dry backbeat. Shift to octave guitar lines for eight bars. Keep the drum pattern continuous across trick landings.
`,true);
score('策略与经营', `
strategy_map|大地图筹划|80|D minor|Grand strategy map. Cellos mark slow open fifths beneath a measured bassoon phrase. Let a distant horn answer once in eight bars. Stable tempo for prolonged planning, restrained percussion.
strategy_siege|即时战略交锋|128|C minor|Real-time strategy siege. Low spiccato strings split the beat against a military side drum. Pass a C-Eb-G cell to muted horns in the B phrase. Leave the center clear for unit commands.
tower_build|塔防布阵|100|F minor|Tower defense planning. Repeating F-C-Ab-G plucks on damped strings with soft woodblock quarters. Hold the upper register open. Mark each eighth bar by removing one pluck, without a stop.
tower_wave|塔防来袭|100|F minor|Wave defense. Match the build cue's F-C-Ab-G plucks, then add marching tom eighths and a clipped horn reply in the same key. Keep downbeats aligned for a clean change back to building.
sim_factory|自动化工厂|120|B minor|Factory automation minimal techno. Interlock a dry seven-note pluck with a straight four-beat bass. Let the pattern cycle against the meter, resetting every eight bars. No machinery recordings.
sim_city|城市经营|96|A major|City builder chamber pop. Soft piano and marimba rotate a rising A-C#-E-B figure over steady bass. Shift one voice to clarinet for the middle section. Low fatigue during long sessions.
sim_restaurant|餐厅忙时|126|C major|Time management kitchen. Nylon guitar and dry congas carry a light syncopated son groove. Muted brass answers a three-note bass pickup. Keep order alerts and timer sounds distinct.
`,true);
score('射击与动作', `
fps_tactical|战术推进|116|E minor|Tactical shooter advance. Short low synth ostinato on E and F#, muted electronic kick and clipped viola replies. Thin to the bass figure every eighth bar. No gunfire, alarms or masked footsteps.
shooter_bullet|弹幕飞行|166|D minor|Bullet hell arcade fusion. Agile electric piano unison with a bright square lead, fast but even picked bass. Trade the lead phrase with a syncopated guitar response every eight bars. Keep high bullet cues exposed.
rogue_room|随机地牢清房|144|F# minor|Roguelite room combat. Gritty bass clarinet riff over broken drums and a muted synth octave. Alternate two four-bar phrases with identical first beats so room transitions can cut on any fourth bar.
brawler_street|街头清版|138|D minor|Side-scrolling urban brawler. Detuned electric piano strikes D-F-E over a low boom-bap break and clipped muted guitar. Move the hook to a bass slide for the middle eight. Keep punch transients prominent.
`,true);
score('恐怖与叙事', `
horror_dread|心理恐怖|60|F# minor|Psychological horror exploration. Bowed glass beats against a low F#-G cluster, one soft piano pulse every two bars. Change the beating rate in the middle. No breathing, voices or sudden hits.
horror_pursuit|恐怖追逐|150|F# minor|Pursuit after discovery. Alternating cello F# and G eighths drive a dry kick. Increase upper-string density for eight bars then restore the initial texture. Preserve abrupt escape cuts without a final impact.
detective_case|侦探推理|86|D minor|Case board deduction. Muted jazz guitar alternates minor ninth shapes with a soft vibraphone. Leave a bar of bass alone after each clue phrase. Precise time, centered dialogue remains clear.
story_recap|影视解说铺底|82|A minor|Neutral documentary recap. Damped electric piano and soft viola sustain a gently changing A-E-C figure. One harmonic change per two bars. Keep speech frequencies sparse and avoid attention-grabbing lead lines.
`,true);
score('节奏与派对', `
rhythm_grid|节奏判定|128|C minor|Rhythm game electronic chart. Completely straight kick on every beat, dry hats on eighths and a bright synth pickup before each four-bar boundary. No swing, fills across the bar or tempo drift. Keep a clean beat grid.
party_bounce|多人派对|122|Bb major|Multiplayer party bounce. Springy tuba bass and syncopated marimba take turns every two bars. A high reed doubles one phrase halfway. Avoid whistles and spoken calls so players can hear each other.
kids_craft|亲子搭建|104|G major|Gentle construction play. Soft ukulele thumb strokes and wooden marimba share G-A-B-D. Vary the final note every four bars. Keep the register comfortable, with no shrill bells or toy samples.
`,true);
score('世界与冒险', `
ocean_sail|航海远行|108|D major|Sailing exploration in straight four with a lilting triplet subdivision. Concertina answers a fiddle D-A-B phrase above soft bodhran. Trade the lead with acoustic guitar halfway. No sea or crew sounds.
space_orbit|太空航行|64|E minor|Orbital flight ambience. A slow filtered E-B-F# arpeggio drifts over warm sustained fifths. Open the stereo field in the middle, keeping a steady quiet bass. No radio chatter or machinery.
desert_caravan|沙海商路|94|D minor|Desert caravan journey. Oud tremolo ornaments D-Eb-F over a steady frame drum and plucked bass. Alternate two measures of reed melody with two of strings. Keep the upper percussion soft.
`,true);

const hits = `
boss_intro|首领登场|100|C minor|1.2|Two stopped low horn notes C and G with one timpani strike under the second. Dark, abrupt interruption before combat.
countdown_go|开赛信号|120|D major|0.5|A single upward D-to-A brass flick doubled by a short muted snare. Leave a crisp last attack for the start frame.
defeat_short|失败短句|120|B minor|1.0|Two low felt piano notes D and B with a muted string fall. Let the second note die naturally.
gacha_rare|稀有掉落|150|E major|0.8|A glass mallet rolls up E-G#-B with a brief harp harmonic at the top. Bright, compact reveal.
ink_guqin_hush|古琴止音|100|D minor|1.2|One close guqin pluck sliding down from A to F with a deliberate hand damp. Quiet scene cut.
ink_return_distant_bell|远钟|72|D minor|1.7|A single low D bronze bell tone with a soft fifth overtone, distant but distinct. Keep the decay audible before the cut.
level_up|升级|150|G major|0.8|Four ascending mallet notes G-B-D-G in even subdivisions. Double the last note with a muted horn.
quest_complete|任务完成|170|C major|0.7|Two clean pizzicato answers E-G and a short C chord. Understated and satisfying.
victory_short|胜利短句|150|D major|0.8|A tight trumpet and snare pickup resolving A-C#-D. The high D lands exactly on beat two.
wave_clear|清场|150|F minor|0.8|A tight lower-string fall C-Ab-F answered by a dry rim accent. Leave space immediately for the next wave.
`;
for (const line of hits.trim().split('\n')) {
  const [id,title,bpm,key,seconds,brief] = line.split('|');
  rows.push({id:'stinger.universal.'+id,title,genre:'事件短句',kind:'stinger',bpm:+bpm,key,seconds:+seconds,brief,proposed:false});
}

const instrumental = 'Instrumental only, no vocals, lyrics, speech, humming, choir or vocal samples.';
export const prompts = rows.map(row => {
  const { bpm, key, brief, id } = row;
  const tempo = bpm + ' BPM, ' + key + '.';
  if (row.kind === 'stinger') {
    return {...row, bars:0, prompt:[instrumental, tempo, 'An isolated musical one-shot for a game event.', brief,
      'Target a usable ' + row.seconds + ' second gesture with a clean attack and short decay. Leave silence around it for trimming. No backing groove or repetition.'].join(' ')};
  }
  const bars = bpm >= 144 ? 64 : bpm >= 102 ? 48 : bpm >= 70 ? 32 : 24;
  const seconds = Math.round(bars * 2400 / bpm) / 10;
  const mix = /\.emo_|dark_heart|story_recap|detective_case|winter_bedside|stealth_pulse/.test(id)
    ? 'Keep the center and upper mids clear for voice-over. Use restrained dynamics and short room tails.'
    : 'Leave headroom for gameplay cues. Keep bass centered and transients controlled.';
  const loop = 'Write a repeatable ' + bars + '-bar loop in 4/4, about ' + seconds + ' seconds. Start on beat one, already in the groove. Shape the variation in eight-bar phrases. Match the opening instrumentation and pulse in the final bar, leading directly into bar one. No intro, final hit, pause, ritardando or fade.';
  return {...row,bars,seconds,prompt:[instrumental,tempo,brief,loop,mix].join(' ')};
});

export function promptCSV() {
  const header = ['用途','曲目 ID','分类','中文名','类型','目标 BPM','目标调性','小节数','目标秒数','Lyria 4 提示词'];
  const data = prompts.map(p => [p.proposed ? '补缺' : '重制', p.id,p.genre,p.title,p.kind,p.bpm,p.key,p.bars || '',p.seconds,p.prompt]);
  return '\uFEFF' + [header,...data].map(row => row.map(v => '"' + String(v).replaceAll('"','""') + '"').join(',')).join('\r\n');
}
