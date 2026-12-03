import React, { useEffect, useMemo, useState } from 'react';
import {
    ArrowLeft, ArrowsClockwise, BookmarkSimple, ChatCircleDots, DotsThree, EnvelopeSimple,
    LockSimple, MagicWand, PencilSimple, Sparkle, Plus, X,
} from '@phosphor-icons/react';
import TokenImg from '../../components/os/TokenImg';
import type { APIConfig, CharacterProfile, UserProfile } from '../../types';
import {
    STAMP_CHAPTER_UNLOCKS,
    STAMP_LEVEL_MAX,
    STAMP_LEVEL_STEPS,
    STAMP_PALETTE,
    stampFullCost,
    stampInkCost,
    stampLevelStats,
} from '../../utils/stampConfig';
import {
    STAMP_MAX_CARD_LEVEL,
    applyStampDraftToCard,
    cardDrawContext,
    generateFinale,
    generateHisPov,
    generateStampImage,
    isStampImageReady,
    regenerateStampCardText,
    rewriteStampImagePrompt,
    stampCardIsDuo,
    stampCardStamp,
    type StampCard,
    type StampCollectionData,
} from '../../utils/stampCollection';
import { SoftButton, StarRow, StampPerf } from './ui';
import { kickStampQueue } from '../../utils/stampQueue';

export interface CardDetailModalProps {
    card: StampCard;
    serial: number;
    data: StampCollectionData;
    char: CharacterProfile;
    user: UserProfile;
    apiConfig: APIConfig;
    patchCard: (cardId: string, updater: (card: StampCard) => StampCard) => void;
    patchData: (updater: (prev: StampCollectionData) => StampCollectionData) => void;
    addToast: (message: string, type?: 'success' | 'error' | 'info') => void;
    onClose: () => void;
    onShareToChat: (card: StampCard) => void;
    onSaveMoment: (card: StampCard) => void;
}

type BusyKey = 'prompt' | 'rewrite' | 'image' | 'chapter' | 'finale' | 'pov' | null;
const errorText = (error: unknown, fallback: string) => (error instanceof Error ? error.message : fallback);

const CardDetailModal: React.FC<CardDetailModalProps> = ({
    card, serial, data, char, user, apiConfig, patchCard, patchData, addToast, onClose, onShareToChat, onSaveMoment,
}) => {
    const [busy, setBusy] = useState<BusyKey>(null);
    const [moreOpen, setMoreOpen] = useState(false);
    const [promptOpen, setPromptOpen] = useState(false);
    const [promptDraft, setPromptDraft] = useState(card.imagePrompt);
    const [enlarged, setEnlarged] = useState(false);

    useEffect(() => setPromptDraft(card.imagePrompt), [card.id, card.imagePrompt]);
    useEffect(() => {
        const onKey = (event: KeyboardEvent) => {
            if (event.key !== 'Escape') return;
            if (enlarged) setEnlarged(false);
            else if (moreOpen) setMoreOpen(false);
            else if (promptOpen) setPromptOpen(false);
            else onClose();
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [enlarged, moreOpen, promptOpen, onClose]);

    const writing = card.status === 'writing';
    const unit = stampInkCost(data.settings.economy.stampCost);
    const maxed = card.stampLevel >= STAMP_LEVEL_MAX;
    const fullCost = stampFullCost(card.stampLevel, card.stampProgress, data.settings.economy.stampCost);
    const stats = stampLevelStats(card.stampLevel, card.stars);
    const nextLevel = Math.min(STAMP_LEVEL_MAX, card.stampLevel + 1);
    const readyForImage = isStampImageReady(apiConfig.imageApi);
    const duo = stampCardIsDuo(card.poolId, card.rarity);
    const dateText = new Date(card.createdAt);

    const segments = useMemo(() => {
        // 固定三段：01 开头 / 02 接着 / 03 后来，解锁阈值由盖印等级决定。
        const slots = [
            { index: '01', title: '开头', unlock: STAMP_CHAPTER_UNLOCKS[0], text: card.text || '' },
            { index: '02', title: '接着', unlock: STAMP_CHAPTER_UNLOCKS[1], text: card.chapters[0]?.text || '' },
            { index: '03', title: '后来', unlock: STAMP_CHAPTER_UNLOCKS[2], text: card.chapters[1]?.text || card.finale?.text || '' },
        ];
        return slots.map(slot => ({ ...slot, unlocked: card.stampLevel >= slot.unlock }));
    }, [card.text, card.chapters, card.finale, card.stampLevel]);

    const [activeSegment, setActiveSegment] = useState(0);
    // 02/03 段的续写全部交给全局队列，本组件卸载也不会中断。
    const fillingChapters = card.chapterStatus === 'pending' || card.chapterStatus === 'writing';

    const retryChapters = () => {
        patchCard(card.id, current => ({ ...current, chapterStatus: 'pending', error: undefined }));
        kickStampQueue(char.id);
        addToast('已重新排队续写', 'success');
    };

    const doStamp = (toMax: boolean) => {
        if (maxed) return;
        let detail = { cost: 0, stamps: 0, leveledUp: false };
        patchData(prev => {
            const result = stampCardStamp({ data: prev, cardId: card.id, toMax, times: 1 });
            detail = { cost: result.cost, stamps: result.stamps, leveledUp: result.leveledUp };
            return result.data;
        });
        if (detail.stamps === 0) {
            addToast('印泥不够了', 'error');
            return;
        }
        addToast(
            detail.leveledUp
                ? `盖满一级 · 到 Lv.${nextLevel} · 消耗 ${detail.cost} 印泥`
                : `盖了 ${detail.stamps} 枚印 · 消耗 ${detail.cost} 印泥`,
            'success',
        );
    };

    const doImage = async () => {
        if (!readyForImage) {
            addToast('还没有配置生图接口', 'error');
            return;
        }
        if (!card.imagePrompt && !card.caption) {
            addToast('这张卡还没有画面描述', 'info');
            return;
        }
        setBusy('image');
        patchCard(card.id, current => ({ ...current, imageStatus: 'painting', error: undefined }));
        try {
            const shot = await generateStampImage({
                char, user,
                basePrompt: card.imagePrompt || `${card.title}。${card.caption}`,
                duo,
                keepFixedOutfit: card.poolId === 'daily' || card.poolId === 'birthday_char',
                artStyle: data.settings.rules.artStyle,
                config: apiConfig.imageApi,
                purpose: '补画邮票卡面',
            });
            patchCard(card.id, current => ({
                ...current,
                imageRef: shot.ref,
                imagePrompt: shot.prompt || current.imagePrompt,
                imageStatus: 'done',
                error: undefined,
            }));
            addToast('卡面冲洗好了', 'success');
        } catch (error) {
            patchCard(card.id, current => ({ ...current, imageStatus: 'failed', error: errorText(error, '卡面没有冲洗出来') }));
            addToast(errorText(error, '卡面没有冲洗出来'), 'error');
        } finally {
            setBusy(null);
        }
    };

    const doRewritePrompt = async () => {
        setBusy('rewrite');
        try {
            const prompt = await rewriteStampImagePrompt({ char, user, api: apiConfig, card, settings: data.settings });
            patchCard(card.id, current => ({ ...current, imagePrompt: prompt }));
            setPromptDraft(prompt);
            addToast('画面描述已重写', 'success');
        } catch (error) {
            addToast(errorText(error, '画面描述没写出来'), 'error');
        } finally {
            setBusy(null);
        }
    };

    const doRewriteCard = async () => {
        setBusy('rewrite');
        try {
            const draft = await regenerateStampCardText({ char, user, api: apiConfig, card, settings: data.settings });
            patchCard(card.id, current => applyStampDraftToCard(current, draft, { letterLine: draft.letterLine }));
            addToast('这张卡重写好了 · 盖印保留', 'success');
            setMoreOpen(false);
        } catch (error) {
            addToast(errorText(error, '重写失败'), 'error');
        } finally {
            setBusy(null);
        }
    };

    const doFinale = async () => {
        setBusy('finale');
        try {
            const finale = await generateFinale({ char, user, api: apiConfig, card, pool: cardDrawContext(card) });
            patchCard(card.id, current => ({
                ...current,
                level: STAMP_MAX_CARD_LEVEL,
                finale: { ...finale, createdAt: Date.now() },
                imagePrompt: current.imagePrompt || finale.imagePrompt,
            }));
            addToast('结局写完了', 'success');
        } catch (error) {
            addToast(errorText(error, '结局没写完'), 'error');
        } finally {
            setBusy(null);
        }
    };

    const doHisPov = async () => {
        setBusy('pov');
        try {
            const pov = await generateHisPov({ char, user, api: apiConfig, card });
            patchCard(card.id, current => ({ ...current, hisPov: pov }));
            addToast('他的视角已补上', 'success');
        } catch (error) {
            addToast(errorText(error, '他的视角没写出来'), 'error');
        } finally {
            setBusy(null);
        }
    };

    return (
        <div className="fixed inset-0 z-[130] flex flex-col" style={{ background: STAMP_PALETTE.paper }} onClick={onClose}>
            <div
                className="flex h-full w-full flex-col"
                onClick={event => event.stopPropagation()}
            >
                <div className="flex shrink-0 items-center gap-2 px-3 pb-1.5 pt-3">
                    <button type="button" onClick={onClose} className="grid h-8 w-8 place-items-center rounded-full active:scale-90" aria-label="返回">
                        <ArrowLeft size={16} weight="bold" color={STAMP_PALETTE.text} />
                    </button>
                    <div className="min-w-0 flex-1 text-center">
                        <div className="truncate text-[15px] font-black" style={{ color: STAMP_PALETTE.text, fontFamily: 'Georgia, "Songti SC", serif' }}>
                            {writing ? '还在写…' : card.title}
                        </div>
                        <div className="text-[8px]" style={{ color: STAMP_PALETTE.textSub }}>
                            {card.rarity} · {card.poolName}
                            {card.worldline ? ` · ${card.worldline}` : ''}
                            {card.theme ? ` ·「${card.theme}」` : ''} · {dateText.getFullYear()}
                        </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1 rounded-full border px-2 py-1" style={{ borderColor: STAMP_PALETTE.line, color: STAMP_PALETTE.textSub }}>
                        <Sparkle size={10} weight="fill" />
                        <span className="text-[10px] font-black">{card.stars}</span>
                        <Plus size={9} weight="bold" />
                    </div>
                </div>

                <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">
                    {/* 竖版邮票 */}
                    <div className="mx-auto mt-1 w-[86%] max-w-[300px] border" style={{ borderColor: '#c9bda3', padding: 3 }}>
                        <div className="relative overflow-hidden" style={{ background: STAMP_PALETTE.paperCard }}>
                            <StampPerf color="#c9bda3" size={7} />
                            <div className="flex h-full flex-col px-5 pb-3 pt-5">
                                <div className="mx-auto rounded-full px-2.5 py-[2px] text-[9px] font-black tracking-widest" style={{ background: STAMP_PALETTE.ink, color: '#f4efe2' }}>
                                    {card.rarity} · 挂号
                                </div>
                                <div className="mt-3 text-center text-[9px] tracking-[0.3em]" style={{ color: STAMP_PALETTE.textSub }}>
                                    {card.theme || card.worldline || '如 果'}
                                </div>
                                <div
                                    className="mt-1 text-center text-[22px] font-black leading-tight"
                                    style={{ color: STAMP_PALETTE.text, fontFamily: 'Georgia, "Songti SC", serif' }}
                                >
                                    {writing ? '还在写…' : card.title}
                                </div>
                                {card.subtitle && (
                                    <div className="mt-1 text-center text-[10px]" style={{ color: STAMP_PALETTE.textSub }}>{card.subtitle}</div>
                                )}

                                {card.imageRef ? (
                                    <button
                                        type="button"
                                        className="mt-3 w-full overflow-hidden border-[3px] border-[#e3dcc9]"
                                        onClick={() => setEnlarged(true)}
                                    >
                                        <TokenImg value={card.imageRef} alt={card.title} className="h-full w-full object-cover" />
                                    </button>
                                ) : (
                                    <div className="mt-3 grid h-24 place-items-center border border-dashed" style={{ borderColor: STAMP_PALETTE.line }}>
                                        <span className="text-[10px]" style={{ color: STAMP_PALETTE.textSub }}>
                                            {writing ? '还在写…' : '这一刻还没显影'}
                                        </span>
                                    </div>
                                )}

                                <div className="mt-3 flex items-end justify-between">
                                    <span className="text-[8px]" style={{ color: STAMP_PALETTE.textSub }}>第 {serial} 枚</span>
                                    <span className="grid h-11 w-11 place-items-center rounded-full border text-center" style={{ borderColor: STAMP_PALETTE.gold, color: STAMP_PALETTE.gold }}>
                                        <span className="text-[6px] font-bold leading-none">
                                            {dateText.getFullYear()}.{String(dateText.getMonth() + 1).padStart(2, '0')}.{String(dateText.getDate()).padStart(2, '0')}
                                        </span>
                                        <span className="text-[8px] font-black leading-none">Lv.{card.stampLevel}</span>
                                    </span>
                                </div>
                            </div>
                        </div>
                    </div>

                    <div className="mt-2.5 flex justify-center">
                        <StarRow stars={card.stars} />
                    </div>

                    <div className="mt-2 flex items-center justify-center gap-2">
                        <SoftButton onClick={() => onShareToChat(card)}>
                            <ChatCircleDots size={11} weight="fill" /> 发给他看
                        </SoftButton>
                        <SoftButton onClick={() => onSaveMoment(card)}>
                            <BookmarkSimple size={11} weight="fill" /> 收进时刻
                        </SoftButton>
                        <SoftButton onClick={() => setMoreOpen(value => !value)} className="!px-2.5">
                            <DotsThree size={14} weight="bold" />
                        </SoftButton>
                    </div>

                    <div className="mt-2 flex justify-center">
                        <SoftButton onClick={() => void doImage()} disabled={busy !== null || writing}>
                            <MagicWand size={11} weight="fill" />
                            {busy === 'image' ? '正在冲洗…' : card.imageStatus === 'done' ? '重新冲洗这张' : '画卡面 · 花一次生图'}
                        </SoftButton>
                    </div>

                    {card.error && (
                        <div className="mt-2 rounded-md px-3 py-2 text-[10px]" style={{ background: '#fbf1e9', color: STAMP_PALETTE.danger }}>
                            {card.error}
                        </div>
                    )}

                    {moreOpen && (
                        <div className="mt-2 space-y-1 border p-2" style={{ borderColor: STAMP_PALETTE.line, background: STAMP_PALETTE.paperCard }}>
                            <MoreRow icon={<PencilSimple size={12} weight="bold" />} label="改卡面描述" hint="自己动手修这句画面描述" onClick={() => { setPromptOpen(true); setMoreOpen(false); }} />
                            <MoreRow icon={<MagicWand size={12} weight="fill" />} label="只重写卡面描述" hint="文案与剧情保持不变" disabled={busy !== null} onClick={() => { void doRewritePrompt(); setMoreOpen(false); }} />
                            <MoreRow icon={<ArrowsClockwise size={12} weight="bold" />} label="重写这张卡" hint="文案与分镜全换，盖印保留" disabled={busy !== null} onClick={() => { void doRewriteCard(); }} />
                            <MoreRow icon={<EnvelopeSimple size={12} weight="fill" />} label="把信寄进聊天" hint="把这张卡的台词发到私聊" onClick={() => { onShareToChat(card); setMoreOpen(false); }} />
                        </div>
                    )}

                    {/* 盖印 */}
                    <div className="mt-2.5 rounded-md border p-3" style={{ borderColor: STAMP_PALETTE.line, background: STAMP_PALETTE.paperCard }}>
                        <div className="flex items-center justify-between">
                            <span className="inline-flex items-center gap-1 text-[12px] font-black" style={{ color: STAMP_PALETTE.text }}>
                                <Sparkle size={12} weight="fill" /> 盖印
                            </span>
                            <span className="text-[9px]" style={{ color: STAMP_PALETTE.textSub }}>手上印泥 {data.inkpad}</span>
                        </div>
                        <div className="mt-1.5 text-center text-[17px] font-black" style={{ color: STAMP_PALETTE.text }}>
                            Lv.{card.stampLevel} <span style={{ color: STAMP_PALETTE.textSub }}>→</span> Lv.{nextLevel}
                        </div>
                        <div className="mt-1.5">
                            <div className="flex items-center justify-between text-[8px]" style={{ color: STAMP_PALETTE.textSub }}>
                                <span>Lv.{card.stampLevel}</span>
                                <span>{maxed ? '已满级' : `${card.stampProgress} / ${STAMP_LEVEL_STEPS}`}</span>
                                <span>Lv.{STAMP_LEVEL_MAX} 过访</span>
                            </div>
                            <div className="mt-1 h-[5px] w-full overflow-hidden rounded-full" style={{ background: '#e2dbc9' }}>
                                <div
                                    className="h-full rounded-full transition-all duration-300"
                                    style={{
                                        width: `${maxed ? 100 : (card.stampProgress / STAMP_LEVEL_STEPS) * 100}%`,
                                        background: STAMP_PALETTE.ink,
                                    }}
                                />
                            </div>
                        </div>
                        <div className="mt-2 grid grid-cols-3 gap-1.5 text-center">
                            <AttrCell label="好感度" value={stats.affinity} />
                            <AttrCell label="羁绊" value={stats.bond} />
                            <AttrCell label="默契" value={stats.sync} />
                        </div>
                        {maxed ? (
                            <div className="mt-2 text-center text-[10px] font-bold" style={{ color: STAMP_PALETTE.gold }}>这一张已经盖满了。</div>
                        ) : (
                            <div className="mt-2 grid grid-cols-2 gap-2">
                                <SoftButton tone="ink" onClick={() => doStamp(false)}>
                                    盖一枚印
                                    <span className="text-[9px] opacity-75">消耗印泥 {unit}</span>
                                </SoftButton>
                                <SoftButton onClick={() => doStamp(true)}>
                                    一键盖到 {STAMP_LEVEL_MAX} 级
                                    <span className="text-[9px] opacity-60">共消耗 {fullCost}</span>
                                </SoftButton>
                            </div>
                        )}
                    </div>

                    {/* 剧情 */}
                    <div className="mt-2.5 rounded-md border p-3" style={{ borderColor: STAMP_PALETTE.line, background: STAMP_PALETTE.paperCard }}>
                        <div className="flex items-center justify-between">
                            <span className="text-[10px] font-black tracking-[0.2em]" style={{ color: STAMP_PALETTE.textSub }}>剧情段落</span>
                            <span className="text-[9px]" style={{ color: STAMP_PALETTE.textSub }}>
                                已解锁 {segments.filter(slot => slot.unlocked).length} / {segments.length}
                            </span>
                        </div>
                        {card.caption && (
                            <blockquote className="mt-2 border-l-2 pl-2.5 text-[11px] font-black leading-relaxed" style={{ borderColor: STAMP_PALETTE.gold, color: STAMP_PALETTE.text }}>
                                {card.caption}
                            </blockquote>
                        )}
                        {writing ? (
                            <div className="mt-2 py-3 text-center text-[10px]" style={{ color: STAMP_PALETTE.textSub }}>还在写，等一下下就好。</div>
                        ) : (
                            <>
                                <div className="mt-2 flex items-center gap-1.5">
                                    {segments.map((slot, index) => (
                                        <button
                                            key={slot.index}
                                            type="button"
                                            disabled={!slot.unlocked}
                                            onClick={() => setActiveSegment(index)}
                                            className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[9px] font-black transition disabled:opacity-45"
                                            style={{
                                                border: `1px solid ${activeSegment === index && slot.unlocked ? STAMP_PALETTE.ink : STAMP_PALETTE.line}`,
                                                background: activeSegment === index && slot.unlocked ? STAMP_PALETTE.ink : 'transparent',
                                                color: activeSegment === index && slot.unlocked ? '#f7f4ea' : STAMP_PALETTE.textSub,
                                            }}
                                        >
                                            {!slot.unlocked && <LockSimple size={9} weight="bold" />}
                                            {slot.index} {slot.title}
                                        </button>
                                    ))}
                                </div>

                                <div className="mt-2 min-h-[42px]">
                                    {(() => {
                                        const slot = segments[activeSegment];
                                        if (!slot) return null;
                                        if (!slot.unlocked) {
                                            return (
                                                <div className="rounded-sm px-2.5 py-2 text-[10px]" style={{ background: '#f4efe0', color: STAMP_PALETTE.textSub }}>
                                                    盖印到 Lv.{slot.unlock} 解锁这一段 · 现在 Lv.{card.stampLevel}
                                                </div>
                                            );
                                        }
                                        if (!slot.text) {
                                            return (
                                                <div className="flex items-center justify-between gap-2 rounded-sm px-2.5 py-2 text-[10px]" style={{ background: '#f4efe0', color: STAMP_PALETTE.textSub }}>
                                                    <span className="inline-flex items-center gap-1.5">
                                                        <ArrowsClockwise size={10} className={fillingChapters ? 'animate-spin' : ''} />
                                                        {fillingChapters ? '正在提笔续写中…' : '这一段还没写'}
                                                    </span>
                                                    {!fillingChapters && (
                                                        <button type="button" onClick={retryChapters} className="shrink-0 font-bold underline">
                                                            {card.chapterStatus === 'failed' ? '重试续写' : '重新排队'}
                                                        </button>
                                                    )}
                                                </div>
                                            );
                                        }
                                        return (
                                            <p className="whitespace-pre-wrap text-[10px] leading-relaxed" style={{ color: STAMP_PALETTE.textSub }}>
                                                {slot.text}
                                            </p>
                                        );
                                    })()}
                                </div>
                            </>
                        )}
                        {card.rarity === 'SSR' && !writing && (
                            <div className="mt-2 flex flex-wrap gap-1.5">
                                {card.level >= STAMP_MAX_CARD_LEVEL - 1 && !card.finale && (
                                    <SoftButton onClick={() => void doFinale()} disabled={busy !== null}>
                                        {busy === 'finale' ? '正在收尾…' : '写终章'}
                                    </SoftButton>
                                )}
                                <SoftButton onClick={() => void doHisPov()} disabled={busy !== null}>
                                    {busy === 'pov' ? '正在想…' : '他的视角'}
                                </SoftButton>
                            </div>
                        )}
                        {card.hisPov && (
                            <div className="mt-2 border-t pt-2" style={{ borderColor: STAMP_PALETTE.line }}>
                                <div className="text-[8px] font-black tracking-[0.2em]" style={{ color: STAMP_PALETTE.gold }}>他没说出口的</div>
                                <p className="mt-1 whitespace-pre-wrap text-[10px] leading-relaxed" style={{ color: STAMP_PALETTE.textSub }}>{card.hisPov.summary}</p>
                            </div>
                        )}
                    </div>
                </div>
            </div>

            {promptOpen && (
                <div className="fixed inset-0 z-[135] flex items-center justify-center px-5" style={{ background: 'rgba(34,49,43,0.55)' }} onClick={() => setPromptOpen(false)}>
                    <div className="w-full max-w-sm rounded-lg p-4" style={{ background: STAMP_PALETTE.paperCard }} onClick={event => event.stopPropagation()}>
                        <div className="text-[13px] font-black" style={{ color: STAMP_PALETTE.text }}>卡面描述</div>
                        <p className="mt-1 text-[10px] leading-relaxed" style={{ color: STAMP_PALETTE.textSub }}>
                            这段会拼进生图提示词。改完保存，再按「画卡面」就会用新的描述。
                        </p>
                        <textarea
                            value={promptDraft}
                            onChange={event => setPromptDraft(event.target.value)}
                            rows={6}
                            maxLength={2000}
                            className="mt-2 w-full resize-none rounded-md px-3 py-2 text-[11px] leading-relaxed outline-none"
                            style={{ border: `1px solid ${STAMP_PALETTE.line}`, background: '#fffdf7', color: STAMP_PALETTE.text }}
                        />
                        <div className="mt-2 grid grid-cols-2 gap-2">
                            <SoftButton onClick={() => setPromptOpen(false)}>取消</SoftButton>
                            <SoftButton
                                tone="ink"
                                onClick={() => {
                                    patchCard(card.id, current => ({ ...current, imagePrompt: promptDraft.trim() }));
                                    setPromptOpen(false);
                                    addToast('描述已保存', 'success');
                                }}
                            >
                                保存
                            </SoftButton>
                        </div>
                    </div>
                </div>
            )}

            {enlarged && card.imageRef && (
                <div className="fixed inset-0 z-[140] flex items-center justify-center px-4 py-6" style={{ background: 'rgba(20,26,22,0.92)' }} onClick={() => setEnlarged(false)}>
                    <button type="button" onClick={() => setEnlarged(false)} className="absolute right-4 top-4 grid h-9 w-9 place-items-center rounded-full bg-white/85" aria-label="关闭">
                        <X size={16} weight="bold" color="#22312b" />
                    </button>
                    <div className="relative max-h-full max-w-full" onClick={event => event.stopPropagation()}>
                        <TokenImg value={card.imageRef} alt={card.title} className="max-h-[84vh] max-w-full object-contain" />
                    </div>
                </div>
            )}
        </div>
    );
};

const AttrCell: React.FC<{ label: string; value: number }> = ({ label, value }) => (
    <div className="rounded-sm py-1" style={{ background: '#f4efe0' }}>
        <div className="text-[7px] tracking-widest" style={{ color: STAMP_PALETTE.textSub }}>{label}</div>
        <div className="text-[11px] font-black" style={{ color: STAMP_PALETTE.text }}>{value}</div>
    </div>
);

const MoreRow: React.FC<{ icon: React.ReactNode; label: string; hint: string; onClick: () => void; disabled?: boolean }> = ({
    icon, label, hint, onClick, disabled,
}) => (
    <button type="button" onClick={onClick} disabled={disabled} className="flex w-full items-center gap-2 px-1 py-1.5 text-left disabled:opacity-40">
        <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full" style={{ background: '#eee8d8', color: STAMP_PALETTE.ink }}>{icon}</span>
        <span className="min-w-0">
            <span className="block text-[10px] font-black" style={{ color: STAMP_PALETTE.text }}>{label}</span>
            <span className="block text-[8px]" style={{ color: STAMP_PALETTE.textSub }}>{hint}</span>
        </span>
    </button>
);

export default CardDetailModal;
