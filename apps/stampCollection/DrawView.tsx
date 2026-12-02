import React, { useEffect, useMemo, useRef, useState } from 'react';
import { MagicWand, SlidersHorizontal } from '@phosphor-icons/react';
import type { APIConfig, CharacterProfile, UserProfile } from '../../types';
import type { CoupleSpaceData } from '../../utils/coupleSpace';
import { STAMP_PALETTE, STAMP_PITY, STAMP_POOL_TONE } from '../../utils/stampConfig';
import {
    STAMP_POOL_META,
    generateThemeIdeas,
    generateWorldlineIdeas,
    type StampCollectionData,
    type StampDrawContext,
    type StampPoolId,
    type StampPoolStatus,
} from '../../utils/stampCollection';
import { PaperCard, SectionHeading, SoftButton, StampChip, StampFrame } from './ui';

export interface DrawViewProps {
    data: StampCollectionData;
    couple: CoupleSpaceData | null;
    char: CharacterProfile;
    user: UserProfile;
    apiConfig: APIConfig;
    statuses: StampPoolStatus[];
    onDraw: (poolId: StampPoolId, context: StampDrawContext, mode: 'single' | 'ten') => void;
    mutate: (fn: (prev: StampCollectionData) => StampCollectionData) => void;
    addToast: (message: string, type?: 'success' | 'error' | 'info') => void;
    onNeedSettings: () => void;
}

const POOL_ORDER: StampPoolId[] = ['daily', 'if', 'theme', 'birthday_char', 'birthday_user', 'anniversary'];
const errorText = (error: unknown, fallback: string) => (error instanceof Error ? error.message : fallback);

const DrawView: React.FC<DrawViewProps> = ({
    data, couple, char, user, apiConfig, statuses, onDraw, mutate, addToast, onNeedSettings,
}) => {
    const [poolId, setPoolId] = useState<StampPoolId>('daily');
    const [worldline, setWorldline] = useState(data.worldlines[0] || '');
    const [theme, setTheme] = useState(data.themes[0] || '');
    const [custom, setCustom] = useState('');
    const [ideaLoading, setIdeaLoading] = useState<'worldline' | 'theme' | null>(null);
    const lastTapRef = useRef(0);

    useEffect(() => {
        if (!data.worldlines.includes(worldline) && data.worldlines[0]) setWorldline(data.worldlines[0]);
    }, [data.worldlines, worldline]);
    useEffect(() => {
        if (!data.themes.includes(theme) && data.themes[0]) setTheme(data.themes[0]);
    }, [data.themes, theme]);

    const statusMap = useMemo(() => new Map(statuses.map(item => [item.id, item])), [statuses]);
    const status = statusMap.get(poolId);
    const economy = data.settings.economy;
    const poolMeta = STAMP_POOL_META.find(item => item.id === poolId) || STAMP_POOL_META[0];
    const tone = STAMP_POOL_TONE[poolId] || STAMP_POOL_TONE.daily;

    const canSingle = data.postage >= economy.drawSingle || data.tickets.single > 0;
    const canTen = data.postage >= economy.drawTen || data.tickets.ten > 0;
    const ssrLeft = Math.max(1, STAMP_PITY.ssr - data.pitySsr);
    const srLeft = Math.max(1, STAMP_PITY.sr - data.pitySr);

    const latestCard = useMemo(
        () => data.cards.find(card => card.poolId === poolId),
        [data.cards, poolId],
    );
    const serial = useMemo(
        () => (latestCard ? data.cards.filter(card => card.poolId === poolId).length : data.cards.length + 1),
        [data.cards, poolId, latestCard],
    );

    const generateIdeas = async (kind: 'worldline' | 'theme') => {
        setIdeaLoading(kind);
        try {
            const list = kind === 'worldline'
                ? await generateWorldlineIdeas({ char, user, api: apiConfig, existing: data.worldlines })
                : await generateThemeIdeas({ char, user, api: apiConfig, existing: data.themes });
            if (!list.length) {
                addToast('这次没有想出新的标签，再试一次', 'info');
                return;
            }
            mutate(prev => ({
                ...prev,
                worldlines: kind === 'worldline' ? Array.from(new Set([...prev.worldlines, ...list])).slice(0, 40) : prev.worldlines,
                themes: kind === 'theme' ? Array.from(new Set([...prev.themes, ...list])).slice(0, 40) : prev.themes,
            }));
            if (kind === 'worldline') setWorldline(list[0]);
            else setTheme(list[0]);
            addToast(`已加入 ${list.length} 个标签`, 'success');
        } catch (error) {
            addToast(errorText(error, '标签生成失败'), 'error');
        } finally {
            setIdeaLoading(null);
        }
    };

    const addCustom = (kind: 'worldline' | 'theme') => {
        const draft = custom.trim().slice(0, 20);
        if (!draft) return;
        mutate(prev => ({
            ...prev,
            worldlines: kind === 'worldline' ? Array.from(new Set([...prev.worldlines, draft])) : prev.worldlines,
            themes: kind === 'theme' ? Array.from(new Set([...prev.themes, draft])) : prev.themes,
        }));
        if (kind === 'worldline') setWorldline(draft);
        else setTheme(draft);
        setCustom('');
    };

    const fire = (mode: 'single' | 'ten') => {
        const now = Date.now();
        if (now - lastTapRef.current < 320) return;
        lastTapRef.current = now;
        if (status && !status.available) {
            addToast(status.reason || '这个卡池还没有开启', 'info');
            return;
        }
        if (mode === 'single' && !canSingle) {
            addToast(`邮资不够 · 还差 ${economy.drawSingle - data.postage}`, 'error');
            return;
        }
        if (mode === 'ten' && !canTen) {
            addToast(`邮资不够 · 还差 ${economy.drawTen - data.postage}`, 'error');
            return;
        }
        onDraw(poolId, {
            poolId,
            ...(poolId === 'if' ? { worldline } : {}),
            ...(poolId === 'theme' ? { theme } : {}),
            ...(poolId === 'birthday_char' || poolId === 'birthday_user'
                ? { birthdayFor: poolId === 'birthday_char' ? 'char' as const : 'user' as const }
                : {}),
            ...(poolId === 'anniversary' ? { anniversaryTitle: status?.title, anniversaryDate: status?.dateKey } : {}),
        }, mode);
    };

    const heroTitle = poolId === 'theme'
        ? (theme || poolMeta.name)
        : poolId === 'if' ? (worldline || poolMeta.name) : poolMeta.name;

    return (
        <div className="space-y-3">
            <div className="flex gap-2">
                {/* 左侧竖向卡池 */}
                <div className="flex w-[64px] shrink-0 flex-col gap-1.5">
                    {POOL_ORDER.map(id => {
                        const meta = STAMP_POOL_META.find(item => item.id === id);
                        if (!meta) return null;
                        const poolTone = STAMP_POOL_TONE[id] || STAMP_POOL_TONE.daily;
                        const active = poolId === id;
                        const available = !!statusMap.get(id)?.available;
                        return (
                            <button
                                key={id}
                                type="button"
                                onClick={() => setPoolId(id)}
                                className="relative overflow-hidden rounded-[3px] py-2.5 text-center transition active:scale-[0.97]"
                                style={{
                                    background: poolTone.bg,
                                    opacity: available ? (active ? 1 : 0.62) : 0.28,
                                    boxShadow: active ? `inset 0 0 0 1.5px ${STAMP_PALETTE.gold}` : 'none',
                                }}
                            >
                                <span className="block text-[10px] font-black leading-tight text-[#efe8d5]">
                                    {meta.short}
                                </span>
                                <span className="mt-0.5 block text-[7px] tracking-widest text-[#bdb39a]">
                                    {poolTone.tag}
                                </span>
                            </button>
                        );
                    })}
                </div>

                {/* 中央大邮票 */}
                <div className="min-w-0 flex-1">
                    <StampFrame
                        variant="hero"
                        poolId={poolId}
                        poolName={poolMeta.name}
                        rarity={latestCard?.rarity || 'R'}
                        title={heroTitle}
                        subtitle={poolMeta.blurb}
                        imageRef={latestCard?.imageRef}
                        pending={latestCard?.status === 'writing'}
                        serial={serial}
                        className="h-full"
                    />
                </div>
            </div>

            <div className="text-center text-[10px] font-bold" style={{ color: STAMP_PALETTE.textSub }}>
                再抽 <span style={{ color: STAMP_PALETTE.text }}>{ssrLeft}</span> 次一定出 SSR · 每十抽至少一张 SR
                <span className="ml-1 opacity-60">（SR 保底还差 {srLeft} 次）</span>
            </div>

            {status && !status.available && (
                <div className="rounded-md px-3 py-2 text-center text-[10px]" style={{ background: '#f7f1e2', color: STAMP_PALETTE.textSub }}>
                    {status.reason}
                </div>
            )}

            {(poolId === 'if' || poolId === 'theme') && (
                <PaperCard className="p-3">
                    <SectionHeading
                        eyebrow={poolId === 'if' ? 'PARALLEL WORLD' : 'LIMITED THEME'}
                        title={poolId === 'if' ? '世界线' : '限时主题'}
                        action={(
                            <SoftButton onClick={() => void generateIdeas(poolId === 'if' ? 'worldline' : 'theme')} disabled={ideaLoading !== null}>
                                <MagicWand size={11} weight="fill" />
                                {ideaLoading ? '正在想…' : 'AI 想标签'}
                            </SoftButton>
                        )}
                    />
                    <div className="flex flex-wrap gap-1.5">
                        {(poolId === 'if' ? data.worldlines : data.themes).map(item => (
                            <StampChip
                                key={item}
                                active={(poolId === 'if' ? worldline : theme) === item}
                                onClick={() => { if (poolId === 'if') setWorldline(item); else setTheme(item); }}
                            >
                                {item}
                            </StampChip>
                        ))}
                    </div>
                    <div className="mt-2 flex items-center gap-1.5">
                        <input
                            value={custom}
                            onChange={event => setCustom(event.target.value)}
                            onKeyDown={event => { if (event.key === 'Enter') addCustom(poolId === 'if' ? 'worldline' : 'theme'); }}
                            maxLength={20}
                            placeholder={poolId === 'if' ? '写一条自己的世界线' : '写一个自己的主题'}
                            className="min-w-0 flex-1 rounded-full px-3 py-1.5 text-[10px] outline-none"
                            style={{ border: `1px solid ${STAMP_PALETTE.line}`, background: '#fffdf7', color: STAMP_PALETTE.text }}
                        />
                        <SoftButton onClick={() => addCustom(poolId === 'if' ? 'worldline' : 'theme')}>加入</SoftButton>
                    </div>
                </PaperCard>
            )}

            <div className="grid grid-cols-2 gap-2 pb-1">
                <button
                    type="button"
                    onClick={() => fire('single')}
                    className="rounded-[3px] py-2.5 text-center transition active:scale-[0.98] disabled:opacity-40"
                    style={{ border: `1px solid ${STAMP_PALETTE.ink}`, background: 'transparent' }}
                >
                    <span className="block text-[13px] font-black" style={{ color: STAMP_PALETTE.text }}>寄一封</span>
                    <span className="block text-[9px]" style={{ color: STAMP_PALETTE.textSub }}>
                        {data.tickets.single > 0 ? `单抽券 ×${data.tickets.single}` : `${economy.drawSingle} 邮资`}
                    </span>
                </button>
                <button
                    type="button"
                    onClick={() => fire('ten')}
                    className="rounded-[3px] py-2.5 text-center transition active:scale-[0.98] disabled:opacity-40"
                    style={{ background: STAMP_PALETTE.ink }}
                >
                    <span className="block text-[13px] font-black text-[#f7f4ea]">寄一版</span>
                    <span className="block text-[9px] text-[#cfc9b6]">
                        {data.tickets.ten > 0 ? `十连券 ×${data.tickets.ten}` : `${economy.drawTen} 邮资`}
                    </span>
                </button>
            </div>

            <div className="flex items-center justify-between text-[9px]" style={{ color: STAMP_PALETTE.textSub }}>
                <span>
                    相识日 · {couple?.startDate || '未记录'} · 印泥 {data.inkpad}
                </span>
                <button type="button" onClick={onNeedSettings} className="inline-flex items-center gap-1 font-bold">
                    <SlidersHorizontal size={10} weight="bold" /> 卡池设置
                </button>
            </div>
        </div>
    );
};

export default DrawView;
