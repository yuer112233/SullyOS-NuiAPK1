/**
 * 情侣空间 · 数据与能力层。
 *
 * 这里只做三件事：
 *  1. 把「这个角色 × 这个用户」的情侣空间数据落到 localStorage（用户空间切换由
 *     installSpaceStorage 的 Storage 门面自动隔离，本文件不需要感知空间 id）；
 *  2. 动态拼装角色 / 用户 / 世界书 / 记忆宫殿 / 今日日程，供各模块生成文本；
 *  3. 把生成内容接到现有生图接口，返回可直接展示与保存的 blobref 令牌。
 *
 * 所有角色称谓、外貌、穿搭、日程都从当前 CharacterProfile / UserProfile 读取，
 * 本文件不写死任何角色专有名词。
 */
import type {
    APIConfig, CharacterProfile, ImageApiConfig,
    ScheduleSlot, UserProfile,
} from '../types';
import { AppID } from '../types';
import { ContextBuilder } from './context';
import { injectMemoryPalace } from './memoryPalace/pipeline';
import { extractContent, safeFetchJson } from './safeApi';
import { resolveDialogueApi } from './characterApi';
import { normalizeLlmBaseUrl } from './llmEndpoint';
import { DB } from './db';
import { getDailyScheduleForChar } from './dailySchedule';
import { getCurrentScheduleSlotIndex, getScheduleWallClock } from './scheduleTime';
import { getLocalDateKey } from './localDate';
import { buildCharacterAppearancePrompt, collectAppearanceReferenceImages } from './characterAppearance';
import { generateImageWithApi, isImageApiReady, readStoredImageApiConfig, type GeneratedImage } from './imageApi';

// ─── 数据类型 ────────────────────────────────────────────────

export type CoupleRuleStatus = 'active' | 'done';

export interface CoupleRule {
    id: string;
    text: string;
    status: CoupleRuleStatus;
    createdAt: number;
    doneAt?: number;
}

export interface CoupleWish {
    id: string;
    title: string;
    note?: string;
    dueDate?: string;
    done: boolean;
    createdAt: number;
    doneAt?: number;
}

export interface CoupleWardrobe {
    char: string[];
    user: string[];
}

export interface CouplePhoto {
    id: string;
    ref: string;
    prompt: string;
    createdAt: number;
}

export type CoupleEmotionTone = 'calm' | 'sad' | 'angry' | 'anxious' | 'tired' | 'happy';

export interface CoupleMediation {
    id: string;
    createdAt: number;
    userTone: CoupleEmotionTone;
    charTone: CoupleEmotionTone;
    userWords: string;
    innerVoice: string;
    agreement: string;
}

export interface CoupleSpaceData {
    version: 1;
    /** 顶部背景大图（blobref / data URL / http）。 */
    background?: string;
    charAvatar?: string;
    userAvatar?: string;
    charNickname?: string;
    userNickname?: string;
    /** 相识 / 相恋起始日，YYYY-MM-DD。 */
    startDate: string;
    /** 双方专属暗号。 */
    secretCode?: string;
    /** 纪念铭牌文字。 */
    plaque?: string;
    /** 用户此刻的状态，可手动填写或从快捷标签 / 近期记录读取。 */
    userStatus?: string;
    statusUpdatedAt?: number;
    rules: CoupleRule[];
    wishes: CoupleWish[];
    wardrobe: CoupleWardrobe;
    photos: CouplePhoto[];
    mediations: CoupleMediation[];
}

export const EMOTION_META: Record<CoupleEmotionTone, { label: string; score: number; emoji: string }> = {
    calm: { label: '平静', score: 1, emoji: '🌿' },
    tired: { label: '疲惫', score: 2, emoji: '🫠' },
    sad: { label: '失落', score: 3, emoji: '🌧️' },
    anxious: { label: '焦虑', score: 4, emoji: '🌀' },
    angry: { label: '生气', score: 5, emoji: '🔥' },
    happy: { label: '开心', score: 1, emoji: '☀️' },
};

// ─── 存取 ───────────────────────────────────────────────────

const STORAGE_PREFIX = 'os_couple_space_v1:';

const textValue = (value: unknown): string | undefined =>
    typeof value === 'string' && value.trim() ? value.trim() : undefined;

const uniqueStrings = (value: unknown): string[] => Array.isArray(value)
    ? Array.from(new Set(value.map(item => typeof item === 'string' ? item.trim() : '').filter(Boolean)))
    : [];

const newId = (prefix: string) => `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

const todayKey = () => getLocalDateKey();

export function splitWardrobeText(value: unknown): string[] {
    if (typeof value !== 'string') return [];
    return Array.from(new Set(value
        .split(/[\n、,，;；/]+/)
        .map(item => item.trim())
        .filter(Boolean)));
}

/** 角色初始衣橱：只读角色卡里用户自己填的固定着装，不预设任何衣物。 */
export function seedCharWardrobe(char: CharacterProfile): string[] {
    return splitWardrobeText(char.appearanceConfig?.outfit);
}

/** 用户初始衣橱：读取用户空间里保存过的 3D 搭配名称。 */
export function seedUserWardrobe(user: UserProfile): string[] {
    return uniqueStrings((user.wardrobeOutfits || []).map(outfit => outfit?.name));
}

function emptyData(): CoupleSpaceData {
    return {
        version: 1,
        startDate: todayKey(),
        rules: [],
        wishes: [],
        wardrobe: { char: [], user: [] },
        photos: [],
        mediations: [],
    };
}

function normalizeData(raw: unknown): CoupleSpaceData {
    const source = (raw && typeof raw === 'object' ? raw : {}) as Partial<CoupleSpaceData>;
    const startDate = /^\d{4}-\d{2}-\d{2}$/.test(String(source.startDate || ''))
        ? String(source.startDate)
        : todayKey();
    return {
        version: 1,
        background: textValue(source.background),
        charAvatar: textValue(source.charAvatar),
        userAvatar: textValue(source.userAvatar),
        charNickname: textValue(source.charNickname),
        userNickname: textValue(source.userNickname),
        startDate,
        secretCode: textValue(source.secretCode),
        plaque: textValue(source.plaque),
        userStatus: textValue(source.userStatus),
        statusUpdatedAt: Number.isFinite(source.statusUpdatedAt) ? Number(source.statusUpdatedAt) : undefined,
        rules: Array.isArray(source.rules)
            ? source.rules
                .filter(rule => rule && typeof rule.text === 'string' && rule.text.trim())
                .map(rule => ({
                    id: String(rule.id || newId('rule')),
                    text: String(rule.text).trim().slice(0, 500),
                    status: rule.status === 'done' ? 'done' as const : 'active' as const,
                    createdAt: Number.isFinite(rule.createdAt) ? Number(rule.createdAt) : Date.now(),
                    doneAt: Number.isFinite(rule.doneAt) ? Number(rule.doneAt) : undefined,
                }))
            : [],
        wishes: Array.isArray(source.wishes)
            ? source.wishes
                .filter(wish => wish && typeof wish.title === 'string' && wish.title.trim())
                .map(wish => ({
                    id: String(wish.id || newId('wish')),
                    title: String(wish.title).trim().slice(0, 200),
                    note: textValue(wish.note)?.slice(0, 1000),
                    dueDate: /^\d{4}-\d{2}-\d{2}$/.test(String(wish.dueDate || '')) ? String(wish.dueDate) : undefined,
                    done: wish.done === true,
                    createdAt: Number.isFinite(wish.createdAt) ? Number(wish.createdAt) : Date.now(),
                    doneAt: Number.isFinite(wish.doneAt) ? Number(wish.doneAt) : undefined,
                }))
            : [],
        wardrobe: {
            char: uniqueStrings(source.wardrobe?.char),
            user: uniqueStrings(source.wardrobe?.user),
        },
        photos: Array.isArray(source.photos)
            ? source.photos
                .filter(photo => photo && typeof photo.ref === 'string' && photo.ref)
                .map(photo => ({
                    id: String(photo.id || newId('photo')),
                    ref: String(photo.ref),
                    prompt: typeof photo.prompt === 'string' ? photo.prompt : '',
                    createdAt: Number.isFinite(photo.createdAt) ? Number(photo.createdAt) : Date.now(),
                }))
            : [],
        mediations: Array.isArray(source.mediations)
            ? source.mediations
                .filter(item => item && typeof item.innerVoice === 'string')
                .map(item => ({
                    id: String(item.id || newId('mediate')),
                    createdAt: Number.isFinite(item.createdAt) ? Number(item.createdAt) : Date.now(),
                    userTone: Object.prototype.hasOwnProperty.call(EMOTION_META, item.userTone) ? item.userTone : 'calm',
                    charTone: Object.prototype.hasOwnProperty.call(EMOTION_META, item.charTone) ? item.charTone : 'calm',
                    userWords: typeof item.userWords === 'string' ? item.userWords : '',
                    innerVoice: String(item.innerVoice),
                    agreement: typeof item.agreement === 'string' ? item.agreement : '',
                }))
            : [],
    };
}

export function loadCoupleSpace(charId: string): CoupleSpaceData | null {
    try {
        if (typeof localStorage === 'undefined' || !charId) return null;
        const raw = localStorage.getItem(`${STORAGE_PREFIX}${charId}`);
        if (!raw) return null;
        return normalizeData(JSON.parse(raw));
    } catch {
        return null;
    }
}

export function saveCoupleSpace(charId: string, data: CoupleSpaceData): void {
    try {
        if (typeof localStorage === 'undefined' || !charId) return;
        localStorage.setItem(`${STORAGE_PREFIX}${charId}`, JSON.stringify(data));
    } catch {
        // 配额或隐私模式失败时不打断界面；调用方仍有内存态可用。
    }
}

/** 首次进入时按当前角色 / 用户初始化衣橱，并立即落盘。 */
export function ensureCoupleSpace(char: CharacterProfile, user: UserProfile): CoupleSpaceData {
    const stored = loadCoupleSpace(char.id);
    if (stored) return stored;
    const data: CoupleSpaceData = {
        ...emptyData(),
        wardrobe: {
            char: seedCharWardrobe(char),
            user: seedUserWardrobe(user),
        },
    };
    saveCoupleSpace(char.id, data);
    return data;
}

export function hasOwnCharAvatar(data: CoupleSpaceData): boolean {
    return !!data.charAvatar;
}

export function daysTogether(startDate: string, at: Date = new Date()): number {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(startDate);
    if (!match) return 1;
    const start = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
    const today = new Date(at.getFullYear(), at.getMonth(), at.getDate());
    const diff = Math.floor((today.getTime() - start.getTime()) / 86_400_000) + 1;
    return Math.max(diff, 1);
}

// ─── 日程 ───────────────────────────────────────────────────

export interface CoupleScheduleView {
    dateKey: string;
    current: ScheduleSlot | null;
    next: ScheduleSlot | null;
}

const minutesOf = (startTime: string): number => {
    const [h, m] = String(startTime || '').split(':').map(Number);
    return Number.isFinite(h) && Number.isFinite(m) ? h * 60 + m : -1;
};

/** 只读取角色今天的日程，并按角色当地墙上时间找到「正在做」和「下一项」。 */
export async function getCoupleScheduleView(char: CharacterProfile): Promise<CoupleScheduleView> {
    const schedule = await getDailyScheduleForChar(char);
    const slots = schedule?.slots || [];
    const wallClock = getScheduleWallClock(char);
    const nowMinutes = wallClock.getHours() * 60 + wallClock.getMinutes();
    const index = getCurrentScheduleSlotIndex(slots, char);
    const current = index >= 0 ? slots[index] : null;
    const next = slots.find(slot => minutesOf(slot.startTime) > nowMinutes) || null;
    return { dateKey: getLocalDateKey(wallClock), current, next };
}

// ─── 用户近期记录 ───────────────────────────────────────────

/** 最近一篇交换日记里用户写的字，作为「读取近期记录」的来源；没有日记就退回最近一条用户消息。 */
export async function readRecentUserRecord(charId: string): Promise<string> {
    try {
        const entries = await DB.getDiariesByCharId(charId);
        const latest = [...entries]
            .filter(entry => entry?.userPage?.text?.trim())
            .sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0))[0];
        if (latest) return latest.userPage.text.replace(/\s+/g, ' ').trim().slice(0, 60);
    } catch {
        // 日记读取失败时继续尝试最近聊天。
    }
    try {
        const rows = await DB.getRecentMessagesByCharId(charId, 24, true);
        for (let i = rows.length - 1; i >= 0; i -= 1) {
            const content = rows[i]?.role === 'user' && typeof rows[i].content === 'string'
                ? rows[i].content.trim()
                : '';
            if (content && !content.startsWith('[') && !content.startsWith('data:') && !content.startsWith('blobref:')) {
                return content.replace(/\s+/g, ' ').slice(0, 60);
            }
        }
    } catch {
        // 聊天也读不到时返回空字符串，由界面提示用户手动填写。
    }
    return '';
}

// ─── 大模型调用 ─────────────────────────────────────────────

type LlmTurn = { role: 'user' | 'assistant'; content: string };

async function callCoupleLlm(args: {
    char: CharacterProfile;
    user: UserProfile;
    api: APIConfig;
    purpose: string;
    instructions: string;
    history?: LlmTurn[];
    probe?: string;
    maxTokens?: number;
}): Promise<string> {
    const { char, user } = args;
    const api = resolveDialogueApi(args.api, char);
    const base = normalizeLlmBaseUrl(api.baseUrl, api.apiType);
    if (!base || !String(api.model || '').trim()) {
        throw new Error('还没有可用的对话模型：请先到设置里配置对话 API');
    }

    // 记忆宫殿在请求副本上召回，不污染角色对象。
    const working = { ...char };
    try {
        await injectMemoryPalace(working, [], args.probe || `${char.name} ${user.name} ${args.purpose}`, user.name);
    } catch {
        // 向量库未配置 / 失败时不阻塞生成。
    }

    const messages = await ContextBuilder.buildCharacterRequest(
        { char: working, user, instructions: args.instructions, scene: 'apps.stamp' },
        args.history || [],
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
            temperature: typeof api.temperature === 'number' ? api.temperature : 0.9,
            max_tokens: args.maxTokens || 1600,
            stream: false,
        }),
    }, 0, 120_000, {
        appId: AppID.CoupleSpace,
        appName: '情侣空间',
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
    const tryParse = (value: string): T | null => {
        try { return JSON.parse(value) as T; } catch { return null; }
    };
    const direct = tryParse(text);
    if (direct) return direct;
    for (const [open, close] of [['[', ']'], ['{', '}']] as const) {
        const start = text.indexOf(open);
        const end = text.lastIndexOf(close);
        if (start >= 0 && end > start) {
            const parsed = tryParse(text.slice(start, end + 1));
            if (parsed) return parsed;
        }
    }
    return null;
}

const cleanLines = (raw: string): string[] => raw
    .split(/\r?\n/)
    .map(line => line.replace(/^[\s\-*•·\d.、)）]+/, '').replace(/^["'「]|["'」]$/g, '').trim())
    .filter(Boolean);

/** 让模型结合双方人设，推荐 3 个情侣摄影题材。 */
export async function generatePhotoIdeas(
    char: CharacterProfile,
    user: UserProfile,
    api: APIConfig,
): Promise<string[]> {
    const raw = await callCoupleLlm({
        char,
        user,
        api,
        purpose: '推荐情侣摄影题材',
        instructions: `你是情侣写真企划。只输出一个 JSON 字符串数组，包含 3 个摄影题材组合，不要 Markdown、不要解释。`
            + `每个题材都要结合「${char.name}」与「${user.name}」的人设、关系状态和生活背景，写成能直接放进拍摄清单的短语；`
            + `三个题材之间要有明显差异（例如日常、仪式感、幻想），不要空泛套话。`,
        history: [{ role: 'user', content: `请给「${char.name}」和「${user.name}」推荐 3 个摄影题材组合。` }],
        probe: `${char.name} ${user.name} 摄影 题材 写真`,
        maxTokens: 600,
    });
    const parsed = parseJsonLoose<unknown>(raw);
    const list = Array.isArray(parsed)
        ? parsed.map(item => typeof item === 'string' ? item.trim() : '').filter(Boolean)
        : cleanLines(raw);
    return Array.from(new Set(list)).slice(0, 3);
}

/** 衣橱 AI：按风格扩写 4 套契合人设的服饰词条。 */
export async function generateWardrobeItems(
    char: CharacterProfile,
    user: UserProfile,
    api: APIConfig,
    options: { who: 'char' | 'user'; style: string; existing: string[] },
): Promise<string[]> {
    const owner = options.who === 'char' ? char.name : user.name;
    const existing = options.existing.slice(0, 30).join('、') || '（暂无）';
    const raw = await callCoupleLlm({
        char,
        user,
        api,
        purpose: '生成衣橱词条',
        instructions: `你在为「${owner}」扩充衣橱标签。只输出一个 JSON 字符串数组，包含 4 个服饰词条，不要 Markdown、不要解释。`
            + `词条要具体到可写进画面描述（例如版型、材质、颜色、配饰组合），必须契合这个人的人设与气质。`
            + `已经拥有的词条：${existing}。不要重复它们。`,
        history: [{
            role: 'user',
            content: `请为「${owner}」生成 4 套服饰词条。风格或需求：${options.style.trim() || '贴合这个人日常会穿的风格'}。`,
        }],
        probe: `${owner} 穿搭 服装 衣柜 风格`,
        maxTokens: 600,
    });
    const parsed = parseJsonLoose<unknown>(raw);
    const list = Array.isArray(parsed)
        ? parsed.map(item => typeof item === 'string' ? item.trim() : '').filter(Boolean)
        : cleanLines(raw);
    return Array.from(new Set(list)).slice(0, 6);
}

/** 把一句场景描述扩写成可直接生图的画面描述。 */
export async function expandPhotoScene(
    char: CharacterProfile,
    user: UserProfile,
    api: APIConfig,
    scene: string,
): Promise<string> {
    return callCoupleLlm({
        char,
        user,
        api,
        purpose: '扩写合影画面',
        instructions: `你在为一对情侣合影扩写画面描述。只输出一段可直接送进绘图模型的文字，不要标题、不要解释。`
            + `必须写明：在哪儿、环境光线、两人正在做什么、彼此的动作细节与视线关系；保持「${char.name}」和「${user.name}」的外貌与关系自然一致。`
            + `不要添加画面里没有的人物，不要出现文字水印。`,
        history: [{ role: 'user', content: `原始描述：${scene.trim() || '两个人在日常场景里的合影'}` }],
        probe: `${char.name} ${user.name} 合影 画面 描述`,
        maxTokens: 900,
    });
}

/** 调解室：角色视角的未消音心声 + 建议的和解约定。 */
export async function generateInnerVoice(
    char: CharacterProfile,
    user: UserProfile,
    api: APIConfig,
    input: { userTone: CoupleEmotionTone; charTone: CoupleEmotionTone; userWords: string },
): Promise<{ innerVoice: string; agreement: string }> {
    let history: LlmTurn[] = [];
    try {
        const rows = await DB.getRecentMessagesByCharId(char.id, 24, true);
        history = rows
            .filter(row => (row.role === 'user' || row.role === 'assistant')
                && typeof row.content === 'string'
                && row.content.trim()
                && !row.content.startsWith('data:')
                && !row.content.startsWith('[')
                && !row.content.startsWith('blobref:'))
            .slice(-12)
            .map(row => ({
                role: row.role as 'user' | 'assistant',
                content: String(row.content).replace(/\s+/g, ' ').slice(0, 400),
            }));
    } catch {
        // 聊天读取失败不阻塞调解。
    }

    const raw = await callCoupleLlm({
        char,
        user,
        api,
        purpose: '调解室心声回执',
        instructions: `你在扮演「${char.name}」写一段只属于自己的内心独白，用于两人闹别扭后的复盘。`
            + `不是对「${user.name}」说的话，而是卸下表演后的真实想法：在意什么、误解在哪、后悔什么、想怎么靠近。`
            + `语气必须符合角色本人，可以别扭、可以嘴硬，但不要攻击、不要编造未发生的事实。`
            + `同时给出一条双方都能接受的和解约定。只输出 JSON 对象：{"innerVoice":"第一人称独白，150-350字","agreement":"一句可执行的和解约定"}。不要 Markdown。`,
        history: [
            ...history,
            {
                role: 'user',
                content: `此刻「${user.name}」的情绪是「${EMOTION_META[input.userTone].label}」，`
                    + `「${char.name}」自己的情绪是「${EMOTION_META[input.charTone].label}」。`
                    + `「${user.name}」想说的是：${input.userWords.trim() || '（没有写具体经过，只留下情绪）'}`,
            },
        ],
        probe: `${char.name} ${user.name} 心声 情绪 复盘 和解`,
        maxTokens: 1400,
    });

    const parsed = parseJsonLoose<{ innerVoice?: unknown; agreement?: unknown }>(raw);
    const innerVoice = typeof parsed?.innerVoice === 'string' ? parsed.innerVoice.trim() : raw.trim();
    const agreement = typeof parsed?.agreement === 'string' ? parsed.agreement.trim() : '';
    if (!innerVoice) throw new Error('模型没有写出心声，请稍后再试');
    return { innerVoice, agreement };
}

// ─── 生图 ───────────────────────────────────────────────────

export type PhotoStyle = '照片' | '油画' | '日系动画' | '3D动画';
export type PhotoLayout = '单张' | '四宫格' | '拍立得';
export type PhotoSize = '跟随设置' | '竖' | '方' | '横';

export interface PhotoOptions {
    themes: string[];
    scene: string;
    charOutfits: string[];
    userOutfits: string[];
    style: PhotoStyle;
    layout: PhotoLayout;
    size: PhotoSize;
}

const STYLE_PROMPT: Record<PhotoStyle, string> = {
    照片: '写实摄影质感，自然光影，真实皮肤与织物纹理，浅景深',
    油画: '古典油画质感，厚涂笔触，柔和暗部过渡，画面有绘画肌理',
    日系动画: '日系动画电影质感，干净线条，通透高光，柔和色彩分级',
    '3D动画': '3D 动画电影质感，立体光影，细腻材质，干净背景层次',
};

const LAYOUT_PROMPT: Record<PhotoLayout, string> = {
    单张: '单张完整构图，人物关系清晰',
    四宫格: '2×2 四宫格拼图，四格是同一对人物在不同瞬间的连拍，格与格之间有细边框分隔',
    拍立得: '拍立得相纸构图，保留白色边框与轻微复古色偏，像刚显影出来的合影',
};

const SIZE_PROMPT: Record<PhotoSize, string> = {
    跟随设置: '',
    竖: '竖版 3:4 构图',
    方: '方形 1:1 构图',
    横: '横幅 16:9 构图',
};

/** 汇总双方动态信息，拼出最终生图提示词。 */
export function composePhotoPrompt(
    char: CharacterProfile,
    user: UserProfile,
    options: PhotoOptions,
    sceneOverride?: string,
): string {
    const scene = (sceneOverride || options.scene).trim();
    const parts: string[] = [`「${char.name}」与「${user.name}」的合影。`];
    if (options.themes.length) parts.push(`题材：${options.themes.join('、')}。`);
    parts.push(scene ? `场景与动作：${scene}` : '场景与动作：两人自然待在一起，画面有生活气息。');
    if (options.charOutfits.length) parts.push(`${char.name} 的造型：${options.charOutfits.join('、')}。`);
    if (options.userOutfits.length) parts.push(`${user.name} 的造型：${options.userOutfits.join('、')}。`);
    if (user.bio?.trim()) parts.push(`${user.name} 的本人特征：${user.bio.trim().slice(0, 240)}。`);
    parts.push(`画风：${STYLE_PROMPT[options.style]}。`);
    parts.push(`排版：${LAYOUT_PROMPT[options.layout]}。`);
    const size = SIZE_PROMPT[options.size];
    if (size) parts.push(`${size}。`);
    parts.push('画面中只有这两个人，不出现文字、水印或额外人物。');
    // 用户这次选了具体穿搭时，不再重复注入角色卡里的「固定着装」，避免两套衣服互相打架；
    // 脸 / 身材 / 风格与参考图仍照常生效。
    const appearance = options.charOutfits.length
        ? { ...char.appearanceConfig, outfit: undefined }
        : char.appearanceConfig;
    return buildCharacterAppearancePrompt(parts.join(''), appearance);
}

/** 调系统生图接口，返回可落入情侣空间的图片令牌。 */
export async function generateCouplePhoto(
    char: CharacterProfile,
    user: UserProfile,
    options: PhotoOptions,
    config: ImageApiConfig | null | undefined,
    sceneOverride?: string,
): Promise<GeneratedImage & { prompt: string }> {
    const effective = isImageApiReady(config) ? config : readStoredImageApiConfig();
    if (!isImageApiReady(effective)) {
        throw new Error('还没有开启生图：请到设置 → API 配置 → 生图里填好地址、Key 与模型');
    }
    const prompt = composePhotoPrompt(char, user, options, sceneOverride);
    const generated = await generateImageWithApi(prompt, effective, {
        appId: AppID.CoupleSpace,
        appName: '情侣空间',
        charId: char.id,
        charName: char.name,
        purpose: '情侣合影',
    }, {
        referenceImages: collectAppearanceReferenceImages(char.appearanceConfig),
    });
    return { ...generated, prompt };
}
