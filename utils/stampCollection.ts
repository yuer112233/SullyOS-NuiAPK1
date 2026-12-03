/**
 * 集邮社 · 数据与生成能力层。
 *
 * 设计约束：
 *  - 所有卡面文字、剧情分支、内心独白、生图提示词都从当前角色 / 用户档案、
 *    近期聊天、情侣空间日期实时生成，本文件不写死任何角色专有名词或固定台词；
 *  - 邮票按角色存 localStorage（`os_stamp_collection_v1:<charId>`），用户空间切换
 *    由 Storage 门面自动隔离；
 *  - 日期与纪念日只从情侣空间读取，不另建一套。
 */
import type {
    APIConfig, CharacterProfile, ImageApiConfig, UserProfile,
} from '../types';
import { AppID } from '../types';
import { ContextBuilder } from './context';
import { injectMemoryPalace } from './memoryPalace/pipeline';
import { extractContent, safeFetchJson } from './safeApi';
import { resolveDialogueApi } from './characterApi';
import { normalizeLlmBaseUrl } from './llmEndpoint';
import { DB } from './db';
import { getLocalDateKey, parseLocalDateKey } from './localDate';
import { buildCharacterAppearancePrompt, collectAppearanceReferenceImages } from './characterAppearance';
import { generateImageWithApi, isImageApiReady, readStoredImageApiConfig, type GeneratedImage } from './imageApi';
import { daysTogether, type CoupleSpaceData } from './coupleSpace';
import {
    STAMP_ECONOMY_DEFAULTS,
    STAMP_LEVEL_MAX,
    STAMP_LEVEL_STEPS,
    STAMP_PITY,
    STAMP_RATE,
    STAMP_STAR_MAX,
    defaultStampSettings,
    stampArtStylePrompt,
    stampInkCost,
    stampLevelStats,
    stampStarTier,
    stampTimelineText,
    type StampArtStyle,
    type StampSettings,
} from './stampConfig';

// ─── 基础类型 ────────────────────────────────────────────────

export type StampRarity = 'R' | 'SR' | 'SSR';

export type StampPoolId = 'daily' | 'if' | 'theme' | 'birthday_char' | 'birthday_user' | 'anniversary';

export interface StampChoice {
    label: string;
    hint?: string;
}

export interface StampChapter {
    title: string;
    text: string;
    choices: StampChoice[];
    chosen?: string;
    chosenAt?: number;
}

export interface StampFinale {
    title: string;
    text: string;
    imagePrompt?: string;
    imageRef?: string;
    createdAt: number;
}

export interface StampHisPov {
    summary: string;
    beats: Array<{ title: string; inner: string }>;
}

export interface StampCard {
    id: string;
    poolId: StampPoolId;
    poolName: string;
    rarity: StampRarity;
    title: string;
    subtitle: string;
    caption: string;
    /** R = 微日记；SR = 小故事；SSR 为空（内容在 chapters / finale）。 */
    text: string;
    textKind: 'diary' | 'story' | 'none';
    imageRef?: string;
    imagePrompt: string;
    createdAt: number;
    level: number;
    chapters: StampChapter[];
    finale?: StampFinale;
    hisPov?: StampHisPov;
    hisPovGeneratedAt?: number;
    worldline?: string;
    theme?: string;
    birthdayFor?: 'char' | 'user';
    anniversaryTitle?: string;
    anniversaryDate?: string;
    /** 抽到重复邮票时记录原卡 id，便于界面展示。 */
    duplicateOf?: string;
    /** 盖印星级 1~4。 */
    stars: number;
    /** 盖印等级 1~10。 */
    stampLevel: number;
    /** 当前等级内已盖枚数 0~9。 */
    stampProgress: number;
    /** 文本生成状态：抽卡先秒出骨架，文字由后台队列补。 */
    status: StampCardStatus;
    /** 卡面生图状态。 */
    imageStatus: StampImageStatus;
    /** 最近一次失败原因，便于详情里重试提示。 */
    error?: string;
    /** TA 附在信里的一句话（「今天的信带他一句话」）。 */
    letterLine?: string;
    /** 02/03 段的预生成状态（抽卡后由全局后台队列补写）。 */
    chapterStatus?: StampChapterStatus;
}

export type StampChapterStatus = 'pending' | 'writing' | 'done' | 'failed';

export type StampCardStatus = 'writing' | 'ready' | 'failed';
export type StampImageStatus = 'off' | 'pending' | 'painting' | 'done' | 'failed';


export interface StampCollectionData {
    version: 1;
    postage: number;
    inkpad: number;
    /** 单抽券 / 十连券。 */
    tickets: { single: number; ten: number };
    lastSignInDate?: string;
    streak: number;
    /** 每日一次性奖励的领取记录：claimKey -> YYYY-MM-DD。 */
    claims: Record<string, string>;
    pulls: Record<StampPoolId, number>;
    /** 距离上一次 SSR / SR 的抽数，用于保底。 */
    pitySsr: number;
    pitySr: number;
    cards: StampCard[];
    worldlines: string[];
    themes: string[];
    birthdays: { char?: string; user?: string };
    /** 卡池规则、自动化开关与产出路由；全部可在设置里改。 */
    settings: StampSettings;
}

// ─── 常量与元数据 ────────────────────────────────────────────

export const STAMP_STORAGE_PREFIX = 'os_stamp_collection_v1:';
/** 兼容旧引用；实际数值以 settings.economy 为准。 */
export const STAMP_DRAW_COST = STAMP_ECONOMY_DEFAULTS.drawSingle;
export const STAMP_TEN_DRAW_COST = STAMP_ECONOMY_DEFAULTS.drawTen;
export const STAMP_MAX_CARD_LEVEL = 5;
export const STAMP_DAILY_POSTAGE = STAMP_ECONOMY_DEFAULTS.dailySignIn;
export const STAMP_DAILY_INKPAD = STAMP_ECONOMY_DEFAULTS.inkpadDaily;
export const STAMP_MAX_STARS = STAMP_STAR_MAX;

export const STAMP_RARITY_META: Record<StampRarity, {
    label: string;
    order: number;
    tone: string;
    ring: string;
    duplicateInkpad: number;
    blurb: string;
}> = {
    R: { label: 'R', order: 1, tone: '#a9744f', ring: 'rgba(169,116,79,0.45)', duplicateInkpad: 1, blurb: '单人日常碎影' },
    SR: { label: 'SR', order: 2, tone: '#5d7fa8', ring: 'rgba(93,127,168,0.45)', duplicateInkpad: 3, blurb: '双人互动片段' },
    SSR: { label: 'SSR', order: 3, tone: '#b6862c', ring: 'rgba(182,134,44,0.5)', duplicateInkpad: 6, blurb: '多分支剧情 · 满级双视角' },
};

export const STAMP_POOL_META: Array<{
    id: StampPoolId;
    name: string;
    short: string;
    blurb: string;
    duo: boolean;
}> = [
    { id: 'daily', name: '日常池', short: '日常', blurb: 'TA 独处或生活里的一个瞬间', duo: false },
    { id: 'if', name: 'IF 世界线', short: 'IF', blurb: '把 TA 放进平行时空的另一种可能', duo: false },
    { id: 'theme', name: '限时主题池', short: '主题', blurb: '节日、季节与换装主题限定', duo: false },
    { id: 'birthday_char', name: '角色生日池', short: 'TA 生日', blurb: '生日前 14 天自动开启', duo: false },
    { id: 'birthday_user', name: '你的生日池', short: '你的生日', blurb: '生日前 14 天自动开启 · 双人同框庆生', duo: true },
    { id: 'anniversary', name: '纪念日池', short: '纪念日', blurb: '跟随情侣空间的日期自动解锁', duo: true },
];

/** 卡面里是否必须有两个人：专属双人池恒定双人；世界线 / 主题池的 SR、SSR 双人。 */
export function stampCardIsDuo(poolId: StampPoolId, rarity: StampRarity): boolean {
    const meta = STAMP_POOL_META.find(item => item.id === poolId);
    if (meta?.duo) return true;
    return (poolId === 'if' || poolId === 'theme') && rarity !== 'R';
}

export const DEFAULT_WORLDLINES = ['古风', '赛博', '校园', '民国', '星际', '童话', '末日废土'];
export const DEFAULT_THEMES = ['春日', '盛夏', '深秋', '初雪', '花火大会', '雨夜', '海边', '节日限定'];

export const stampPoolName = (poolId: StampPoolId): string =>
    STAMP_POOL_META.find(item => item.id === poolId)?.name || '邮票';

export const levelUpCost = (level: number): number => {
    const table = [0, 2, 3, 4, 6, 0];
    return table[Math.max(0, Math.min(table.length - 1, Math.round(level)))] || 0;
};

// ─── 存取 ───────────────────────────────────────────────────

const textValue = (value: unknown): string | undefined =>
    typeof value === 'string' && value.trim() ? value.trim() : undefined;

const uniqueStrings = (value: unknown): string[] => Array.isArray(value)
    ? Array.from(new Set(value.map(item => typeof item === 'string' ? item.trim() : '').filter(Boolean)))
    : [];

const newId = (prefix: string) => `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

const clampInt = (value: unknown, fallback: number, min: number, max: number): number => {
    const number = typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : fallback;
    return Math.max(min, Math.min(max, number));
};

const emptyPulls = (): Record<StampPoolId, number> => ({
    daily: 0, if: 0, theme: 0, birthday_char: 0, birthday_user: 0, anniversary: 0,
});

const profileBirthday = (profile: CharacterProfile | UserProfile | null | undefined): string | undefined => {
    // 档案本身暂无公开生日字段；保留对未来字段的兼容，用户在集邮社里补填的日期会覆盖它。
    const raw = (profile as unknown as { birthday?: unknown; birthDate?: unknown })?.birthday
        ?? (profile as unknown as { birthDate?: unknown })?.birthDate;
    return /^\d{4}-\d{2}-\d{2}$/.test(String(raw || '')) ? String(raw) : undefined;
};

export function emptyStampCollection(
    char?: CharacterProfile | null,
    user?: UserProfile | null,
): StampCollectionData {
    return {
        version: 1,
        postage: STAMP_DAILY_POSTAGE,
        inkpad: STAMP_DAILY_INKPAD,
        tickets: { single: 0, ten: 0 },
        streak: 0,
        claims: {},
        pulls: emptyPulls(),
        pitySsr: 0,
        pitySr: 0,
        cards: [],
        worldlines: [...DEFAULT_WORLDLINES],
        themes: [...DEFAULT_THEMES],
        birthdays: {
            char: profileBirthday(char),
            user: profileBirthday(user),
        },
        settings: defaultStampSettings(),
    };
}

function normalizeChoice(raw: unknown): StampChoice | null {
    if (typeof raw === 'string') {
        const label = raw.trim().slice(0, 60);
        return label ? { label } : null;
    }
    if (!raw || typeof raw !== 'object') return null;
    const source = raw as Record<string, unknown>;
    const label = String(source.label || source.text || '').trim().slice(0, 60);
    if (!label) return null;
    const hint = String(source.hint || source.intent || '').trim().slice(0, 100);
    return hint ? { label, hint } : { label };
}

function normalizeChapter(raw: unknown): StampChapter | null {
    if (!raw || typeof raw !== 'object') return null;
    const source = raw as Record<string, unknown>;
    const text = String(source.text || '').trim();
    if (!text) return null;
    const choices = Array.isArray(source.choices)
        ? source.choices.map(normalizeChoice).filter((item): item is StampChoice => !!item).slice(0, 3)
        : [];
    return {
        title: String(source.title || '未命名章节').trim().slice(0, 40) || '未命名章节',
        text: text.slice(0, 2000),
        choices,
        chosen: textValue(source.chosen)?.slice(0, 60),
        chosenAt: typeof source.chosenAt === 'number' ? source.chosenAt : undefined,
    };
}

function normalizeCard(raw: unknown): StampCard | null {
    if (!raw || typeof raw !== 'object') return null;
    const source = raw as Record<string, unknown>;
    const rarity = source.rarity === 'SSR' || source.rarity === 'SR' ? source.rarity : 'R';
    const poolId = STAMP_POOL_META.some(item => item.id === source.poolId)
        ? source.poolId as StampPoolId
        : 'daily';
    const chapters = Array.isArray(source.chapters)
        ? source.chapters.map(normalizeChapter).filter((item): item is StampChapter => !!item).slice(0, STAMP_MAX_CARD_LEVEL)
        : [];
    const finaleRaw = source.finale && typeof source.finale === 'object'
        ? source.finale as Record<string, unknown>
        : null;
    const finaleText = finaleRaw ? String(finaleRaw.text || '').trim() : '';
    const hisPovRaw = source.hisPov && typeof source.hisPov === 'object'
        ? source.hisPov as Record<string, unknown>
        : null;
    const hisPovSummary = hisPovRaw ? String(hisPovRaw.summary || '').trim() : '';
    const beats = hisPovRaw && Array.isArray(hisPovRaw.beats)
        ? hisPovRaw.beats
            .map(item => {
                if (!item || typeof item !== 'object') return null;
                const beat = item as Record<string, unknown>;
                const inner = String(beat.inner || '').trim();
                if (!inner) return null;
                return { title: String(beat.title || '').trim().slice(0, 40), inner: inner.slice(0, 1200) };
            })
            .filter((item): item is { title: string; inner: string } => !!item)
            .slice(0, 12)
        : [];
    return {
        id: String(source.id || newId('stamp')),
        poolId,
        poolName: String(source.poolName || stampPoolName(poolId)).trim().slice(0, 20),
        rarity,
        title: String(source.title || '未命名邮票').trim().slice(0, 40) || '未命名邮票',
        subtitle: String(source.subtitle || '').trim().slice(0, 80),
        caption: String(source.caption || '').trim().slice(0, 300),
        text: String(source.text || '').trim().slice(0, 2000),
        textKind: source.textKind === 'diary' || source.textKind === 'story' ? source.textKind : 'none',
        imageRef: textValue(source.imageRef),
        imagePrompt: String(source.imagePrompt || '').trim().slice(0, 4000),
        createdAt: typeof source.createdAt === 'number' ? source.createdAt : Date.now(),
        level: rarity === 'SSR'
            ? clampInt(source.level, 1, 1, STAMP_MAX_CARD_LEVEL)
            : 1,
        chapters,
        finale: finaleText ? {
            title: String(finaleRaw?.title || '结局').trim().slice(0, 40) || '结局',
            text: finaleText.slice(0, 3000),
            imagePrompt: textValue(finaleRaw?.imagePrompt)?.slice(0, 4000),
            imageRef: textValue(finaleRaw?.imageRef),
            createdAt: typeof finaleRaw?.createdAt === 'number' ? finaleRaw.createdAt : Date.now(),
        } : undefined,
        hisPov: hisPovSummary ? { summary: hisPovSummary.slice(0, 2000), beats } : undefined,
        hisPovGeneratedAt: typeof source.hisPovGeneratedAt === 'number' ? source.hisPovGeneratedAt : undefined,
        worldline: textValue(source.worldline)?.slice(0, 30),
        theme: textValue(source.theme)?.slice(0, 30),
        birthdayFor: source.birthdayFor === 'char' || source.birthdayFor === 'user' ? source.birthdayFor : undefined,
        anniversaryTitle: textValue(source.anniversaryTitle)?.slice(0, 40),
        anniversaryDate: /^\d{4}-\d{2}-\d{2}$/.test(String(source.anniversaryDate || ''))
            ? String(source.anniversaryDate)
            : undefined,
        duplicateOf: textValue(source.duplicateOf),
        stars: clampInt(source.stars, 1, 1, STAMP_STAR_MAX),
        stampLevel: clampInt(source.stampLevel, 1, 1, STAMP_LEVEL_MAX),
        stampProgress: clampInt(source.stampProgress, 0, 0, STAMP_LEVEL_STEPS - 1),
        status: source.status === 'writing' || source.status === 'failed' ? source.status : 'ready',
        imageStatus: source.imageStatus === 'pending' || source.imageStatus === 'painting'
            || source.imageStatus === 'failed' || source.imageStatus === 'off'
            ? source.imageStatus
            : (textValue(source.imageRef) ? 'done' : 'off'),
        error: textValue(source.error)?.slice(0, 300),
        letterLine: textValue(source.letterLine)?.slice(0, 120),
        chapterStatus: source.chapterStatus === 'writing' || source.chapterStatus === 'done' || source.chapterStatus === 'failed'
            ? source.chapterStatus
            // 旧卡片没有这个字段：视为已完成，不做历史批量补写，避免一次性打爆接口。
            : 'done',
    };
}

const numberOr = (value: unknown, fallback: number, min: number, max: number): number =>
    typeof value === 'number' && Number.isFinite(value) ? Math.max(min, Math.min(max, Math.round(value))) : fallback;

function normalizeSettings(raw: unknown): StampSettings {
    const base = defaultStampSettings();
    if (!raw || typeof raw !== 'object') return base;
    const source = raw as Record<string, any>;
    const rules = source.rules && typeof source.rules === 'object' ? source.rules : {};
    const automation = source.automation && typeof source.automation === 'object' ? source.automation : {};
    const economy = source.economy && typeof source.economy === 'object' ? source.economy : {};
    const pickBool = (value: unknown, fallback: boolean) => typeof value === 'boolean' ? value : fallback;
    const economyNext = { ...base.economy };
    for (const key of Object.keys(economyNext) as Array<keyof typeof economyNext>) {
        economyNext[key] = numberOr(economy[key], base.economy[key], 0, 999999);
    }
    return {
        version: 1,
        rules: {
            themeName: textValue(rules.themeName)?.slice(0, 30) || base.rules.themeName,
            worldview: typeof rules.worldview === 'string' ? rules.worldview.slice(0, 1200) : base.rules.worldview,
            timeline: ['now', 'before_you', 'just_met', 'custom'].includes(rules.timeline)
                ? rules.timeline
                : base.rules.timeline,
            timelineCustom: typeof rules.timelineCustom === 'string' ? rules.timelineCustom.slice(0, 300) : '',
            artStyle: ['realistic', 'otome', 'anime', 'watercolor', 'film'].includes(rules.artStyle)
                ? rules.artStyle
                : base.rules.artStyle,
        },
        automation: {
            dailyLetterLine: pickBool(automation.dailyLetterLine, base.automation.dailyLetterLine),
            autoPaint: pickBool(automation.autoPaint, base.automation.autoPaint),
            letterToChat: pickBool(automation.letterToChat, base.automation.letterToChat),
            lessUserVoice: pickBool(automation.lessUserVoice, base.automation.lessUserVoice),
        },
        economy: economyNext,
    };
}

function normalizeData(raw: unknown, char?: CharacterProfile | null, user?: UserProfile | null): StampCollectionData {
    const source = (raw && typeof raw === 'object' ? raw : {}) as Partial<StampCollectionData>;
    const base = emptyStampCollection(char, user);
    const birthdays = source.birthdays && typeof source.birthdays === 'object' ? source.birthdays : {};
    const birthdayChar = /^\d{4}-\d{2}-\d{2}$/.test(String((birthdays as Record<string, unknown>).char || ''))
        ? String((birthdays as Record<string, unknown>).char)
        : base.birthdays.char;
    const birthdayUser = /^\d{4}-\d{2}-\d{2}$/.test(String((birthdays as Record<string, unknown>).user || ''))
        ? String((birthdays as Record<string, unknown>).user)
        : base.birthdays.user;
    const pulls = source.pulls && typeof source.pulls === 'object' ? source.pulls : {};
    return {
        version: 1,
        postage: clampInt(source.postage, base.postage, 0, 999999),
        inkpad: clampInt(source.inkpad, base.inkpad, 0, 99999),
        tickets: {
            single: clampInt((source.tickets as any)?.single, 0, 0, 9999),
            ten: clampInt((source.tickets as any)?.ten, 0, 0, 9999),
        },
        lastSignInDate: /^\d{4}-\d{2}-\d{2}$/.test(String(source.lastSignInDate || ''))
            ? String(source.lastSignInDate)
            : undefined,
        streak: clampInt(source.streak, 0, 0, 9999),
        claims: source.claims && typeof source.claims === 'object'
            ? Object.fromEntries(Object.entries(source.claims)
                .filter(([, value]) => /^\d{4}-\d{2}-\d{2}$/.test(String(value || '')))
                .map(([key, value]) => [key, String(value)]))
            : {},
        pulls: {
            daily: clampInt((pulls as Record<string, unknown>).daily, 0, 0, 999999),
            if: clampInt((pulls as Record<string, unknown>).if, 0, 0, 999999),
            theme: clampInt((pulls as Record<string, unknown>).theme, 0, 0, 999999),
            birthday_char: clampInt((pulls as Record<string, unknown>).birthday_char, 0, 0, 999999),
            birthday_user: clampInt((pulls as Record<string, unknown>).birthday_user, 0, 0, 999999),
            anniversary: clampInt((pulls as Record<string, unknown>).anniversary, 0, 0, 999999),
        },
        pitySsr: clampInt(source.pitySsr, 0, 0, 9999),
        pitySr: clampInt(source.pitySr, 0, 0, 9999),
        cards: Array.isArray(source.cards)
            ? source.cards.map(normalizeCard).filter((item): item is StampCard => !!item).slice(0, 500)
            : [],
        worldlines: uniqueStrings(source.worldlines).slice(0, 40).length
            ? uniqueStrings(source.worldlines).slice(0, 40)
            : base.worldlines,
        themes: uniqueStrings(source.themes).slice(0, 40).length
            ? uniqueStrings(source.themes).slice(0, 40)
            : base.themes,
        birthdays: { char: birthdayChar, user: birthdayUser },
        settings: normalizeSettings(source.settings),
    };
}

export function loadStampCollection(
    charId: string,
    char?: CharacterProfile | null,
    user?: UserProfile | null,
): StampCollectionData | null {
    try {
        if (typeof localStorage === 'undefined' || !charId) return null;
        const raw = localStorage.getItem(`${STAMP_STORAGE_PREFIX}${charId}`);
        if (!raw) return null;
        return normalizeData(JSON.parse(raw), char, user);
    } catch {
        return null;
    }
}

export function saveStampCollection(charId: string, data: StampCollectionData): void {
    try {
        if (typeof localStorage === 'undefined' || !charId) return;
        localStorage.setItem(`${STAMP_STORAGE_PREFIX}${charId}`, JSON.stringify(data));
    } catch {
        // 配额或隐私模式失败时不打断界面；调用方仍有内存态可用。
    }
}

export function ensureStampCollection(
    char: CharacterProfile,
    user: UserProfile,
): StampCollectionData {
    const stored = loadStampCollection(char.id, char, user);
    if (stored) return stored;
    const data = emptyStampCollection(char, user);
    saveStampCollection(char.id, data);
    return data;
}

// ─── 日期 / 生日 / 纪念日 ───────────────────────────────────

export interface CountdownInfo {
    dateKey: string;
    daysLeft: number;
}

const startOfToday = (now: Date = new Date()): Date =>
    new Date(now.getFullYear(), now.getMonth(), now.getDate());

const calendarDaysBetween = (from: Date, to: Date): number =>
    Math.round((to.getTime() - from.getTime()) / 86_400_000);

export function nextAnnualOccurrence(dateKey: string, now: Date = new Date()): CountdownInfo | null {
    const parsed = parseLocalDateKey(dateKey);
    if (!parsed) return null;
    const today = startOfToday(now);
    const candidate = new Date(today.getFullYear(), parsed.getMonth(), parsed.getDate());
    if (candidate.getTime() < today.getTime()) candidate.setFullYear(today.getFullYear() + 1);
    return {
        dateKey: getLocalDateKey(candidate),
        daysLeft: calendarDaysBetween(today, candidate),
    };
}

export type CoupleAnchorSource = '情侣空间' | '心愿约定';

export interface CoupleAnchor extends CountdownInfo {
    id: string;
    title: string;
    source: CoupleAnchorSource;
    yearly: boolean;
}

/** 只从情侣空间提取日期：相识日（周年 + 相伴里程碑）与还没完成的心愿约定日。 */
export function listCoupleAnchors(couple: CoupleSpaceData | null, now: Date = new Date()): CoupleAnchor[] {
    if (!couple) return [];
    const today = startOfToday(now);
    const anchors: CoupleAnchor[] = [];
    const start = parseLocalDateKey(couple.startDate);
    if (start) {
        const annual = nextAnnualOccurrence(couple.startDate, now);
        if (annual) {
            anchors.push({
                id: 'couple-start-annual',
                title: '相识纪念日',
                source: '情侣空间',
                yearly: true,
                ...annual,
            });
        }
        const together = daysTogether(couple.startDate, now);
        for (const milestone of [100, 365, 520, 1000, 1314, 2000, 3000]) {
            if (milestone <= together) continue;
            if (milestone - together > 14) continue;
            const date = new Date(start);
            date.setDate(date.getDate() + milestone - 1);
            const daysLeft = calendarDaysBetween(today, date);
            if (daysLeft < 0 || daysLeft > 14) continue;
            anchors.push({
                id: `couple-milestone-${milestone}`,
                title: `相伴第 ${milestone} 天`,
                source: '情侣空间',
                yearly: false,
                dateKey: getLocalDateKey(date),
                daysLeft,
            });
        }
    }
    for (const wish of couple.wishes || []) {
        if (wish.done || !wish.dueDate) continue;
        const due = parseLocalDateKey(wish.dueDate);
        if (!due) continue;
        const daysLeft = calendarDaysBetween(today, due);
        if (daysLeft < 0 || daysLeft > 14) continue;
        anchors.push({
            id: `couple-wish-${wish.id}`,
            title: wish.title,
            source: '心愿约定',
            yearly: false,
            dateKey: wish.dueDate,
            daysLeft,
        });
    }
    return anchors.sort((a, b) => a.daysLeft - b.daysLeft);
}

export interface StampPoolStatus {
    id: StampPoolId;
    available: boolean;
    reason: string;
    daysLeft?: number;
    dateKey?: string;
    title?: string;
    birthdayFor?: 'char' | 'user';
}

export function getStampPoolStatuses(
    data: StampCollectionData,
    couple: CoupleSpaceData | null,
    now: Date = new Date(),
): StampPoolStatus[] {
    const charBirthday = data.birthdays.char ? nextAnnualOccurrence(data.birthdays.char, now) : null;
    const userBirthday = data.birthdays.user ? nextAnnualOccurrence(data.birthdays.user, now) : null;
    const nearAnchors = listCoupleAnchors(couple, now);
    const nearAnchor = nearAnchors[0];

    return STAMP_POOL_META.map(meta => {
        if (meta.id === 'daily' || meta.id === 'if' || meta.id === 'theme') {
            return { id: meta.id, available: true, reason: meta.blurb };
        }
        if (meta.id === 'birthday_char') {
            if (!charBirthday) {
                return { id: meta.id, available: false, reason: '还没有填写 TA 的生日' };
            }
            const available = charBirthday.daysLeft <= 14;
            return {
                id: meta.id,
                available,
                daysLeft: charBirthday.daysLeft,
                dateKey: charBirthday.dateKey,
                birthdayFor: 'char',
                reason: available
                    ? (charBirthday.daysLeft === 0 ? '今天就是 TA 的生日' : `距离 TA 的生日还有 ${charBirthday.daysLeft} 天`)
                    : `生日前 14 天开启 · 还有 ${charBirthday.daysLeft} 天`,
            };
        }
        if (meta.id === 'birthday_user') {
            if (!userBirthday) {
                return { id: meta.id, available: false, reason: '还没有填写你的生日' };
            }
            const available = userBirthday.daysLeft <= 14;
            return {
                id: meta.id,
                available,
                daysLeft: userBirthday.daysLeft,
                dateKey: userBirthday.dateKey,
                birthdayFor: 'user',
                reason: available
                    ? (userBirthday.daysLeft === 0 ? '今天就是你的生日' : `距离你的生日还有 ${userBirthday.daysLeft} 天`)
                    : `生日前 14 天开启 · 还有 ${userBirthday.daysLeft} 天`,
            };
        }
        if (!nearAnchor) {
            return { id: meta.id, available: false, reason: '情侣空间里还没有临近的纪念日' };
        }
        const near = nearAnchor.daysLeft <= 14;
        return {
            id: meta.id,
            available: near,
            daysLeft: nearAnchor.daysLeft,
            dateKey: nearAnchor.dateKey,
            title: nearAnchor.title,
            reason: near
                ? (nearAnchor.daysLeft === 0 ? `今天就是「${nearAnchor.title}」` : `临近「${nearAnchor.title}」· 还有 ${nearAnchor.daysLeft} 天`)
                : `纪念日前 14 天开启 · 距离「${nearAnchor.title}」还有 ${nearAnchor.daysLeft} 天`,
        };
    });
}

// ─── 资源与领取 ─────────────────────────────────────────────

export type StampClaimKey = 'sign_in' | 'couple' | 'diary';

export interface StampClaimResult {
    ok: boolean;
    message: string;
    postage: number;
    inkpad: number;
}

const claimOnce = (
    data: StampCollectionData,
    key: StampClaimKey,
    today: string,
): boolean => data.claims[key] !== today;

export function hasCoupleInteractionToday(couple: CoupleSpaceData | null, now: Date = new Date()): boolean {
    if (!couple) return false;
    const today = getLocalDateKey(now);
    const isToday = (timestamp: unknown): boolean =>
        typeof timestamp === 'number' && getLocalDateKey(new Date(timestamp)) === today;
    return isToday(couple.statusUpdatedAt)
        || couple.photos.some(photo => isToday(photo.createdAt))
        || couple.mediations.some(item => isToday(item.createdAt))
        || couple.rules.some(rule => isToday(rule.createdAt) || isToday(rule.doneAt))
        || couple.wishes.some(wish => isToday(wish.createdAt) || isToday(wish.doneAt));
}

export function claimSignIn(
    data: StampCollectionData,
    now: Date = new Date(),
): { data: StampCollectionData; result: StampClaimResult } {
    const today = getLocalDateKey(now);
    if (data.lastSignInDate === today) {
        return { data, result: { ok: false, message: '今天已经签到过了', postage: 0, inkpad: 0 } };
    }
    const yesterday = new Date(now);
    yesterday.setDate(yesterday.getDate() - 1);
    const continued = data.lastSignInDate === getLocalDateKey(yesterday);
    const streak = continued ? data.streak + 1 : 1;
    const economy = data.settings.economy;
    const postage = economy.dailySignIn + Math.min(economy.streakCap, (streak - 1) * economy.streakStep);
    const inkpad = economy.inkpadDaily + (streak % 3 === 0 ? 2 : 0);
    return {
        data: {
            ...data,
            postage: data.postage + postage,
            inkpad: data.inkpad + inkpad,
            lastSignInDate: today,
            streak,
        },
        result: {
            ok: true,
            message: `签到成功 · 连续 ${streak} 天`,
            postage,
            inkpad,
        },
    };
}

export function claimCoupleInteraction(
    data: StampCollectionData,
    couple: CoupleSpaceData | null,
    now: Date = new Date(),
): { data: StampCollectionData; result: StampClaimResult } {
    const today = getLocalDateKey(now);
    if (!hasCoupleInteractionToday(couple, now)) {
        return { data, result: { ok: false, message: '今天还没有在情侣空间留下互动', postage: 0, inkpad: 0 } };
    }
    if (!claimOnce(data, 'couple', today)) {
        return { data, result: { ok: false, message: '今天的情侣空间互动奖励已经领过了', postage: 0, inkpad: 0 } };
    }
    const economy = data.settings.economy;
    return {
        data: {
            ...data,
            postage: data.postage + economy.spaceCheckIn,
            inkpad: data.inkpad + economy.inkpadCouple,
            claims: { ...data.claims, couple: today },
        },
        result: { ok: true, message: '情侣空间互动奖励已领取', postage: economy.spaceCheckIn, inkpad: economy.inkpadCouple },
    };
}

export function claimDiaryReward(
    data: StampCollectionData,
    hasDiaryToday: boolean,
    now: Date = new Date(),
): { data: StampCollectionData; result: StampClaimResult } {
    const today = getLocalDateKey(now);
    if (!hasDiaryToday) {
        return { data, result: { ok: false, message: '今天还没有写交换日记', postage: 0, inkpad: 0 } };
    }
    if (!claimOnce(data, 'diary', today)) {
        return { data, result: { ok: false, message: '今天的日记奖励已经领过了', postage: 0, inkpad: 0 } };
    }
    const economy = data.settings.economy;
    return {
        data: {
            ...data,
            postage: data.postage + economy.diaryEntry,
            inkpad: data.inkpad + economy.inkpadDiary,
            claims: { ...data.claims, diary: today },
        },
        result: { ok: true, message: '日记奖励已领取', postage: economy.diaryEntry, inkpad: economy.inkpadDiary },
    };
}

export function claimTestSupply(data: StampCollectionData): { data: StampCollectionData; result: StampClaimResult } {
    return {
        data: { ...data, postage: data.postage + 100, inkpad: data.inkpad + 5 },
        result: { ok: true, message: '测试补充已到账', postage: 100, inkpad: 5 },
    };
}

export async function hasDiaryToday(charId: string, now: Date = new Date()): Promise<boolean> {
    try {
        const entries = await DB.getDiariesByCharId(charId);
        const today = getLocalDateKey(now);
        return entries.some(entry => entry?.date === today);
    } catch {
        return false;
    }
}

// ─── 抽卡概率 ───────────────────────────────────────────────

/** 特殊池（生日 / 纪念日）享受 UP：高稀有度权重乘算。 */
export function stampPoolHasUp(poolId: StampPoolId): boolean {
    return poolId === 'birthday_char' || poolId === 'birthday_user' || poolId === 'anniversary';
}

export function rollStampRarity(data: StampCollectionData, up = false): StampRarity {
    if (data.pitySsr >= STAMP_PITY.ssr - 1) return 'SSR';
    if (data.pitySr >= STAMP_PITY.sr - 1) return 'SR';
    let ssr = STAMP_RATE.SSR;
    let sr = STAMP_RATE.SR;
    if (up) {
        ssr *= STAMP_PITY.upMultiplier;
        sr *= STAMP_PITY.upMultiplier;
    }
    const total = STAMP_RATE.R + sr + ssr;
    const roll = Math.random() * total;
    if (roll < ssr) return 'SSR';
    if (roll < ssr + sr) return 'SR';
    return 'R';
}

export function applyStampPull(data: StampCollectionData, rarity: StampRarity): StampCollectionData {
    return {
        ...data,
        pitySsr: rarity === 'SSR' ? 0 : data.pitySsr + 1,
        pitySr: rarity === 'R' ? data.pitySr + 1 : 0,
    };
}

export function findDuplicateStamp(
    data: StampCollectionData,
    candidate: { title: string; rarity: StampRarity; poolId: StampPoolId; worldline?: string; theme?: string },
): StampCard | undefined {
    const title = candidate.title.trim().toLowerCase();
    return data.cards.find(card =>
        card.rarity === candidate.rarity
        && card.poolId === candidate.poolId
        && card.title.trim().toLowerCase() === title
        && (card.worldline || '') === (candidate.worldline || '')
        && (card.theme || '') === (candidate.theme || ''));
}

/** 把抽卡结果合并进数据：重复卡自动转印泥，新卡进册。 */
export function commitStampPull(args: {
    data: StampCollectionData;
    draft: StampDraft;
    imageRef?: string;
    extras: {
        poolId: StampPoolId;
        worldline?: string;
        theme?: string;
        birthdayFor?: 'char' | 'user';
        anniversaryTitle?: string;
        anniversaryDate?: string;
    };
    now?: number;
}): { data: StampCollectionData; card?: StampCard; duplicate?: StampCard; inkpadGain: number } {
    const { draft, imageRef, extras } = args;
    const now = args.now ?? Date.now();
    const pulled = applyStampPull(args.data, draft.rarity);
    const duplicate = findDuplicateStamp(pulled, {
        title: draft.title,
        rarity: draft.rarity,
        poolId: extras.poolId,
        worldline: extras.worldline,
        theme: extras.theme,
    });
    if (duplicate) {
        const inkpadGain = STAMP_RARITY_META[draft.rarity].duplicateInkpad;
        return {
            data: {
                ...pulled,
                inkpad: pulled.inkpad + inkpadGain,
                pulls: { ...pulled.pulls, [extras.poolId]: (pulled.pulls[extras.poolId] || 0) + 1 },
            },
            duplicate,
            inkpadGain,
        };
    }
    const card: StampCard = {
        id: newId('stamp'),
        poolId: extras.poolId,
        poolName: stampPoolName(extras.poolId),
        rarity: draft.rarity,
        title: draft.title,
        subtitle: draft.subtitle,
        caption: draft.caption,
        text: draft.text,
        textKind: draft.textKind,
        imageRef,
        imagePrompt: draft.imagePrompt,
        createdAt: now,
        level: 1,
        chapters: draft.chapter ? [{ ...draft.chapter, choices: draft.chapter.choices }] : [],
        worldline: extras.worldline,
        theme: extras.theme,
        birthdayFor: extras.birthdayFor,
        anniversaryTitle: extras.anniversaryTitle,
        anniversaryDate: extras.anniversaryDate,
        stars: draft.rarity === 'SSR' ? 3 : draft.rarity === 'SR' ? 2 : 1,
        stampLevel: 1,
        stampProgress: 0,
        status: 'ready',
        imageStatus: imageRef ? 'done' : 'off',
    };
    return {
        data: {
            ...pulled,
            cards: [card, ...pulled.cards].slice(0, 500),
            pulls: { ...pulled.pulls, [extras.poolId]: (pulled.pulls[extras.poolId] || 0) + 1 },
        },
        card,
        inkpadGain: 0,
    };
}

// ─── 秒开骨架：抽卡先出卡，文字与卡面交给后台队列 ───────────

export interface StampPlaceholderArgs {
    data: StampCollectionData;
    poolId: StampPoolId;
    rarity: StampRarity;
    extras?: {
        worldline?: string;
        theme?: string;
        birthdayFor?: 'char' | 'user';
        anniversaryTitle?: string;
        anniversaryDate?: string;
    };
    /** 自动画卡面时才把 imageStatus 置为 pending。 */
    autoPaint?: boolean;
    cost: number;
    useTicket?: boolean;
    now?: number;
}

/** 立即落一张占位卡：只做本地计算，不发任何网络请求。 */
export function createStampPlaceholder(args: StampPlaceholderArgs): {
    data: StampCollectionData;
    card: StampCard;
} {
    const now = args.now ?? Date.now();
    const extras = args.extras || {};
    const pulled = applyStampPull(args.data, args.rarity);
    const card: StampCard = {
        id: newId('stamp'),
        poolId: args.poolId,
        poolName: stampPoolName(args.poolId),
        rarity: args.rarity,
        title: args.rarity === 'SSR' ? '正在写这一页…' : '还在写…',
        subtitle: '',
        caption: '',
        text: '',
        textKind: 'none',
        imagePrompt: '',
        createdAt: now,
        level: 1,
        chapters: [],
        worldline: extras.worldline,
        theme: extras.theme,
        birthdayFor: extras.birthdayFor,
        anniversaryTitle: extras.anniversaryTitle,
        anniversaryDate: extras.anniversaryDate,
        stars: args.rarity === 'SSR' ? 3 : args.rarity === 'SR' ? 2 : 1,
        stampLevel: 1,
        stampProgress: 0,
        status: 'writing',
        imageStatus: args.autoPaint ? 'pending' : 'off',
        // 02/03 段在后台预生成，升到解锁等级即可零延迟查看。
        chapterStatus: 'pending',
    };
    return {
        data: {
            ...pulled,
            postage: args.useTicket ? pulled.postage : Math.max(0, pulled.postage - args.cost),
            tickets: args.useTicket
                ? { ...pulled.tickets, single: Math.max(0, pulled.tickets.single - 1) }
                : pulled.tickets,
            cards: [card, ...pulled.cards].slice(0, 500),
            pulls: { ...pulled.pulls, [args.poolId]: (pulled.pulls[args.poolId] || 0) + 1 },
        },
        card,
    };
}

/** 十连：一次性扣费、一次落 10 张骨架。 */
export function createStampBatch(args: {
    data: StampCollectionData;
    poolId: StampPoolId;
    extras?: StampPlaceholderArgs['extras'];
    autoPaint?: boolean;
    cost: number;
    useTicket?: boolean;
    count?: number;
}): { data: StampCollectionData; cards: StampCard[] } {
    const count = args.count ?? 10;
    let working = args.data;
    const cards: StampCard[] = [];
    for (let i = 0; i < count; i += 1) {
        // 十连保底：每十抽至少一张 SR。
        const up = stampPoolHasUp(args.poolId);
        let rarity = rollStampRarity(working, up);
        if (i === count - 1 && !cards.some(card => card.rarity !== 'R')) rarity = 'SR';
        const step = createStampPlaceholder({
            data: working,
            poolId: args.poolId,
            rarity,
            extras: args.extras,
            autoPaint: args.autoPaint,
            cost: 0,
        });
        working = step.data;
        cards.push(step.card);
    }
    return {
        data: {
            ...working,
            postage: args.useTicket ? working.postage : Math.max(0, working.postage - args.cost),
            tickets: args.useTicket
                ? { ...working.tickets, ten: Math.max(0, working.tickets.ten - 1) }
                : working.tickets,
        },
        cards,
    };
}

/** 把后台生成好的文案写回卡片。 */
export function applyStampDraftToCard(card: StampCard, draft: StampDraft, opts?: { letterLine?: string }): StampCard {
    const stars = card.stars || 1;
    return {
        ...card,
        title: draft.title,
        subtitle: draft.subtitle,
        caption: draft.caption,
        text: draft.text,
        textKind: draft.textKind,
        imagePrompt: draft.imagePrompt || card.imagePrompt,
        chapters: draft.chapter
            ? [{ title: draft.chapter.title, text: draft.chapter.text, choices: draft.chapter.choices }]
            : card.chapters,
        level: card.rarity === 'SSR' ? Math.max(1, card.level) : 1,
        stars,
        status: 'ready',
        error: undefined,
        letterLine: opts?.letterLine?.trim().slice(0, 120) || card.letterLine,
    };
}

/** 卡片对应的卡池上下文，后台队列续写时复用。 */
export function cardDrawContext(card: StampCard): StampDrawContext {
    return {
        poolId: card.poolId,
        worldline: card.worldline,
        theme: card.theme,
        birthdayFor: card.birthdayFor,
        anniversaryTitle: card.anniversaryTitle,
        anniversaryDate: card.anniversaryDate,
    };
}

/**
 * 盖印：每盖一枚消耗一份印泥，每级 10 枚。
 * 盖满一级 Lv+1；盖到 Lv.10 时品相加一星。不触碰已生成的文案与剧情。
 */
export function stampCardStamp(args: {
    data: StampCollectionData;
    cardId: string;
    times?: number;
    toMax?: boolean;
}): { data: StampCollectionData; cost: number; stamps: number; leveledUp: boolean } {
    const card = args.data.cards.find(item => item.id === args.cardId);
    if (!card) return { data: args.data, cost: 0, stamps: 0, leveledUp: false };
    const unit = stampInkCost(args.data.settings.economy.stampCost);
    const remaining = Math.max(0, (STAMP_LEVEL_MAX - card.stampLevel) * STAMP_LEVEL_STEPS - card.stampProgress);
    const want = Math.min(remaining, args.toMax ? remaining : Math.max(0, args.times ?? 1));
    if (want <= 0) return { data: args.data, cost: 0, stamps: 0, leveledUp: false };
    const affordable = unit > 0 ? Math.floor(args.data.inkpad / unit) : want;
    const stamps = Math.min(want, affordable);
    if (stamps <= 0) return { data: args.data, cost: 0, stamps: 0, leveledUp: false };

    let level = card.stampLevel;
    let progress = card.stampProgress;
    for (let i = 0; i < stamps; i += 1) {
        if (level >= STAMP_LEVEL_MAX) {
            progress = STAMP_LEVEL_STEPS - 1;
            break;
        }
        progress += 1;
        if (progress >= STAMP_LEVEL_STEPS) {
            level += 1;
            progress = 0;
        }
    }
    const leveledUp = level > card.stampLevel;
    const stars = level >= STAMP_LEVEL_MAX
        ? Math.min(STAMP_STAR_MAX, (card.stars || 1) + (leveledUp ? 1 : 0))
        : card.stars;
    return {
        data: {
            ...args.data,
            inkpad: Math.max(0, args.data.inkpad - stamps * unit),
            cards: args.data.cards.map(item => (item.id === args.cardId
                ? { ...item, stampLevel: level, stampProgress: progress, stars }
                : item)),
        },
        cost: stamps * unit,
        stamps,
        leveledUp,
    };
}

/** 产出路由入口：外部动作只需上报事件名，数值来自设置。 */
export function grantStampEconomy(event: keyof StampSettings['economy'], settings: StampSettings): {
    postage: number;
    inkpad: number;
} {
    const economy = settings.economy;
    switch (event) {
        case 'chatMessage':
            return { postage: economy.chatMessage, inkpad: 0 };
        case 'spaceCheckIn':
            return { postage: economy.spaceCheckIn, inkpad: economy.inkpadCouple };
        case 'letterReceived':
            return { postage: economy.letterReceived, inkpad: 0 };
        case 'diaryEntry':
            return { postage: economy.diaryEntry, inkpad: economy.inkpadDiary };
        default:
            return { postage: 0, inkpad: 0 };
    }
}

// ─── 大模型 ─────────────────────────────────────────────────

interface LlmTurn {
    role: 'user' | 'assistant';
    content: string;
}

async function loadRecentHistory(charId: string): Promise<LlmTurn[]> {
    try {
        const rows = await DB.getRecentMessagesByCharId(charId, 18, true);
        return rows
            .filter(row => (row.role === 'user' || row.role === 'assistant')
                && typeof row.content === 'string'
                && row.content.trim()
                && !row.content.startsWith('data:')
                && !row.content.startsWith('blobref:')
                && !row.content.startsWith('['))
            .slice(-12)
            .map(row => ({
                role: row.role as 'user' | 'assistant',
                content: String(row.content).replace(/\s+/g, ' ').slice(0, 500),
            }));
    } catch {
        return [];
    }
}

async function callStampLlm(args: {
    char: CharacterProfile;
    user: UserProfile;
    api: APIConfig;
    purpose: string;
    instructions: string;
    task: string;
    maxTokens?: number;
}): Promise<string> {
    const { char, user } = args;
    const api = resolveDialogueApi(args.api, char);
    const base = normalizeLlmBaseUrl(api.baseUrl, api.apiType);
    if (!base || !String(api.model || '').trim()) {
        throw new Error('还没有可用的对话模型：请先到设置里配置对话 API');
    }

    const working = { ...char };
    try {
        await injectMemoryPalace(working, [], `${char.name} ${user.name} ${args.purpose}`, user.name);
    } catch {
        // 向量库未配置 / 失败时不阻塞生成。
    }

    const history = await loadRecentHistory(char.id);
    const messages = await ContextBuilder.buildCharacterRequest(
        { char: working, user, instructions: args.instructions, scene: 'apps.stamp' },
        [...history, { role: 'user', content: args.task }],
    );

    const data = await safeFetchJson(`${base}/chat/completions`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            ...(api.apiKey ? { Authorization: `Bearer ${api.apiKey}` } : {}),
        },
        body: JSON.stringify({
            model: api.model,
            messages,
            temperature: typeof api.temperature === 'number' ? api.temperature : 0.95,
            max_tokens: args.maxTokens || 1600,
            stream: false,
        }),
    }, 0, 120_000, {
        appId: AppID.StampCollection,
        appName: '集邮社',
        charId: char.id,
        charName: char.name,
        purpose: args.purpose,
    });

    const text = extractContent(data).trim();
    if (!text) throw new Error('模型没有返回内容，请稍后再试');
    return text;
}

function parseJsonLoose<T>(raw: string): T | null {
    const fence = raw.match(/```(?:json)?\s*([\s\S]*?)```/);
    const text = (fence ? fence[1] : raw).trim();
    const attempt = (value: string): T | null => {
        try { return JSON.parse(value) as T; } catch { return null; }
    };
    const direct = attempt(text);
    if (direct) return direct;
    for (const [open, close] of [['{', '}'], ['[', ']']] as const) {
        const start = text.indexOf(open);
        const end = text.lastIndexOf(close);
        if (start >= 0 && end > start) {
            const parsed = attempt(text.slice(start, end + 1));
            if (parsed) return parsed;
        }
    }
    return null;
}

const asText = (value: unknown, max: number): string =>
    typeof value === 'string' ? value.trim().slice(0, max) : '';

const normalizeChoices = (value: unknown): StampChoice[] => Array.isArray(value)
    ? value.map(normalizeChoice).filter((item): item is StampChoice => !!item).slice(0, 3)
    : [];

// ─── 生成任务 ───────────────────────────────────────────────

export interface StampDraft {
    rarity: StampRarity;
    title: string;
    subtitle: string;
    caption: string;
    text: string;
    textKind: 'diary' | 'story' | 'none';
    imagePrompt: string;
    /** 「今天的信带他一句话」开启时，TA 想对你说的一句。 */
    letterLine?: string;
    chapter?: {
        title: string;
        text: string;
        choices: StampChoice[];
    };
}

export interface StampDrawContext {
    poolId: StampPoolId;
    worldline?: string;
    theme?: string;
    birthdayFor?: 'char' | 'user';
    anniversaryTitle?: string;
    anniversaryDate?: string;
    couple?: CoupleSpaceData | null;
    coupleAnchorText?: string;
}

const commonStampRules = (char: CharacterProfile, user: UserProfile): string =>
    `你是一位私人纪念邮票策展人，正在为「${char.name}」和「${user.name}」制作一套只属于他们的复古集邮册。`
    + '所有文字必须从两人的角色设定、用户档案、近期聊天记忆、各自所处的世界观与纪念日里自然生长出来。'
    + '禁止套用与两人设定无关的固定台词、作品名、品牌名或任何通用网文桥段；不要出现第三人称旁白式的作者解释。'
    + '画面描述里不要出现文字、水印、边框、邮票齿孔或 UI 元素，这些由应用自己渲染。'
    + '只输出一个 JSON 对象，不要 Markdown 代码块，不要解释。';

function poolInstruction(args: {
    char: CharacterProfile;
    user: UserProfile;
    context: StampDrawContext;
}): string {
    const { char, user, context } = args;
    const coupleBits: string[] = [];
    if (context.couple?.startDate) {
        coupleBits.push(`情侣空间记录的相识日是 ${context.couple.startDate}，到今天已经相伴 ${daysTogether(context.couple.startDate)} 天。`);
    }
    if (context.couple?.secretCode) coupleBits.push(`两人有专属暗号「${context.couple.secretCode}」。`);
    if (context.couple?.plaque) coupleBits.push(`纪念铭牌上写着「${context.couple.plaque}」。`);
    if (context.coupleAnchorText) coupleBits.push(context.coupleAnchorText);

    switch (context.poolId) {
        case 'if':
            return `卡池：IF 世界线「${context.worldline || '未知世界线'}」。`
                + `在不改变「${char.name}」性格内核与两人关系的前提下，把 TA 放进这个世界线的具体场景里；`
                + '服饰、道具、环境都要符合这个世界线，但不能写成空泛的世界观介绍。';
        case 'theme':
            return `卡池：限时主题「${context.theme || '季节限定'}」。`
                + `为「${char.name}」匹配该主题的服饰、光线、场景与氛围；主题元素要真的出现在画面和故事里。`;
        case 'birthday_char':
            return `卡池：角色生日池。生日属于「${char.name}」，日期是 ${context.coupleAnchorText || context.anniversaryDate || '临近的生日'}。`
                + `生成单人庆生画面与故事，可以出现蛋糕、礼物、蜡烛等，但不要写死现实品牌或与设定无关的习俗。`;
        case 'birthday_user':
            return `卡池：用户生日池。生日属于「${user.name}」，日期是 ${context.coupleAnchorText || context.anniversaryDate || '临近的生日'}。`
                + '必须生成双人同框的庆生画面与故事：两个人都要在画面里，互动要具体，不要只写一个人的独白。';
        case 'anniversary':
            return `卡池：纪念日池。纪念日「${context.anniversaryTitle || '纪念日'}」来自情侣空间，日期是 ${context.anniversaryDate || '临近的日期'}。`
                + `必须生成双人同框的纪念画面与故事，把 ${coupleBits.join('') || '两人共同经历过的时间'} 自然写进去。`;
        case 'daily':
        default:
            return '卡池：日常池。选取「' + char.name + '」独处时一个具体、微小的日常瞬间：正在做什么、身边有什么、光线如何、心里掠过了什么。'
                + `画面里只能有「${char.name}」一个人，不要出现「${user.name}」或其他人物。`
                + (coupleBits.length ? `可以参考：${coupleBits.join('')}` : '');
    }
}

export async function generateStampDraft(args: {
    char: CharacterProfile;
    user: UserProfile;
    api: APIConfig;
    rarity: StampRarity;
    context: StampDrawContext;
    settings?: StampSettings;
}): Promise<StampDraft> {
    const { char, user, rarity, context } = args;
    const pool = poolInstruction({ char, user, context });
    const rules = args.settings?.rules;
    const settingBits: string[] = [];
    if (rules?.themeName?.trim()) settingBits.push(`整套邮票的主题名是「${rules.themeName.trim()}」，所有卡面都要贴合这个主题。`);
    if (rules?.worldview?.trim()) settingBits.push(`世界观设定：${rules.worldview.trim().slice(0, 800)}`);
    const timeline = rules ? stampTimelineText(rules) : '';
    if (timeline) settingBits.push(`故事所处的时间线：${timeline}。`);
    settingBits.push(`画面画风：${stampArtStylePrompt(rules?.artStyle)}`);
    if (args.settings?.automation?.lessUserVoice) {
        settingBits.push(`叙述以「${char.name}」的视角推进，尽量少写「${user.name}」的台词，不要替用户决定反应。`);
    }
    const wantLetterLine = args.settings?.automation?.dailyLetterLine !== false;
    if (wantLetterLine) {
        settingBits.push(`额外返回 letterLine 字段：${char.name} 想对 ${user.name} 说的一句口吻自然的话，8-24 字，不要旁白。`);
    }
    const rarityRules = rarity === 'R'
        ? '稀有度 R（单人日常碎影）：文字是一段 TA 独自一人时的状态描写或微日记。'
            + '返回字段：title（4-10 字）、subtitle（一句副标题）、caption（30-60 字，像邮票背面的短注）、'
            + 'text（120-220 字微日记，第一人称或贴近角色的第三人称）、imagePrompt（具体的单人画面描述）。'
        : rarity === 'SR'
            ? '稀有度 SR（双人互动片段）：文字是一段两人之间发生的小故事，结合近期聊天记忆里的语气与细节。'
                + '返回字段：title（4-10 字）、subtitle（一句副标题）、caption（30-60 字）、'
                + 'text（200-350 字小故事）、imagePrompt（双人互动构图或带对方存在感的单人视角特写）。'
            : '稀有度 SSR（多分支交互剧情）：这是第一幕，要在关键节点停下来让用户回应。'
                + '返回字段：title（4-10 字）、subtitle（一句副标题）、caption（30-60 字）、'
                + 'chapterTitle（4-12 字）、chapterText（400-650 字，第二人称或贴近角色的叙述，结尾停在需要回应的节点）、'
                + 'choices（2-3 个对象，每个含 label 与 hint，label 是用户可点的回应，hint 是这句回应背后的态度）、'
                + 'imagePrompt（与这一幕对应的画面描述；是否为双人由卡池决定）。';

    const instructions = `${commonStampRules(char, user)}\n${pool}\n${settingBits.join('\n')}\n${rarityRules}`;
    const task = `请为「${char.name}」和「${user.name}」抽一张 ${rarity} 邮票。`
        + `卡池：${stampPoolName(context.poolId)}。`
        + (context.worldline ? `世界线：${context.worldline}。` : '')
        + (context.theme ? `主题：${context.theme}。` : '')
        + (context.anniversaryTitle ? `纪念日：${context.anniversaryTitle}（${context.anniversaryDate || ''}）。` : '')
        + '只输出 JSON 对象。';

    const raw = await callStampLlm({
        char,
        user,
        api: args.api,
        purpose: `抽${rarity}邮票`,
        instructions,
        task,
        maxTokens: rarity === 'SSR' ? 2200 : 1500,
    });
    const parsed = parseJsonLoose<Record<string, unknown>>(raw);
    if (!parsed) throw new Error('模型返回的内容不是可用格式，请再抽一次');

    const title = asText(parsed.title, 30) || '未命名邮票';
    const subtitle = asText(parsed.subtitle, 80);
    const caption = asText(parsed.caption, 300);
    const imagePrompt = asText(parsed.imagePrompt, 3500)
        || `${title}。${caption}。${asText(parsed.text, 500)}`;
    if (!imagePrompt) throw new Error('模型没有给出画面描述，请再抽一次');

    if (rarity === 'SSR') {
        const chapterText = asText(parsed.chapterText, 3000) || asText(parsed.text, 3000);
        if (!chapterText) throw new Error('模型没有写出第一幕，请再抽一次');
        const choices = normalizeChoices(parsed.choices);
        if (choices.length < 2) throw new Error('模型没有给出分支选项，请再抽一次');
        return {
            rarity,
            title,
            subtitle,
            caption,
            text: '',
            textKind: 'none',
            imagePrompt,
            letterLine: asText(parsed.letterLine, 120) || undefined,
            chapter: {
                title: asText(parsed.chapterTitle, 40) || '第一幕',
                text: chapterText,
                choices,
            },
        };
    }

    const text = asText(parsed.text, 2500);
    if (!text) throw new Error('模型没有写出卡面文字，请再抽一次');
    return {
        rarity,
        title,
        subtitle,
        caption,
        text,
        textKind: rarity === 'R' ? 'diary' : 'story',
        imagePrompt,
        letterLine: asText(parsed.letterLine, 120) || undefined,
    };
}

/** 只重写卡面描述（画面提示词），不动文案与剧情。 */
export async function rewriteStampImagePrompt(args: {
    char: CharacterProfile;
    user: UserProfile;
    api: APIConfig;
    card: StampCard;
    settings?: StampSettings;
}): Promise<string> {
    const { char, user, card } = args;
    const rules = args.settings?.rules;
    const raw = await callStampLlm({
        char,
        user,
        api: args.api,
        purpose: '重写卡面描述',
        instructions: `你在为「${char.name}」与「${user.name}」的纪念邮票写画面描述。`
            + `画风：${stampArtStylePrompt(rules?.artStyle)}。`
            + `${rules?.themeName ? `主题：${rules.themeName}。` : ''}`
            + `${rules?.worldview?.trim() ? `世界观：${rules.worldview.trim().slice(0, 500)}。` : ''}`
            + '只输出一个 JSON 对象，字段 imagePrompt：一句到一段具体的画面描述，包含人物状态、动作、场景、光线与情绪。'
            + '画面里不要出现文字、水印、边框、邮票齿孔或 UI 元素。不要解释。',
        task: `这张邮票现在的文案：${card.title}。${card.caption}${card.text ? `\n${card.text.slice(0, 400)}` : ''}`
            + `\n请换一个角度重写画面描述，保持同一张卡的内容与情绪。`,
        maxTokens: 800,
    });
    const parsed = parseJsonLoose<Record<string, unknown>>(raw);
    const prompt = asText(parsed?.imagePrompt, 3500) || raw.trim().slice(0, 1200);
    if (!prompt) throw new Error('模型没有给出新的画面描述，请重试');
    return prompt;
}

/** 重写这张卡：文案 + 分镜/剧情重新生成，保留星级与等级。 */
export async function regenerateStampCardText(args: {
    char: CharacterProfile;
    user: UserProfile;
    api: APIConfig;
    card: StampCard;
    settings?: StampSettings;
    context?: StampDrawContext;
}): Promise<StampDraft> {
    return generateStampDraft({
        char: args.char,
        user: args.user,
        api: args.api,
        rarity: args.card.rarity,
        context: args.context || cardDrawContext(args.card),
        settings: args.settings,
    });
}

function chapterHistoryText(card: StampCard): string {
    return card.chapters.map((chapter, index) => {
        const choice = chapter.chosen ? `\n用户选择：${chapter.chosen}` : '';
        return `第 ${index + 1} 章《${chapter.title}》\n${chapter.text}${choice}`;
    }).join('\n\n');
}

export async function generateNextChapter(args: {
    char: CharacterProfile;
    user: UserProfile;
    api: APIConfig;
    card: StampCard;
    pool: StampDrawContext;
}): Promise<{ title: string; text: string; choices: StampChoice[] }> {
    const { char, user, card } = args;
    const nextIndex = card.chapters.length + 1;
    const instructions = `${commonStampRules(char, user)}\n`
        + `你正在续写一张 SSR 邮票的分支剧情。卡池：${stampPoolName(card.poolId)}。`
        + (card.worldline ? `世界线：${card.worldline}。` : '')
        + (card.theme ? `主题：${card.theme}。` : '')
        + '必须承接上一章用户刚做出的选择，写出这个选择带来的直接后果；'
        + '不要重复前文原句，不要突然换场景或换人设。'
        + '返回字段：chapterTitle（4-12 字）、chapterText（400-650 字）、'
        + 'choices（2-3 个对象，每个含 label 与 hint，结尾再次停在需要回应的节点）。只输出 JSON。';
    const task = `前情：\n${chapterHistoryText(card)}\n\n请写第 ${nextIndex} 章。`;
    const raw = await callStampLlm({
        char,
        user,
        api: args.api,
        purpose: '续写SSR剧情',
        instructions,
        task,
        maxTokens: 2200,
    });
    const parsed = parseJsonLoose<Record<string, unknown>>(raw);
    if (!parsed) throw new Error('模型返回的剧情格式不可用，请重试');
    const text = asText(parsed.chapterText, 3000) || asText(parsed.text, 3000);
    const choices = normalizeChoices(parsed.choices);
    if (!text) throw new Error('模型没有写出下一章，请重试');
    if (choices.length < 2) throw new Error('模型没有给出新的分支选项，请重试');
    return {
        title: asText(parsed.chapterTitle, 40) || `第 ${nextIndex} 章`,
        text,
        choices,
    };
}

export async function generateFinale(args: {
    char: CharacterProfile;
    user: UserProfile;
    api: APIConfig;
    card: StampCard;
    pool: StampDrawContext;
}): Promise<{ title: string; text: string; imagePrompt: string }> {
    const { char, user, card } = args;
    const instructions = `${commonStampRules(char, user)}\n`
        + `你正在为一张 SSR 邮票写终章与结局。卡池：${stampPoolName(card.poolId)}。`
        + (card.worldline ? `世界线：${card.worldline}。` : '')
        + (card.theme ? `主题：${card.theme}。` : '')
        + '必须收束用户一路做出的所有选择，让每个选择都在结局里留下痕迹；不要新增未铺垫的重大设定。'
        + '返回字段：finaleTitle（4-12 字）、finaleText（350-550 字，带画面感的结局）、'
        + 'endingImagePrompt（结局定格画面描述，包含人物、环境、光线与情绪；是否为双人由卡池决定）。只输出 JSON。';
    const task = `完整剧情：\n${chapterHistoryText(card)}\n\n请写终章与结局。`;
    const raw = await callStampLlm({
        char,
        user,
        api: args.api,
        purpose: '生成SSR结局',
        instructions,
        task,
        maxTokens: 2000,
    });
    const parsed = parseJsonLoose<Record<string, unknown>>(raw);
    if (!parsed) throw new Error('模型返回的结局格式不可用，请重试');
    const text = asText(parsed.finaleText, 3000) || asText(parsed.text, 3000);
    const imagePrompt = asText(parsed.endingImagePrompt, 3500) || asText(parsed.imagePrompt, 3500);
    if (!text) throw new Error('模型没有写出结局，请重试');
    return {
        title: asText(parsed.finaleTitle, 40) || '结局',
        text,
        imagePrompt,
    };
}

export async function generateHisPov(args: {
    char: CharacterProfile;
    user: UserProfile;
    api: APIConfig;
    card: StampCard;
}): Promise<StampHisPov> {
    const { char, user, card } = args;
    const instructions = `${commonStampRules(char, user)}\n`
        + `现在请以「${char.name}」的第一人称，重新解析这张邮票里的剧情。`
        + '不要复述已经说出口的台词，而是写 TA 当时没说出口的真实心理活动、在意什么、害怕什么、为什么那样回应。'
        + '语气必须符合角色本人的说话与思考方式，可以嘴硬、可以别扭，但不要攻击、不要编造未发生的事实。'
        + '返回字段：summary（150-250 字总览）、beats（数组，每项含 title 与 inner；title 对应章节标题，inner 是这一节里未说出口的内心活动）。只输出 JSON。';
    const finalPart = card.finale ? `\n终章《${card.finale.title}》\n${card.finale.text}` : '';
    const task = `剧情：\n${chapterHistoryText(card)}${finalPart}\n\n请写出「他的视角」。`;
    const raw = await callStampLlm({
        char,
        user,
        api: args.api,
        purpose: '生成他的视角',
        instructions,
        task,
        maxTokens: 2200,
    });
    const parsed = parseJsonLoose<Record<string, unknown>>(raw);
    if (!parsed) throw new Error('模型返回的视角格式不可用，请重试');
    const summary = asText(parsed.summary, 2000) || asText(parsed.text, 2000);
    if (!summary) throw new Error('模型没有写出内心独白，请重试');
    const beats = Array.isArray(parsed.beats)
        ? parsed.beats.map(item => {
            if (!item || typeof item !== 'object') return null;
            const beat = item as Record<string, unknown>;
            const inner = asText(beat.inner, 1200);
            if (!inner) return null;
            return { title: asText(beat.title, 40), inner };
        }).filter((item): item is { title: string; inner: string } => !!item)
        : [];
    return { summary, beats };
}

export async function generateWorldlineIdeas(args: {
    char: CharacterProfile;
    user: UserProfile;
    api: APIConfig;
    existing: string[];
}): Promise<string[]> {
    const { char, user, existing } = args;
    const raw = await callStampLlm({
        char,
        user,
        api: args.api,
        purpose: '生成IF世界线标签',
        instructions: `你在为「${char.name}」与「${user.name}」策划平行世界线邮票。`
            + '只输出一个 JSON 字符串数组，包含 4 个世界线标签，每个 2-8 个字。'
            + '标签要能直接指导画面与故事，彼此差异明显，必须契合角色世界观与两人关系，不要空泛。'
            + `已有标签：${existing.join('、') || '（暂无）'}，不要重复。`,
        task: `请给「${char.name}」和「${user.name}」生成 4 个 IF 世界线标签。`,
        maxTokens: 500,
    });
    return parseTagArray(raw);
}

export async function generateThemeIdeas(args: {
    char: CharacterProfile;
    user: UserProfile;
    api: APIConfig;
    existing: string[];
}): Promise<string[]> {
    const { char, user, existing } = args;
    const raw = await callStampLlm({
        char,
        user,
        api: args.api,
        purpose: '生成限时主题标签',
        instructions: `你在为「${char.name}」制作限时主题邮票。`
            + '只输出一个 JSON 字符串数组，包含 4 个主题/换装标签，每个 2-10 个字。'
            + '主题要具体到能指导服饰与场景（例如季节、节日、天气、场景），不要与已有重复，不要写现实品牌。'
            + `已有主题：${existing.join('、') || '（暂无）'}。`,
        task: `请生成 4 个适合「${char.name}」的限时主题标签。`,
        maxTokens: 500,
    });
    return parseTagArray(raw);
}

function parseTagArray(raw: string): string[] {
    const parsed = parseJsonLoose<unknown>(raw);
    const list = Array.isArray(parsed)
        ? parsed.map(item => typeof item === 'string' ? item.trim() : '').filter(Boolean)
        : raw.split(/\r?\n/).map(line => line.replace(/^[\s\-*•·\d.、)）]+/, '').replace(/^["'「]|["'」]$/g, '').trim()).filter(Boolean);
    return Array.from(new Set(list)).slice(0, 6);
}

// ─── 生图 ───────────────────────────────────────────────────

export function isStampImageReady(config?: ImageApiConfig | null): boolean {
    return isImageApiReady(config) || isImageApiReady(readStoredImageApiConfig());
}

export function composeStampImagePrompt(args: {
    char: CharacterProfile;
    user: UserProfile;
    basePrompt: string;
    duo: boolean;
    keepFixedOutfit?: boolean;
    artStyle?: StampArtStyle;
}): string {
    const { char, user, basePrompt, duo } = args;
    const parts: string[] = [];
    const scene = basePrompt.trim();
    if (scene) parts.push(scene);
    if (duo) {
        parts.push(`画面里同时出现「${char.name}」与「${user.name}」。`);
        if (user.bio?.trim()) parts.push(`${user.name} 的本人特征：${user.bio.trim().slice(0, 240)}。`);
    } else {
        parts.push(`画面里只有「${char.name}」一个人。`);
    }
    parts.push(`画面质感：${stampArtStylePrompt(args.artStyle)}`);
    parts.push('画面中不要出现文字、水印、边框、齿孔或任何 UI 元素。');
    const appearance = args.keepFixedOutfit
        ? char.appearanceConfig
        : { ...char.appearanceConfig, outfit: undefined };
    return buildCharacterAppearancePrompt(parts.join(''), appearance);
}

export async function generateStampImage(args: {
    char: CharacterProfile;
    user: UserProfile;
    basePrompt: string;
    duo: boolean;
    keepFixedOutfit?: boolean;
    artStyle?: StampArtStyle;
    config?: ImageApiConfig | null;
    purpose: string;
}): Promise<GeneratedImage & { prompt: string }> {
    const effective = isImageApiReady(args.config) ? args.config : readStoredImageApiConfig();
    if (!isImageApiReady(effective)) {
        throw new Error('还没有开启生图：请到设置 → API 配置 → 生图里填好地址、Key 与模型');
    }
    const prompt = composeStampImagePrompt(args);
    const generated = await generateImageWithApi(prompt, effective, {
        appId: AppID.StampCollection,
        appName: '集邮社',
        charId: args.char.id,
        charName: args.char.name,
        purpose: args.purpose,
    }, {
        referenceImages: collectAppearanceReferenceImages(args.char.appearanceConfig),
    });
    return { ...generated, prompt };
}

// ─── 分享文本 ───────────────────────────────────────────────

export function formatStampForChat(card: StampCard, charName: string): string {
    const lines = [
        `【集邮社 · ${card.rarity}】${card.title}`,
        card.subtitle ? card.subtitle : '',
        card.caption,
    ].filter(Boolean);
    if (card.text) lines.push(card.text);
    if (card.chapters.length) {
        lines.push(`\n《${card.chapters[0].title}》\n${card.chapters[0].text}`);
        if (card.chapters[0].chosen) lines.push(`（你当时选了：${card.chapters[0].chosen}）`);
        if (card.level < STAMP_MAX_CARD_LEVEL) lines.push('……剧情还有后续，去集邮社用印泥继续解锁。');
    }
    return `${lines.join('\n')}\n\n—— 来自 ${charName} 的集邮社`;
}
