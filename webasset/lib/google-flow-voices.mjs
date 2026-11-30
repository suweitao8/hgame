/**
 * Official Google Flow (Gemini TTS) 30 prebuilt system voice presets.
 * Used as baseline character voice profiles for consistent cross-scene video generation.
 */

export const GOOGLE_FLOW_VOICES = Object.freeze([
  // Female (14)
  { id: 'Achernar', gender: 'female', traitEn: 'Soft', traitZh: '轻柔温婉', description: 'Soft and gentle female voice' },
  { id: 'Aoede', gender: 'female', traitEn: 'Breezy', traitZh: '自然松弛', description: 'Breezy and natural female voice' },
  { id: 'Autonoe', gender: 'female', traitEn: 'Bright', traitZh: '清亮爽朗', description: 'Bright and clear female voice' },
  { id: 'Callirrhoe', gender: 'female', traitEn: 'Easy-going', traitZh: '随和温柔', description: 'Easy-going and warm female voice' },
  { id: 'Despina', gender: 'female', traitEn: 'Smooth', traitZh: '丝滑优雅', description: 'Smooth and poised female voice' },
  { id: 'Erinome', gender: 'female', traitEn: 'Clear', traitZh: '清晰沉静', description: 'Clear and composed female voice' },
  { id: 'Gacrux', gender: 'female', traitEn: 'Mature', traitZh: '成熟御姐', description: 'Mature and expressive female voice' },
  { id: 'Kore', gender: 'female', traitEn: 'Firm', traitZh: '坚定干练', description: 'Firm and commanding female voice' },
  { id: 'Laomedeia', gender: 'female', traitEn: 'Upbeat', traitZh: '元气轻快', description: 'Upbeat and cheerful female voice' },
  { id: 'Leda', gender: 'female', traitEn: 'Youthful', traitZh: '青春少女', description: 'Youthful and bright female voice' },
  { id: 'Pulcherrima', gender: 'female', traitEn: 'Forward', traitZh: '直率果敢', description: 'Forward and bold female voice' },
  { id: 'Sulafat', gender: 'female', traitEn: 'Warm', traitZh: '温暖亲切', description: 'Warm and approachable female voice' },
  { id: 'Vindemiatrix', gender: 'female', traitEn: 'Gentle', traitZh: '柔和恬静', description: 'Gentle and sincere female voice' },
  { id: 'Zephyr', gender: 'female', traitEn: 'Bright', traitZh: '明亮清脆', description: 'Bright and lively female voice' },

  // Male (16)
  { id: 'Achird', gender: 'male', traitEn: 'Friendly', traitZh: '亲切友善', description: 'Friendly and earnest male voice' },
  { id: 'Algenib', gender: 'male', traitEn: 'Gravelly', traitZh: '低沉沙哑', description: 'Gravelly and deep male voice' },
  { id: 'Algieba', gender: 'male', traitEn: 'Smooth', traitZh: '磁性质感', description: 'Smooth and suave male voice' },
  { id: 'Alnilam', gender: 'male', traitEn: 'Firm', traitZh: '刚毅稳重', description: 'Firm and sturdy male voice' },
  { id: 'Charon', gender: 'male', traitEn: 'Informative', traitZh: '沉稳知性', description: 'Informative and calm male voice' },
  { id: 'Enceladus', gender: 'male', traitEn: 'Breathy', traitZh: '慵懒气声', description: 'Breathy and relaxed male voice' },
  { id: 'Fenrir', gender: 'male', traitEn: 'Excitable', traitZh: '热血激昂', description: 'Excitable and energetic male voice' },
  { id: 'Iapetus', gender: 'male', traitEn: 'Clear', traitZh: '清朗明快', description: 'Clear and crisp male voice' },
  { id: 'Orus', gender: 'male', traitEn: 'Firm', traitZh: '沉毅冷峻', description: 'Firm and sharp male voice' },
  { id: 'Puck', gender: 'male', traitEn: 'Upbeat', traitZh: '活泼少年', description: 'Upbeat and lively male voice' },
  { id: 'Rasalgethi', gender: 'male', traitEn: 'Informative', traitZh: '理性沉着', description: 'Informative and measured male voice' },
  { id: 'Sadachbia', gender: 'male', traitEn: 'Lively', traitZh: '跳脱风趣', description: 'Lively and witty male voice' },
  { id: 'Sadaltager', gender: 'male', traitEn: 'Knowledgeable', traitZh: '博学从容', description: 'Knowledgeable and theatrical male voice' },
  { id: 'Schedar', gender: 'male', traitEn: 'Even', traitZh: '平稳克制', description: 'Even and understated male voice' },
  { id: 'Umbriel', gender: 'male', traitEn: 'Easy-going', traitZh: '随性散漫', description: 'Easy-going and casual male voice' },
  { id: 'Zubenelgenubi', gender: 'male', traitEn: 'Casual', traitZh: '接地气随和', description: 'Casual and grounded male voice' },
].map(v => Object.freeze(v)));

export const GOOGLE_FLOW_VOICE_MAP = new Map(GOOGLE_FLOW_VOICES.map(v => [v.id, v]));

export function isValidFlowVoice(id) {
  return typeof id === 'string' && GOOGLE_FLOW_VOICE_MAP.has(id);
}

export function getFlowVoice(id) {
  return typeof id === 'string' ? GOOGLE_FLOW_VOICE_MAP.get(id) || null : null;
}
