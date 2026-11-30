/**
 * 命运牌阵 · 事件卡片
 *
 * 只负责「把一条牌阵事件画出来」：命运主题 + 事件标题 + 起止时间与状态 + 地点 +
 * 一句内心 OS + 具体描述 + 底部三张因子牌 + 重 Roll。
 * 抽牌与生成都在 utils 里，这里不碰任何数据。
 */

import React from 'react';
import { ArrowsClockwise, MapPin, Clock } from '@phosphor-icons/react';
import type { CharacterProfile, FateSpreadEvent } from '../../types';
import {
    FATE_POOL_META,
    FATE_THEMES,
} from '../../utils/fateSpreadLexicon';
import {
    fateDrawCards,
    fateEventRemainingLabel,
    fateEventStatus,
    formatFateClock,
} from '../../utils/fateSpread';

/** 六个命运方向的配色（浅色弹窗里用的低饱和版本）。 */
export const FATE_THEME_STYLE: Record<string, { accent: string; soft: string; line: string; glyph: string }> = {
    duty: { accent: '#4f46e5', soft: '#eef2ff', line: '#c7d2fe', glyph: '◈' },
    trivia: { accent: '#0284c7', soft: '#eff6ff', line: '#bae6fd', glyph: '❖' },
    contact: { accent: '#e11d48', soft: '#fff1f2', line: '#fecdd3', glyph: '✶' },
    drift: { accent: '#b45309', soft: '#fffbeb', line: '#fde68a', glyph: '✧' },
    rest: { accent: '#047857', soft: '#ecfdf5', line: '#a7f3d0', glyph: '☾' },
    mood: { accent: '#7c3aed', soft: '#f5f3ff', line: '#ddd6fe', glyph: '≈' },
};

const FALLBACK_THEME_STYLE = { accent: '#475569', soft: '#f8fafc', line: '#e2e8f0', glyph: '✦' };

export const fateThemeStyle = (themeId: string) => FATE_THEME_STYLE[themeId] || FALLBACK_THEME_STYLE;

const themeKeyword = (themeId: string): string =>
    FATE_THEMES.find(theme => theme.id === themeId)?.keyword || '';

interface FateSpreadCardProps {
    character: CharacterProfile | null;
    event: FateSpreadEvent;
    now: number;
    /** 重 Roll：刷新当前时段的这张牌。 */
    onReroll?: () => void;
    rerolling?: boolean;
    /** 底部附加信息（如「今日自动 x/12」）。 */
    footerNote?: React.ReactNode;
    compact?: boolean;
}

const STATUS_LABEL = {
    running: '正在进行',
    upcoming: '即将开始',
    past: '已结束',
} as const;

const FateSpreadCard: React.FC<FateSpreadCardProps> = ({
    character,
    event,
    now,
    onReroll,
    rerolling = false,
    footerNote,
    compact = false,
}) => {
    const style = fateThemeStyle(event.themeId);
    const status = fateEventStatus(event, now);
    const cards = fateDrawCards(event.draw);

    return (
        <article
            className="relative overflow-hidden rounded-[1.75rem] border p-4"
            style={{ background: `linear-gradient(158deg, ${style.soft} 0%, #ffffff 58%)`, borderColor: style.line }}
            aria-label={`命运牌阵：${event.themeName} · ${event.title}`}
        >
            {/* 顶部：命运主题标识 + 主题词 */}
            <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                    <span
                        className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold tracking-wide"
                        style={{ background: '#ffffff', color: style.accent, border: `1px solid ${style.line}` }}
                    >
                        <span aria-hidden="true">{style.glyph}</span>{event.themeName}
                    </span>
                    <p className="mt-1 text-[10px] font-medium tracking-[0.18em]" style={{ color: style.accent, opacity: 0.62 }}>
                        {themeKeyword(event.themeId).toUpperCase()}
                    </p>
                </div>
                <span
                    className="shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold"
                    style={status === 'running'
                        ? { background: style.accent, color: '#fff' }
                        : { background: '#fff', color: '#94a3b8', border: '1px solid #e2e8f0' }}
                >
                    {status === 'running' && <span className="mr-1 inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-white align-middle" />}
                    {STATUS_LABEL[status]}
                </span>
            </div>

            {/* 标题 */}
            <h3 className="mt-2.5 text-[17px] font-black leading-tight text-slate-800">{event.title}</h3>

            {/* 起止时间 + 地点 */}
            <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-500">
                <span className="inline-flex items-center gap-1 font-mono font-bold tabular-nums text-slate-600">
                    <Clock size={12} weight="bold" aria-hidden="true" />
                    {formatFateClock(event.startAt, character)} - {formatFateClock(event.endAt, character)}
                </span>
                <span className="text-slate-400">·</span>
                <span>{fateEventRemainingLabel(event, now)}</span>
                {!!event.location && (
                    <span className="inline-flex items-center gap-0.5">
                        <MapPin size={12} weight="bold" aria-hidden="true" />{event.location}
                    </span>
                )}
            </div>

            {/* 内心 OS */}
            {!!event.innerOs && (
                <p
                    className="mt-2.5 rounded-xl px-2.5 py-1.5 text-[12px] leading-relaxed text-slate-600"
                    style={{ background: 'rgba(255,255,255,0.72)', borderLeft: `2px solid ${style.accent}` }}
                >
                    「{event.innerOs}」
                </p>
            )}

            {/* 具体描述 */}
            {!!event.description && (
                <p className={`mt-2 text-[12px] leading-relaxed text-slate-600 ${compact ? 'line-clamp-4' : ''}`}>
                    {event.description}
                </p>
            )}

            {/* 底部：三张因子牌 */}
            <div className="mt-3 grid grid-cols-3 gap-1.5">
                {cards.map(card => {
                    const meta = FATE_POOL_META[card.slot];
                    return (
                        <div
                            key={card.id}
                            className="rounded-xl border bg-white/80 px-1.5 py-2 text-center"
                            style={{ borderColor: style.line }}
                            title={`${meta.label} · ${meta.caption}：${card.name}`}
                        >
                            <p className="text-[9px] font-bold tracking-wide" style={{ color: style.accent }}>{meta.label}</p>
                            <p className="mt-0.5 text-[13px] leading-none" style={{ color: style.accent, opacity: 0.72 }} aria-hidden="true">{meta.glyph}</p>
                            <p className="mt-1 text-[11px] font-bold leading-tight text-slate-700">{card.name}</p>
                        </div>
                    );
                })}
            </div>

            {/* 重 Roll */}
            <div className="mt-3 flex items-center justify-between gap-2">
                <span className="text-[10px] leading-tight text-slate-400">{footerNote}</span>
                {onReroll && (
                    <button
                        type="button"
                        onClick={onReroll}
                        disabled={rerolling}
                        className="inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-bold transition active:scale-95 disabled:opacity-40"
                        style={{ background: '#ffffff', color: style.accent, border: `1px solid ${style.line}` }}
                    >
                        <ArrowsClockwise size={13} weight="bold" className={rerolling ? 'animate-spin' : ''} aria-hidden="true" />
                        {rerolling ? '重抽中' : '重 Roll'}
                    </button>
                )}
            </div>
        </article>
    );
};

export default FateSpreadCard;
