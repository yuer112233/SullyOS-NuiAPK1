/**
 * 命运牌阵 · 情绪 / 星盘
 *
 * 近三日回溯：每一天画一个 24 小时星盘（事件按发生时刻落在盘面上，颜色对应命运方向），
 * 下面跟一条时间轴；底部用六个方向的情绪基调串成一条「情绪轨迹」。
 */

import React from 'react';
import type { CharacterProfile, FateSpreadEvent } from '../../types';
import { FATE_THEMES } from '../../utils/fateSpreadLexicon';
import { fateDateKey, fateDrawCards, formatFateClock } from '../../utils/fateSpread';
import { fateThemeStyle } from './FateSpreadCard';

const DAY_MS = 24 * 60 * 60 * 1000;
const SIZE = 132;
const CENTER = SIZE / 2;
const RADIUS = 46;

const polar = (angleDeg: number, radius: number): { x: number; y: number } => {
    // 0 点方向 = 正上方，顺时针走。
    const rad = ((angleDeg - 90) * Math.PI) / 180;
    return { x: CENTER + radius * Math.cos(rad), y: CENTER + radius * Math.sin(rad) };
};

const minutesOfDay = (char: CharacterProfile | null, at: number): number => {
    const clock = formatFateClock(at, char);
    const [h, m] = clock.split(':').map(Number);
    return (Number.isFinite(h) ? h : 0) * 60 + (Number.isFinite(m) ? m : 0);
};

const arcPath = (startMinutes: number, endMinutes: number): string => {
    const startAngle = (Math.max(0, Math.min(1440, startMinutes)) / 1440) * 360;
    const endAngle = (Math.max(0, Math.min(1440, endMinutes)) / 1440) * 360;
    const span = Math.max(0.5, endAngle - startAngle);
    const from = polar(startAngle, RADIUS);
    const to = polar(endAngle, RADIUS);
    return `M ${from.x.toFixed(2)} ${from.y.toFixed(2)} A ${RADIUS} ${RADIUS} 0 ${span > 180 ? 1 : 0} 1 ${to.x.toFixed(2)} ${to.y.toFixed(2)}`;
};

const Astrolabe: React.FC<{ character: CharacterProfile | null; events: FateSpreadEvent[] }> = ({ character, events }) => (
    <svg viewBox={`0 0 ${SIZE} ${SIZE}`} width="100%" height="100%" role="img" aria-label="当日牌阵星盘">
        <circle cx={CENTER} cy={CENTER} r={RADIUS + 8} fill="#fbfbfe" stroke="#e8e8f3" />
        {Array.from({ length: 24 }, (_, hour) => {
            const angle = (hour / 24) * 360;
            const inner = polar(angle, RADIUS + (hour % 6 === 0 ? 1 : 4));
            const outer = polar(angle, RADIUS + 8);
            return (
                <line
                    key={hour}
                    x1={inner.x} y1={inner.y} x2={outer.x} y2={outer.y}
                    stroke={hour % 6 === 0 ? '#c7c7dd' : '#ececf5'}
                    strokeWidth={hour % 6 === 0 ? 1.2 : 0.8}
                />
            );
        })}
        {events.map(event => {
            const start = minutesOfDay(character, event.startAt);
            const rawEnd = minutesOfDay(character, event.endAt);
            // 跨午夜的事件在当天盘面上画到 24:00 为止，否则弧线会绕回去画成一大圈。
            const end = rawEnd <= start ? 1440 : Math.max(start + 1, rawEnd);
            const style = fateThemeStyle(event.themeId);
            return (
                <path
                    key={event.id}
                    d={arcPath(start, end)}
                    fill="none"
                    stroke={style.accent}
                    strokeWidth={5}
                    strokeLinecap="round"
                    opacity={0.85}
                >
                    <title>{`${event.themeName} · ${event.title}`}</title>
                </path>
            );
        })}
        <circle cx={CENTER} cy={CENTER} r={2} fill="#c7c7dd" />
    </svg>
);

const toneOf = (themeId: string): number => FATE_THEMES.find(theme => theme.id === themeId)?.tone ?? 0;

interface FateSpreadHistoryProps {
    character: CharacterProfile | null;
    events: FateSpreadEvent[];
    now: number;
}

const FateSpreadHistory: React.FC<FateSpreadHistoryProps> = ({ character, events, now }) => {
    const days = [0, 1, 2].map(offset => {
        const at = now - offset * DAY_MS;
        const key = fateDateKey(character, new Date(at));
        const dayEvents = events
            .filter(event => event.date === key)
            .sort((a, b) => a.startAt - b.startAt);
        const weekday = ['日', '一', '二', '三', '四', '五', '六'][new Date(at).getDay()];
        return { key, label: offset === 0 ? '今天' : offset === 1 ? '昨天' : '前天', weekday, dayEvents };
    });

    const chronological = [...events].sort((a, b) => a.startAt - b.startAt);
    const tonePoints = chronological.map(event => toneOf(event.themeId));

    return (
        <div className="space-y-3">
            <div className="rounded-2xl border border-slate-200 bg-slate-50 px-3 py-2">
                <p className="text-xs font-bold text-slate-700">近三日星盘</p>
                <p className="mt-0.5 text-[10px] leading-relaxed text-slate-500">
                    外圈是角色当地的一天。彩色弧线是那段时间正在发生的牌阵事件，颜色对应命运方向。
                </p>
            </div>

            {days.map(day => (
                <section key={day.key} className="rounded-2xl border border-slate-200 bg-white p-3">
                    <header className="mb-1 flex items-baseline gap-1.5">
                        <h4 className="text-xs font-bold text-slate-700">{day.label}</h4>
                        <span className="text-[10px] text-slate-400">{day.key} · 周{day.weekday}</span>
                        <span className="ml-auto text-[10px] tabular-nums text-slate-400">{day.dayEvents.length} 段</span>
                    </header>
                    <div className="mx-auto" style={{ width: 132, height: 132 }}>
                        <Astrolabe character={character} events={day.dayEvents} />
                    </div>
                    {day.dayEvents.length === 0 ? (
                        <p className="py-1 text-center text-[10px] text-slate-400">这一格空着</p>
                    ) : (
                        <ol className="mt-1 space-y-1.5">
                            {day.dayEvents.map(event => {
                                const style = fateThemeStyle(event.themeId);
                                return (
                                    <li key={event.id} className="rounded-xl border px-2 py-1.5" style={{ borderColor: style.line, background: style.soft }}>
                                        <div className="flex items-center gap-1.5">
                                            <span className="font-mono text-[10px] font-bold tabular-nums" style={{ color: style.accent }}>
                                                {formatFateClock(event.startAt, character)}-{formatFateClock(event.endAt, character)}
                                            </span>
                                            <span className="text-[10px] font-bold" style={{ color: style.accent }}>{event.themeName}</span>
                                        </div>
                                        <p className="mt-0.5 text-[11px] font-bold leading-snug text-slate-700">{event.title}</p>
                                        <p className="mt-0.5 text-[10px] leading-snug text-slate-500">
                                            {fateDrawCards(event.draw).map(card => card.name).join(' · ')}
                                        </p>
                                        {!!event.innerOs && <p className="mt-0.5 text-[10px] italic leading-snug text-slate-400">「{event.innerOs}」</p>}
                                    </li>
                                );
                            })}
                        </ol>
                    )}
                </section>
            ))}

            <section className="rounded-2xl border border-slate-200 bg-white p-3">
                <header className="mb-1 flex items-baseline gap-1.5">
                    <h4 className="text-xs font-bold text-slate-700">情绪轨迹</h4>
                    <span className="text-[10px] text-slate-400">按六个方向的基调连线</span>
                </header>
                {tonePoints.length < 2 ? (
                    <p className="py-3 text-center text-[10px] text-slate-400">再多抽几段，才能连出一条轨迹</p>
                ) : (
                    <svg viewBox="0 0 288 80" width="100%" height="80" role="img" aria-label="近三日情绪轨迹">
                        <line x1="0" y1="40" x2="288" y2="40" stroke="#ececf5" strokeDasharray="3 3" />
                        <polyline
                            fill="none"
                            stroke="#8b5cf6"
                            strokeWidth="2"
                            strokeLinejoin="round"
                            strokeLinecap="round"
                            points={tonePoints.map((tone, index) => {
                                const x = tonePoints.length === 1 ? 144 : (index / (tonePoints.length - 1)) * 276 + 6;
                                const y = 40 - Math.max(-2, Math.min(2, tone)) * 15;
                                return `${x.toFixed(1)},${y.toFixed(1)}`;
                            }).join(' ')}
                        />
                        {tonePoints.map((tone, index) => {
                            const x = tonePoints.length === 1 ? 144 : (index / (tonePoints.length - 1)) * 276 + 6;
                            const y = 40 - Math.max(-2, Math.min(2, tone)) * 15;
                            return <circle key={index} cx={x} cy={y} r={2.4} fill="#8b5cf6" opacity={0.85} />;
                        })}
                        <text x="4" y="10" fontSize="7" fill="#c4b5fd">明亮</text>
                        <text x="4" y="76" fontSize="7" fill="#c4b5fd">沉下去</text>
                    </svg>
                )}
            </section>
        </div>
    );
};

export default FateSpreadHistory;
