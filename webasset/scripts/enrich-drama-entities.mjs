import { parseArgs } from 'node:util';
import { existsSync } from 'node:fs';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { createCastSeedReplacer } from '../lib/drama-cast-localization.mjs';

const HUIGUI_CHAR_SEEDS = [
  { name: '徐恩贤', role: '主角', origin: '现代公司代理，五灵根庸才，觉醒无限回归能力，以武入道', aliases: ['徐代理', '徐爷爷', '徐修士', '徐道友', '恩贤'] },
  { name: '金永勋', role: '核心男二/挚友', origin: '现代公司部长，天生武道绝世天才，创《越修穷武录》', aliases: ['金部长', '金兄', '永勋'] },
  { name: '全明勋', role: '同期同事', origin: '现代公司科长，觉醒天上金雷之体，被金神天雷门带走', aliases: ['全科长', '全明勋科长'] },
  { name: '吴贤硕', role: '同期同事', origin: '现代公司次长，拥有一紊圣体，被苍天开辟门创号者带走', aliases: ['吴次长', '吴贤硕次长'] },
  { name: '吴慧瑞', role: '同期同事', origin: '现代公司同事，被海龙王徐烸带走并收为血亲', aliases: ['吴代理', '吴慧瑞代理'] },
  { name: '姜敏熙', role: '同期同事', origin: '现代公司代理，觉醒鬼导阴化仙根，被黑色鬼骨谷带走', aliases: ['姜代理', '姜敏熙代理'] },
  { name: '金妍', role: '同期同事', origin: '现代公司主任，被怪君赵衍带走炼制傀儡/灵躯', aliases: ['金主任', '金妍主任'] },
  { name: '朱家女儿', role: '第0轮回邻家女孩', origin: '第0轮回村中邻居朱家小女儿，常给年迈独居的徐恩贤送煮土豆并求做肥皂', aliases: ['朱家的女儿'] },
  { name: '青文灵', role: '恩师', origin: '青文世家毒舌长老，木属性修仙者，曾化作参天巨木护徒', aliases: ['青文道友'] },
  { name: '北香花', role: '挚爱/女主', origin: '天色城四纹法才炼器师，留下《无色琉璃剑》图纸，双扇舞与白玉兰意象核心', aliases: ['北小姐', '香花', '北仙子', '香花仙子'] },
  { name: '禐立', role: '下界最终Boss', origin: '元婴期魔修“血目子”，执着搜寻奉明印，屠戮天色城', aliases: ['血目子', '袁立'] },
  { name: '宋真', role: '前辈/盟友', origin: '黑色鬼骨谷残魂前辈，操控幽灵船“摄命舰”', aliases: [] },
  { name: '徐兰', role: '同行妖族', origin: '蛇妖/女修，与徐恩贤、宋真同行闯奉明城', aliases: [] },
  { name: '徐烸', role: '妖族霸主', origin: '海龙王，笑面虎般的顶级天人期妖王', aliases: ['海龙王'] },
  { name: '赵衍（怪君）', role: '疯魔强者', origin: '天人期狂人修士，执着收集材料复活“她”', aliases: ['赵衍', '怪君', '驼背老人', '驼背老头'] },
  { name: '青文中镇', role: '青文世家家主', origin: '碧罗国天色城青文世家家主，青文灵的叔父；第10轮回以结丹期修为指挥追捕禐立', aliases: ['青文世家家主', '青文世家的家主'] },
  { name: '杨秀珍', role: '金神天雷门开派始祖（初代门主）', origin: '道号金信子，十二万三千余年前创立金神天雷门，于碎天峰留下命运残影与终命者警告', aliases: ['金信子'] },
  { name: '青文力神', role: '青文世家强者', origin: '青文世家战力代表', aliases: [] },
  { name: '青文团', role: '青文世家人物', origin: '青文世家相关人物', aliases: [] },
  { name: '全横', role: '海龙族天文官（已故）', origin: '海龙族元婴期长老，任天文官，遗有记载奉明城与长生果的日记', aliases: [] },
  { name: '金壁虎', role: '金神天雷门太上门主', origin: '金神天雷门太上门主，第1轮回初临登仙乡接引全明勋', aliases: ['金神天雷门长老', '金神天雷门的长老', '金神天雷门太上门主', '金太上门主'] },
  { name: '白骨鬼马', role: '黑色鬼骨谷元老院院主', origin: '黑色鬼骨谷元老院院主，第1轮回初临登仙乡迷惑并带走姜敏熙', aliases: ['黑色鬼骨谷长老', '黑色鬼骨谷的长老', '许郭', '虚元老院主', '黑色鬼骨谷元老院主'] },
  { name: '青文仙宇', role: '苍天开辟门开派始祖（创号者）', origin: '苍天开辟门开派始祖，世称创号者，第1轮回初临登仙乡收吴贤硕为直传弟子', aliases: ['创号者', '苍天开辟门长老', '苍天开辟门的长老', '青文门主'] },
  { name: '幕离皇天', role: '世家家主', origin: '燕国徐京城幕离世家家主，麾下七位元老院成员', aliases: ['幕离世家家主', '幕离世家的家主'] },
  { name: '秦余云', role: '陈氏世家家主', origin: '燕国前朝陈氏世家家主，对抗幕离皇朝；第10轮回与各家家主共讨禐立', aliases: ['陈氏世家家主', '陈氏世家的家主'] },
  { name: '陈氏世家修士', role: '群像·陈氏世家修士', origin: '燕国陈氏世家外门/执法修士', aliases: ['陈氏世家的修士', '陈家的修士', '陈家修士', '陈家子弟'] },
  { name: '青文世家长老', role: '群像·青文世家长老', origin: '青文世家筑基期长老群体（含元老）', aliases: ['青文世家的长老', '青文世家的筑基期长老', '青文世家长老们'] },
  { name: '孔卯灵', role: '孔卯世家家主', origin: '碧罗国孔卯世家家主，褐衣美妇人，第10轮回率元老参与答天沙漠讨伐', aliases: ['孔卯世家家主', '孔卯世家的家主', '公墓世家家主', '孔卯仙子'] },
  { name: '孔卯世家长老', role: '群像·孔卯世家元老', origin: '碧罗国孔卯世家结丹期元老群体', aliases: ['孔卯世家的长老', '孔卯世家的元老'] },
  { name: '三尾妖狐', role: '妖兽仙师', origin: '登仙乡的房屋大小白色三尾妖狐，森林之主，妖兽仙师，多次与徐恩贤交手并指点其修行', aliases: ['妖狐', '狐狸'] },
  { name: '北中浩', role: '孔卯世家客卿长老', origin: '散修出身的孔卯世家客卿长老，天色城观察使，北香花之父', aliases: ['观察使仙人'] },
  { name: '壁文成', role: '壁氏世家后起之秀', origin: '碧罗国壁氏世家最强后起之秀，壁天奇之子，天色城法器赌约的发起者', aliases: ['壁修士', '壁文'] },
  { name: '幕离正', role: '燕国皇帝', origin: '燕国现任皇帝，幕离玄之父，炼气期修士，徐恩贤任暗中护卫队时策划刺杀的目标', aliases: ['燕国皇帝'] },
  { name: '幕离玄', role: '燕国皇太子', origin: '燕国皇太子，幕离正之子，炼气期修士，徐恩贤刺杀行动的目标之一', aliases: ['皇太子', '太子'] },
  { name: '壁天奇', role: '壁氏世家家主', origin: '碧罗国壁氏世家家主，壁文成之父，第10轮回参与讨伐禐立', aliases: ['壁氏世家家主', '壁氏世家的家主', '壁奇'] },
  { name: '幕离皇神', role: '燕国建国皇', origin: '燕国开国皇帝，幕离皇族筑基期修士，能以旋风摧毁殿阁', aliases: ['建国皇', '燕国建国皇'] },
  { name: '孔卯千色', role: '孔卯世家长老', origin: '碧罗国孔卯世家筑基期长老，法器一道的大能，筑基期三大伟人之一，北香花的外祖父', aliases: [] },
  { name: '万里民腊', role: '东方君主', origin: '东方诸国君主之一，全身缠绕白色绷带，驾主炮战舰参战讨伐禐立', aliases: [] },
  { name: '桂花', role: '弟子', origin: '徐恩贤亲斩后又收下的女刺客出身弟子，以匕首见长，后折纸花赠师', aliases: [] },
  { name: '万虎', role: '首徒', origin: '徐恩贤弟子中的首徒，使大剑，转世后与桂花结为夫妻', aliases: [] },
  { name: '青野', role: '弟子', origin: '徐恩贤弟子，双亲死于修道者之手的少女，后以织锦为生', aliases: [] },
  { name: '绿玄', role: '弟子', origin: '徐恩贤弟子，留书出走后误入歧途，以铁鞭见长，转世后为雕刻匠', aliases: ['玄儿', '大玄'] },
  { name: '熙雅', role: '弟子', origin: '徐恩贤弟子，织布巧手，后嫁郭岐', aliases: [] },
  { name: '幕离云莲', role: '幕离世家长老', origin: '幕离世家长老，炼丹一道的大能，筑基期三大伟人之一，称云莲老祖，被徐恩贤所杀', aliases: ['云莲老祖'] },
  { name: '郭日国', role: '御座暗中护卫队大主', origin: '燕国皇室暗中护卫队大主，屠虎戟郭日国，徐恩贤任副队长时的上司', aliases: ['御座暗中护卫队大主', '暗中护卫队大主'] },
  { name: '烈五', role: '弟子', origin: '徐恩贤弟子，擅长刺击，转世后看护树木', aliases: [] },
  { name: '暗杀部队总管主', role: '皇室暗杀部队总管主', origin: '燕国皇室暗杀部队的总管主老人，乘飞行法器，曾释放弟子助战', aliases: ['总管主'] },
  { name: '青文穆', role: '青文世家长老', origin: '青文世家领地管理出入令牌的筑基期长老，授徐恩贤地住院法', aliases: [] },
  { name: '幕离俊', role: '幕离世家后起之秀', origin: '幕离世家后起之秀，轻视青文灵，被徐恩贤所杀', aliases: [] },
  { name: '八职太', role: '加川堡太上掌门', origin: '龙血城加川堡太上掌门、现任元老院之主，长须白发老人', aliases: ['加川堡太上掌门', '加川堡元老院主'] },
  { name: '益天培', role: '加川堡太上长老', origin: '加川堡太上长老，光头白胡子老人，元老院所属', aliases: [] },
  { name: '八景阁主', role: '八景阁门主', origin: '徐京城中小门派八景阁掌门，一流顶尖高手，使九节鞭', aliases: ['八景阁掌门'] },
  { name: '太即叶', role: '八景阁大长老', origin: '八景阁大长老，体格健壮的中年人，使斩马刀，邪派出身', aliases: [] },
  { name: '青文壁', role: '青文世家长老', origin: '青文世家筑基期长老，青文灵堂兄，主持斗炼会', aliases: [] },
  { name: '圣鹏王', role: '妖族代表', origin: '妖族圣鹏族之王，天人期，参与围攻怪君与会商', aliases: [] },
  { name: '巨虎王', role: '妖族代表', origin: '妖族巨虎族之王，天人期，参与围攻怪君与会商', aliases: [] },
  { name: '青文展', role: '青文世家子弟', origin: '青文世家炼气期十二重子弟，于本家迎接徐恩贤', aliases: [] },
  { name: '许世民', role: '大监', origin: '铁隆城大监，皇室官员，徐恩贤潜入其府邸', aliases: ['许世民大监'] },
  { name: '严清难', role: '清难书阁老板', origin: '灵道会清难书阁的老者老板，向徐恩贤推荐功法与古籍', aliases: ['严老前辈', '严老人'] },
  { name: '秦楼渊天', role: '秦楼世家家主', origin: '圣帝国秦楼世家家主，率八位元老参与答天沙漠讨伐', aliases: ['秦楼世家家主', '秦楼世家的家主'] },
  { name: '海雄', role: '弟子', origin: '徐恩贤弟子，使大刀，对幕离世家怀有深仇', aliases: [] },
  { name: '夏莲', role: '夏氏世家家主', origin: '圣帝国夏氏世家家主，参与答天沙漠讨伐', aliases: [] },
  { name: '巨福源', role: '巨氏世家家主', origin: '圣帝国巨氏世家家主，参与答天沙漠讨伐', aliases: [] },
  { name: '准帝烈', role: '准氏世家家主', origin: '圣帝国准氏世家家主，参与答天沙漠讨伐', aliases: [] },
  { name: '列传里', role: '列传世家家主', origin: '圣帝国列传世家家主，参与答天沙漠讨伐', aliases: [] },
  { name: '奥里天灵', role: '奥里世家家主', origin: '圣帝国奥里世家家主，参与答天沙漠讨伐', aliases: [] },
  { name: '全七仙', role: '全氏世家家主', origin: '圣帝国全氏世家家主，参与答天沙漠讨伐', aliases: [] },
  { name: '夏青山水', role: '群像·世家外围代理人', origin: '修道家族的旁系或外部成员，替家族外包任务并引导凡人', aliases: [] },
  { name: '东方君主', role: '群像·东方诸国君主', origin: '东方诸国结丹期君主，其中一人缠黑色绷带、夺主炮献予禐立', aliases: [] },
  { name: '暗中护卫队队员', role: '群像·皇室暗中护卫队', origin: '燕国皇室暗中护卫队队员，个个是掌门或元老级高手', aliases: ['暗中护卫队的队员', '暗中护卫队队员们'] },
  { name: '月亮', role: '诅咒术士', origin: '身披蓑衣方笠的老者，结丹期诅咒术士，以棕色车轮法宝猛攻禐立；曾孙一家被禐立所害，与北香花有一段姻缘牵连', aliases: [] },
  { name: '许白', role: '斩妖堂堂主', origin: '燕国斩妖堂堂主，向徐恩贤与金永勋传授斩魔剑法', aliases: [] },
  { name: '赤来虎', role: '武功教头', origin: '陈氏世家领地弟子的前任武功教头，三花聚顶高手，交棒后离开', aliases: [] },
  { name: '奇世九', role: '弟子', origin: '徐恩贤弟子，使大刀，阵亡于幕离领地之战', aliases: [] },
  { name: '圭山', role: '弟子', origin: '徐恩贤弟子，使狼牙棒', aliases: [] },
  { name: '口三', role: '弟子', origin: '徐恩贤弟子之一，第6轮回是能看见鬼魂的孩子', aliases: [] },
];

const HUIGUI_SCENE_SEEDS = [
  { name: '徐恩贤木屋', desc: '寒冬破旧古风泥木农屋室内：低矮木梁、冷硬木床与旧棉被、残破木格窗外大雪纷飞、床旁小木凳与微弱炭盆，冷蓝雪夜光影', aliases: ['煮土豆'] },
  { name: '徐恩贤肥皂作坊', desc: '简陋村居土灶小作坊：熏黑土灶与铁锅、桌面摆放木模灰水肥皂与草木灰桶、梁上挂满干草药，昏黄油灯暖暗光影', aliases: ['灰水肥皂', '肥皂店'] },
  { name: '盘山公路', desc: '现代阴雨双车道盘山柏油路：一侧陡峭湿滑岩壁、一侧雾气深谷，银色公司SUV急刹，山石泥流崩塌瞬间伴随刺目白光', aliases: ['山体滑坡', 'SUV', '研讨会'] },
  { name: '普通集市', desc: '古代凡俗城镇青石街市：两侧低矮木瓦铺面与布幡、街角堆积麻袋木箱（苦力区）与地摊旧书摊，黄昏微尘暖光', aliases: ['集市'] },
  { name: '登仙乡草地', desc: '七人初临与回归苏醒的异界高原草坡：湿润青草地、四周环绕参天古松与轻纱般晨雾，远处隐约可见云雾缭绕的奇峰与林海', aliases: [] },
  { name: '登仙乡断崖', desc: '登仙乡深林边缘的陡峭黑岩断崖：古藤垂挂、幽暗林光与云雾深渊', aliases: [] },
  { name: '登仙乡', desc: '七名穿越者初临之地，每次回归固定复活锚点，周边环绕雾林与灵气节点', aliases: ['天空岛'] },
  { name: '升天门', desc: '隐藏在登仙乡中央的飞升巨门与接引坛场', aliases: [] },
  { name: '燕国 / 徐京城', desc: '凡人王朝燕国都城与武林核心，幕离世家与陈氏世家盘踞于此', aliases: ['徐京城', '燕国', '皇城'] },
  { name: '斗龙堡', desc: '燕国武林重要堡垒与比武/冲突据点', aliases: [] },
  { name: '武林盟演武台', desc: '群山云海之巅的宏伟青石演武广场：宽阔石阶高台、四周猎猎战旗与翻涌云海，金色破晓逆光', aliases: [] },
  { name: '幕离世家本家', desc: '燕国幕离世家本家：位置隐秘的魔道家族根据地，穴居宫殿以夜明珠照明，领地废墟为弟子遇难之地', aliases: ['幕离世家的本家', '幕离家领地', '幕离家的领地', '幕离领地'] },
  { name: '陈氏世家领地', desc: '燕国陈氏世家领地与本家：下属势力聚居、设炼丹炉与讨论会，徐恩贤率弟子长期驻地', aliases: ['陈氏世家的领地', '陈氏世家本家', '陈氏世家的本家'] },
  { name: '碧罗国 / 天色城', desc: '沙漠国度炼器名城，孔卯世家与青文世家所在地，北香花故乡', aliases: ['天色城', '碧罗国', '千色城', '孔卯千色城'] },
  { name: '香花的工坊', desc: '北香花在天色城研究《无色琉璃剑》与法宝的炼器工坊', aliases: ['北香花的工坊'] },
  { name: '答天沙漠', desc: '碧罗国广袤炽热的修仙大漠，灵气稀薄而危机四伏', aliases: [] },
  { name: '黑色鬼骨谷', desc: '阴森诡谲的魔道/鬼修山谷大派，姜敏熙与宋真渊源之地', aliases: ['青色鬼骨谷'] },
  { name: '金神天雷门', desc: '雷法大宗山门，全明勋拜入之地', aliases: [] },
  { name: '苍天开辟门', desc: '强横修仙大派山门，吴贤硕拜入之地', aliases: [] },
  { name: '奉明城', desc: '漂浮于虚空间的巨型圆筒状白玉城寨，藏有奉明印与长生果', aliases: [] },
  { name: '摄命舰', desc: '宋真操控穿梭虚空与险境的幽灵法宝巨舰', aliases: [] },
  { name: '碎天峰', desc: '大山脉险峰，藏有金神天雷门古书库与杨秀珍遗迹', aliases: [] },
  { name: '北方大草原', desc: '揆土长城以北的辽阔草原地带', aliases: [] },
  { name: '圣帝国', desc: '下界庞大帝国势力疆域', aliases: ['经典的国度'] },
  { name: '踏天沙漠', desc: '鸢国之外的丝路大漠，碧罗国坐落其中，登仙乡悬浮其上', aliases: [] },
  { name: '黑风海', desc: '圣帝国、燕国、碧罗国以南的狂暴大海，时常刮起风暴，深处有妖族出没', aliases: [] },
  { name: '海龙宫', desc: '世界之末附近大海尽头的海龙族根据地，海龙王故居，翡翠色琉璃瓦的古朴殿阁', aliases: [] },
  { name: '黑色之城', desc: '答天沙漠中央禐立的封印之地，四万年前登仙乡的古城，黑色城堡形态的法宝，四周散发血腥味', aliases: ['黑色的城', '黑色城堡'] },
  { name: '奉明城树木园', desc: '奉明城中央的树木园，即将结出长生果的寿元木所在', aliases: ['树木园'] },
  { name: '青文世家领地', desc: '碧罗国青文世家领地：推崇斗道的修仙世家本家，凭出入令牌进出', aliases: ['青文世家的领地', '青文世家本家', '青文世家的本家'] },
  { name: '燕国皇宫', desc: '燕国徐京城皇宫：皇帝幕离正与皇太子起居之所，徐恩贤任暗中护卫队副队长时护卫之地', aliases: ['皇宫'] },
  { name: '灵道会', desc: '修仙者集市大会：法器店与清难书阁林立的街道，天地灵气环绕', aliases: [] },
  { name: '燕山城', desc: '燕国边陲小城，第1轮回徐恩贤与金永勋的落脚步地', aliases: [] },
  { name: '极乱岛', desc: '黑风海中的岛屿（棘兰岛），徐兰隐居地', aliases: ['棘兰岛'] },
  { name: '昌湖城', desc: '燕国城池，徐恩贤与金永勋在此买下庄园', aliases: [] },
  { name: '青文世家斗仙会', desc: '青文世家每年一度决定家族辈分的比试会场', aliases: ['斗仙会', '斗炼会', '斗练会', '斗牌场'] },
  { name: '加川堡', desc: '龙血城唯一的大门派，内设三连战比武台', aliases: ['加川堡内的比武台'] },
  { name: '尖壁城', desc: '神魔殿重建总部所在城池', aliases: ['神魔殿总部'] },
  { name: '八景阁', desc: '徐京城外围的中小型门派，门主使九节鞭，内宅有比武台', aliases: [] },
  { name: '青文世家藏书阁', desc: '青文世家本家藏书阁，青文灵与师父翻阅古籍之地', aliases: ['青文世家的藏书阁', '青文世家内的藏书阁'] },
  { name: '壁氏世家领地', desc: '碧罗国东南部壁氏世家领地', aliases: ['壁氏世家的领地'] },
  { name: '临脉谷', desc: '徐京城东北方向的偏僻峡谷，一群红袍修道者聚集之地', aliases: [] },
  { name: '水路谷', desc: '燕国东部昌湖城以北的山谷，陈氏世家秘地所在', aliases: [] },
  { name: '铁隆城', desc: '许世民大监宅邸所在城池，徐恩贤易容后在此买下庄园', aliases: [] },
  { name: '龙血城', desc: '金永勋横扫中小门派、摘下所有牌匾之城', aliases: [] },
  { name: '须恶寺', desc: '尖壁城外荒无人烟的寺庙', aliases: [] },
  { name: '九月山', desc: '燕国山峰高耸入云的祭祀之地', aliases: [] },
  { name: '开天城', desc: '中灵圣国都城，金神天雷门圣物自天空光之门降临之地', aliases: ['中灵圣国'] },
  { name: '天成坛', desc: '圣帝国南氏皇家祭祀之坛，唯皇帝可登', aliases: [] },
  { name: '圣帝国皇宫', desc: '圣帝国皇室宫殿与皇室书库，唯伟大家族仙人可在宫内使用法术', aliases: ['皇宫', '皇室书库'] },
  { name: '龙严殿', desc: '燕国皇宫内皇太子所居殿阁', aliases: [] },
  { name: '近景阁', desc: '燕国皇宫内仅有近卫队与暗中护卫队知晓的隐秘楼阁，外小内大', aliases: [] },
  { name: '西岳村', desc: '受蜈蚣妖怪侵扰、房屋倒塌尽是深坑的村庄', aliases: [] },
  { name: '黑暗窟', desc: '传说两百年前住过蜈蚣妖怪的洞窟', aliases: [] },
];

// Scene associations chosen at storyboard time that the chapter text alone cannot derive.
// Kept explicit so re-running this script never drops them.
const HUIGUI_SCENE_TAG_OVERRIDES = { 1: ['登仙乡草地', '登仙乡断崖', '武林盟演武台'] };

// Chapters where a literal hit names something else: the moon in the sky rather than the
// curse master 月亮, or the other country's palace for the bare word 皇宫.
const HUIGUI_TAG_EXCLUDES = {
  '月亮': [83, 91, 105, 119],
  '燕国皇宫': [59, 60, 118],
  '圣帝国皇宫': [20, 21, 22, 29, 30, 31, 32, 33, 38, 55, 57],
};

function stripFrontmatter(md) {
  const text = String(md || '').replace(/^\uFEFF/, '');
  const m = /^---\r?\n[\s\S]*?\r?\n---\r?\n?/.exec(text);
  return m ? text.slice(m[0].length) : text;
}

async function writeJsonAtomic(filePath, data) {
  const tmp = `${filePath}.${randomUUID()}.tmp`;
  await writeFile(tmp, JSON.stringify(data, null, 2), 'utf8');
  await rename(tmp, filePath);
}

function mergeEntities(existing, seeds, kind) {
  const byName = new Map();
  const isChar = kind === 'char';
  const dropNames = isChar ? new Set(['赵衍', '怪君']) : new Set();

  for (const item of existing) {
    if (!item?.name || dropNames.has(item.name)) continue;
    byName.set(item.name, { ...item, aliases: Array.isArray(item.aliases) ? [...item.aliases] : [] });
  }

  // New IDs continue from the highest existing numeric suffix, so deleted entries
  // (or any non-compact list) never yield a duplicate CHAR_/LOC_ id.
  const nextSeq = new Map();
  const allocId = (prefix) => {
    if (!nextSeq.has(prefix)) {
      const re = new RegExp(`^${prefix}(\\d+)$`);
      const max = [...byName.values()].reduce(
        (m, item) => Math.max(m, Number(re.exec(String(item.id || ''))?.[1]) || 0), 0);
      nextSeq.set(prefix, max + 1);
    }
    const seq = nextSeq.get(prefix);
    nextSeq.set(prefix, seq + 1);
    return `${prefix}${String(seq).padStart(2, '0')}`;
  };
  for (const seed of seeds) {
    const cur = byName.get(seed.name);
    if (cur) {
      if (isChar) {
        if (!cur.role || cur.role === '出场角色' || cur.role === '角色') cur.role = seed.role;
        if (!cur.origin && seed.origin) cur.origin = seed.origin;
      } else {
        if (!cur.desc && seed.desc) cur.desc = seed.desc;
      }
      const aliasSet = new Set([...(cur.aliases || []), ...(seed.aliases || [])]);
      aliasSet.delete(cur.name);
      cur.aliases = [...aliasSet];
    } else {
      const id = allocId(isChar ? 'CHAR_' : 'LOC_');
      if (isChar) {
        byName.set(seed.name, {
          id,
          name: seed.name,
          role: seed.role,
          origin: seed.origin,
          aliases: [...(seed.aliases || [])],
          appearances: 0,
          firstChapter: 1,
          voiceId: '',
          linkedAssetId: '',
          variants: [{ id: 'v_default', name: '基础造型', cycleRange: '全篇', prompt: '', refImageUrl: '' }],
        });
      } else {
        byName.set(seed.name, {
          id,
          name: seed.name,
          desc: seed.desc,
          aliases: [...(seed.aliases || [])],
          factions: [],
          appearances: 0,
          firstChapter: 1,
          states: [{ id: 's_default', name: '常规', mood: '日间', prompt: '', refImageUrl: '', bgm: '', sfx: '' }],
        });
      }
    }
  }
  return [...byName.values()];
}

function matchesEntityInText(entity, text) {
  const keys = [entity.name, ...(entity.aliases || [])]
    .flatMap((k) => String(k || '').split('/').map((p) => p.trim()))
    .filter((k) => k.length >= 2);
  return keys.some((k) => text.includes(k));
}

export async function enrichDramaProject(projectDir) {
  const resolved = path.resolve(projectDir);
  const project = JSON.parse(await readFile(path.join(resolved, 'project.json'), 'utf8'));
  const chapters = JSON.parse(await readFile(path.join(resolved, 'chapters.json'), 'utf8'));
  const existingChars = JSON.parse(await readFile(path.join(resolved, 'characters.json'), 'utf8'));
  const existingScenes = JSON.parse(await readFile(path.join(resolved, 'scenes.json'), 'utf8'));

  const isHuigui = project.id === 'huigui-xiuxian' || String(project.name || '').includes('回归修仙传');
  const castRulesPath = path.join(resolved, 'design', 'CAST-LOCALIZATION.json');
  const localize = isHuigui && existsSync(castRulesPath)
    ? createCastSeedReplacer(existingChars, JSON.parse((await readFile(castRulesPath, 'utf8')).replace(/^\uFEFF/u, '')))
    : (value) => value;
  const localizeSeed = (seed) => ({
    ...seed,
    name: localize(seed.name),
    ...(seed.origin ? { origin: localize(seed.origin) } : {}),
    ...(seed.desc ? { desc: localize(seed.desc) } : {}),
    aliases: (seed.aliases || []).map(localize),
  });
  const characters = isHuigui ? mergeEntities(existingChars, HUIGUI_CHAR_SEEDS.map(localizeSeed), 'char') : existingChars;
  const scenes = isHuigui ? mergeEntities(existingScenes, HUIGUI_SCENE_SEEDS.map(localizeSeed), 'scene') : existingScenes;
  const tagExcludes = new Map(Object.entries(HUIGUI_TAG_EXCLUDES).map(([name, chapters]) => [localize(name), chapters]));

  const charStats = new Map(characters.map((c) => [c.name, { count: 0, first: Infinity }]));
  const sceneStats = new Map(scenes.map((s) => [s.name, { count: 0, first: Infinity }]));

  for (const ch of chapters) {
    const cid = Number(ch.chapter_id);
    const mdPath = path.join(resolved, ch.file || `chapters/${String(cid).padStart(3, '0')}.md`);
    if (!existsSync(mdPath)) continue;
    const body = stripFrontmatter(await readFile(mdPath, 'utf8'));

    const excluded = isHuigui ? (name) => (tagExcludes.get(name) || []).includes(cid) : () => false;

    const matchedChars = [];
    for (const c of characters) {
      if (matchesEntityInText(c, body) && !excluded(c.name)) {
        matchedChars.push(c.name);
        const st = charStats.get(c.name);
        st.count += 1;
        if (cid < st.first) st.first = cid;
      }
    }

    const matchedScenes = [];
    for (const s of scenes) {
      if (matchesEntityInText(s, body) && !excluded(s.name)) {
        matchedScenes.push(s.name);
        const st = sceneStats.get(s.name);
        st.count += 1;
        if (cid < st.first) st.first = cid;
      }
    }
    if (isHuigui) {
      for (const name of (HUIGUI_SCENE_TAG_OVERRIDES[cid] || []).map(localize)) {
        if (!scenes.some((s) => s.name === name) || matchedScenes.includes(name)) continue;
        matchedScenes.push(name);
        const st = sceneStats.get(name);
        st.count += 1;
        if (cid < st.first) st.first = cid;
      }
    }

    ch.characters_present = matchedChars;
    ch.locations_present = matchedScenes;
  }

  for (const c of characters) {
    const st = charStats.get(c.name);
    c.appearances = st?.count || 0;
    c.firstChapter = Number.isFinite(st?.first) ? st.first : 1;
  }
  for (const s of scenes) {
    const st = sceneStats.get(s.name);
    s.appearances = st?.count || 0;
    s.firstChapter = Number.isFinite(st?.first) ? st.first : 1;
  }

  characters.sort((a, b) => (b.appearances || 0) - (a.appearances || 0));
  scenes.sort((a, b) => (b.appearances || 0) - (a.appearances || 0));

  await writeJsonAtomic(path.join(resolved, 'characters.json'), characters);
  await writeJsonAtomic(path.join(resolved, 'scenes.json'), scenes);
  await writeJsonAtomic(path.join(resolved, 'chapters.json'), chapters);

  return {
    project: project.id,
    characters: characters.length,
    scenes: scenes.length,
    chapter1: {
      characters: chapters[0]?.characters_present || [],
      locations: chapters[0]?.locations_present || [],
    },
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))) {
  const { values } = parseArgs({
    options: { project: { type: 'string', short: 'p' } },
  });
  if (!values.project) {
    console.error('用法: node webasset/scripts/enrich-drama-entities.mjs --project <drama-project-dir>');
    process.exit(1);
  }
  const summary = await enrichDramaProject(values.project);
  console.log(JSON.stringify(summary, null, 2));
}
