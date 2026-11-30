import { existsSync } from 'node:fs';
import { rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openAssetDb, resolveDefaultDbPath } from '../lib/asset-db.mjs';
import { GOOGLE_FLOW_VOICE_MAP } from '../lib/google-flow-voices.mjs';

const webassetRoot = fileURLToPath(new URL('../', import.meta.url));

/**
 * Tailored Google Flow preset voice + Voice Performance prompt mapping for all WebAsset characters.
 */
export const CHARACTER_FLOW_VOICE_PRESETS = Object.freeze({
  // Dandadan
  '绫濑桃': { flowVoice: 'Pulcherrima', flowVoiceStyle: 'feisty energetic anime teen girl, bold, expressive, fast-paced' },
  '高仓健': { flowVoice: 'Iapetus', flowVoiceStyle: 'earnest nerdy anime teen boy, slightly shy, sincere and quick-speaking' },

  // Demon Slayer
  '祢豆子': { flowVoice: 'Leda', flowVoiceStyle: 'young innocent anime girl, soft cute vocalizations, gentle and warm' },
  '蝴蝶忍': { flowVoice: 'Despina', flowVoiceStyle: 'calm silky anime woman, polite gentle tone with subtle sharp edge' },
  '炭治郎': { flowVoice: 'Achird', flowVoiceStyle: 'sincere kind-hearted anime teen boy, earnest, warm and determined' },

  // Overlord
  '雅儿贝德': { flowVoice: 'Gacrux', flowVoiceStyle: 'devoted aristocratic dark fantasy woman, sultry, regal, passionately intense' },
  '安兹': { flowVoice: 'Algenib', flowVoiceStyle: 'deep resonant undead overlord, commanding, theatrical and booming' },

  // Railgun
  '御坂美琴': { flowVoice: 'Autonoe', flowVoiceStyle: 'tomboyish bright anime teen girl, confident, sharp and energetic' },

  // Naruto
  '佐助': { flowVoice: 'Orus', flowVoiceStyle: 'cool brooding anime young man, low, restrained, sharp and aloof' },
  '鸣人': { flowVoice: 'Fenrir', flowVoiceStyle: 'loud passionate anime teen boy, upbeat, raspy energy, determined' },

  // One Piece
  '娜美': { flowVoice: 'Zephyr', flowVoiceStyle: 'bright witty young woman, lively, expressive, sharp and confident' },
  '山治': { flowVoice: 'Algieba', flowVoiceStyle: 'smooth suave young man, passionate, stylish and slightly dramatic' },
  '索隆': { flowVoice: 'Alnilam', flowVoiceStyle: 'deep gruff stoic swordsman, firm, calm and commanding' },
  '路飞': { flowVoice: 'Puck', flowVoiceStyle: 'carefree upbeat anime boy, loud cheerful laugh, fearless and energetic' },

  // Bleach
  '黑崎一护': { flowVoice: 'Orus', flowVoiceStyle: 'sharp-tongued determined anime teen boy, firm, edgy and intense' },

  // Kill la Kill
  '鬼龙院皐月': { flowVoice: 'Kore', flowVoiceStyle: 'commanding regal young woman, authoritative, crisp, stern and proud' },
  '缠流子': { flowVoice: 'Pulcherrima', flowVoiceStyle: 'rebellious hot-blooded anime teen girl, bold, brash and direct' },

  // Dragon Maid
  '康娜': { flowVoice: 'Achernar', flowVoiceStyle: 'tiny sleepy cute dragon girl, very soft, quiet, deadpan adorable' },

  // Re:Zero
  '爱蜜莉雅': { flowVoice: 'Vindemiatrix', flowVoiceStyle: 'gentle kind silver-haired anime girl, pure, soft and sincere' },
  '蕾姆': { flowVoice: 'Callirrhoe', flowVoiceStyle: 'warm devoted anime maid girl, polite, soft-spoken yet resolute' },

  // Spy x Family
  '约尔': { flowVoice: 'Sulafat', flowVoiceStyle: 'sweet polite mature woman, warm gentle voice, slightly flustered' },
  '阿尼亚': { flowVoice: 'Laomedeia', flowVoiceStyle: 'playful cheerful little anime girl, bouncy, excited and cute' },

  // Frieren
  '芙莉莲': { flowVoice: 'Erinome', flowVoiceStyle: 'calm aloof immortal elf woman, flat, quiet, measured and timeless' },

  // Chainsaw Man
  '帕瓦': { flowVoice: 'Pulcherrima', flowVoiceStyle: 'chaotic arrogant anime fiend girl, loud, boastful and wild' },
  '早川秋': { flowVoice: 'Schedar', flowVoiceStyle: 'calm weary young man, even, composed, serious and understated' },
  '电次': { flowVoice: 'Puck', flowVoiceStyle: 'rowdy crude anime teen boy, casual, impulsive and high-energy' },
  '塞雷': { flowVoice: 'Aoede', flowVoiceStyle: 'playful breezy young woman, teasing, charming with mysterious edge' },
  '玛奇玛': { flowVoice: 'Despina', flowVoiceStyle: 'smooth hypnotic calm woman, soft, poised, eerily controlled' },

  // Jujutsu Kaisen
  '两面宿傩': { flowVoice: 'Algenib', flowVoiceStyle: 'deep menacing cursed king, gravelly, arrogant, amused and ruthless' },
  '伏黑': { flowVoice: 'Schedar', flowVoiceStyle: 'stoic cool anime teen boy, calm, low-energy, dry and serious' },
  '乙骨犹太': { flowVoice: 'Achird', flowVoiceStyle: 'gentle shy anime teen boy, soft-spoken, earnest and empathetic' },
  '甚尔': { flowVoice: 'Umbriel', flowVoiceStyle: 'laid-back dangerous assassin, lazy swagger, low casual drawl' },
  '虎杖': { flowVoice: 'Fenrir', flowVoiceStyle: 'bright athletic anime teen boy, friendly, upbeat and full of energy' },
  '五条悟': { flowVoice: 'Sadachbia', flowVoiceStyle: 'playful teasing charismatic young man, breezy, cocky and lighthearted' },

  // Mascots / Memes / AI Personas
  '丑橘': { flowVoice: 'Puck', flowVoiceStyle: 'cheeky mischievous cute mascot, snappy, greedy and playful' },
  '刀盾狗': { flowVoice: 'Alnilam', flowVoiceStyle: 'loyal brave goofy dog warrior, sturdy, earnest and heroic' },
  '刘华强': { flowVoice: 'Algenib', flowVoiceStyle: 'tough northern Chinese gangster boss, gravelly, intimidating and decisive' },
  '奶蛙': { flowVoice: 'Achird', flowVoiceStyle: 'goofy slow-paced cute frog, innocent, cheerful and laid-back' },
  '奶龙': { flowVoice: 'Puck', flowVoiceStyle: 'bouncy naive cartoon little dragon, cheerful, curious and playful' },
  '猫咪骑士': { flowVoice: 'Iapetus', flowVoiceStyle: 'proud brave little cat knight, crisp, heroic and spirited' },
  '耄耋': { flowVoice: 'Enceladus', flowVoiceStyle: 'lazy deadpan grumpy cat, breathy, slow, unbothered and calm' },
  '郝哥': { flowVoice: 'Alnilam', flowVoiceStyle: 'hearty dependable older brother, steady, bold and warm' },
  '香蕉猫': { flowVoice: 'Laomedeia', flowVoiceStyle: 'hyperactive cute meme cat, bright, playful and expressive' },
  'Claude': { flowVoice: 'Erinome', flowVoiceStyle: 'thoughtful gentle AI assistant, clear, articulate, polite and calm' },
  '豆包': { flowVoice: 'Sulafat', flowVoiceStyle: 'friendly enthusiastic AI companion, warm, lively and approachable' },
  'GPT': { flowVoice: 'Charon', flowVoiceStyle: 'reliable informative AI assistant, steady, clear and patient' },
  '大肥鱼': { flowVoice: 'Zubenelgenubi', flowVoiceStyle: 'chubby easy-going comic fish, casual, cheerful and goofy' },
  'Grok': { flowVoice: 'Sadachbia', flowVoiceStyle: 'rebellious sarcastic witty AI, sharp, playful and irreverent' },
  '杰哥': { flowVoice: 'Enceladus', flowVoiceStyle: 'creepy overly friendly older guy, breathy, sly and persuasive' },
  '阿伟': { flowVoice: 'Puck', flowVoiceStyle: 'flustered young guy, nervous, expressive and reactive' },
  '雨姐': { flowVoice: 'Pulcherrima', flowVoiceStyle: 'boisterous loud northeastern Chinese woman, hearty, direct and powerful' },
  '梁子': { flowVoice: 'Zubenelgenubi', flowVoiceStyle: 'casual streetwise Chinese guy, relaxed, candid and grounded' },
  '梁圣': { flowVoice: 'Sadaltager', flowVoiceStyle: 'dramatic theatrical Chinese male, expressive, exaggerated and pompous' },
  '阿诺': { flowVoice: 'Algenib', flowVoiceStyle: 'deep muscular action hero, gravelly, booming and confident' },
  'Gemini': { flowVoice: 'Zephyr', flowVoiceStyle: 'bright modern AI assistant, crisp, intelligent and upbeat' },
  '千问': { flowVoice: 'Rasalgethi', flowVoiceStyle: 'knowledgeable composed AI assistant, clear, informative and steady' },
  '绅士猫': { flowVoice: 'Algieba', flowVoiceStyle: 'refined suave gentleman cat, smooth, polite and sophisticated' },
  '美团': { flowVoice: 'Puck', flowVoiceStyle: 'energetic friendly delivery rider, upbeat, brisk and cheerful' },
  '牛来': { flowVoice: 'Fenrir', flowVoiceStyle: 'boisterous excited meme bull, loud, comical and high-energy' },
  '马斯克': { flowVoice: 'Rasalgethi', flowVoiceStyle: 'deadpan tech visionary, thoughtful pauses, dry humor and informative' },
  '皮衣客': { flowVoice: 'Sadaltager', flowVoiceStyle: 'charismatic keynote tech CEO, confident, knowledgeable and enthusiastic' },
  '刘海柱': { flowVoice: 'Algenib', flowVoiceStyle: 'gritty nostalgic northeastern tough guy, gravelly, blunt and stoic' },
  '坤坤': { flowVoice: 'Iapetus', flowVoiceStyle: 'youthful idol performer, clear, stylish, upbeat and expressive' },
  '咕咕嘎嘎': { flowVoice: 'Leda', flowVoiceStyle: 'quirky cute anime girl, soft, shy and endearing' },
  'Doro': { flowVoice: 'Laomedeia', flowVoiceStyle: 'cute smug meme mascot girl, bouncy, playful and mischievous' },
  '迪迦': { flowVoice: 'Alnilam', flowVoiceStyle: 'heroic noble giant of light, resonant, firm and inspiring' },
  '穿山甲': { flowVoice: 'Sadachbia', flowVoiceStyle: 'sly dramatic comic spy, lively, exaggerated and quirky' },

  // Family Guy Cast
  '皮特': { flowVoice: 'Zubenelgenubi', flowVoiceStyle: 'goofy loud suburban dad, casual, boisterous, comical and clueless' },
  '布莱恩': { flowVoice: 'Charon', flowVoiceStyle: 'dry witty intellectual talking dog, smooth, calm and slightly pretentious' },
  '饺子': { flowVoice: 'Sadachbia', flowVoiceStyle: 'posh theatrical mischievous baby genius, sharp, sarcastic and lively' },
  '克里斯': { flowVoice: 'Umbriel', flowVoiceStyle: 'awkward goofy teen boy, casual, slightly dopey and laid-back' },
  '梅根': { flowVoice: 'Callirrhoe', flowVoiceStyle: 'anxious relatable teen girl, casual, slightly exasperated and plain' },
  '路易斯': { flowVoice: 'Gacrux', flowVoiceStyle: 'expressive sharp suburban mom, mature, energetic and slightly nasal' },
  '老克': { flowVoice: 'Enceladus', flowVoiceStyle: 'slow mellow friendly neighbor, soft, unhurried and warm' },
  'Q哥': { flowVoice: 'Algieba', flowVoiceStyle: 'smooth cheeky fast-talking bachelor, upbeat, sly and playful' },
  '轮椅怪人': { flowVoice: 'Alnilam', flowVoiceStyle: 'loud booming tough cop, firm, intense and overly enthusiastic' },

  // SpongeBob Cast
  '海绵宝宝': { flowVoice: 'Puck', flowVoiceStyle: 'hyper-cheerful naive cartoon sponge, bright, excited and bubbly' },
  '派大星': { flowVoice: 'Umbriel', flowVoiceStyle: 'slow goofy dim-witted starfish, lazy, warm and hilariously clueless' },
  '蟹老板': { flowVoice: 'Algenib', flowVoiceStyle: 'gruff greedy pirate-like crab boss, gravelly, hearty and loud' },
  '珊迪': { flowVoice: 'Autonoe', flowVoiceStyle: 'bright confident Texan squirrel, energetic, friendly and sporty' },
  '痞老板': { flowVoice: 'Orus', flowVoiceStyle: 'theatrical scheming tiny villain, intense, dramatic and manic' },
  '章鱼哥': { flowVoice: 'Schedar', flowVoiceStyle: 'deadpan cynical grumpy octopus, dry, bored, nasal and sarcastic' },
});

async function writeJsonAtomic(filePath, value) {
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tempPath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  await rename(tempPath, filePath);
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const dryRun = args.has('--dry-run');
  const onlyEmpty = args.has('--only-empty');

  for (const [name, preset] of Object.entries(CHARACTER_FLOW_VOICE_PRESETS)) {
    if (!GOOGLE_FLOW_VOICE_MAP.has(preset.flowVoice)) {
      throw new Error(`Invalid Flow voice "${preset.flowVoice}" for "${name}"`);
    }
  }

  const dbPath = resolveDefaultDbPath(webassetRoot);
  const catalogPath = path.join(webassetRoot, 'assets', 'characters', 'index.json');
  const db = openAssetDb(dbPath);

  try {
    const characters = db.listCharacters();
    const updated = [];
    const skipped = [];
    const unmatched = [];

    db.withTransaction(() => {
      for (const character of characters) {
        const preset = CHARACTER_FLOW_VOICE_PRESETS[character.name];
        if (!preset) {
          unmatched.push({ id: character.id, name: character.name });
          continue;
        }
        if (onlyEmpty && character.flowVoice) {
          skipped.push({ id: character.id, name: character.name, flowVoice: character.flowVoice });
          continue;
        }
        if (character.flowVoice === preset.flowVoice && character.flowVoiceStyle === preset.flowVoiceStyle) {
          skipped.push({ id: character.id, name: character.name, flowVoice: character.flowVoice });
          continue;
        }
        if (!dryRun) {
          db.updateCharacter(character.id, preset);
        }
        updated.push({ id: character.id, name: character.name, ...preset });
      }
    });

    if (!dryRun && updated.length > 0 && existsSync(catalogPath)) {
      await writeJsonAtomic(catalogPath, db.exportCharacterCatalogJson());
    }

    const finalCharacters = dryRun ? characters : db.listCharacters();
    const missingAfter = finalCharacters.filter(c => !c.flowVoice || !GOOGLE_FLOW_VOICE_MAP.has(c.flowVoice));

    console.log(JSON.stringify({
      dryRun,
      onlyEmpty,
      total: finalCharacters.length,
      updated: updated.length,
      skipped: skipped.length,
      unmatched,
      missingOrInvalidAfter: missingAfter.map(c => ({ id: c.id, name: c.name, flowVoice: c.flowVoice })),
    }, null, 2));

    if (!dryRun && missingAfter.length > 0) {
      process.exitCode = 1;
    }
  } finally {
    db.close();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(err => {
    console.error(err);
    process.exit(1);
  });
}
