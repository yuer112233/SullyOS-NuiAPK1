/**
 * 命运牌阵 · 运行时读取层
 *
 * 只做「读库 → 拼一段给聊天用的文本」和「清理过期历史」这类小事：
 * 抽牌与渲染在 utils/fateSpread.ts，生成在 utils/fateSpreadGenerator.ts。
 * 单独一层是为了让 context.ts 不必直接依赖 DB，也让面板与运行器共用同一份读取口径。
 */

import type { CharacterProfile, FateSpreadEvent } from '../types';
import { DB } from './db';
import {
    FATE_HISTORY_DAYS,
    buildFateSpreadInjectionText,
    findLatestFateEvent,
    findRunningFateEvent,
    isFateSpreadOn,
} from './fateSpread';

const DAY_MS = 24 * 60 * 60 * 1000;

/** 已解锁因子列表的硬上限，避免角色记录被词库以外的脏数据撑大。 */
const MAX_UNLOCKED = 800;

/** 读最近 3 天（含跨天的进行中事件）的牌阵事件，按开始时间升序。 */
export const loadRecentFateSpreadEvents = async (
    charId: string,
    now: number = Date.now(),
): Promise<FateSpreadEvent[]> => {
    try {
        return await DB.getFateSpreadEvents(charId, now - (FATE_HISTORY_DAYS + 1) * DAY_MS);
    } catch (e) {
        console.warn('[FateSpread] 读取事件失败:', e);
        return [];
    }
};

export const loadRunningFateSpread = async (
    charId: string,
    now: number = Date.now(),
): Promise<FateSpreadEvent | null> => {
    const events = await loadRecentFateSpreadEvents(charId, now);
    return findRunningFateEvent(events, now);
};

/** 最近一条已经开始过的事件（重 Roll 与「上一次」判断用）。 */
export const loadLatestFateSpread = async (
    charId: string,
    now: number = Date.now(),
): Promise<FateSpreadEvent | null> => {
    const events = await loadRecentFateSpreadEvents(charId, now);
    return findLatestFateEvent(events, now);
};

/**
 * 聊天上下文里的「此刻插曲」块。
 * 未开启、或此刻没有正在进行的事件时返回空串——不注入任何提示。
 */
export const buildFateSpreadContext = async (
    char: CharacterProfile,
    now: number = Date.now(),
): Promise<string> => {
    if (!isFateSpreadOn(char)) return '';
    const running = await loadRunningFateSpread(char.id, now);
    if (!running) return '';
    return buildFateSpreadInjectionText(running, now, char);
};

/** 丢掉 3 天前结束的事件。 */
export const pruneFateSpreadHistory = async (charId: string, now: number = Date.now()): Promise<number> => {
    try {
        return await DB.pruneFateSpreadEvents(charId, now - FATE_HISTORY_DAYS * DAY_MS);
    } catch (e) {
        console.warn('[FateSpread] 清理过期事件失败:', e);
        return 0;
    }
};

/** 把本次抽到的因子并进已解锁列表（去重、保持先后顺序、限长）。 */
export const mergeUnlockedFactors = (
    existing: readonly string[] | undefined,
    incoming: readonly string[],
): string[] => {
    const merged = new Set<string>((existing || []).filter(Boolean));
    for (const id of incoming) if (id) merged.add(id);
    const list = [...merged];
    return list.length > MAX_UNLOCKED ? list.slice(list.length - MAX_UNLOCKED) : list;
};
