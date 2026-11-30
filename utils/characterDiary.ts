/**
 * 角色独立日记：角色自己写的第一人称日记（与「交换日记」并列的第二条轨道）。
 *
 * 与交换日记的区别：
 *   - 交换日记要求用户先写一页，角色再回一页，存 `diaries`；
 *   - 角色独立日记不依赖用户书写，存独立的 `char_diaries`。
 *
 * 三条硬约束（改之前先读）：
 *   1. 只能手动触发。这里不挂定时器、不注册后台任务，所有入口都由用户点按钮进入。
 *   2. 上下文必须是真实材料：所选日期范围内的聊天原文 + 神经链接 / 记忆宫殿里同日期
 *      的事实切片 + 事件盒 + 这段记忆算出来的情绪底色。提示词里不许出现固定主题或模板。
 *   3. 配图张数上限 3 张，串行生成；单张失败只标记那一张失败，不回滚正文。
 */

import type {
    CharacterDiaryEntry,
    CharacterDiaryImageFailure,
    CharacterProfile,
    ImageApiConfig,
    Message,
    UserProfile,
} from '../types';
import { DB } from './db';
import { normalizeMessageContent } from './messageFormat';
import { MemoryNodeDB, EventBoxDB } from './memoryPalace/db';
import { getEmotionVA } from './memoryPalace/emotionSpace';
import type { MemoryNode } from './memoryPalace/types';
import { extractJson } from './safeApi';
import { generateImageWithApi, isImageApiReady, readStoredImageApiConfig } from './imageApi';
import { buildCharacterAppearancePrompt, collectAppearanceReferenceImages, hasCharacterAppearance } from './characterAppearance';

/** 配图上限：正文下方横向平铺最多三张。 */
export const CHAR_DIARY_IMAGE_LIMIT = 3;

/** 塞进提示词的聊天原文上限（字符）。超出时保留最近的一段，并显式标注截断。 */
const MAX_CONTEXT_CHARS = 18000;
/** 记忆切片 / 事件盒 / 神经链接条目的展示上限，避免把整座宫殿灌进提示词。 */
const MAX_MEMORY_FACTS = 24;
const MAX_EVENT_BOXES = 8;
const MAX_FRAGMENTS = 12;
/** 横版画幅约束：所有配图提示词统一追加，模型没写画幅也不会出竖图。 */
const LANDSCAPE_HINT = '横版 16:9 构图，横向画面';

const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;

export const isDiaryDateKey = (value: unknown): value is string =>
    typeof value === 'string' && DATE_KEY_RE.test(value);

/** 本地日期 key（与日记模块其它地方一致，不用 UTC，避免跨时区串日）。 */
export const localDateKey = (timestamp: number | Date): string => {
    const d = timestamp instanceof Date ? timestamp : new Date(timestamp);
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
};

/** 把 YYYY-MM-DD 解析成当天 00:00:00 的本地时间戳；非法输入返回 NaN。 */
const dayStart = (key: string): number => {
    if (!isDiaryDateKey(key)) return NaN;
    const [y, m, d] = key.split('-').map(Number);
    return new Date(y, m - 1, d, 0, 0, 0, 0).getTime();
};

/** 闭区间 [fromKey 00:00, toKey 次日 00:00)。 */
export const diaryRangeBounds = (fromKey: string, toKey: string): { start: number; end: number } => {
    const from = dayStart(fromKey);
    const to = dayStart(toKey);
    if (!Number.isFinite(from) || !Number.isFinite(to)) return { start: NaN, end: NaN };
    const [lo, hi] = from <= to ? [from, to] : [to, from];
    const end = new Date(hi);
    end.setDate(end.getDate() + 1);
    return { start: lo, end: end.getTime() };
};

const clockOf = (timestamp: number): string => {
    const d = new Date(timestamp);
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

export interface CharacterDiaryChatLine {
    date: string;
    time: string;
    /** 'user' = 用户说的，'char' = 角色说的 */
    speaker: 'user' | 'char';
    text: string;
}

export interface CharacterDiaryMemoryFact {
    date: string;
    content: string;
    mood?: string;
    importance?: number;
    origin: 'palace' | 'fragment';
}

export interface CharacterDiaryEventBox {
    name: string;
    tags: string[];
    summary?: string;
}

export interface CharacterDiaryMood {
    /** 主导情绪标签（优先取记忆里的原词） */
    label: string;
    /** 效价 / 唤醒度均值，没有可用数据时为 undefined */
    valence?: number;
    arousal?: number;
    /** 其它出现的情绪，供提示词描述「底色」 */
    others: string[];
}

export interface CharacterDiaryContext {
    from: string;
    to: string;
    messages: CharacterDiaryChatLine[];
    messageCount: number;
    truncatedMessages: boolean;
    memories: CharacterDiaryMemoryFact[];
    eventBoxes: CharacterDiaryEventBox[];
    mood: CharacterDiaryMood;
}

/** 同一条记忆只会从宫殿或神经链接之一进来，去重按内容前缀。 */
const dedupeByContent = <T extends { content: string }>(items: T[]): T[] => {
    const seen = new Set<string>();
    return items.filter(item => {
        const key = item.content.replace(/\s+/g, '').slice(0, 60);
        if (!key || seen.has(key)) return false;
        seen.add(key);
        return true;
    });
};

const nodeDateKey = (node: MemoryNode): string =>
    node.relativeTimeAnchor?.dateKey && isDiaryDateKey(node.relativeTimeAnchor.dateKey)
        ? node.relativeTimeAnchor.dateKey
        : localDateKey(node.createdAt);

/**
 * 收集一天（或一段日期）的真实材料。
 *
 * 聊天走 DB.getMessagesByCharId(includeProcessed=true)：角色独立日记要「完整日常聊天」，
 * 不能被记忆宫殿高水位线截断，否则写出来的日记会漏掉当天后半段。
 */
export async function collectCharacterDiaryContext(
    char: CharacterProfile,
    from: string,
    to: string,
    userName = '',
): Promise<CharacterDiaryContext> {
    const { start, end } = diaryRangeBounds(from, to);
    const empty: CharacterDiaryContext = {
        from, to,
        messages: [],
        messageCount: 0,
        truncatedMessages: false,
        memories: [],
        eventBoxes: [],
        mood: { label: 'neutral', others: [] },
    };
    if (!Number.isFinite(start) || !Number.isFinite(end)) return empty;

    const [rawMessages, palaceNodes, eventBoxes, fragments] = await Promise.all([
        DB.getMessagesByCharId(char.id, true).catch(() => [] as Message[]),
        MemoryNodeDB.getByCharId(char.id).catch(() => [] as MemoryNode[]),
        EventBoxDB.getByCharId(char.id).catch(() => []),
        Promise.resolve(Array.isArray(char.memories) ? char.memories : []),
    ]);

    // ── 聊天原文 ──
    const inRange = rawMessages
        .filter(message => !message.groupId && message.timestamp >= start && message.timestamp < end)
        .filter(message => message.role === 'user' || message.role === 'assistant')
        .filter(message => message.type !== 'secret_note')
        .sort((a, b) => a.timestamp - b.timestamp || a.id - b.id);

    const allLines: CharacterDiaryChatLine[] = inRange.map(message => ({
        date: localDateKey(message.timestamp),
        time: clockOf(message.timestamp),
        speaker: (message.role === 'user' ? 'user' : 'char') as CharacterDiaryChatLine['speaker'],
        text: normalizeMessageContent(message, char.name, userName || '对方').replace(/\s+/g, ' ').trim(),
    })).filter(line => line.text.length > 0 && line.text !== '[图片]');

    // 超长时保留最近的一段（日记写的是当天，靠后的内容更接近「今天」）。
    let usedChars = 0;
    let keepFrom = allLines.length;
    for (let i = allLines.length - 1; i >= 0; i--) {
        usedChars += allLines[i].text.length + 16;
        if (usedChars > MAX_CONTEXT_CHARS) break;
        keepFrom = i;
    }
    const lines = allLines.slice(keepFrom);

    // ── 记忆宫殿切片 ──
    const nodesInRange = palaceNodes
        .filter(node => {
            const key = nodeDateKey(node);
            return key >= from && key <= to && !node.isBoxSummary;
        })
        .sort((a, b) => (b.importance || 0) - (a.importance || 0));
    const palaceFacts: CharacterDiaryMemoryFact[] = nodesInRange.slice(0, MAX_MEMORY_FACTS).map(node => ({
        date: nodeDateKey(node),
        content: node.content,
        mood: node.mood,
        importance: node.importance,
        origin: 'palace',
    }));

    // ── 神经链接（char.memories）里同日期的事实 ──
    const fragmentFacts: CharacterDiaryMemoryFact[] = fragments
        .filter(fragment => fragment.date >= from && fragment.date <= to)
        .slice(-MAX_FRAGMENTS)
        .map(fragment => ({
            date: fragment.date,
            content: fragment.summary,
            mood: fragment.mood,
            origin: 'fragment' as const,
        }));

    const memories = dedupeByContent([...palaceFacts, ...fragmentFacts]);

    // ── 事件盒（按创建 / 最近压缩时间落在范围内，或成员节点落在范围内） ──
    const memberNodeIds = new Set(nodesInRange.map(node => node.id));
    const boxesInRange = eventBoxes
        .filter(box => {
            const createdInRange = box.createdAt >= start && box.createdAt < end;
            const updatedInRange = box.updatedAt >= start && box.updatedAt < end;
            const hasMember = [...box.liveMemoryIds, ...box.archivedMemoryIds].some(id => memberNodeIds.has(id));
            return createdInRange || updatedInRange || hasMember;
        })
        .slice(0, MAX_EVENT_BOXES);
    const summaryIds = boxesInRange.map(box => box.summaryNodeId).filter((id): id is string => !!id);
    const summaryNodes = await Promise.all(summaryIds.map(id => MemoryNodeDB.getById(id).catch(() => undefined)));
    const summaryById = new Map<string, MemoryNode>();
    summaryNodes.forEach(node => { if (node) summaryById.set(node.id, node); });
    const boxes: CharacterDiaryEventBox[] = boxesInRange.map(box => ({
        name: box.name,
        tags: box.tags || [],
        summary: box.summaryNodeId ? summaryById.get(box.summaryNodeId)?.content : undefined,
    }));

    // ── 情绪底色：用范围内的记忆节点算 ──
    const mood = buildMoodBase(nodesInRange);

    return {
        from, to,
        messages: lines,
        messageCount: allLines.length,
        truncatedMessages: keepFrom > 0,
        memories,
        eventBoxes: boxes,
        mood,
    };
}

/** 情绪底色：出现次数最多的标签 + 效价 / 唤醒度均值。 */
export function buildMoodBase(nodes: MemoryNode[]): CharacterDiaryMood {
    const counts = new Map<string, number>();
    let vSum = 0, aSum = 0, counted = 0;
    for (const node of nodes) {
        const label = (node.mood || '').trim();
        if (label) counts.set(label, (counts.get(label) || 0) + 1);
        const va = getEmotionVA(node);
        if (label || typeof node.valence === 'number' || typeof node.arousal === 'number') {
            vSum += va.v; aSum += va.a; counted++;
        }
    }
    const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1]);
    return {
        label: ranked[0]?.[0] || 'neutral',
        others: ranked.slice(1, 4).map(([label]) => label),
        valence: counted ? Number((vSum / counted).toFixed(2)) : undefined,
        arousal: counted ? Number((aSum / counted).toFixed(2)) : undefined,
    };
}

/** 提示词里的聊天段：把「用户说 / 角色说」写清楚，避免模型把两方混成一个人。 */
export const formatDiaryChatLog = (ctx: CharacterDiaryContext, charName: string): string => {
    if (!ctx.messages.length) return '（这段时间没有可用的聊天原文）';
    const head = ctx.truncatedMessages
        ? `（共 ${ctx.messageCount} 条，为控制篇幅只保留最近 ${ctx.messages.length} 条）\n`
        : `（共 ${ctx.messageCount} 条，全部原文如下）\n`;
    return head + ctx.messages.map(line => {
        const speaker = line.speaker === 'user' ? '对方' : charName;
        return `[${line.date} ${line.time}] ${speaker}：${line.text}`;
    }).join('\n');
};

/**
 * 第一人称日记的写作提示词。
 *
 * 这里刻意不写任何主题、模板、固定小标题——只给事实材料与边界（真实、区分计划、篇幅、JSON）。
 */
export const buildCharacterDiaryPrompt = (
    char: CharacterProfile,
    user: UserProfile,
    ctx: CharacterDiaryContext,
): string => {
    const userName = user.name || '对方';
    const memoryBlock = ctx.memories.length
        ? ctx.memories.map(item => {
            const meta = [item.date, item.mood, item.importance ? `重要度 ${item.importance}` : ''].filter(Boolean).join(' · ');
            return `- [${meta}] ${item.content.replace(/\s+/g, ' ').trim()}`;
        }).join('\n')
        : '（这段时间没有检索到记忆切片）';
    const boxBlock = ctx.eventBoxes.length
        ? ctx.eventBoxes.map(box => {
            const tags = box.tags.length ? `（标签：${box.tags.slice(0, 6).join(' / ')}）` : '';
            return `- 「${box.name}」${tags}${box.summary ? ` 摘要：${box.summary.replace(/\s+/g, ' ').trim()}` : ''}`;
        }).join('\n')
        : '（这段时间没有相关事件盒）';
    const mood = ctx.mood;
    const va = typeof mood.valence === 'number' && typeof mood.arousal === 'number'
        ? `，效价 ${mood.valence} / 唤醒度 ${mood.arousal}（-1 到 1）`
        : '';
    const others = mood.others.length ? `；同时还有 ${mood.others.join('、')}` : '';

    return `### [角色独立日记 · 写作任务]
你是 ${char.name}，正在写一篇只属于你自己的日记（日期：${ctx.from}${ctx.from === ctx.to ? '' : ` ～ ${ctx.to}`}）。
这不是回复${userName}的信，也不是命题作文：没有任何指定主题、模板或固定小标题。

### 取材范围
${ctx.from} ～ ${ctx.to}（本地日期）

### 这段时间你和${userName}的真实聊天原文
[CHAT LOG START]
${formatDiaryChatLog(ctx, char.name)}
[CHAT LOG END]

### 记忆里与这段时间相关的事实切片
[MEMORY START]
${memoryBlock}
[MEMORY END]

### 相关事件盒
[BOX START]
${boxBlock}
[BOX END]

### 这段时间的情绪底色
主导情绪：${mood.label}${va}${others}

### 写作要求（逐条遵守）
1. 只能写上面材料里真实出现过的内容：聊过的事、提到的人、地点、物件、当时的情绪。不许虚构没有发生的事件，不许凭空添加人物。
2. 严格区分「已经发生的事实」与「还没做的计划」：没做的必须写成打算 / 准备 / 想，不能写成已经做完。
3. 用第一人称「我」叙述，用「${userName}」称呼对方；文风跟随你本来的性格自然流露，不要模仿固定腔调。
4. 篇幅 400～700 字（中文），自然分段；不要列表、不要小标题、不要 Emoji 标题、不要解释你在做什么。
5. 不要逐条复述聊天记录：挑真正留在你心里的部分写，允许有自己的判断、情绪和没说出口的想法。
6. 结尾可以留一点当天没解决的事，但不要写成总结陈词。

### 配图方案
同时给出 0～3 条配图描述（images_prompts），它们是「用第三人称镜头拍到你本人」的画面：
- 每条都必须来自这篇日记正文里提到的具体生活 / 工作 / 环境场景，并且画面主体是「你本人正在那件事里」——有明确的动作、姿态与神情；
- 严禁纯静物、空镜头、只有物品或风景没有人（比如只写「窗台上的雨滴」「桌上的咖啡」是不合格的）；
- 严禁空泛模板（如「美好的日常」「温馨的画面」「一个女孩」）；
- 每条都按横版 16:9 取景，写清场景、光线、时间、你穿什么、正在做什么，不要写文字 / 水印 / 拼贴；
- 正文没有足够具体的画面就不要硬凑，宁可直接给空数组。

### 输出格式（必须是纯 JSON，前后不要任何多余文字）
{
  "text": "日记正文，内部换行写成 \\\\n，引号写成 \\\\"，不要直接放真实换行",
  "mood": "这天的情绪底色，一个词",
  "images_prompts": ["横版场景描述 1", "横版场景描述 2"]
}`;
};

export interface CharacterDiaryPayload {
    text: string;
    mood?: string;
    imagesPrompts: string[];
}

/** 兜底：模型没按 JSON 写就直接当正文，别把 JSON 外壳露给用户。 */
const salvageDiaryText = (raw: string): string => {
    const text = (raw || '').trim();
    if (!text.startsWith('{') || !/"text"\s*:/.test(text)) return text;
    const matched = text.match(/"text"\s*:\s*"((?:\\.|[^"\\])*)"/);
    if (!matched) return text;
    try {
        return JSON.parse(`"${matched[1]}"`);
    } catch {
        return matched[1].replace(/\\n/g, '\n').replace(/\\"/g, '"').replace(/\\\\/g, '\\');
    }
};

/**
 * 正文换行归一化。
 *
 * 模型经常把换行写成二次转义（JSON 里出现 `\\n`，parse 完是「反斜杠 + n」两个字面字符），
 * 直接渲染就会在界面里看到 \n。这里统一还原成真实换行，并把连续空行收成一个段距。
 */
export const normalizeDiaryText = (raw: string): string =>
    String(raw || '')
        .replace(/\r\n?/g, '\n')
        // 字面量 \n / \r\n 不是换行符，日记正文里出现只可能是转义残留
        .replace(/\\r\\n|\\n/g, '\n')
        .replace(/\\r/g, '\n')
        .replace(/\\t/g, ' ')
        .replace(/[ \t]+\n/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();

/** 解析模型输出：正文、情绪与配图方案，配图最多三条且去掉空串。 */
export const parseCharacterDiaryPayload = (raw: string): CharacterDiaryPayload => {
    const cleaned = (raw || '').replace(/```json/gi, '').replace(/```/g, '').trim();
    const parsed: any = extractJson(cleaned);
    const text = typeof parsed?.text === 'string' ? parsed.text : '';
    const promptSource = Array.isArray(parsed?.images_prompts)
        ? parsed.images_prompts
        : Array.isArray(parsed?.imagesPrompts) ? parsed.imagesPrompts : [];
    const imagesPrompts = promptSource
        .map((value: unknown) => (typeof value === 'string' ? value.trim() : ''))
        .filter((value: string) => value.length > 0)
        .slice(0, CHAR_DIARY_IMAGE_LIMIT);
    return {
        text: normalizeDiaryText(text || salvageDiaryText(cleaned)),
        mood: typeof parsed?.mood === 'string' ? parsed.mood.trim() || undefined : undefined,
        imagesPrompts,
    };
};

export const createCharacterDiaryEntry = (
    charId: string,
    date: string,
    from: string,
    to: string,
): CharacterDiaryEntry => ({
    id: `cdiary-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    charId,
    date,
    contextFrom: from,
    contextTo: to,
    text: '',
    // 只装已经画好的 blobref 字符串；失败项单独进 imageFailures。
    images: [],
    imageFailures: [],
    imagesPrompts: [],
    createdAt: Date.now(),
    updatedAt: Date.now(),
});

/** 已生成配图（纯 blobref 字符串，只追加不覆盖，最多三张）。 */
export const characterDiaryImages = (entry: CharacterDiaryEntry): string[] =>
    (entry.images || []).filter(Boolean).slice(0, CHAR_DIARY_IMAGE_LIMIT);

/**
 * 老数据兼容：上一版把配图存成 `{url, prompt, status}` 对象数组，
 * 读回来统一压成 blobref 字符串数组，失败 / 未完成的挪进 imageFailures。
 * 结构不合法（非字符串、空值）的条目直接丢弃，避免渲染出坏图。
 */
export const normalizeCharacterDiaryEntry = (raw: CharacterDiaryEntry): CharacterDiaryEntry => {
    const images: string[] = [];
    const usedPrompts: string[] = [];
    const failures: CharacterDiaryImageFailure[] = [...(raw.imageFailures || [])];
    const legacy = Array.isArray(raw.images) ? (raw.images as unknown[]) : [];
    for (const item of legacy) {
        if (typeof item === 'string') {
            if (item.trim()) { images.push(item.trim()); usedPrompts.push(''); }
            continue;
        }
        const record = item as { url?: unknown; prompt?: unknown; status?: unknown; error?: unknown } | null;
        if (!record) continue;
        if (record.status === 'failed' && typeof record.prompt === 'string' && record.prompt.trim()) {
            failures.push({ prompt: record.prompt.trim(), error: String(record.error || '生成失败') });
            continue;
        }
        if (typeof record.url === 'string' && record.url.trim()) {
            images.push(record.url.trim());
            usedPrompts.push(typeof record.prompt === 'string' ? record.prompt.trim() : '');
        }
    }

    const planPrompts = Array.isArray(raw.imagesPrompts) ? raw.imagesPrompts : [];
    const storedUsed = Array.isArray(raw.imageUsedPrompts) ? raw.imageUsedPrompts : [];
    const seen = new Set<string>();
    const seenPrompts = new Set<string>();
    const keptImages: string[] = [];
    const keptUsed: string[] = [];
    images.forEach((url, index) => {
        if (seen.has(url) || keptImages.length >= CHAR_DIARY_IMAGE_LIMIT) return;
        seen.add(url);
        keptImages.push(url);
        // 老数据（纯字符串数组）没有逐图 prompt，按方案顺序补
        keptUsed.push(String(storedUsed[index] || usedPrompts[index] || planPrompts[keptImages.length - 1] || '').trim());
    });

    return {
        ...raw,
        // 老数据里可能存着二次转义的 \n，读回来一并还原成真实换行
        text: normalizeDiaryText(raw.text),
        images: keptImages,
        imageUsedPrompts: keptUsed,
        imageFailures: failures.filter((item, index) =>
            failures.findIndex(other => other.prompt === item.prompt) === index
            && !seenPrompts.has(item.prompt) && (seenPrompts.add(item.prompt), true)),
    };
};

/** 每张已生成图对应的画面描述，长度与 images 对齐。 */
export const characterDiaryImagePrompts = (entry: CharacterDiaryEntry): string[] => {
    const images = characterDiaryImages(entry);
    const used = Array.isArray(entry.imageUsedPrompts) ? entry.imageUsedPrompts : [];
    const plan = Array.isArray(entry.imagesPrompts) ? entry.imagesPrompts : [];
    return images.map((_, index) => String(used[index] || plan[index] || '').trim());
};

/** 还能再放几张：已生成 + 待重试都算占用，避免超过三张。 */
export const characterDiaryImageRoom = (entry: CharacterDiaryEntry): number =>
    Math.max(0, CHAR_DIARY_IMAGE_LIMIT - characterDiaryImages(entry).length - (entry.imageFailures?.length || 0));

/**
 * 还没尝试过的配图方案：按「这张图是用哪条描述画的」精确排除，不再用数量估算。
 * 失败项不算「已尝试」，它有自己的重试入口，不会被这里重复排进来。
 */
export const remainingCharacterDiaryPrompts = (entry: CharacterDiaryEntry): string[] => {
    const room = characterDiaryImageRoom(entry);
    if (room <= 0) return [];
    const used = new Set([
        ...characterDiaryImagePrompts(entry),
        ...(entry.imageFailures || []).map(item => item.prompt),
    ].filter(Boolean));
    return (entry.imagesPrompts || []).filter(prompt => prompt && !used.has(prompt)).slice(0, room);
};

/**
 * 方案用完但还没到三张时的兜底场景：从正文里挑一段具体描写，保证点击一定有反应。
 * 只取正文原句，不臆造新事件。
 */
export const fallbackCharacterDiaryScene = (entry: CharacterDiaryEntry): string => {
    const paragraphs = normalizeDiaryText(entry.text)
        .split('\n')
        .map(line => line.trim())
        .filter(line => line.length >= 12);
    const source = paragraphs
        .sort((a, b) => b.length - a.length)[0] || normalizeDiaryText(entry.text).slice(0, 160);
    if (!source) return '';
    return `日记里写到的这一段：${source.slice(0, 160)}`;
};

/**
 * 角色外观 / 人设来源：优先外貌配置（锁脸照 / 用户自填特征），同时带上角色档案里的
 * 基础描述；两者都没有时才退回最简一句。这里不写任何固定长相，换角色自动跟着变。
 */
export const characterDiaryAppearanceText = (char: CharacterProfile): string => {
    const parts: string[] = [];
    const persona = String(char.description || '').replace(/\s+/g, ' ').trim();
    if (persona) parts.push(`角色设定：${persona.slice(0, 240)}`);
    if (hasCharacterAppearance(char.appearanceConfig)) {
        const configured = buildCharacterAppearancePrompt('', char.appearanceConfig).replace(/\s*\n\s*/g, '；').trim();
        if (configured) parts.push(`外观：${configured}`);
    }
    if (!parts.length) parts.push(`角色设定：${char.name}本人（按角色档案还原其气质与日常穿着）`);
    return parts.join('\n');
};

/**
 * 把「场景描述」组装成一张以角色本人为主体的第三人称电影抓拍提示词。
 *
 * 三层约束缺一不可：主体是角色本人（不是静物空镜）、第三人称电影抓拍、外观取自当前角色。
 * 生图接口本身不做主体判断，只能靠提示词把「谁在做什么」写在最前面。
 */
export const buildCharacterDiaryImagePrompt = (char: CharacterProfile, scenePrompt: string): string => {
    const scene = String(scenePrompt || '').replace(/\s+/g, ' ').trim();
    if (!scene) return '';
    const appearance = characterDiaryAppearanceText(char);
    // 模型自己写了画幅就不再重复补一句。
    const landscape = /(16\s*[:：]\s*9|横版|landscape)/i.test(scene) ? '' : LANDSCAPE_HINT;
    return [
        `第三人称电影感抓拍（third-person cinematic candid shot）：画面主体是${char.name}本人，正在亲身经历这一幕，有清楚的人物动作与情绪；不要纯静物、不要空镜头、不要只有物品摆设。`,
        `这一刻：${scene}`,
        appearance,
        '镜头：35mm 胶片质感，浅景深，自然光，纪实抓拍视角，生活细节真实可辨；不要文字、水印、拼贴、多格漫画。',
        landscape,
    ].filter(Boolean).join('\n');
};

/** 角色生图参考图：沿用外貌配置里的锁脸照优先级，纯文生图协议会自动忽略。 */
export const characterDiaryReferenceImages = (char: CharacterProfile): string[] =>
    collectAppearanceReferenceImages(char.appearanceConfig);

export interface CharacterDiaryImageRunResult {
    entry: CharacterDiaryEntry;
    /** 用户主动取消（关页面 / 切角色），不算失败 */
    cancelled: boolean;
    /** 真正失败并留下重试入口的张数 */
    failed: number;
    generated: number;
}

/**
 * 串行画配图：一次一张，成功就回写并回调，失败记进 imageFailures。
 *
 * 两种模式：
 *   - 默认（追加）：成功一张 push 一张，绝不覆盖已有图片；
 *   - `replaceIndex`（单张重绘）：只替换该下标的图，其余图片与正文完全不动，
 *     失败时保留原图、只把这条描述记进 imageFailures 让用户再点一次。
 *
 * 生图接口本身不重试（避免重复扣费），重试只能由用户点击触发。
 */
export async function runCharacterDiaryImages(
    entry: CharacterDiaryEntry,
    options: {
        config?: ImageApiConfig | null;
        char: CharacterProfile;
        isCancelled?: () => boolean;
        onUpdate?: (entry: CharacterDiaryEntry) => void;
        /** 本轮要画的画面描述；不传则按方案补齐所有还没尝试过的 */
        prompts?: string[];
        /** 原位重绘第几张（0 起）；只接受一张描述 */
        replaceIndex?: number;
    },
): Promise<CharacterDiaryImageRunResult> {
    const config = options.config ?? readStoredImageApiConfig();
    if (!isImageApiReady(config)) throw new Error('请先在系统设置里配置生图 API');

    const base = normalizeCharacterDiaryEntry(entry);
    const replaceIndex = typeof options.replaceIndex === 'number' ? options.replaceIndex : undefined;
    const imageCount = characterDiaryImages(base).length;
    const redrawing = replaceIndex !== undefined && replaceIndex >= 0 && replaceIndex < imageCount;
    const queue = (options.prompts ?? (redrawing ? [] : remainingCharacterDiaryPrompts(base)))
        .map(prompt => String(prompt || '').trim())
        .filter(Boolean)
        .slice(0, redrawing ? 1 : undefined);
    const references = characterDiaryReferenceImages(options.char);

    let current: CharacterDiaryEntry = {
        ...base,
        images: [...characterDiaryImages(base)],
        imageUsedPrompts: [...characterDiaryImagePrompts(base)],
        imageFailures: [...(base.imageFailures || [])],
    };
    let cancelled = false;
    let failed = 0;
    let generated = 0;

    for (const prompt of queue) {
        if (options.isCancelled?.()) { cancelled = true; break; }
        if (!redrawing && current.images.length >= CHAR_DIARY_IMAGE_LIMIT) break;
        try {
            const { ref } = await generateImageWithApi(
                buildCharacterDiaryImagePrompt(options.char, prompt),
                config,
                {
                    appId: 'journal',
                    appName: '交换日记',
                    charId: entry.charId,
                    charName: options.char.name,
                    purpose: redrawing ? '角色独立日记单图重绘' : '角色独立日记配图',
                },
                references.length ? { referenceImages: references } : undefined,
            );
            generated++;
            if (redrawing) {
                // 原位替换：只动这一张，顺序与其它图都不变
                const nextImages = [...current.images];
                const nextUsed = [...(current.imageUsedPrompts || [])];
                nextImages[replaceIndex!] = ref;
                nextUsed[replaceIndex!] = prompt;
                current = {
                    ...current,
                    updatedAt: Date.now(),
                    images: nextImages,
                    imageUsedPrompts: nextUsed,
                    imageFailures: (current.imageFailures || []).filter(item => item.prompt !== prompt),
                };
            } else {
                current = {
                    ...current,
                    updatedAt: Date.now(),
                    // 追加，不覆盖任何历史图片
                    images: [...current.images, ref].slice(0, CHAR_DIARY_IMAGE_LIMIT),
                    imageUsedPrompts: [...(current.imageUsedPrompts || []), prompt].slice(0, CHAR_DIARY_IMAGE_LIMIT),
                    imageFailures: (current.imageFailures || []).filter(item => item.prompt !== prompt),
                };
            }
        } catch (error) {
            if (options.isCancelled?.()) { cancelled = true; break; }
            failed++;
            const message = error instanceof Error ? error.message : String(error);
            const failure: CharacterDiaryImageFailure = { prompt, error: message };
            current = {
                ...current,
                updatedAt: Date.now(),
                // 重绘失败保留原图，只留重试入口
                imageFailures: [...(current.imageFailures || []).filter(item => item.prompt !== prompt), failure],
            };
        }
        options.onUpdate?.(current);
    }

    return { entry: current, cancelled, failed, generated };
}

/** 同步进聊天时用的卡片载荷。图片保持 blobref，聊天里的 TokenImg 会自己解析。 */
export const buildCharacterDiaryCardPayload = (
    entry: CharacterDiaryEntry,
    char: CharacterProfile,
    user: UserProfile,
): Record<string, unknown> => {
    const images = characterDiaryImages(entry);
    return {
        type: 'char_diary_card',
        date: entry.date,
        rangeTo: entry.contextTo,
        charName: char.name,
        charAvatar: char.avatar || '',
        userName: user.name || '',
        text: entry.text,
        mood: entry.mood || '',
        images,
        imageCount: images.length,
    };
};
