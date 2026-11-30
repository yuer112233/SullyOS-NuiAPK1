/**
 * 命运牌阵 · 自动翻牌运行器
 *
 * 只在聊天页前台跑：每 60 秒看一眼「当前这条事件是否已经结束」，到点才抽下一次。
 * 不做后台常驻、不做多份并发、失败不重试，并且受角色上的「自动翻牌开关 + 每日上限」双重约束。
 *
 * 关闭页面期间不会烧额度；重新打开时补一次判断（把停摆期间的那段跳过，不补抽历史）。
 */

import { useCallback, useEffect, useRef } from 'react';
import type { CharacterProfile, UserProfile } from '../types';
import { useOS } from '../context/OSContext';
import {
    canAutoDrawFateSpread,
    fateDateKey,
    fateAutoDrawCountToday,
    isFateSpreadOn,
} from '../utils/fateSpread';
import { generateFateSpreadEvent } from '../utils/fateSpreadGenerator';
import {
    loadLatestFateSpread,
    loadRunningFateSpread,
    mergeUnlockedFactors,
    pruneFateSpreadHistory,
} from '../utils/fateSpreadRuntime';
import { trackEvent } from '../utils/analytics';

const CHECK_INTERVAL_MS = 60_000;
/** 失败后的冷却：避免接口一直不通时每分钟都发一次。 */
const FAILURE_COOLDOWN_MS = 5 * 60_000;

/** 同一角色的抽牌只允许一个在跑（聊天页与牌阵面板可能同时挂着）。 */
const inFlight = new Set<string>();
/** 失败冷却（内存态，刷新即清）。 */
const failureCooldown = new Map<string, number>();
/** 两次检查之间的最小间隔：focus / visibilitychange 会连着触发，别每次都去读库。 */
const MIN_CHECK_GAP_MS = 20_000;
const lastCheckAt = new Map<string, number>();

export interface FateSpreadRunnerOptions {
    char?: CharacterProfile | null;
    user?: UserProfile | null;
    apiConfig?: { baseUrl: string; apiKey: string; model: string } | null;
}

const notifyUpdated = (charId: string, ok: boolean) => {
    try {
        window.dispatchEvent(new CustomEvent('fate-spread-updated', { detail: { charId, ok } }));
    } catch {
        // 非浏览器环境（单测）忽略
    }
};

export function useFateSpreadRunner({ char, user, apiConfig }: FateSpreadRunnerOptions): void {
    const { updateCharacter } = useOS();
    const charRef = useRef(char);
    charRef.current = char;
    const userRef = useRef(user);
    userRef.current = user;
    const apiRef = useRef(apiConfig);
    apiRef.current = apiConfig;
    // OSContext 里的 updateCharacter 每次渲染都是新函数；存进 ref，
    // 否则下面那条轮询 effect 会被每个渲染重装一遍（打字时每帧都跑一次检查）。
    const updateRef = useRef(updateCharacter);
    updateRef.current = updateCharacter;

    const runCheck = useCallback(async () => {
        const activeChar = charRef.current;
        const activeUser = userRef.current;
        const api = apiRef.current;
        if (!activeChar || !activeUser || !api?.apiKey) return;
        if (!isFateSpreadOn(activeChar)) return;
        if (inFlight.has(activeChar.id)) return;

        const now = Date.now();
        // 同一条聊天里短时间内重复触发时只放行一次（focus / visibility 会连着来）。
        if (now - (lastCheckAt.get(activeChar.id) || 0) < MIN_CHECK_GAP_MS) return;
        lastCheckAt.set(activeChar.id, now);

        const cooldownUntil = failureCooldown.get(activeChar.id) || 0;
        if (cooldownUntil > now) return;

        const gate = canAutoDrawFateSpread(activeChar, fateDateKey(activeChar, new Date(now)));
        if (!gate.allowed) return;

        inFlight.add(activeChar.id);
        try {
            // 已经有正在进行的事件 → 什么都不做。
            const running = await loadRunningFateSpread(activeChar.id, now);
            if (running) return;

            // 已经排好了还没开始的事件（理论上不会出现）→ 等它自然开始。
            const latest = await loadLatestFateSpread(activeChar.id, now);
            if (latest && latest.endAt > now) return;

            // 先把这一次尝试记进当日计数：失败也算，避免接口异常时无限重试。
            const todayKey = fateDateKey(activeChar, new Date(now));
            updateRef.current(activeChar.id, current => ({
                fateSpreadUsage: {
                    date: todayKey,
                    count: fateAutoDrawCountToday(current, todayKey) + 1,
                },
            }));

            // 顺手清掉 3 天前的历史，成本可忽略。
            void pruneFateSpreadHistory(activeChar.id, now);

            const result = await generateFateSpreadEvent({
                char: activeChar,
                user: activeUser,
                apiConfig: api,
                source: 'auto',
                now,
            });
            if (!result) {
                failureCooldown.set(activeChar.id, Date.now() + FAILURE_COOLDOWN_MS);
                trackEvent('命运牌阵', { 动作: '自动翻牌', 结果: '失败' });
                notifyUpdated(activeChar.id, false);
                return;
            }
            updateRef.current(activeChar.id, current => ({
                fateSpreadUnlocked: mergeUnlockedFactors(current.fateSpreadUnlocked, result.unlockedFactorIds),
            }));
            trackEvent('命运牌阵', { 动作: '自动翻牌', 结果: '完成' });
            notifyUpdated(activeChar.id, true);
        } catch (e) {
            failureCooldown.set(activeChar.id, Date.now() + FAILURE_COOLDOWN_MS);
            console.warn('[FateSpread] 自动翻牌失败:', e);
            notifyUpdated(activeChar.id, false);
        } finally {
            inFlight.delete(activeChar.id);
        }
    }, []);

    // 进入聊天页 / 换角色时先补一次判断，然后按分钟轮询。
    useEffect(() => {
        if (!char?.id) return;
        void runCheck();
        const timer = window.setInterval(() => void runCheck(), CHECK_INTERVAL_MS);
        const onVisible = () => { if (document.visibilityState === 'visible') void runCheck(); };
        document.addEventListener('visibilitychange', onVisible);
        window.addEventListener('focus', onVisible);
        return () => {
            window.clearInterval(timer);
            document.removeEventListener('visibilitychange', onVisible);
            window.removeEventListener('focus', onVisible);
        };
    }, [char?.id, char?.fateSpreadConfig?.enabled, char?.fateSpreadConfig?.autoDraw, char?.fateSpreadConfig?.dailyCap, runCheck]);
}
