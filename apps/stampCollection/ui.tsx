import React from 'react';
import { Star } from '@phosphor-icons/react';
import TokenImg from '../../components/os/TokenImg';
import { isImageValue } from '../../utils/blobRef';
import {
    STAMP_LEVEL_MAX,
    STAMP_LEVEL_STEPS,
    STAMP_PALETTE,
    STAMP_POOL_TONE,
    STAMP_STAR_MAX,
} from '../../utils/stampConfig';
import {
    STAMP_POOL_META,
    STAMP_RARITY_META,
    type StampCard,
    type StampPoolId,
    type StampRarity,
} from '../../utils/stampCollection';

export const PAPER_BG = STAMP_PALETTE.paper;

export const PaperCard: React.FC<{
    className?: string;
    children: React.ReactNode;
    style?: React.CSSProperties;
}> = ({ className = '', children, style }) => (
    <div
        className={`rounded-lg border ${className}`}
        style={{ background: STAMP_PALETTE.paperCard, borderColor: STAMP_PALETTE.line, ...style }}
    >
        {children}
    </div>
);

export const StampChip: React.FC<{
    active?: boolean;
    onClick?: () => void;
    children: React.ReactNode;
    title?: string;
    disabled?: boolean;
}> = ({ active, onClick, children, title, disabled }) => (
    <button
        type="button"
        onClick={onClick}
        disabled={disabled}
        title={title}
        className="rounded-full px-2.5 py-1 text-[10px] font-bold transition disabled:opacity-40"
        style={{
            background: active ? STAMP_PALETTE.ink : 'transparent',
            color: active ? '#f7f4ea' : STAMP_PALETTE.textSub,
            border: `1px solid ${active ? STAMP_PALETTE.ink : STAMP_PALETTE.line}`,
        }}
    >
        {children}
    </button>
);

export const SoftButton: React.FC<React.ButtonHTMLAttributes<HTMLButtonElement> & { tone?: 'ink' | 'paper' }> = ({
    tone = 'paper', className = '', children, ...rest
}) => (
    <button
        type="button"
        {...rest}
        className={`inline-flex items-center justify-center gap-1.5 rounded-full px-3.5 py-1.5 text-[11px] font-bold transition active:scale-[0.97] disabled:opacity-40 ${className}`}
        style={tone === 'ink'
            ? { background: STAMP_PALETTE.ink, color: '#f7f4ea', border: `1px solid ${STAMP_PALETTE.ink}` }
            : { background: 'transparent', color: STAMP_PALETTE.text, border: `1px solid ${STAMP_PALETTE.line}` }}
    >
        {children}
    </button>
);

export const RarityBadge: React.FC<{ rarity: StampRarity; small?: boolean }> = ({ rarity, small }) => (
    <span
        className={`font-black tracking-widest ${small ? 'text-[8px]' : 'text-[9px]'}`}
        style={{ color: STAMP_RARITY_META[rarity].tone }}
    >
        {rarity}
    </span>
);

export const Postmark: React.FC<{ top: string; bottom?: string; tone?: string }> = ({ top, bottom, tone = STAMP_PALETTE.gold }) => (
    <span
        className="grid h-12 w-12 place-items-center rounded-full border text-center leading-tight"
        style={{ borderColor: tone, color: tone }}
    >
        <span className="text-[7px] font-bold tracking-wide">{top}</span>
        {bottom && <span className="text-[7px] font-black">{bottom}</span>}
    </span>
);

/** 齿孔：四条边上的一排半圆缺口，用页面底色画出。 */
export const StampPerf: React.FC<{ color?: string; size?: number }> = ({ color = STAMP_PALETTE.paper, size = 7 }) => (
    <>
        {(['t', 'b', 'l', 'r'] as const).map(side => (
            <span
                key={side}
                className={`stamp-perf stamp-perf-${side}`}
                style={{ ['--perf' as any]: color, ['--perf-size' as any]: `${size}px` }}
            />
        ))}
    </>
);

const poolLabel = (poolId: StampPoolId) => STAMP_POOL_META.find(item => item.id === poolId)?.name || '纪念邮票';
const poolTone = (poolId: StampPoolId) => STAMP_POOL_TONE[poolId] || { bg: STAMP_PALETTE.navy, tag: '常驻' };

export interface StampFrameProps {
    imageRef?: string;
    rarity: StampRarity;
    title: string;
    subtitle?: string;
    poolName?: string;
    poolId?: StampPoolId;
    dateText?: string;
    level?: number;
    className?: string;
    onClick?: () => void;
    compact?: boolean;
    /** 文案还在生成。 */
    pending?: boolean;
    stars?: number;
    /** 序号（第 N 枚）。 */
    serial?: number;
    /** hero：抽卡页深色大邮票；tile：宫格小票。 */
    variant?: 'tile' | 'hero';
    /** 齿孔处的底色，跟随所在背景。 */
    perfColor?: string;
}

export const StampFrame: React.FC<StampFrameProps> = ({
    imageRef, rarity, title, subtitle, poolName, poolId = 'daily', dateText, level = 1,
    className = '', onClick, compact = false, pending = false, stars, serial,
    variant = 'tile', perfColor = STAMP_PALETTE.paper,
}) => {
    const meta = STAMP_RARITY_META[rarity];
    const tone = poolTone(poolId);

    if (variant === 'hero') {
        return (
            <div className={`relative ${className}`} onClick={onClick}>
                <div className="stamp-body relative" style={{ background: tone.bg }}>
                    <StampPerf color={perfColor} size={8} />
                    <div className="flex h-full flex-col px-5 pb-4 pt-5">
                        <div className="text-[9px] font-bold tracking-[0.22em] text-[#cbbfa4]">
                            {tone.tag} · {poolName || poolLabel(poolId)}
                        </div>
                        <div
                            className="mt-1 text-[26px] font-black leading-tight text-[#f2ecd9]"
                            style={{ fontFamily: 'Georgia, "Songti SC", serif' }}
                        >
                            {title}
                        </div>
                        {subtitle && (
                            <p className="mt-1.5 text-[11px] leading-relaxed text-[#bdb39a]">{subtitle}</p>
                        )}

                        <div className="mt-3 flex min-h-0 flex-1 items-center justify-center">
                            {isImageValue(imageRef) ? (
                                <div className="w-[74%] overflow-hidden rounded-[2px] border-[5px] border-[#f4efe2]">
                                    <TokenImg value={imageRef} alt={title} className="h-full w-full object-cover" />
                                </div>
                            ) : (
                                <div className="grid h-full w-[74%] place-items-center border border-dashed border-[#6a7a70] px-3 text-center">
                                    <span className="text-[10px] leading-relaxed text-[#8e9a90]">
                                        {pending ? '还在写…' : '这一刻还没显影'}
                                    </span>
                                </div>
                            )}
                        </div>

                        <div className="mt-3 flex items-end justify-between">
                            <span className="text-[8px] font-bold tracking-[0.2em] text-[#7d8a80]">
                                {serial ? `第 ${serial} 枚` : ''}
                            </span>
                            <span
                                className="rounded-[2px] border px-2 py-1 text-center"
                                style={{ borderColor: STAMP_PALETTE.gold, color: STAMP_PALETTE.gold }}
                            >
                                <span className="block text-[8px] font-black leading-tight">{tone.tag}发行</span>
                                <span className="block text-[7px] leading-tight opacity-80">已收录</span>
                            </span>
                        </div>
                    </div>
                </div>
            </div>
        );
    }

    return (
        <div className={`relative ${className}`} onClick={onClick}>
            <div className="stamp-body relative" style={{ background: STAMP_PALETTE.paperCard }}>
                <StampPerf color={perfColor} size={compact ? 5 : 7} />
                <div className="relative flex h-full flex-col">
                    <span
                        className="absolute left-2 top-1.5 z-[1] text-[8px] font-black tracking-widest"
                        style={{ color: meta.tone }}
                    >
                        {rarity}
                    </span>

                    <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden px-2 pt-5">
                        {isImageValue(imageRef) ? (
                            <TokenImg value={imageRef} alt={title} className="h-full w-full object-cover" />
                        ) : (
                            <div className="stamp-stripes grid h-full w-full place-items-center px-2 text-center">
                                <span className="text-[10px] leading-relaxed text-[#8a8477]">
                                    {pending ? '还在写…' : '未投递来信'}
                                </span>
                            </div>
                        )}
                    </div>

                    {typeof stars === 'number' && (
                        <div className="flex items-center justify-center gap-[2px] pb-0.5">
                            {Array.from({ length: STAMP_STAR_MAX }).map((_, index) => (
                                <Star
                                    key={index}
                                    size={compact ? 7 : 8}
                                    weight={index < stars ? 'fill' : 'regular'}
                                    color={index < stars ? STAMP_PALETTE.gold : '#c9c2b0'}
                                />
                            ))}
                        </div>
                    )}
                    <div className="line-clamp-1 px-2 pb-1 text-center text-[9px] font-bold" style={{ color: STAMP_PALETTE.textSub }}>
                        {title}
                    </div>
                </div>
            </div>
        </div>
    );
};

export const StampCardTile: React.FC<{ card: StampCard; onClick?: () => void; perfColor?: string }> = ({ card, onClick, perfColor }) => (
    <StampFrame
        imageRef={card.imageRef}
        rarity={card.rarity}
        title={card.status === 'writing' ? '还在写…' : card.title}
        poolId={card.poolId}
        poolName={card.poolName}
        level={card.level}
        onClick={onClick}
        compact
        pending={card.status === 'writing'}
        stars={card.stars}
        perfColor={perfColor}
    />
);

/** 盖印进度条：当前级内已盖 / 每级 10 枚。 */
export const StampLevelBar: React.FC<{ level: number; progress: number }> = ({ level, progress }) => {
    const percent = level >= STAMP_LEVEL_MAX ? 100 : (progress / STAMP_LEVEL_STEPS) * 100;
    return (
        <div>
            <div className="flex items-center justify-between text-[8px] font-bold" style={{ color: STAMP_PALETTE.textSub }}>
                <span>Lv.{level}</span>
                <span>{level >= STAMP_LEVEL_MAX ? '已满级' : `${progress} / ${STAMP_LEVEL_STEPS}`}</span>
                <span>Lv.{STAMP_LEVEL_MAX}</span>
            </div>
            <div className="mt-1 h-[5px] w-full overflow-hidden rounded-full" style={{ background: '#e2dbc9' }}>
                <div
                    className="h-full rounded-full transition-all duration-300"
                    style={{ width: `${percent}%`, background: STAMP_PALETTE.ink }}
                />
            </div>
        </div>
    );
};

export const EmptyStampHint: React.FC<{ children: React.ReactNode }> = ({ children }) => (
    <div
        className="rounded-md border border-dashed px-4 py-7 text-center text-[11px] leading-relaxed"
        style={{ borderColor: STAMP_PALETTE.line, color: STAMP_PALETTE.textSub }}
    >
        {children}
    </div>
);

export const SectionHeading: React.FC<{
    eyebrow?: string;
    title: string;
    hint?: string;
    action?: React.ReactNode;
}> = ({ eyebrow, title, hint, action }) => (
    <div className="mb-3 flex items-end justify-between gap-3">
        <div className="min-w-0">
            {eyebrow && (
                <div className="text-[8px] font-black tracking-[0.26em]" style={{ color: STAMP_PALETTE.gold }}>
                    {eyebrow}
                </div>
            )}
            <h2 className="text-[15px] font-black tracking-wide" style={{ color: STAMP_PALETTE.text, fontFamily: 'Georgia, "Songti SC", serif' }}>
                {title}
            </h2>
            {hint && <p className="mt-0.5 text-[10px] leading-relaxed" style={{ color: STAMP_PALETTE.textSub }}>{hint}</p>}
        </div>
        {action}
    </div>
);

export const StarRow: React.FC<{ stars: number; compact?: boolean }> = ({ stars, compact }) => (
    <div className="flex items-center justify-center gap-[2px]">
        {Array.from({ length: STAMP_STAR_MAX }).map((_, index) => (
            <Star
                key={index}
                size={compact ? 9 : 12}
                weight={index < stars ? 'fill' : 'regular'}
                color={index < stars ? STAMP_PALETTE.gold : '#c9c2b0'}
            />
        ))}
    </div>
);
