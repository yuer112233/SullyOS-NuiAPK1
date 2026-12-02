/**
 * 集邮社 · 配置层。
 *
 * 设计原则：所有可调数值、文案、画风、时间线、产出路由都集中在这里，
 * 界面只做读取与绑定，禁止在组件里写死任何业务常量。
 * 用户改动落在 StampCollectionData.settings 里（按角色隔离、跟随本地存储）。
 */
import type { StampRarity } from './stampCollection';

// ─── 画风 ───────────────────────────────────────────────────

export type StampArtStyle = 'realistic' | 'otome' | 'anime' | 'watercolor' | 'film';

export interface StampArtStyleOption {
    id: StampArtStyle;
    label: string;
    /** 拼进生图提示词的画风约束。 */
    prompt: string;
    /** 设置面板里的色块。 */
    swatch: string;
}

export const STAMP_ART_STYLES: StampArtStyleOption[] = [
    {
        id: 'realistic',
        label: '写实照片',
        prompt: '写实摄影质感：真实肤色与皮肤纹理，自然光与柔和阴影，浅景深，细节清晰，像手机随手拍下的生活照。',
        swatch: '#c9b7a0',
    },
    {
        id: 'otome',
        label: '乙女厚涂',
        prompt: '乙女游戏厚涂插画：精致五官，柔和的肤色过渡，缎面高光与氛围光斑，色彩温柔而有层次。',
        swatch: '#e3b4b9',
    },
    {
        id: 'anime',
        label: '二次元',
        prompt: '日系二次元插画：干净线稿，通透上色，简洁背景，明亮干净的色调。',
        swatch: '#a9c4e8',
    },
    {
        id: 'watercolor',
        label: '水彩',
        prompt: '水彩画质感：透明水色晕染，边缘柔和留白，淡雅笔触与水彩纸纹理。',
        swatch: '#b7d5c3',
    },
    {
        id: 'film',
        label: '胶片',
        prompt: '胶片摄影：柔和颗粒感，轻微偏色与漏光，复古低对比，自然光氛围。',
        swatch: '#d8c28d',
    },
];

export const stampArtStylePrompt = (style?: StampArtStyle): string =>
    (STAMP_ART_STYLES.find(item => item.id === style) || STAMP_ART_STYLES[0]).prompt;

export const stampArtStyleLabel = (style?: StampArtStyle): string =>
    (STAMP_ART_STYLES.find(item => item.id === style) || STAMP_ART_STYLES[0]).label;

// ─── 时间线 ─────────────────────────────────────────────────

export type StampTimeline = 'now' | 'before_you' | 'just_met' | 'custom';

export interface StampTimelineOption {
    id: StampTimeline;
    label: string;
    hint: string;
}

export const STAMP_TIMELINES: StampTimelineOption[] = [
    { id: 'now', label: '现在', hint: '两人当下的关系与生活状态' },
    { id: 'before_you', label: '认识你之前', hint: 'TA 独自一人的过去，还没有你出现' },
    { id: 'just_met', label: '刚认识那阵子', hint: '刚熟悉、还在试探彼此边界的阶段' },
    { id: 'custom', label: '自定义', hint: '下面写清你要的时间点' },
];

// ─── 概率与保底 ─────────────────────────────────────────────

export const STAMP_RATE: Record<StampRarity, number> = { R: 70, SR: 25, SSR: 5 };

export const STAMP_PITY = {
    /** 累计多少抽保底 SSR。 */
    ssr: 60,
    /** 累计多少抽至少 SR。 */
    sr: 10,
    /** 特殊池（生日 / 纪念日）的 UP 加成：SSR / SR 概率乘算。 */
    upMultiplier: 2.2,
};

// ─── 星级（盖印） ───────────────────────────────────────────

// ─── 视觉（对齐秋秋机：宣纸底 + 墨绿 + 齿孔邮票） ───────────

export const STAMP_PALETTE = {
    paper: '#f3efe4',
    paperDeep: '#eae4d5',
    paperCard: '#fbf8ef',
    ink: '#22312b',
    inkSoft: '#3c4a41',
    line: '#d9d3c3',
    text: '#2f2b24',
    textSub: '#8a8477',
    gold: '#a98a4b',
    navy: '#1c2a3a',
    plum: '#3b2b45',
    brown: '#4a3527',
    danger: '#b04a32',
} as const;

/** 卡池主题色：左侧竖向卡池与中央大邮票共用。 */
export const STAMP_POOL_TONE: Record<string, { bg: string; tag: string }> = {
    daily: { bg: STAMP_PALETTE.navy, tag: '常驻' },
    if: { bg: STAMP_PALETTE.plum, tag: '常驻' },
    theme: { bg: STAMP_PALETTE.brown, tag: '限时' },
    birthday_char: { bg: '#5c4630', tag: '限定' },
    birthday_user: { bg: '#5a3b45', tag: '限定' },
    anniversary: { bg: '#3f4a3a', tag: '纪念' },
};

// ─── 盖印（Lv.1 ~ Lv.10） ───────────────────────────────────

export const STAMP_LEVEL_MAX = 10;
/** 每一级需要盖几枚印。 */
export const STAMP_LEVEL_STEPS = 10;
/** 剧情分段解锁阈值：01 开头 / 02 接着 / 03 后来。 */
export const STAMP_CHAPTER_UNLOCKS = [1, 5, 10];
/** 星级上限（品相）：盖印升满一张，品相 +1。 */
export const STAMP_STAR_MAX = 4;

export interface StampStarTier {
    stars: number;
    label: string;
    costFactor: number;
    affinity: number;
    bond: number;
    sync: number;
}

export const STAMP_STAR_TIERS: StampStarTier[] = [
    { stars: 1, label: '初印', costFactor: 0, affinity: 20, bond: 10, sync: 10 },
    { stars: 2, label: '双印', costFactor: 1, affinity: 45, bond: 25, sync: 20 },
    { stars: 3, label: '三印', costFactor: 1.5, affinity: 75, bond: 45, sync: 35 },
    { stars: 4, label: '满印', costFactor: 2.5, affinity: 110, bond: 70, sync: 55 },
];

export const stampStarTier = (stars: number): StampStarTier =>
    STAMP_STAR_TIERS.find(item => item.stars === stars) || STAMP_STAR_TIERS[0];

/** 盖一枚印消耗的印泥（跟随设置里的基础值）。 */
export const stampInkCost = (unit: number): number => Math.max(0, Math.round(unit));

/** 从当前等级与进度起，盖到满级还需要几枚印。 */
export const stampRemainingStamps = (level: number, progress: number): number =>
    Math.max(0, (STAMP_LEVEL_MAX - level) * STAMP_LEVEL_STEPS - progress);

/** 盖到满级的总印泥消耗。 */
export const stampFullCost = (level: number, progress: number, unit: number): number =>
    stampRemainingStamps(level, progress) * stampInkCost(unit);

/** 属性随盖印等级增长。 */
export const stampLevelStats = (level: number, stars: number): { affinity: number; bond: number; sync: number } => {
    const tier = stampStarTier(Math.max(1, Math.min(STAMP_STAR_MAX, stars)));
    return {
        affinity: tier.affinity + level * 8,
        bond: tier.bond + level * 5,
        sync: tier.sync + level * 4,
    };
};

// ─── 经济（邮资 / 印泥 / 券） ───────────────────────────────

export interface StampEconomy {
    drawSingle: number;
    drawTen: number;
    stampCost: number;
    dailySignIn: number;
    streakStep: number;
    streakCap: number;
    chatMessage: number;
    spaceCheckIn: number;
    letterReceived: number;
    diaryEntry: number;
    inkpadDaily: number;
    inkpadCouple: number;
    inkpadDiary: number;
}

export const STAMP_ECONOMY_DEFAULTS: StampEconomy = {
    drawSingle: 100,
    drawTen: 900,
    stampCost: 2,
    dailySignIn: 60,
    streakStep: 10,
    streakCap: 40,
    chatMessage: 20,
    spaceCheckIn: 20,
    letterReceived: 10,
    diaryEntry: 20,
    inkpadDaily: 2,
    inkpadCouple: 1,
    inkpadDiary: 1,
};

export interface StampEconomyField {
    key: keyof StampEconomy;
    label: string;
    hint: string;
    min: number;
    max: number;
    unit: 'postage' | 'inkpad';
}

/** 设置面板直接遍历这张表渲染，新增产出途径只改这里。 */
export const STAMP_ECONOMY_FIELDS: StampEconomyField[] = [
    { key: 'drawSingle', label: '单抽消耗', hint: '寄一封', min: 0, max: 9999, unit: 'postage' },
    { key: 'drawTen', label: '十连消耗', hint: '寄一版', min: 0, max: 99999, unit: 'postage' },
    { key: 'stampCost', label: '盖一枚印', hint: '基础印泥消耗', min: 0, max: 99, unit: 'inkpad' },
    { key: 'dailySignIn', label: '每日签到', hint: '基础邮资', min: 0, max: 9999, unit: 'postage' },
    { key: 'streakStep', label: '连签加成', hint: '每多一天', min: 0, max: 999, unit: 'postage' },
    { key: 'streakCap', label: '连签加成上限', hint: '封顶', min: 0, max: 9999, unit: 'postage' },
    { key: 'chatMessage', label: '聊天发言', hint: '每轮对话', min: 0, max: 999, unit: 'postage' },
    { key: 'spaceCheckIn', label: '空间打卡', hint: '情侣空间互动', min: 0, max: 999, unit: 'postage' },
    { key: 'letterReceived', label: '收到信件', hint: '收进时刻', min: 0, max: 999, unit: 'postage' },
    { key: 'diaryEntry', label: '交换日记', hint: '当天写过日记', min: 0, max: 999, unit: 'postage' },
    { key: 'inkpadDaily', label: '签到印泥', hint: '每日签到', min: 0, max: 99, unit: 'inkpad' },
    { key: 'inkpadCouple', label: '空间印泥', hint: '情侣空间互动', min: 0, max: 99, unit: 'inkpad' },
    { key: 'inkpadDiary', label: '日记印泥', hint: '交换日记', min: 0, max: 99, unit: 'inkpad' },
];

/** 产出路由的埋点键：外部动作只需上报事件名，数值统一走配置。 */
export type StampEconomyEvent = 'chatMessage' | 'spaceCheckIn' | 'letterReceived' | 'diaryEntry';

// ─── 卡池规则 ───────────────────────────────────────────────

export interface StampPoolRules {
    /** 卡池主题名（整套邮票的标题）。 */
    themeName: string;
    /** 世界观简述。 */
    worldview: string;
    timeline: StampTimeline;
    timelineCustom: string;
    artStyle: StampArtStyle;
}

export const STAMP_RULES_DEFAULTS: StampPoolRules = {
    themeName: '只此一册',
    worldview: '',
    timeline: 'now',
    timelineCustom: '',
    artStyle: 'realistic',
};

// ─── 自动化开关 ─────────────────────────────────────────────

export interface StampAutomation {
    /** 今天的信带他一句话。 */
    dailyLetterLine: boolean;
    /** 抽到就画卡面（默认关）。 */
    autoPaint: boolean;
    /** 信寄进聊天。 */
    letterToChat: boolean;
    /** 剧情里你少开口。 */
    lessUserVoice: boolean;
}

export const STAMP_AUTOMATION_DEFAULTS: StampAutomation = {
    dailyLetterLine: true,
    autoPaint: false,
    letterToChat: false,
    lessUserVoice: false,
};

export interface StampAutomationField {
    key: keyof StampAutomation;
    label: string;
    hint: string;
}

export const STAMP_AUTOMATION_FIELDS: StampAutomationField[] = [
    { key: 'dailyLetterLine', label: '今天的信带他一句话', hint: '每次抽卡附一句 TA 想对你说的话' },
    { key: 'autoPaint', label: '抽到就画卡面', hint: '关闭后卡片保持「还在写…」，可在详情里手动画' },
    { key: 'letterToChat', label: '信寄进聊天', hint: '抽到的信件小纸条同步进私聊消息流' },
    { key: 'lessUserVoice', label: '剧情里你少开口', hint: '剧情以 TA 的视角推进，减少你的台词' },
];

// ─── 汇总 ───────────────────────────────────────────────────

export interface StampSettings {
    version: 1;
    rules: StampPoolRules;
    automation: StampAutomation;
    economy: StampEconomy;
}

export function defaultStampSettings(): StampSettings {
    return {
        version: 1,
        rules: { ...STAMP_RULES_DEFAULTS },
        automation: { ...STAMP_AUTOMATION_DEFAULTS },
        economy: { ...STAMP_ECONOMY_DEFAULTS },
    };
}

export const stampTimelineText = (rules: StampPoolRules): string => {
    if (rules.timeline === 'custom') return rules.timelineCustom.trim();
    return (STAMP_TIMELINES.find(item => item.id === rules.timeline) || STAMP_TIMELINES[0]).hint;
};
