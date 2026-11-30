/**
 * 命运牌阵 · 主面板
 *
 * 三个子页：日程（当前实时牌面与事件）/ 牌库（抽象因子）/ 情绪（近三日星盘回溯）。
 * 与原版日程并列存在、各自独立存储：这里只读写 fate_spreads，从不碰 daily_schedule。
 *
 * 成本边界（面板自己负责的部分）：
 *  - 默认关闭，用户主动开启后才会抽牌；
 *  - 自动翻牌开关 + 每日上限（1–48，默认 12）都在这里调；
 *  - 重 Roll 会覆盖当前这一段的牌面，按不可逆操作先二次确认。
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Sparkle, ArrowsClockwise, Lightning, LockSimple } from '@phosphor-icons/react';
import { useOS } from '../../context/OSContext';
import { useTickingNow } from '../../hooks/useTickingNow';
import { useConfirmDialog } from '../../hooks/useConfirmDialog';
import type { CharacterProfile, FateSpreadEvent } from '../../types';
import { FATE_THEMES } from '../../utils/fateSpreadLexicon';
import {
    canAutoDrawFateSpread,
    fateDateKey,
    fateAutoDrawCountToday,
    fateEventRemainingLabel,
    findRunningFateEvent,
    isFateSpreadOn,
    planFateWindow,
    resolveFateSpreadConfig,
    FATE_MAX_DAILY_CAP,
} from '../../utils/fateSpread';
import { generateFateSpreadEvent } from '../../utils/fateSpreadGenerator';
import {
    loadRecentFateSpreadEvents,
    loadLatestFateSpread,
    mergeUnlockedFactors,
    pruneFateSpreadHistory,
} from '../../utils/fateSpreadRuntime';
import { trackEvent } from '../../utils/analytics';
import FateSpreadCard, { fateThemeStyle } from './FateSpreadCard';
import FateSpreadLibrary from './FateSpreadLibrary';
import FateSpreadHistory from './FateSpreadHistory';

type SubTab = 'day' | 'library' | 'mood';

const SUB_TABS: { key: SubTab; label: string }[] = [
    { key: 'day', label: '日程' },
    { key: 'library', label: '牌库' },
    { key: 'mood', label: '情绪' },
];

interface FateSpreadPanelProps {
    character: CharacterProfile | null;
}

const FateSpreadPanel: React.FC<FateSpreadPanelProps> = ({ character }) => {
    const { apiConfig, userProfile, updateCharacter, addToast } = useOS();
    const { requestConfirm, confirmDialog } = useConfirmDialog({ portal: true });
    const [tab, setTab] = useState<SubTab>('day');
    const [events, setEvents] = useState<FateSpreadEvent[]>([]);
    const [busy, setBusy] = useState(false);
    const openedRef = useRef(false);
    const now = useTickingNow();
    const nowMs = now.getTime();

    const enabled = isFateSpreadOn(character);
    const config = resolveFateSpreadConfig(character);
    const todayKey = character ? fateDateKey(character, new Date(nowMs)) : '';
    const usageCount = fateAutoDrawCountToday(character, todayKey);
    const gate = useMemo(() => canAutoDrawFateSpread(character, todayKey), [character, todayKey]);
    const running = useMemo(() => findRunningFateEvent(events, nowMs), [events, nowMs]);
    const latest = useMemo(() => {
        let last: FateSpreadEvent | null = null;
        for (const event of events) {
            if (event.startAt > nowMs) continue;
            if (!last || event.startAt > last.startAt) last = event;
        }
        return last;
    }, [events, nowMs]);

    const refresh = useCallback(async () => {
        if (!character?.id) { setEvents([]); return; }
        const rows = await loadRecentFateSpreadEvents(character.id, Date.now());
        setEvents(rows);
    }, [character?.id]);

    useEffect(() => { void refresh(); }, [refresh]);

    // 自动翻牌 / 重 Roll 完成后，运行器会广播一次，面板跟着刷新。
    useEffect(() => {
        const handler = (event: Event) => {
            const detail = (event as CustomEvent).detail;
            if (detail?.charId === character?.id) void refresh();
        };
        window.addEventListener('fate-spread-updated', handler);
        return () => window.removeEventListener('fate-spread-updated', handler);
    }, [character?.id, refresh]);

    // 事件结束后还没抽下一张时，每 60 秒补看一次（不额外发请求，只读库）。
    useEffect(() => {
        if (!enabled) return;
        const timer = window.setInterval(() => { void refresh(); }, 60_000);
        return () => window.clearInterval(timer);
    }, [enabled, refresh]);

    useEffect(() => {
        if (enabled && !openedRef.current) {
            openedRef.current = true;
            trackEvent('命运牌阵', { 动作: '打开' });
        }
    }, [enabled]);

    const patchConfig = (patch: Partial<{ enabled: boolean; autoDraw: boolean; dailyCap: number }>) => {
        if (!character) return;
        updateCharacter(character.id, current => ({
            fateSpreadConfig: { ...resolveFateSpreadConfig(current), ...patch },
        }));
    };

    const draw = useCallback(async (mode: 'manual' | 'reroll', charOverride?: CharacterProfile) => {
        const activeChar = charOverride ?? character;
        if (!activeChar || busy) return;
        if (!apiConfig?.apiKey) {
            addToast('还没有配置对话 API，翻不了牌', 'error');
            return;
        }
        if (mode === 'reroll' && running) {
            const confirmed = await requestConfirm({
                title: '重新抽这一段？',
                message: '当前这张牌面会被新抽到的主题与因子覆盖。',
                confirmText: '重 Roll',
                variant: 'warning',
            });
            if (!confirmed) return;
        }
        setBusy(true);
        try {
            const result = await generateFateSpreadEvent({
                char: activeChar,
                user: userProfile,
                apiConfig,
                source: mode === 'reroll' ? 'reroll' : 'manual',
                window: mode === 'reroll' && running
                    ? { startAt: running.startAt, endAt: running.endAt }
                    : planFateWindow(Date.now()),
                replaceEventId: mode === 'reroll' ? running?.id : undefined,
            });
            trackEvent('命运牌阵', { 动作: mode === 'reroll' ? '手动重抽' : '手动翻牌', 结果: result ? '完成' : '失败' });
            if (!result) {
                addToast('这次没翻出来，稍后再试', 'error');
                return;
            }
            updateCharacter(activeChar.id, current => ({
                fateSpreadUnlocked: mergeUnlockedFactors(current.fateSpreadUnlocked, result.unlockedFactorIds),
            }));
            await refresh();
            void pruneFateSpreadHistory(activeChar.id);
        } catch (e) {
            console.warn('[FateSpread] 手动翻牌失败:', e);
            addToast('翻牌失败，请检查 API 配置', 'error');
        } finally {
            setBusy(false);
        }
    }, [addToast, apiConfig, busy, character, refresh, requestConfirm, running, userProfile, updateCharacter]);

    const enableFeature = async () => {
        if (!character) return;
        const nextConfig = { ...config, enabled: true };
        const nextChar: CharacterProfile = { ...character, fateSpreadConfig: nextConfig };
        updateCharacter(character.id, { fateSpreadConfig: nextConfig });
        trackEvent('命运牌阵', { 动作: '开启' });
        // 开启后立刻翻第一张，省得用户对着空卡等下一次自动检查。
        const latestEvent = await loadLatestFateSpread(character.id, Date.now());
        if (!latestEvent) await draw('manual', nextChar);
    };

    if (!character) return null;

    // ── 未开启：先讲清楚这是什么、要花什么代价 ──
    if (!enabled) {
        return (
            <div className="space-y-3">
                <div className="rounded-[1.75rem] border border-violet-200 bg-gradient-to-br from-violet-50 to-white p-4">
                    <p className="inline-flex items-center gap-1 text-[10px] font-bold tracking-[0.2em] text-violet-400">
                        <Sparkle size={12} weight="fill" aria-hidden="true" />FATE SPREAD
                    </p>
                    <h3 className="mt-1 text-base font-black text-slate-800">命运牌阵</h3>
                    <p className="mt-1 text-[11px] leading-relaxed text-slate-500">
                        另外开一副牌：先定一个大方向，再抽三张抽象因子（场 / 心 / 势），
                        由角色自己的人设把这一格长成一段具体经历。与原版日程分开存，随时可以切回去。
                    </p>
                    <div className="mt-2 flex flex-wrap gap-1">
                        {FATE_THEMES.map(theme => {
                            const style = fateThemeStyle(theme.id);
                            return (
                                <span
                                    key={theme.id}
                                    className="rounded-lg px-1.5 py-1 text-[10px] font-bold"
                                    style={{ background: '#fff', color: style.accent, border: `1px solid ${style.line}` }}
                                >
                                    {style.glyph} {theme.name}
                                </span>
                            );
                        })}
                    </div>
                    <button
                        type="button"
                        onClick={() => void enableFeature()}
                        disabled={busy}
                        className="mt-3 w-full rounded-xl bg-violet-500 py-2.5 text-xs font-bold text-white transition active:scale-[0.98] disabled:opacity-50"
                    >
                        {busy ? '正在翻第一张…' : '开启命运牌阵'}
                    </button>
                    <p className="mt-2 text-[10px] leading-relaxed text-slate-400">
                        每次翻牌都会调用一次模型。开启后可随时关掉自动翻牌，并限制每天最多翻几次。
                    </p>
                </div>
                {confirmDialog}
            </div>
        );
    }

    return (
        <div className="space-y-3">
            {/* 子页：日程 / 牌库 / 情绪 */}
            <div className="flex gap-1 rounded-xl border border-slate-200 bg-slate-100 p-1">
                {SUB_TABS.map(item => (
                    <button
                        key={item.key}
                        type="button"
                        onClick={() => setTab(item.key)}
                        aria-selected={tab === item.key}
                        role="tab"
                        className={`flex-1 rounded-lg py-1.5 text-[11px] font-bold transition ${
                            tab === item.key ? 'bg-white text-violet-600 shadow-sm' : 'text-slate-500'
                        }`}
                    >
                        {item.label}
                    </button>
                ))}
            </div>

            {tab === 'day' && (
                <div className="space-y-3">
                    {running ? (
                        <FateSpreadCard
                            character={character}
                            event={running}
                            now={nowMs}
                            rerolling={busy}
                            onReroll={() => void draw('reroll')}
                            footerNote={`今日自动 ${usageCount}/${config.dailyCap}`}
                        />
                    ) : (
                        <div className="rounded-[1.75rem] border border-dashed border-violet-200 bg-violet-50/40 px-4 py-6 text-center">
                            <p className="text-2xl" aria-hidden="true">✦</p>
                            <p className="mt-1 text-xs font-bold text-slate-600">这一格还空着</p>
                            <p className="mt-1 text-[10px] leading-relaxed text-slate-400">
                                {latest ? `上一段是「${latest.title}」，已经结束。` : '还没有翻过牌。'}
                                {config.autoDraw
                                    ? (gate.allowed ? '到点会自动翻开下一张。' : '今天的自动翻牌次数已经用完了。')
                                    : '自动翻牌已关闭。'}
                            </p>
                            <button
                                type="button"
                                onClick={() => void draw('manual')}
                                disabled={busy}
                                className="mt-3 inline-flex items-center gap-1 rounded-full bg-violet-500 px-3 py-1.5 text-[11px] font-bold text-white transition active:scale-95 disabled:opacity-50"
                            >
                                <ArrowsClockwise size={13} weight="bold" className={busy ? 'animate-spin' : ''} aria-hidden="true" />
                                {busy ? '正在翻牌…' : '立即翻一张'}
                            </button>
                        </div>
                    )}

                    {/* 成本风控：自动翻牌 + 每日上限 */}
                    <div className="rounded-2xl border border-slate-200 bg-slate-50 p-3">
                        <div className="flex items-center justify-between gap-3">
                            <div className="min-w-0">
                                <p className="inline-flex items-center gap-1 text-xs font-bold text-slate-700">
                                    <Lightning size={13} weight="fill" className="text-amber-500" aria-hidden="true" />自动翻牌
                                </p>
                                <p className="mt-0.5 text-[10px] leading-relaxed text-slate-500">
                                    {config.autoDraw
                                        ? `上一段结束后自动翻下一张，每天最多 ${config.dailyCap} 次。`
                                        : '关闭后不再自动抽牌，只在手动重 Roll 时花额度。'}
                                </p>
                            </div>
                            <button
                                type="button"
                                role="switch"
                                aria-checked={config.autoDraw}
                                onClick={() => {
                                    patchConfig({ autoDraw: !config.autoDraw });
                                    trackEvent('命运牌阵', { 动作: '自动翻牌开关', 结果: config.autoDraw ? '关闭' : '开启' });
                                }}
                                className={`h-6 w-10 shrink-0 rounded-full p-1 transition-colors ${config.autoDraw ? 'bg-violet-500' : 'bg-slate-300'}`}
                            >
                                <div className={`h-4 w-4 rounded-full bg-white shadow-sm transition-transform ${config.autoDraw ? 'translate-x-4' : ''}`} />
                            </button>
                        </div>

                        <div className="mt-3 border-t border-slate-200 pt-2">
                            <div className="flex items-center justify-between">
                                <span className="text-xs font-bold text-slate-600">每日上限</span>
                                <span className="text-xs font-black tabular-nums text-violet-600">{config.dailyCap} 次</span>
                            </div>
                            <input
                                type="range"
                                min={1}
                                max={FATE_MAX_DAILY_CAP}
                                step={1}
                                value={config.dailyCap}
                                aria-label="每日自动翻牌次数上限"
                                onChange={e => patchConfig({ dailyCap: Math.max(1, Math.min(FATE_MAX_DAILY_CAP, Number(e.target.value) || 12)) })}
                                className="mt-1.5 w-full accent-violet-500"
                            />
                            <div className="mt-0.5 flex items-center justify-between text-[10px] text-slate-400">
                                <span>今日已自动翻 {usageCount} 次</span>
                                <span>{gate.allowed ? '还能翻' : '今日已达上限'}</span>
                            </div>
                        </div>

                        <button
                            type="button"
                            onClick={() => {
                                patchConfig({ enabled: false });
                                trackEvent('命运牌阵', { 动作: '关闭' });
                            }}
                            className="mt-2 w-full rounded-xl border border-slate-200 bg-white py-1.5 text-[10px] font-bold text-slate-400 transition active:scale-[0.99]"
                        >
                            关闭命运牌阵（原版日程不受影响）
                        </button>
                    </div>

                    {running && (
                        <p className="text-center text-[10px] text-slate-400">
                            {fateEventRemainingLabel(running, nowMs)}
                            {config.autoDraw ? ' 结束后自动翻下一张' : ' · 自动翻牌已关闭'}
                        </p>
                    )}
                </div>
            )}

            {tab === 'library' && <FateSpreadLibrary character={character} events={events} />}
            {tab === 'mood' && <FateSpreadHistory character={character} events={events} now={nowMs} />}

            {!apiConfig?.apiKey && (
                <p className="flex items-center justify-center gap-1 text-center text-[10px] text-amber-600">
                    <LockSimple size={11} weight="bold" aria-hidden="true" />还没有配置对话 API，翻牌会失败
                </p>
            )}

            {confirmDialog}
        </div>
    );
};

export default FateSpreadPanel;
