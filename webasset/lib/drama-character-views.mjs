/**
 * 漫剧角色视图结构注册表（单源）。
 *
 * - 人形六视图：沿用本仓库既有定妆版式文案（与历史 variants[].prompt 前缀字节一致）。
 * - 非人形生物三套版式：移植自 cg58 `asset-gallery/drama_artstyle.py` 的
 *   VIEW_STRUCTURES（character 类条目），【画布与布局 / 视图内容 / 一致性 / 构图约束】
 *   四节 spec 字节保持不变；仅画风行与体态约束改写为本仓库漫剧的 35mm 超写实真人影视口径。
 *
 * 消费方：drama-server.mjs（variant.viewLayout 归一化 + bundle 下发）、
 * drama-ops.mjs（view-prompt / register-char --view）、#drama 前端标签。
 */

/** 人形六视图版式（左 2×2 特写 + 右侧全身两视图），与历史角色提示词前缀一致。 */
export const HUMANOID_SIX_VIEW_SPEC = (
  '16:9横屏写实真人影视定妆六视图，四栏工作室排版。左两栏按2×2排列平视正脸、90度侧脸、3/4脸和双手掌心及手背，'
  + '右两栏为3/4正面与同侧3/4背面全身，双脚和鞋完整入画。各视角保持同一人物、面部比例、发型和服装细节。'
  + '中性表情，自然站姿，均匀深灰背景，柔和中性棚光，真实皮肤与织物纹理。画面无字、无水印、无手持道具。'
);

/** 人形三列三视图版式（《杀戮都市：O》写实 3D CG 电影风：左 3/4 正面全身自然站立 + 中正脸带肩胸像 + 右 3/4 脸带肩胸像）。 */
export const HUMANOID_THREE_COL_SPEC = (
  '16:9横屏《杀戮都市：O》（GANTZ:O）级写实3D CG电影角色定妆三视图，水平三列等分Lookdev排版（不设水平分割线，恰好三列）。'
  + '左列为3/4正面自然直立全身像，双脚平贴地面、双臂自然垂放体侧（严禁叉腰或摆拍），头顶与脚下留少量空白，双脚与鞋完整入画；'
  + '中列为平视正脸带肩胸像；右列为3/4侧脸带肩胸像。三列严格保持同一角色、同一张精致写实CG电影面孔、发型和服装细节，'
  + '完全无表情的闭嘴中性静息脸，均匀深灰背景（#333333），柔和电影级棚光与克制轮廓光，次表面散射通透皮肤、根根分明高精发丝与物理级织物纹理。'
  + '绝不做普通真人Cosplay路人照或二次元平涂；不要90°纯侧脸、不要双手特写、不要背面图；画面无字、无水印、无手持道具。'
);

/** 四脚怪兽：2×2 非等分（左列 40% / 右列 60%；上排 60% / 下排 40%）。 */
export const QUADRUPED_MONSTER_LAYOUT = (
  '【画布与布局】\n'
  + '固定输出一张横向16:9画布，严格采用2×2非等分网格，恰好四个视图。垂直分割线贯穿上下，位于画布宽度40%：左列40%，右列60%；水平分割线贯穿左右，位于画布高度60%：上排60%，下排40%。上下两排共享同一条垂直分割线，左右两列共享同一条水平分割线。\n'
  + '\n'
  + '【视图内容】\n'
  + '左上：正面全身，宽40%×高60%，面对镜头。\n'
  + '右上：3/4全身主视图，宽60%×高60%。\n'
  + '左下：3/4头部特写，宽40%×高40%。\n'
  + '右下：完整侧面全身视图，宽60%×高40%，严格90°侧面。\n'
  + '\n'
  + '【一致性】\n'
  + '四个视图属于同一角色；已有结构、比例、体表细节与姿态保持一致，仅改变观察角度与取景范围。\n'
  + '\n'
  + '【构图约束】\n'
  + '全身视图完整展示主体及已有附属结构，不裁切头部、足部或尾部；所有视图清晰，禁止面部模糊。主体在固定格内等比适配，不拉伸、不越过分割线。禁止上下两排分别调整列宽、改变格子尺寸、重新排版、移动分割线或使用等分四宫格。无背面视图、手部特写、额外动作、比例人像或文字。'
);

/** 双足尾兽：三列 1:1:2，左列上下两格头部特写、中列正面全身、右列 3/4 全身主视（完整尾巴）。 */
export const BIPEDAL_TAIL_LAYOUT = (
  '【画布与布局】\n'
  + '固定输出一张横向16:9画布，采用三列非等分布局，列宽比例1:1:2，即左列25%、中列25%、右列50%。两条垂直分割线贯穿上下，位于画布宽度25%和50%；仅左列在高度50%处分为上下两格，左列上下各50%，中列和右列不设水平分割线。恰好四个视图区域。\n'
  + '\n'
  + '【视图内容】\n'
  + '左上：正面头部特写，宽25%×高50%，完整头部及少量颈肩面对镜头。\n'
  + '左下：3/4头部特写，宽25%×高50%，同一头部45°斜侧取景。\n'
  + '中列：正面全身，宽25%×高100%，主体完整可见，尾部允许被主体自然遮挡。\n'
  + '右列：3/4全身主视图，宽50%×高100%，45°斜侧取景，完整展示主体和完整尾巴，尾尖位于本格内。\n'
  + '\n'
  + '【一致性】\n'
  + '四个视图属于同一角色；已有头部、肢体、尾部、细节、比例、配色与姿态保持一致，仅改变观察角度与取景范围，不重新设计身体结构。\n'
  + '\n'
  + '【构图约束】\n'
  + '主体在固定区域内等比适配，不拉伸、不跨越分割线；完整保留取景范围内已有的头部与附属结构、足部和尾部。禁止改变列宽、移动分割线、使用等分四宫格或增加额外视图。无文字、标注、尺寸线、水印或场景道具。'
);

/** 飞行怪兽：三列 1:2:1，左列上下两格面部特写、中列正面全身（含翼展）、右列 3/4 背面全身。 */
export const FLYING_MONSTER_LAYOUT = (
  '【画布与布局】\n'
  + '固定输出一张横向16:9画布，三列非等分布局，列宽比例1:2:1，即左列25%、中列50%、右列25%。两条垂直分割线位于画布宽度25%和75%，贯穿上下；仅左列在高度50%处分为上下两格，左列上下各50%，中列和右列不设水平分割线。恰好四个视图区域。\n\n'
  + '【视图内容】\n'
  + '左上：正面面部特写，完整呈现面部及已设定的头部附属结构。\n'
  + '左下：3/4面部特写，同一面部45°斜侧取景。\n'
  + '中列：正面全身，完整呈现身体、翼展与翼尖。\n'
  + '右列：3/4背面全身，从背后45°斜侧取景，完整呈现背部、翅膀及已有附属结构。\n\n'
  + '【一致性】\n'
  + '四个视图属于同一角色，身体、肢体与翅膀数量、比例、结构、材质、配色及姿态保持一致，仅改变观察角度和取景范围；以登记设定为准，不默认双足或四足，不增加肢体。\n\n'
  + '【构图约束】\n'
  + '主体在各格内独立等比适配；全身视图完整保留翼展、翼尖、足部、尾部及所有已登记附属结构，不裁切、不拉伸、不跨越分割线。不得改变列宽、增加视图或改为等分四宫格。无文字、标注、尺寸线、水印或场景道具。'
);

/** 非人形生物统一画风行：本仓库漫剧为真人影视实拍质感，不沿用 cg58 的 CG 口径。 */
export const CREATURE_VIEW_STYLE = (
  '16:9横屏超写实真人影视定妆图，35mm电影实拍质感，真实皮肤、皮毛、鳞甲、骨质等材质肌理与自然反射，'
  + '均匀深灰影棚背景，柔和中性棚光，主体呈静止姿态、无特效、无场景道具。画面无字、无标注、无水印。'
);

/** 群像：横向 16:9 四等分列，每列一人（正面全身站姿），从左至右对应成员 ①–④。 */
export const ENSEMBLE_COLUMNS_LAYOUT = (
  '【画布与布局】\n'
  + '固定输出一张横向16:9画布，水平等分为四列：三条垂直分割线分别位于画布宽度25%、50%和75%，四列宽度完全相同；每列仅一人，不设水平分割线，恰好四个视图区域。\n'
  + '\n'
  + '【视图内容】\n'
  + '从左至右四列依次为成员①、②、③、④，每列为该成员一人的正面全身站姿，面部与身体朝向镜头，双脚与鞋完整入画，头顶与脚下各留少量空白。\n'
  + '四人的长相、年龄、体型、发型与穿搭以主体资料逐列描述为准，四人是四个不同的人，不是同一人的不同角度。\n'
  + '\n'
  + '【一致性】\n'
  + '四人为同一群体的四名不同成员；每列内人物的比例、服装结构与配色准确，服装形制体现主体资料给出的群体归属。\n'
  + '\n'
  + '【构图约束】\n'
  + '每列恰好一人，人物不叠加、不遮挡、不跨越分割线，四人身高比例按各自体型设定。均匀深灰背景、柔和中性棚光，无场景、无特效、无手持道具；中性平静表情，双手自然垂放。无文字、标注、编号、水印。'
);

/** 群像画风行：与人形六视图同一影棚口径（真人影视实拍质感）。 */
export const ENSEMBLE_VIEW_STYLE = (
  '16:9横屏写实真人影视定妆群像图，35mm电影实拍质感，均匀深灰背景，柔和中性棚光，真实皮肤与织物纹理。'
  + '画面无字、无水印。'
);

const CN_DIGITS = ['①', '②', '③', '④', '⑤', '⑥'];
const CN_NUMBERS = ['零', '一', '二', '三', '四', '五', '六'];

export const DEFAULT_CHARACTER_VIEW_ID = 'character-humanoid-sheet';

const VIEW_ALIASES = {
  'character-humanoid-sheet': ['humanoid', 'human', 'six', 'sixview'],
  'character-humanoid-3col': ['3col', 'three-col', 'threeview', 'drama-3col'],
  'character-quadruped-grid': ['quadruped', 'quad', 'four-legged'],
  'character-bipedal-tail': ['bipedal', 'tail', 'theropod'],
  'character-flying-monster': ['flying', 'fly', 'winged'],
  'character-ensemble-columns': ['ensemble', 'group', 'crowd'],
};

function normalizeKey(value) {
  return String(value ?? '').trim().toLowerCase();
}

function withAliases(entry) {
  const keys = new Set([entry.id.toLowerCase(), ...VIEW_ALIASES[entry.id].map(normalizeKey)]);
  return Object.freeze({ ...entry, aliases: Object.freeze([...keys]) });
}

/**
 * 角色视图结构注册表（条目序 = 对外展示序）。
 * spec = 版式正文；formNote = 仅非人形生物使用的体态约束行；fileSuffix = 入库媒体文件名后缀。
 */
export const CHARACTER_VIEW_STRUCTURES = Object.freeze([
  withAliases({
    id: 'character-humanoid-sheet',
    kind: 'character',
    label: '人形',
    sheetLabel: '六视图',
    appliesText: '适用：人类 / 人形角色',
    proportion: '身高于正面宽度、侧身薄——左 2×2 四格特写（正脸 / 90° 侧脸 / 3/4 脸 / 双手掌心手背）+ 右侧 3/4 正面与 3/4 背面全身',
    fileSuffix: 'sixview',
    viewCount: 6,
    spec: HUMANOID_SIX_VIEW_SPEC,
  }),
  withAliases({
    id: 'character-quadruped-grid',
    kind: 'character',
    label: '四脚怪兽',
    sheetLabel: '四脚怪兽四视图',
    appliesText: '适用：非人形生物·四脚体态（四足 / 多足 / 蠕行 / 浮游 / 触手等自由构型）',
    proportion: '体长大于体高、正面窄——2×2 非等分（宽列 60%）：左上正面全身、右上 3/4 主视、左下 3/4 头部特写、右下完整侧面',
    fileSuffix: 'quadruped-view',
    viewCount: 4,
    formNote: '【非人形生物】不套用人形骨架；肢体构型、数量、承重姿态与移动方式以主体设定为准。',
    spec: QUADRUPED_MONSTER_LAYOUT,
  }),
  withAliases({
    id: 'character-bipedal-tail',
    kind: 'character',
    label: '双足尾兽',
    sheetLabel: '双足尾兽四视图',
    appliesText: '适用：非人形生物·双足尾兽（两脚直立、粗长尾的巨型兽）',
    proportion: '双足直立、头部特写识别——三列非等分（1:1:2）：左上正面头部特写、左下 3/4 头部特写、中列正面全身、右列 3/4 全身主视（完整尾巴）',
    fileSuffix: 'bipedal-view',
    viewCount: 4,
    formNote: '【双足尾兽】两脚直立承重、以尾平衡，不得改为四足着地；前肢与尾部形态以主体设定为准。',
    spec: BIPEDAL_TAIL_LAYOUT,
  }),
  withAliases({
    id: 'character-flying-monster',
    kind: 'character',
    label: '飞行怪兽',
    sheetLabel: '飞行怪兽四视图',
    appliesText: '适用：非人形生物·飞行怪兽（有翼结构）',
    proportion: '宽翼展——三列 1:2:1：左上正面面部、左下 3/4 面部、中列正面全身（含翼展）、右列 3/4 背面全身',
    fileSuffix: 'flying-view',
    viewCount: 4,
    formNote: '【飞行怪兽】身体结构、翅膀与肢体数量以主体设定为准，不增加设定之外的肢体或器官。',
    spec: FLYING_MONSTER_LAYOUT,
  }),
  withAliases({
    id: 'character-ensemble-columns',
    kind: 'character',
    label: '群像',
    sheetLabel: '群像四列图',
    appliesText: '适用：群像 / 背景板角色（御剑修士、世家长老、护卫队等）——一次给出四名不同成员',
    proportion: '四名不同成员各占一列——横向四等分（1:1:1:1）：从左至右 ①–④ 正面全身站姿',
    fileSuffix: 'ensemble-view',
    viewCount: 4,
    memberCount: 4,
    formNote: '【群像】四人为同一群体的四名不同成员，不是同一人的多角度视图；长相、年龄、体型与穿搭逐列按主体资料描述，彼此明显不同。',
    spec: ENSEMBLE_COLUMNS_LAYOUT,
  }),
  withAliases({
    id: 'character-humanoid-3col',
    kind: 'character',
    label: '人形·三列',
    sheetLabel: '漫剧三视图',
    appliesText: '适用：漫剧人类 / 人形角色（精简三列高像素版）',
    proportion: '16:9 水平三列——左列 3/4 正面自然站立全身 + 中列平视正脸带肩胸像 + 右列 3/4 脸带肩胸像',
    fileSuffix: '3col-view',
    viewCount: 3,
    spec: HUMANOID_THREE_COL_SPEC,
  }),
]);

const VIEW_BY_ID = new Map(CHARACTER_VIEW_STRUCTURES.map((entry) => [entry.id, entry]));
const VIEW_BY_KEY = new Map(CHARACTER_VIEW_STRUCTURES.flatMap((entry) => [...entry.aliases].map((key) => [key, entry])));

/**
 * 按视图 id 或别名解析注册表条目。
 * 宽松模式（默认）：空值或未知值回落人形六视图（存量数据无 viewLayout 字段即人形）。
 * 严格模式：显式传入但未知的值抛错（CLI 显式 --view / --form 时使用，避免静默落错版式）。
 */
export function resolveCharacterView(viewLayout, { strict = false } = {}) {
  const key = normalizeKey(viewLayout);
  const entry = VIEW_BY_KEY.get(key);
  if (entry) return entry;
  if (strict && key) {
    throw new Error(`Unknown character view layout "${String(viewLayout).trim()}". Expected one of: ${CHARACTER_VIEW_STRUCTURES.map((v) => v.id).join(' | ')}`);
  }
  return VIEW_BY_ID.get(DEFAULT_CHARACTER_VIEW_ID);
}

/** 序列化注册表供 API / CLI 消费；默认省略版式正文，`withSpec: true` 时附带。 */
export function listCharacterViews({ withSpec = false } = {}) {
  return CHARACTER_VIEW_STRUCTURES.map((entry) => ({
    id: entry.id,
    kind: entry.kind,
    label: entry.label,
    sheetLabel: entry.sheetLabel,
    appliesText: entry.appliesText,
    proportion: entry.proportion,
    fileSuffix: entry.fileSuffix,
    viewCount: entry.viewCount,
    ...(entry.memberCount ? { memberCount: entry.memberCount } : {}),
    ...(entry.formNote ? { formNote: entry.formNote } : {}),
    ...(withSpec ? { spec: entry.spec } : {}),
  }));
}

/**
 * 群像成员描述归一：接受数组或换行分隔文本，去空白、去空项。
 * 数组里的空白项视为错误（CLI 显式传了 4 个 --member 却有空串时不应静默吞掉）。
 */
function normalizeMembers(members) {
  if (Array.isArray(members)) {
    return members.map((member) => String(member ?? '').trim());
  }
  return String(members ?? '').split('\n').map((member) => member.trim()).filter(Boolean);
}

/**
 * 组装群像四列图提示词：`画风行 + 群像约束 + 版式 + 逐列成员`。
 * shotPrompt 为带编号的四人名册（参考图从左至右 ①–④），分镜只需再写各人位置与动作。
 */
function composeEnsemblePrompt(entry, { members, name }) {
  const list = normalizeMembers(members);
  const blanks = list.filter((member) => !member).length;
  if (list.length !== entry.memberCount || blanks) {
    throw new Error(`composeCharacterViewPrompt requires exactly ${entry.memberCount} non-empty member descriptions for ${entry.id} (got ${list.length}${blanks ? `, ${blanks} empty` : ''})`);
  }
  const digits = CN_DIGITS.slice(0, entry.memberCount);
  const columns = ['第一列', '第二列', '第三列', '第四列', '第五列', '第六列'].slice(0, entry.memberCount);
  const body = list.map((member, index) => `${columns[index]}（成员${digits[index]}）：${member}`).join('\n');
  const group = String(name ?? '').trim() || entry.label;
  return {
    viewLayout: entry.id,
    label: entry.label,
    sheetLabel: entry.sheetLabel,
    fileSuffix: entry.fileSuffix,
    prompt: [ENSEMBLE_VIEW_STYLE, entry.formNote, entry.spec, body].join('\n'),
    shotPrompt: `${group}${CN_NUMBERS[entry.memberCount]}人组（参考图从左至右${digits[0]}–${digits[digits.length - 1]}）：${list.map((member, index) => `${digits[index]}${member.replace(/[。．.]$/, '')}`).join('；')}`,
    members: list,
  };
}

/**
 * 组装角色视图定妆图提示词。
 * - 人形：`版式 + 主体`（无分隔，与历史 variants[].prompt 字节约定一致）。
 * - 非人形生物：`画风行 + 体态约束 + 版式 + 主体`，以换行分块。
 * - 群像（`members` 恰好 4 条，可带 `name` 作名册前缀）：见 composeEnsemblePrompt。
 * 返回的 shotPrompt 供分镜 composeShotPrompt 复用（不带版式正文）。
 */
export function composeCharacterViewPrompt({ viewLayout, subject, members, name, strict = false } = {}) {
  const entry = resolveCharacterView(viewLayout, { strict });
  if (entry.memberCount) return composeEnsemblePrompt(entry, { members, name });
  const body = String(subject ?? '').trim();
  if (!body) throw new Error('composeCharacterViewPrompt requires a non-empty subject description');
  const isHumanoid = entry.id === DEFAULT_CHARACTER_VIEW_ID || entry.id === 'character-humanoid-3col';
  const prompt = isHumanoid
    ? `${entry.spec}${body}`
    : [CREATURE_VIEW_STYLE, entry.formNote, entry.spec, body].join('\n');
  return {
    viewLayout: entry.id,
    label: entry.label,
    sheetLabel: entry.sheetLabel,
    fileSuffix: entry.fileSuffix,
    prompt,
    shotPrompt: body,
  };
}
