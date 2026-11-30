/**
 * 命运牌阵 · 纯逻辑层（无浏览器依赖、不碰 DB）
 *
 * 三步生成法：
 *  1) 先随机定 6 大命运主题方向（近 7 天出现过的方向自动降权）；
 *  2) 按 45 / 25 / 20 / 10 的权重抽人物参与方式；
 *  3) 从本地抽象因子词库里抽 3 张牌：主·场 / 副一·心 / 副二·势。
 *
 * 防重复：单个因子每日最多出现 2 次；上一次事件用过的因子本轮不再抽到。
 * 时间窗：每段事件 30–120 分钟，随机。
 *
 * 这里不生成任何具体事件文案——文案由 utils/fateSpreadGenerator.ts 交给模型写。
 */

import type { CharacterProfile, FateActorMode, FateFactorCard, FateFactorSlot, FateSpreadDraw, FateSpreadEvent } from '../types';
import { FATE_FACTORS, FATE_THEMES, type FateFactorEntry, type FateTheme } from './fateSpreadLexicon';
import { nowInTimeZone, resolveCharTimeZone } from './timezone';
import { getLocalDateKey } from './localDate';

/** 每段事件的时长区间（分钟）。 */
export const FATE_MIN_DURATION_MINUTES = 30;
export const FATE_MAX_DURATION_MINUTES = 120;

/** 事件保留天数（历史只留最近 3 天）。 */
export const FATE_HISTORY_DAYS = 3;

/** 每日自动翻牌的默认与上限（次）。 */
export const FATE_DEFAULT_DAILY_CAP = 12;
export const FATE_MAX_DAILY_CAP = 48;

/** 单个因子每天最多出现的次数。 */
export const FATE_FACTOR_DAILY_LIMIT = 2;

/** 主题降权观察窗（天）。 */
export const FATE_THEME_LOOKBACK_DAYS = 7;

export interface FateSpreadConfig {
    enabled: boolean;
    autoDraw: boolean;
    dailyCap: number;
}

export const FATE_ACTOR_META: Record<FateActorMode, { label: string; weight: number; hint: string }> = {
    free: { label: '没有特定的人', weight: 45, hint: '这件事里不需要出现某个具体的人，可以是环境、物件、流程本身。' },
    familiar: { label: '熟人或战友', weight: 25, hint: '可以有一个和角色关系已经存在的人参与（熟人、同事、老相识）。' },
    stranger: { label: '偶然接触的新面孔', weight: 20, hint: '可以出现一个此前没见过的陌生人，只在这段里短暂交集。' },
    solo: { label: '独处', weight: 10, hint: '全程只有角色自己，没有第二个人在场。' },
};

const clampInt = (value: unknown, min: number, max: number, fallback: number): number => {
    const n = Math.round(Number(value));
    if (!Number.isFinite(n)) return fallback;
    return Math.max(min, Math.min(max, n));
};

/** 命运牌阵开关：未配置时默认关闭（不抽牌、不调 API、不注入上下文）。 */
export const isFateSpreadOn = (
    char: Pick<CharacterProfile, 'fateSpreadConfig'> | null | undefined,
): boolean => char?.fateSpreadConfig?.enabled === true;

/** 收口配置：默认关闭、自动翻牌默认开、每日上限默认 12（1–48）。 */
export const resolveFateSpreadConfig = (
    char: Pick<CharacterProfile, 'fateSpreadConfig'> | null | undefined,
): FateSpreadConfig => {
    const cfg = char?.fateSpreadConfig;
    return {
        enabled: cfg?.enabled === true,
        autoDraw: cfg?.autoDraw !== false,
        dailyCap: clampInt(cfg?.dailyCap, 1, FATE_MAX_DAILY_CAP, FATE_DEFAULT_DAILY_CAP),
    };
};

/** 角色当地日期 key（YYYY-MM-DD）。 */
export const fateDateKey = (
    char?: Pick<CharacterProfile, 'customTimezoneEnabled' | 'customTimezone'> | null,
    at: Date = new Date(),
): string => getLocalDateKey(nowInTimeZone(resolveCharTimeZone(char), at));

const getWallClock = (
    char?: Pick<CharacterProfile, 'customTimezoneEnabled' | 'customTimezone'> | null,
    at: Date = new Date(),
): Date => nowInTimeZone(resolveCharTimeZone(char), at);

/** 角色当地的 `HH:MM`，用于卡片上的起止时间。 */
export const formatFateClock = (
    at: number,
    char?: Pick<CharacterProfile, 'customTimezoneEnabled' | 'customTimezone'> | null,
): string => {
    const wall = getWallClock(char, new Date(at));
    return `${String(wall.getHours()).padStart(2, '0')}:${String(wall.getMinutes()).padStart(2, '0')}`;
};

export type FateEventStatus = 'upcoming' | 'running' | 'past';

export const fateEventStatus = (event: Pick<FateSpreadEvent, 'startAt' | 'endAt'>, now: number = Date.now()): FateEventStatus => {
    if (now < event.startAt) return 'upcoming';
    if (now < event.endAt) return 'running';
    return 'past';
};

/** 当前正在进行的那条事件（同一时间只会有一条）。 */
export const findRunningFateEvent = (
    events: readonly FateSpreadEvent[],
    now: number = Date.now(),
): FateSpreadEvent | null => {
    for (let i = events.length - 1; i >= 0; i--) {
        const event = events[i];
        if (now >= event.startAt && now < event.endAt) return event;
    }
    return null;
};

/** 最近一条事件（不管在不在进行中）。 */
export const findLatestFateEvent = (
    events: readonly FateSpreadEvent[],
    now: number = Date.now(),
): FateSpreadEvent | null => {
    let latest: FateSpreadEvent | null = null;
    for (const event of events) {
        if (event.startAt > now) continue;
        if (!latest || event.startAt > latest.startAt) latest = event;
    }
    return latest;
};

/** 这一条事件还剩多久 / 是否已经结束（卡片上的状态行）。 */
export const fateEventRemainingLabel = (
    event: Pick<FateSpreadEvent, 'startAt' | 'endAt'>,
    now: number = Date.now(),
): string => {
    if (now < event.startAt) {
        const mins = Math.max(1, Math.ceil((event.startAt - now) / 60000));
        return `${mins} 分钟后开始`;
    }
    if (now >= event.endAt) return '已结束';
    const mins = Math.max(1, Math.ceil((event.endAt - now) / 60000));
    return mins >= 60 ? `还剩 ${Math.ceil(mins / 60)} 小时` : `还剩 ${mins} 分钟`;
};

const pickWeighted = <T>(items: readonly T[], weightOf: (item: T) => number, random: () => number): T => {
    const weights = items.map(item => Math.max(0, weightOf(item)));
    const total = weights.reduce((sum, w) => sum + w, 0);
    if (total <= 0) return items[Math.floor(random() * items.length) % items.length];
    let roll = random() * total;
    for (let i = 0; i < items.length; i++) {
        roll -= weights[i];
        if (roll <= 0) return items[i];
    }
    return items[items.length - 1];
};

/** 抽人物参与方式：45 / 25 / 20 / 10。 */
export const drawFateActorMode = (random: () => number = Math.random): FateActorMode => {
    const modes: FateActorMode[] = ['free', 'familiar', 'stranger', 'solo'];
    return pickWeighted(modes, mode => FATE_ACTOR_META[mode].weight, random);
};

/**
 * 抽主题：只按「近 7 天出现过的次数」降权，不硬性排除——
 * 全都出现过时仍能抽到，只是更平均；一次都没出现过的方向权重最高。
 */
export const drawFateTheme = (
    recentEvents: readonly FateSpreadEvent[],
    now: number = Date.now(),
    random: () => number = Math.random,
): FateTheme => {
    const since = now - FATE_THEME_LOOKBACK_DAYS * 24 * 60 * 60 * 1000;
    const counts = new Map<string, number>();
    for (const event of recentEvents) {
        if (event.startAt < since) continue;
        counts.set(event.themeId, (counts.get(event.themeId) || 0) + 1);
    }
    return pickWeighted(FATE_THEMES, theme => 1 / (1 + (counts.get(theme.id) || 0)), random);
};

const todayFactorCounts = (recentEvents: readonly FateSpreadEvent[], todayKey: string): Map<string, number> => {
    const counts = new Map<string, number>();
    for (const event of recentEvents) {
        if (event.date !== todayKey) continue;
        for (const card of [event.draw.field, event.draw.heart, event.draw.momentum]) {
            counts.set(card.id, (counts.get(card.id) || 0) + 1);
        }
    }
    return counts;
};

const drawFactorForSlot = (
    pool: 'field' | 'heart' | 'momentum',
    slot: FateFactorSlot,
    options: {
        todayCounts: Map<string, number>;
        exclude: ReadonlySet<string>;
        random: () => number;
    },
): FateFactorCard => {
    const candidates = FATE_FACTORS[pool];
    const usable = candidates.filter(entry =>
        (options.todayCounts.get(entry.id) || 0) < FATE_FACTOR_DAILY_LIMIT && !options.exclude.has(entry.id));
    // 极端情况（今日把所有因子都用满）时不抛错：退回只看排除集。
    const pool2 = usable.length ? usable : candidates.filter(entry => !options.exclude.has(entry.id));
    const source = pool2.length ? pool2 : candidates;
    const entry: FateFactorEntry = pickWeighted(
        source,
        item => 1 / (1 + (options.todayCounts.get(item.id) || 0)),
        options.random,
    );
    return { id: entry.id, name: entry.name, tag: entry.tag, slot };
};

export interface FateDrawOptions {
    /** 近 7 天内的事件（用于主题降权与因子防重复）。 */
    recentEvents?: readonly FateSpreadEvent[];
    /** 角色当地今天的日期 key。 */
    todayKey: string;
    /** 参考时刻（默认现在）。 */
    now?: number;
    /** 上一次事件的因子不重复出现。 */
    excludeFactorIds?: readonly string[];
    random?: () => number;
}

/** 一次完整抽牌：主题 + 三张因子 + 人物权重。 */
export const drawFateSpread = (options: FateDrawOptions): FateSpreadDraw => {
    const random = options.random ?? Math.random;
    const recent = options.recentEvents ?? [];
    const theme = drawFateTheme(recent, options.now ?? Date.now(), random);
    const todayCounts = todayFactorCounts(recent, options.todayKey);
    const exclude = new Set(options.excludeFactorIds ?? []);
    const field = drawFactorForSlot('field', 'field', { todayCounts, exclude, random });
    exclude.add(field.id);
    const heart = drawFactorForSlot('heart', 'heart', { todayCounts, exclude, random });
    exclude.add(heart.id);
    const momentum = drawFactorForSlot('momentum', 'momentum', { todayCounts, exclude, random });
    return {
        themeId: theme.id,
        themeName: theme.name,
        field,
        heart,
        momentum,
        actors: drawFateActorMode(random),
    };
};

/** 单次事件的时间窗：30–120 分钟随机，起点对齐到整分钟。 */
export const planFateWindow = (
    now: number = Date.now(),
    random: () => number = Math.random,
): { startAt: number; endAt: number } => {
    const span = FATE_MAX_DURATION_MINUTES - FATE_MIN_DURATION_MINUTES;
    const minutes = FATE_MIN_DURATION_MINUTES + Math.floor(random() * (span + 1));
    const startAt = Math.floor(now / 60000) * 60000;
    return { startAt, endAt: startAt + minutes * 60000 };
};

/** 卡片上三张牌的统一顺序。 */
export const fateDrawCards = (draw: FateSpreadDraw): FateFactorCard[] => [draw.field, draw.heart, draw.momentum];

/** 今天已经自动翻过几次（成功与否都记在角色的 fateSpreadUsage 上）。 */
export const fateAutoDrawCountToday = (
    char: Pick<CharacterProfile, 'fateSpreadUsage'> | null | undefined,
    todayKey: string,
): number => {
    const usage = char?.fateSpreadUsage;
    if (!usage || usage.date !== todayKey) return 0;
    const n = Math.round(Number(usage.count));
    return Number.isFinite(n) && n > 0 ? n : 0;
};

/** 还能不能自动翻牌（上限按角色当地日期每天归零）。 */
export const canAutoDrawFateSpread = (
    char: CharacterProfile | null | undefined,
    todayKey: string,
): { allowed: boolean; count: number; cap: number } => {
    const cfg = resolveFateSpreadConfig(char);
    const count = fateAutoDrawCountToday(char, todayKey);
    return { allowed: cfg.enabled && cfg.autoDraw && count < cfg.dailyCap, count, cap: cfg.dailyCap };
};

/**
 * 渲染注入聊天上下文的「此刻插曲」。
 * 与日程注入同一风格的硬事实 + 一句内心 OS，明确「不是台词」。
 */
export const buildFateSpreadInjectionText = (
    event: FateSpreadEvent | null,
    now: number = Date.now(),
    char?: Pick<CharacterProfile, 'customTimezoneEnabled' | 'customTimezone'> | null,
): string => {
    if (!event) return '';
    const status = fateEventStatus(event, now);
    if (status === 'past') return '';
    const span = `${formatFateClock(event.startAt, char)} - ${formatFateClock(event.endAt, char)}`;
    let out = `\n### 此刻正在经历的插曲（命运牌阵 · ${event.themeName}）\n`;
    out += status === 'running'
        ? `现在（${span}）你正处在这件事里：${event.title}\n`
        : `很快就会发生（${span}）：${event.title}\n`;
    if (event.description) out += `${event.description}\n`;
    if (event.innerOs) out += `你心里冒出来的一句：${event.innerOs}\n`;
    out += '（这是你自己正在经历的事，不是对方安排的，也不是台词。它影响你此刻的状态和语气，'
        + '对方问起就自然说，不必主动汇报，也不用逐条解释。）\n';
    return out;
};
