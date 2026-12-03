import type { APIConfig, CharacterProfile, RealtimeConfig, ScheduleSlot, UserProfile } from '../types';
import { DB } from './db';
import { mutateFriendFeed, readFriendFeed } from './friendFeed';
import { resolveFriendFeedSettings, type FriendFeedSettings } from './friendFeedSettings';
import { getDailyScheduleForChar } from './dailySchedule';
import { getCurrentScheduleSlotIndex, getScheduleWallClock } from './scheduleTime';
import { refreshFriendFeed } from './friendFeedRefresh';
import { weightedFriendPick } from './friendFeedCommunity';
import { trackEvent } from './analytics';

const DAY_MS = 24 * 60 * 60 * 1000;
/** 两次自动尝试之间至少隔这么久，避免模型没写出帖子时每轮都打一次 API。 */
const ATTEMPT_GAP_MS = 60 * 60 * 1000;

const BUSY_ACTIVITY = /睡|午休|小憩|上班|工作|加班|开会|会议|上课|课程|考试|值班|通勤|赶路|出差|手术|拍摄|演出|飞行|训练|忙/;

export type AutoPostGateReason = 'ok' | 'disabled' | 'daily-limit' | 'gap' | 'busy';

export interface AutoPostGateInput {
    posts: { authorId: string; authorKind?: string; createdAt: number }[];
    charId: string;
    settings: Pick<FriendFeedSettings, 'autoPostEnabled' | 'autoPostDailyLimit' | 'autoPostRespectSchedule'>;
    now: number;
    /** 角色当地墙上时间的日期；用于夜间禁发。 */
    wallClock?: Date;
    /** 今天的日程时段；hasSchedule=false 表示今天没有日程，不做作息判断。 */
    hasSchedule?: boolean;
    slot?: ScheduleSlot | null;
}

/** 按每日上限把发帖间隔摊开；上限越少，间隔越长。 */
export function autoPostGapMs(limit: number): number {
    return Math.max(90 * 60 * 1000, Math.floor(DAY_MS / Math.max(1, Math.min(5, Math.round(limit) || 1))));
}

export function isBusyFriendSchedule(slot: ScheduleSlot | null | undefined, hour: number): boolean {
    if (hour >= 1 && hour < 7) return true;
    if (!slot) return false;
    return BUSY_ACTIVITY.test(`${slot.activity || ''} ${slot.description || ''}`);
}

/** 纯判定：开关、24 小时上限、发帖间隔、作息/日程忙碌，任一不满足都不发。 */
export function evaluateAutoPostGate(input: AutoPostGateInput): AutoPostGateReason {
    const { posts, charId, settings, now } = input;
    if (!settings.autoPostEnabled) return 'disabled';
    const own = posts.filter(post => post.authorId === charId && post.authorKind !== 'npc' && post.createdAt > now - DAY_MS);
    const limit = Math.max(1, Math.min(5, Math.round(settings.autoPostDailyLimit) || 1));
    if (own.length >= limit) return 'daily-limit';
    const last = own.reduce((latest, post) => Math.max(latest, post.createdAt), 0);
    if (last && now - last < autoPostGapMs(limit)) return 'gap';
    if (settings.autoPostRespectSchedule) {
        const hour = input.wallClock?.getHours();
        if (hour !== undefined && hour >= 1 && hour < 7) return 'busy';
        if (input.hasSchedule && !input.slot) return 'busy';
        if (isBusyFriendSchedule(input.slot, hour ?? 12)) return 'busy';
    }
    return 'ok';
}

let autoPostRunning = false;

export interface FriendAutoPostContext {
    user: UserProfile;
    api: APIConfig;
    realtime?: RealtimeConfig;
}

let schedulerStop: (() => void) | null = null;

/**
 * 后台调度入口：由应用根部的 OSContext 启动，不在任何视图里写发帖判断。
 * 每 20 分钟看一眼，真正的开关 / 上限 / 间隔 / 作息判定都在 maybeAutoPostFriendFeed 里。
 */
export function startFriendFeedAutoPostScheduler(readContext: () => FriendAutoPostContext | null): () => void {
    schedulerStop?.();
    let stopped = false;
    const run = () => {
        if (stopped) return;
        const context = readContext();
        if (!context) return;
        void maybeAutoPostFriendFeed(context.user, context.api, context.realtime).catch(() => {});
    };
    const first = window.setTimeout(run, 5000);
    const timer = window.setInterval(run, 20 * 60 * 1000);
    const stop = () => {
        stopped = true;
        window.clearTimeout(first);
        window.clearInterval(timer);
        if (schedulerStop === stop) schedulerStop = null;
    };
    schedulerStop = stop;
    return stop;
}

/**
 * 拟真主动发帖：打开哔哔时低频尝试一次。
 * 开关、每日上限、间隔和作息都在这里统一判定；只复用现有刷新与落库管线，不新开数据流。
 */
export async function maybeAutoPostFriendFeed(
    user: UserProfile,
    globalApi: APIConfig,
    realtimeConfig?: RealtimeConfig,
    random: () => number = Math.random,
): Promise<{ posted: boolean; message: string }> {
    if (autoPostRunning) return { posted: false, message: '上一轮自主发帖还在处理' };
    autoPostRunning = true;
    try {
        const feed = await readFriendFeed();
        const settings = resolveFriendFeedSettings(feed.settings);
        if (!settings.autoPostEnabled) return { posted: false, message: '未开启自主发动态' };
        const now = Date.now();
        const attemptGap = Math.max(ATTEMPT_GAP_MS, Math.floor(autoPostGapMs(settings.autoPostDailyLimit) / 2));
        if (feed.autoPostLastAttemptAt && now - feed.autoPostLastAttemptAt < attemptGap)
            return { posted: false, message: '还没到下一次发帖节律' };

        const characters = await DB.getAllCharacters();
        const eligible: { value: CharacterProfile; weight: number }[] = [];
        for (const char of characters) {
            const weight = settings.characterWeights[char.id] ?? 10;
            if (weight <= 0) continue;
            const schedule = settings.autoPostRespectSchedule ? await getDailyScheduleForChar(char) : null;
            const slots = schedule?.slots ?? [];
            const index = slots.length ? getCurrentScheduleSlotIndex(slots, char) : -1;
            const wallClock = getScheduleWallClock(char);
            const reason = evaluateAutoPostGate({
                posts: feed.posts, charId: char.id, settings, now, wallClock,
                hasSchedule: slots.length > 0, slot: index >= 0 ? slots[index] : null,
            });
            if (reason === 'ok') eligible.push({ value: char, weight });
        }
        if (!eligible.length) {
            await mutateFriendFeed(state => { state.autoPostLastAttemptAt = now; });
            trackEvent('自主发哔哔', { 结果: '跳过' });
            return { posted: false, message: '当前没有适合发帖的角色或时段' };
        }
        const char = weightedFriendPick(eligible, random);
        if (!char) return { posted: false, message: '当前没有适合发帖的角色' };
        await mutateFriendFeed(state => { state.autoPostLastAttemptAt = now; });
        const result = await refreshFriendFeed(user, globalApi, realtimeConfig, () => {}, random, undefined, {
            charId: char.id, selfOnly: true, skipWeibo: true,
        });
        trackEvent('自主发哔哔', { 结果: '触发' });
        return { posted: true, message: result.message };
    } catch (error) {
        trackEvent('自主发哔哔', { 结果: '失败' });
        return { posted: false, message: error instanceof Error ? error.message : '自主发帖失败' };
    } finally {
        autoPostRunning = false;
    }
}
