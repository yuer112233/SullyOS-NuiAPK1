/**
 * 命运牌阵 · 事件生成
 *
 * 抽牌本身在 utils/fateSpread.ts（纯逻辑），这里只负责：
 *  抽牌 → 把主题/三张因子/人物权重/角色人设/当下背景拼成提示词 → 调一次模型 → 落库。
 *
 * 成本约束：单次生成只发一次请求，不做重试；失败直接返回 null，由调用方记一次尝试并停一会儿。
 * 生成结果与原版日程分表（fate_spreads），互不覆盖。
 */

import type { CharacterProfile, FateSpreadEvent, FateSpreadDraw, UserProfile } from '../types';
import { ContextBuilder } from './context';
import { DB } from './db';
import { getDailyScheduleForChar } from './dailySchedule';
import { getCurrentScheduleSlotIndex } from './scheduleTime';
import { extractContent, extractJson, safeResponseJson } from './safeApi';
import { resilientFetch } from './resilientFetch';
import {
    FATE_ACTOR_META,
    drawFateSpread,
    fateDateKey,
    findLatestFateEvent,
    isFateSpreadOn,
    planFateWindow,
    FATE_HISTORY_DAYS,
} from './fateSpread';
import { FATE_THEMES } from './fateSpreadLexicon';

interface ApiConfig {
    baseUrl: string;
    apiKey: string;
    model: string;
}

export interface GenerateFateSpreadOptions {
    char: CharacterProfile;
    user: UserProfile;
    apiConfig: ApiConfig;
    source: 'auto' | 'manual' | 'reroll';
    now?: number;
    random?: () => number;
    /** 重 Roll 时沿用当前事件的时间窗，只刷新内容。 */
    window?: { startAt: number; endAt: number };
    /** 重 Roll 时被替换掉的旧事件 id。 */
    replaceEventId?: string;
}

export interface GeneratedFateSpread {
    event: FateSpreadEvent;
    /** 本次翻出来的三张因子 id，调用方据此更新角色的已解锁列表。 */
    unlockedFactorIds: string[];
}

const clampText = (value: unknown, max: number): string => {
    const text = typeof value === 'string' ? value.trim() : '';
    return text.length > max ? text.slice(0, max).trim() : text;
};

/** 当下背景：当前日程时段（活动 + 地点），没有日程就留空。 */
const describeCurrentBackground = async (char: CharacterProfile, now: number): Promise<string> => {
    try {
        const schedule = await getDailyScheduleForChar(char, new Date(now));
        if (!schedule?.slots?.length) return '';
        const index = getCurrentScheduleSlotIndex(schedule.slots, char, new Date(now));
        const slot = index >= 0 ? schedule.slots[index] : null;
        if (!slot) return '';
        const place = slot.location ? `，地点是「${slot.location}」` : '';
        return `你此刻日程上在做的是「${slot.activity}」${place}。`;
    } catch {
        return '';
    }
};

const buildPrompt = (
    char: CharacterProfile,
    user: UserProfile,
    draw: FateSpreadDraw,
    background: string,
    recentTitles: string[],
): string => {
    const theme = FATE_THEMES.find(t => t.id === draw.themeId);
    const actor = FATE_ACTOR_META[draw.actors];
    const recentBlock = recentTitles.length
        ? `\n最近已经发生过这些事（不要换一种说法重复它们）：\n${recentTitles.map(t => `- ${t}`).join('\n')}\n`
        : '';
    return `### 任务：为「${char.name}」写一段此刻正在经历的事

你是「${char.name}」。下面这次「命运牌阵」已经从牌库里抽好了：一个大方向、三张因子、一种人物参与方式。
你要做的不是解释牌面，而是把它变成一个**真的发生在你身上**的具体片段。

**大方向**：${draw.themeName}（${theme?.keyword || ''}）
${theme?.hint || ''}

**三张牌**
- 主·场（处境基调）：${draw.field.name}
- 副一·心（情感倾向）：${draw.heart.name}
- 副二·势（过程走向）：${draw.momentum.name}

**人物参与**：${actor.label} —— ${actor.hint}

**当下背景**
${background || '今天没有排好的日程，按你自己的生活方式给一个合理的时间地点即可。'}
${recentBlock}
### 写作要求

1. 只写角色自己正在经历的片段，不要提到用户「${user.name}」；用户不是这件事的主语，也不是起因。
2. 贴合角色的人设、职业与生活质地——同一件事发生在你身上，应该带着你自己的习惯和小动作。
3. 三张牌都要真的起作用：场定基调，心定你的情绪倾向，势定这件事往哪个方向走。
4. 写具体但不写狗血：不要车祸、重病、生离死别这类大事件；像生活里自然冒出来的一格。
5. 不要写「命运」「抽牌」「牌面」这类元叙述，角色不知道自己在被抽牌。
6. 用中文，不要括号旁白，不要 emoji，不要 markdown。

### 输出 JSON（仅输出 JSON，不要其它内容）

{
  "title": "事件标题，8-16 字，像一句话概括，不要书名号",
  "location": "此刻所在地点，4-12 字",
  "innerOs": "一句角色内心 OS，15-40 字，第一人称，口语",
  "description": "具体事件描述，80-160 字，第二人称改写成第一人称视角，写你正在做什么、周围有什么、事情怎么发展到这一步"
}`;
};

/** 生成并落库一条牌阵事件；失败返回 null（不重试）。 */
export async function generateFateSpreadEvent(
    options: GenerateFateSpreadOptions,
): Promise<GeneratedFateSpread | null> {
    const { char, user, apiConfig, source } = options;
    if (!isFateSpreadOn(char) || !apiConfig?.apiKey) return null;

    const now = options.now ?? Date.now();
    const random = options.random ?? Math.random;
    const todayKey = fateDateKey(char, new Date(now));

    let recent: FateSpreadEvent[] = [];
    try {
        recent = await DB.getFateSpreadEvents(char.id, now - 7 * 24 * 60 * 60 * 1000);
    } catch (e) {
        console.warn('[FateSpread] 读取近期牌阵失败（按无历史处理）:', e);
    }

    const latest = findLatestFateEvent(recent, now);
    const draw = drawFateSpread({
        recentEvents: recent,
        todayKey,
        now,
        excludeFactorIds: latest ? [latest.draw.field.id, latest.draw.heart.id, latest.draw.momentum.id] : [],
        random,
    });
    const window = options.window ?? planFateWindow(now, random);

    const background = await describeCurrentBackground(char, now);
    const recentTitles = recent.slice(-3).map(event => event.title).filter(Boolean);
    const prompt = buildPrompt(char, user, draw, background, recentTitles);

    try {
        const response = await resilientFetch(`${apiConfig.baseUrl.replace(/\/+$/, '')}/chat/completions`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiConfig.apiKey}` },
            body: JSON.stringify({
                model: apiConfig.model,
                messages: await ContextBuilder.buildCharacterRequest(
                    { char, user, includeDetailedMemories: true },
                    [{ role: 'user', content: prompt }],
                ),
                temperature: 0.92,
                max_tokens: 1200,
            }),
            __sullyMeta: { appId: 'schedule', appName: '命运牌阵', charId: char.id, charName: char.name, purpose: '命运牌阵抽牌' },
        } as RequestInit, { timeoutMs: 90_000, retries: 0 });

        if (!response.ok) {
            console.error('[FateSpread] API error:', response.status);
            return null;
        }
        const data = await safeResponseJson(response);
        // 与主链路一致：先剥思维链，再从可能带围栏/前后文的回复里抽 JSON。
        const parsed = extractJson(extractContent(data));
        if (!parsed) {
            console.error('[FateSpread] 无法解析模型输出');
            return null;
        }

        const title = clampText(parsed.title, 24);
        const description = clampText(parsed.description, 240);
        if (!title || !description) return null;

        const event: FateSpreadEvent = {
            id: `${char.id}_${window.startAt}`,
            charId: char.id,
            date: fateDateKey(char, new Date(window.startAt)),
            startAt: window.startAt,
            endAt: window.endAt,
            themeId: draw.themeId,
            themeName: draw.themeName,
            title,
            location: clampText(parsed.location, 20) || '附近',
            innerOs: clampText(parsed.innerOs, 60),
            description,
            draw,
            createdAt: Date.now(),
            source,
        };

        if (options.replaceEventId && options.replaceEventId !== event.id) {
            await DB.deleteFateSpreadEvent(options.replaceEventId).catch(() => undefined);
        }
        await DB.saveFateSpreadEvent(event);
        // 历史只留最近 3 天；顺手清掉更早的记录。
        await DB.pruneFateSpreadEvents(char.id, now - FATE_HISTORY_DAYS * 24 * 60 * 60 * 1000)
            .catch(e => console.warn('[FateSpread] 清理旧事件失败:', e));

        return {
            event,
            unlockedFactorIds: [draw.field.id, draw.heart.id, draw.momentum.id],
        };
    } catch (e) {
        console.error('[FateSpread] 生成失败:', e);
        return null;
    }
}
