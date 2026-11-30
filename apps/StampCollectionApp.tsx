/**
 * 集邮社（Stamp Collection）—— 一级模块 App。
 *
 * 视觉对齐秋秋机「邮票册」：宣纸底、齿孔邮票、左侧竖向卡池、整版四列揭晓。
 * 抽卡与生图解耦：点击即出骨架卡，文案与卡面由 utils/stampQueue 后台补。
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ArrowsClockwise, DotsThree, Ticket } from '@phosphor-icons/react';
import { useOS } from '../context/OSContext';
import { useBackGuard } from '../hooks/useBackGuard';
import { trackEvent } from '../utils/analytics';
import { DB } from '../utils/db';
import { loadCoupleSpace, ensureCoupleSpace, type CoupleSpaceData } from '../utils/coupleSpace';
import { STAMP_PALETTE } from '../utils/stampConfig';
import {
    claimSignIn,
    claimTestSupply,
    createStampBatch,
    createStampPlaceholder,
    ensureStampCollection,
    getStampPoolStatuses,
    rollStampRarity,
    saveStampCollection,
    stampPoolHasUp,
    stampPoolName,
    type StampCard,
    type StampCollectionData,
    type StampDrawContext,
    type StampPoolId,
} from '../utils/stampCollection';
import { kickStampQueue, startStampQueue, subscribeStampQueue } from '../utils/stampQueue';
import AlbumView from './stampCollection/AlbumView';
import DrawView from './stampCollection/DrawView';
import SettingsView from './stampCollection/SettingsView';
import CardDetailModal from './stampCollection/CardDetailModal';
import { StampCardTile } from './stampCollection/ui';

const NAV = [
    { id: 'album', label: '邮票册' },
    { id: 'draw', label: '寄信' },
    { id: 'settings', label: '设置' },
] as const;
type Tab = typeof NAV[number]['id'];

const STAMP_CSS = `
.stamp-body { position: relative; }
.stamp-perf {
  position: absolute; pointer-events: none; z-index: 2;
  background-image: radial-gradient(circle at 50% 50%, transparent 0 calc(var(--perf-size) * .5), var(--perf) calc(var(--perf-size) * .56));
  background-size: calc(var(--perf-size) * 1.5) calc(var(--perf-size) * 1.5);
  background-repeat: repeat;
}
.stamp-perf-t { left: 0; right: 0; top: calc(var(--perf-size) * -.72); height: calc(var(--perf-size) * 1.45); }
.stamp-perf-b { left: 0; right: 0; bottom: calc(var(--perf-size) * -.72); height: calc(var(--perf-size) * 1.45); }
.stamp-perf-l { top: 0; bottom: 0; left: calc(var(--perf-size) * -.72); width: calc(var(--perf-size) * 1.45); }
.stamp-perf-r { top: 0; bottom: 0; right: calc(var(--perf-size) * -.72); width: calc(var(--perf-size) * 1.45); }
.stamp-stripes { background-image: repeating-linear-gradient(45deg, rgba(168,158,136,.16) 0 5px, transparent 5px 10px); }
@keyframes stampStripesMove { from { background-position: 0 0 } to { background-position: 10px 0 } }
.stamp-stripes { animation: stampStripesMove 2.4s linear infinite; }
@keyframes stampRevealIn { from { opacity: 0; transform: translateY(10px) } to { opacity: 1; transform: none } }
.stamp-reveal { animation: stampRevealIn .34s ease-out both; }
`;

const errorText = (error: unknown, fallback: string) => (error instanceof Error ? error.message : fallback);

const StampCollectionApp: React.FC = () => {
    const {
        closeApp, characters, activeCharacterId, userProfile, apiConfig, isDataLoaded, addToast,
    } = useOS();
    const char = characters.find(item => item.id === activeCharacterId) || characters[0] || null;
    const userRef = useRef(userProfile);
    userRef.current = userProfile;
    const apiRef = useRef(apiConfig);
    apiRef.current = apiConfig;

    const [tab, setTab] = useState<Tab>('album');
    const [data, setData] = useState<StampCollectionData | null>(null);
    const [couple, setCouple] = useState<CoupleSpaceData | null>(null);
    const [revealIds, setRevealIds] = useState<string[] | null>(null);
    const [selectedCardId, setSelectedCardId] = useState<string | null>(null);

    useEffect(() => {
        if (!isDataLoaded || !char) {
            setData(null);
            setCouple(null);
            return;
        }
        setData(ensureStampCollection(char, userRef.current));
        setCouple(loadCoupleSpace(char.id) || ensureCoupleSpace(char, userRef.current));
    }, [char?.id, isDataLoaded]);

    useEffect(() => {
        setSelectedCardId(null);
        setRevealIds(null);
        setTab('album');
    }, [char?.id]);

    // 后台队列：只订阅结果，离开 App 也不 detach，保证继续画。
    useEffect(() => {
        if (!char || !isDataLoaded) return;
        const charId = char.id;
        const unsubscribe = subscribeStampQueue((id, next) => {
            if (id === charId) setData(next);
        });
        startStampQueue(charId, { char, user: userRef.current, apiConfig: apiRef.current });
        return () => unsubscribe();
    }, [char?.id, isDataLoaded, apiConfig]);

    const applyData = useCallback((next: StampCollectionData) => {
        if (!char) return;
        saveStampCollection(char.id, next);
        setData(next);
    }, [char?.id]);

    const mutate = useCallback((fn: (prev: StampCollectionData) => StampCollectionData) => {
        setData(prev => {
            if (!prev || !char) return prev;
            const next = fn(prev);
            saveStampCollection(char.id, next);
            return next;
        });
    }, [char?.id]);

    const patchCard = useCallback((cardId: string, updater: (card: StampCard) => StampCard) => {
        mutate(prev => ({ ...prev, cards: prev.cards.map(card => (card.id === cardId ? updater(card) : card)) }));
    }, [mutate]);

    const statuses = useMemo(() => (data ? getStampPoolStatuses(data, couple) : []), [data, couple]);

    useBackGuard([
        [!!selectedCardId, () => setSelectedCardId(null)],
        [!!revealIds, () => setRevealIds(null)],
        [tab !== 'album', () => setTab('album')],
    ]);

    const revealCards = useMemo(() => {
        if (!data || !revealIds) return [];
        return revealIds.map(id => data.cards.find(card => card.id === id)).filter((card): card is StampCard => !!card);
    }, [data, revealIds]);

    const selectedCard = useMemo(
        () => (data && selectedCardId ? data.cards.find(card => card.id === selectedCardId) || null : null),
        [data, selectedCardId],
    );
    const selectedSerial = useMemo(() => {
        if (!data || !selectedCard) return 1;
        const ordered = [...data.cards].sort((a, b) => a.createdAt - b.createdAt);
        return ordered.findIndex(card => card.id === selectedCard.id) + 1;
    }, [data, selectedCard]);

    const draw = (poolId: StampPoolId, context: StampDrawContext, mode: 'single' | 'ten') => {
        if (!char || !data) return;
        const economy = data.settings.economy;
        const useTicket = mode === 'single' ? data.tickets.single > 0 : data.tickets.ten > 0;
        const cost = mode === 'single' ? economy.drawSingle : economy.drawTen;
        const autoPaint = data.settings.automation.autoPaint;
        const extras = {
            worldline: context.worldline,
            theme: context.theme,
            birthdayFor: context.birthdayFor,
            anniversaryTitle: context.anniversaryTitle,
            anniversaryDate: context.anniversaryDate,
        };

        if (mode === 'single') {
            const rarity = rollStampRarity(data, stampPoolHasUp(poolId));
            const result = createStampPlaceholder({ data, poolId, rarity, extras, autoPaint, cost, useTicket });
            applyData(result.data);
            setRevealIds([result.card.id]);
            trackEvent('集邮社抽卡', { 卡池: stampPoolName(poolId), 稀有度: rarity });
        } else {
            const result = createStampBatch({ data, poolId, extras, autoPaint, cost, useTicket });
            applyData(result.data);
            setRevealIds(result.cards.map(card => card.id));
            for (const card of result.cards) {
                trackEvent('集邮社抽卡', { 卡池: stampPoolName(poolId), 稀有度: card.rarity });
            }
        }
        kickStampQueue(char.id);
    };

    const retryAll = () => {
        if (!data) return;
        const failed = data.cards.filter(card => card.status === 'failed').map(card => card.id);
        if (failed.length === 0) return;
        mutate(prev => ({
            ...prev,
            cards: prev.cards.map(card => (failed.includes(card.id) ? { ...card, status: 'writing', error: undefined } : card)),
        }));
        if (char) kickStampQueue(char.id);
        addToast(`重新排入 ${failed.length} 张`, 'success');
    };

    const signIn = () => {
        if (!data) return;
        const result = claimSignIn(data);
        if (result.result.ok) {
            applyData(result.data);
            addToast(result.result.message, 'success');
        } else {
            addToast(result.result.message, 'info');
        }
    };

    const supply = () => {
        if (!data) return;
        const result = claimTestSupply(data);
        applyData(result.data);
        addToast(result.result.message, 'success');
    };

    const pushToChat = async (card: StampCard, kind: 'share' | 'moment') => {
        if (!char) return;
        try {
            await DB.saveMessage({
                charId: char.id,
                role: kind === 'share' ? 'user' : 'assistant',
                type: 'text',
                content: kind === 'share'
                    ? `【寄给你一张 ${card.rarity} 邮票】${card.title}\n${card.caption || card.letterLine || ''}`.trim()
                    : `【收进时刻】${card.title}\n${card.caption || card.text || ''}`.trim(),
                metadata: {
                    stampCollectionShare: true,
                    stampCardId: card.id,
                    stampRarity: card.rarity,
                    stampTitle: card.title,
                    ...(kind === 'moment' ? { stampMoment: true } : {}),
                },
            } as any);
            addToast(kind === 'share' ? '已经寄到私聊里了' : '收进时刻了', 'success');
        } catch (error) {
            addToast(errorText(error, '保存失败'), 'error');
        }
    };

    const pendingCount = useMemo(() => {
        if (!data) return 0;
        return data.cards.filter(card => card.status === 'writing'
            || card.imageStatus === 'pending' || card.imageStatus === 'painting').length;
    }, [data]);

    if (!data) {
        return (
            <div className="flex h-full items-center justify-center text-[11px]" style={{ background: STAMP_PALETTE.paper, color: STAMP_PALETTE.textSub }}>
                正在翻出邮票册…
            </div>
        );
    }

    return (
        <div className="relative flex h-full flex-col" style={{ background: STAMP_PALETTE.paper }}>
            <style>{STAMP_CSS}</style>

            <div className="shrink-0 px-3 pb-1 pt-3">
                <div className="flex items-start gap-2">
                    <button
                        type="button"
                        onClick={tab === 'album' ? closeApp : () => setTab('album')}
                        className="mt-1 grid h-7 w-7 place-items-center rounded-full active:scale-90"
                        aria-label="返回"
                    >
                        <ArrowLeft size={15} weight="bold" color={STAMP_PALETTE.text} />
                    </button>

                    <div className="min-w-0 flex-1 text-center">
                        <div className="text-[16px] font-black leading-tight" style={{ color: STAMP_PALETTE.text, fontFamily: 'Georgia, "Songti SC", serif' }}>
                            邮票册
                        </div>
                        <div className="text-[8px]" style={{ color: STAMP_PALETTE.textSub }}>{data.cards.length} 枚</div>
                    </div>

                    <button
                        type="button"
                        onClick={() => setTab('settings')}
                        className="mt-1 grid h-7 w-7 place-items-center rounded-full active:scale-90"
                        aria-label="更多"
                    >
                        <DotsThree size={18} weight="bold" color={STAMP_PALETTE.text} />
                    </button>
                </div>

                <div className="mt-1.5 flex items-stretch justify-center gap-1.5">
                    <ResBox label="邮资" value={data.postage} />
                    <ResBox label="印泥" value={data.inkpad} />
                    <ResBox label="十连券" value={data.tickets.ten} />
                    <button
                        type="button"
                        onClick={signIn}
                        className="flex flex-col items-center justify-center rounded-[2px] px-2 text-[8px] font-black active:scale-95"
                        style={{ border: `1px solid ${STAMP_PALETTE.line}`, color: STAMP_PALETTE.textSub, background: STAMP_PALETTE.paperCard }}
                    >
                        <Ticket size={11} weight="fill" />
                        签到
                    </button>
                    <button
                        type="button"
                        onClick={supply}
                        className="flex flex-col items-center justify-center rounded-[2px] px-2 text-[8px] font-black active:scale-95"
                        style={{ border: `1px solid ${STAMP_PALETTE.line}`, color: STAMP_PALETTE.textSub, background: STAMP_PALETTE.paperCard }}
                    >
                        <Ticket size={11} weight="fill" />
                        补给
                    </button>
                </div>

                <div className="mt-1.5 flex items-center justify-center gap-3 border-b pb-1.5 text-[10px] font-bold" style={{ borderColor: STAMP_PALETTE.line }}>
                    {NAV.map(item => {
                        const active = tab === item.id;
                        return (
                            <button
                                key={item.id}
                                type="button"
                                onClick={() => setTab(item.id)}
                                className="relative pb-1"
                                style={{ color: active ? STAMP_PALETTE.text : STAMP_PALETTE.textSub }}
                            >
                                {item.label}
                                {active && (
                                    <span className="absolute inset-x-1 -bottom-[7px] h-[2px]" style={{ background: STAMP_PALETTE.ink }} />
                                )}
                            </button>
                        );
                    })}
                    {pendingCount > 0 && (
                        <span className="inline-flex items-center gap-1 text-[9px]" style={{ color: STAMP_PALETTE.gold }}>
                            <ArrowsClockwise size={9} className="animate-spin" /> {pendingCount}
                        </span>
                    )}
                </div>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
                {tab === 'draw' && (
                    <DrawView
                        data={data}
                        couple={couple}
                        char={char!}
                        user={userRef.current}
                        apiConfig={apiRef.current}
                        statuses={statuses}
                        onDraw={draw}
                        mutate={mutate}
                        addToast={addToast}
                        onNeedSettings={() => setTab('settings')}
                    />
                )}
                {tab === 'album' && (
                    <AlbumView cards={data.cards} onOpenCard={card => setSelectedCardId(card.id)} onRetryAll={retryAll} />
                )}
                {tab === 'settings' && (
                    <SettingsView data={data} mutate={mutate} addToast={addToast} />
                )}
            </div>

            {revealIds && (
                <div className="absolute inset-0 z-[120] flex flex-col" style={{ background: 'rgba(24,32,27,0.78)' }} onClick={() => setRevealIds(null)}>
                    <div className="mt-auto max-h-[90%] overflow-y-auto px-4 pb-5 pt-4" style={{ background: STAMP_PALETTE.paper, borderTopLeftRadius: 14, borderTopRightRadius: 14 }} onClick={event => event.stopPropagation()}>
                        <div className="mx-auto mb-3 h-1 w-9 rounded-full" style={{ background: STAMP_PALETTE.line }} />
                        <div className="mb-3 flex items-end justify-between">
                            <div>
                                <div className="text-[8px] font-black tracking-[0.3em]" style={{ color: STAMP_PALETTE.gold }}>
                                    {revealCards.length > 1 ? 'A WHOLE SHEET' : 'A NEW STAMP'}
                                </div>
                                <div className="text-[17px] font-black" style={{ color: STAMP_PALETTE.text, fontFamily: 'Georgia, "Songti SC", serif' }}>
                                    {revealCards.length > 1 ? `寄来一整版 · ${revealCards.length} 枚` : '寄来一封'}
                                </div>
                            </div>
                            <span className="text-[9px]" style={{ color: STAMP_PALETTE.textSub }}>{char?.name} 来信</span>
                        </div>

                        <div className="grid grid-cols-4 gap-x-2 gap-y-3">
                            {revealCards.map((card, index) => (
                                <div
                                    key={card.id}
                                    className="stamp-reveal"
                                    style={{ animationDelay: `${index * 45}ms` }}
                                    onClick={() => { setRevealIds(null); setSelectedCardId(card.id); }}
                                >
                                    <StampCardTile card={card} perfColor={STAMP_PALETTE.paper} />
                                </div>
                            ))}
                        </div>

                        <div className="mt-4 grid grid-cols-2 gap-2">
                            <button
                                type="button"
                                onClick={() => setRevealIds(null)}
                                className="rounded-full py-2 text-[11px] font-black active:scale-[0.98]"
                                style={{ border: `1px solid ${STAMP_PALETTE.line}`, color: STAMP_PALETTE.text }}
                            >
                                整版撕开
                            </button>
                            <button
                                type="button"
                                onClick={() => setRevealIds(null)}
                                className="rounded-full py-2 text-[11px] font-black active:scale-[0.98]"
                                style={{ background: STAMP_PALETTE.ink, color: '#f7f4ea' }}
                            >
                                收进邮票册
                            </button>
                        </div>
                        <div className="mt-2 text-center text-[8px]" style={{ color: STAMP_PALETTE.textSub }}>
                            文字与卡面在后台继续生成，切走也不会停。
                        </div>
                    </div>
                </div>
            )}

            {selectedCard && (
                <CardDetailModal
                    card={selectedCard}
                    serial={selectedSerial}
                    data={data}
                    char={char!}
                    user={userRef.current}
                    apiConfig={apiRef.current}
                    patchCard={patchCard}
                    patchData={mutate}
                    addToast={addToast}
                    onClose={() => setSelectedCardId(null)}
                    onShareToChat={card => void pushToChat(card, 'share')}
                    onSaveMoment={card => void pushToChat(card, 'moment')}
                />
            )}
        </div>
    );
};

const ResBox: React.FC<{ label: string; value: number }> = ({ label, value }) => (
    <div className="flex min-w-[52px] flex-col items-center rounded-[2px] px-2 py-1" style={{ border: `1px solid ${STAMP_PALETTE.line}`, background: STAMP_PALETTE.paperCard }}>
        <span className="text-[7px]" style={{ color: STAMP_PALETTE.textSub }}>{label}</span>
        <span className="text-[11px] font-black leading-tight" style={{ color: STAMP_PALETTE.text }}>{value}</span>
    </div>
);

export default StampCollectionApp;
