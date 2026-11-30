/**
 * 集邮社 · 后台生成队列。
 *
 * 关键约束：
 *  - 抽卡只落占位卡，任何网络请求都在这里异步跑，UI 永远秒开；
 *  - 队列是模块级单例，不依赖 React 生命周期：切换 tab、返回桌面、组件卸载都不会中断；
 *  - 进度只写 localStorage 并广播事件，界面重新挂载后从存储里读到最新状态，天然可恢复；
 *  - 单角色串行执行，避免并发打爆生图接口；失败只标记该卡，不阻塞后续任务。
 */
import type { APIConfig, CharacterProfile, UserProfile } from '../types';
import {
    applyStampDraftToCard,
    cardDrawContext,
    findDuplicateStamp,
    generateStampDraft,
    generateStampImage,
    generateNextChapter,
    isStampImageReady,
    loadStampCollection,
    saveStampCollection,
    stampCardIsDuo,
    type StampCard,
    type StampCollectionData,
} from './stampCollection';

export interface StampQueueContext {
    char: CharacterProfile;
    user: UserProfile;
    apiConfig: APIConfig;
}

type QueueListener = (charId: string, data: StampCollectionData) => void;

const listeners = new Set<QueueListener>();
const contexts = new Map<string, StampQueueContext>();
const running = new Set<string>();

/** 订阅队列产出；返回取消订阅函数。 */
export function subscribeStampQueue(listener: QueueListener): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

function emit(charId: string, data: StampCollectionData) {
    for (const listener of listeners) {
        try {
            listener(charId, data);
        } catch {
            // 单个订阅者异常不影响队列。
        }
    }
}

function persist(charId: string, data: StampCollectionData) {
    saveStampCollection(charId, data);
    emit(charId, data);
}

function patchCard(
    charId: string,
    ctx: StampQueueContext,
    cardId: string,
    updater: (card: StampCard) => StampCard,
): StampCollectionData | null {
    const data = loadStampCollection(charId, ctx.char, ctx.user);
    if (!data) return null;
    const next: StampCollectionData = {
        ...data,
        cards: data.cards.map(card => (card.id === cardId ? updater(card) : card)),
    };
    persist(charId, next);
    return next;
}

type QueueJob =
    | { kind: 'text'; card: StampCard }
    | { kind: 'chapter'; card: StampCard }
    | { kind: 'image'; card: StampCard };

/** 文本优先 → 预生成 02/03 段 → 再画卡面。 */
function pickNextJob(data: StampCollectionData): QueueJob | null {
    const writing = data.cards.find(card => card.status === 'writing');
    if (writing) return { kind: 'text', card: writing };
    const chapter = data.cards.find(card => card.status === 'ready'
        && card.chapterStatus !== 'done'
        && card.chapterStatus !== 'writing'
        && card.chapterStatus !== 'failed'
        && card.chapters.length < (card.finale ? 1 : 2));
    if (chapter) return { kind: 'chapter', card: chapter };
    const painting = data.cards.find(card => card.imageStatus === 'pending' && card.status === 'ready');
    if (painting) return { kind: 'image', card: painting };
    return null;
}

async function runTextJob(charId: string, ctx: StampQueueContext, card: StampCard) {
    const data = loadStampCollection(charId, ctx.char, ctx.user);
    if (!data) return;
    try {
        const draft = await generateStampDraft({
            char: ctx.char,
            user: ctx.user,
            api: ctx.apiConfig,
            rarity: card.rarity,
            context: { ...cardDrawContext(card), couple: null },
            settings: data.settings,
        });
        const duplicate = findDuplicateStamp(
            { ...data, cards: data.cards.filter(item => item.id !== card.id) },
            { title: draft.title, rarity: card.rarity, poolId: card.poolId, worldline: card.worldline, theme: card.theme },
        );
        patchCard(charId, ctx, card.id, current => ({
            ...applyStampDraftToCard(current, draft, { letterLine: draft.letterLine }),
            duplicateOf: duplicate?.id,
            // 自动画卡面：文案好了就排队画；否则留给用户手动。
            imageStatus: data.settings.automation.autoPaint ? 'pending' : 'off',
            error: undefined,
        }));
        // 抽卡结果一律不进私聊：只有用户在详情页主动「把信寄进聊天 / 发给他看」才单次推送。
    } catch (error) {
        patchCard(charId, ctx, card.id, current => ({
            ...current,
            status: card.rarity === 'SSR' ? 'failed' : 'failed',
            error: error instanceof Error ? error.message.slice(0, 200) : '生成失败',
        }));
    }
}

async function runChapterJob(charId: string, ctx: StampQueueContext, card: StampCard) {
    const target = card.finale ? 1 : 2;
    patchCard(charId, ctx, card.id, current => ({ ...current, chapterStatus: 'writing' }));
    try {
        for (let guard = 0; guard < target; guard += 1) {
            const latest = loadStampCollection(charId, ctx.char, ctx.user);
            const current = latest?.cards.find(item => item.id === card.id);
            if (!current) return;
            if (current.chapters.length >= (current.finale ? 1 : 2)) break;
            const chapter = await generateNextChapter({
                char: ctx.char,
                user: ctx.user,
                api: ctx.apiConfig,
                card: current,
                pool: cardDrawContext(current),
            });
            patchCard(charId, ctx, card.id, item => ({
                ...item,
                chapters: [...item.chapters, chapter],
            }));
        }
        patchCard(charId, ctx, card.id, current => ({ ...current, chapterStatus: 'done' }));
    } catch (error) {
        patchCard(charId, ctx, card.id, current => ({
            ...current,
            chapterStatus: 'failed',
            error: error instanceof Error ? error.message.slice(0, 200) : '续写失败',
        }));
    }
}

async function runImageJob(charId: string, ctx: StampQueueContext, card: StampCard) {
    const data = loadStampCollection(charId, ctx.char, ctx.user);
    if (!data) return;
    const imageConfig = ctx.apiConfig.imageApi;
    if (!isStampImageReady(imageConfig)) {
        patchCard(charId, ctx, card.id, current => ({
            ...current,
            imageStatus: 'failed',
            error: '还没有配置生图接口',
        }));
        return;
    }
    patchCard(charId, ctx, card.id, current => ({ ...current, imageStatus: 'painting', error: undefined }));
    try {
        const shot = await generateStampImage({
            char: ctx.char,
            user: ctx.user,
            basePrompt: card.imagePrompt || `${card.title}。${card.caption}`,
            duo: stampCardIsDuo(card.poolId, card.rarity),
            keepFixedOutfit: card.poolId === 'daily' || card.poolId === 'birthday_char',
            artStyle: data.settings.rules.artStyle,
            config: imageConfig,
            purpose: '抽取邮票卡面',
        });
        patchCard(charId, ctx, card.id, current => ({
            ...current,
            imageRef: shot.ref,
            imagePrompt: shot.prompt || current.imagePrompt,
            imageStatus: 'done',
            error: undefined,
        }));
    } catch (error) {
        patchCard(charId, ctx, card.id, current => ({
            ...current,
            imageStatus: 'failed',
            error: error instanceof Error ? error.message.slice(0, 200) : '卡面没有冲洗出来',
        }));
    }
}

async function pump(charId: string) {
    if (running.has(charId)) return;
    running.add(charId);
    try {
        for (let guard = 0; guard < 200; guard += 1) {
            const ctx = contexts.get(charId);
            if (!ctx) return;
            const data = loadStampCollection(charId, ctx.char, ctx.user);
            if (!data) return;
            const job = pickNextJob(data);
            if (!job) return;
            if (job.kind === 'text') await runTextJob(charId, ctx, job.card);
            else if (job.kind === 'chapter') await runChapterJob(charId, ctx, job.card);
            else await runImageJob(charId, ctx, job.card);
        }
    } finally {
        running.delete(charId);
    }
}

/** 注册运行上下文并立刻开始消费积压任务；重复注册会覆盖凭据。 */
export function startStampQueue(charId: string, ctx: StampQueueContext): void {
    if (!charId) return;
    contexts.set(charId, ctx);
    void pump(charId);
}

/** 组件卸载时只解除上下文引用，不打断正在跑的任务。 */
export function detachStampQueue(charId: string): void {
    contexts.delete(charId);
}

/** 有新的占位卡写入后调用，唤醒队列。 */
export function kickStampQueue(charId: string): void {
    void pump(charId);
}

export const isStampQueueRunning = (charId: string): boolean => running.has(charId);
