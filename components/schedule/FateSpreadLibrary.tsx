/**
 * 命运牌阵 · 牌库
 *
 * 展示本地 300+ 抽象因子（按 场 / 心 / 势 三池分组），并标出
 * 「已解锁」（历史上抽到过，记录在角色身上）与「近期抽中」（最近 3 天事件里出现过）。
 */

import React, { useMemo, useState } from 'react';
import { LockSimple } from '@phosphor-icons/react';
import type { CharacterProfile, FateSpreadEvent } from '../../types';
import { FATE_FACTORS, FATE_POOL_META, type FateFactorPoolKey } from '../../utils/fateSpreadLexicon';

type FilterMode = 'all' | 'unlocked' | 'recent';

const POOL_ORDER: FateFactorPoolKey[] = ['field', 'heart', 'momentum'];

interface FateSpreadLibraryProps {
    character: CharacterProfile | null;
    events: FateSpreadEvent[];
}

const FateSpreadLibrary: React.FC<FateSpreadLibraryProps> = ({ character, events }) => {
    const [filter, setFilter] = useState<FilterMode>('all');

    const unlocked = useMemo(() => new Set(character?.fateSpreadUnlocked || []), [character?.fateSpreadUnlocked]);
    const recent = useMemo(() => {
        const set = new Set<string>();
        for (const event of events) {
            set.add(event.draw.field.id);
            set.add(event.draw.heart.id);
            set.add(event.draw.momentum.id);
        }
        return set;
    }, [events]);

    const total = POOL_ORDER.reduce((sum, pool) => sum + FATE_FACTORS[pool].length, 0);
    const unlockedVisible = POOL_ORDER.reduce(
        (sum, pool) => sum + FATE_FACTORS[pool].filter(entry => unlocked.has(entry.id)).length,
        0,
    );

    const match = (id: string): boolean => {
        if (filter === 'unlocked') return unlocked.has(id);
        if (filter === 'recent') return recent.has(id);
        return true;
    };

    const filters: { key: FilterMode; label: string }[] = [
        { key: 'all', label: `全部 ${total}` },
        { key: 'unlocked', label: `已解锁 ${unlockedVisible}` },
        { key: 'recent', label: `近三日 ${recent.size}` },
    ];

    return (
        <div className="space-y-3">
            <div className="rounded-2xl border border-slate-200 bg-slate-50 p-3">
                <div className="flex items-baseline justify-between">
                    <p className="text-xs font-bold text-slate-700">抽象因子库</p>
                    <p className="text-[10px] tabular-nums text-slate-400">已解锁 {unlockedVisible} / {total}</p>
                </div>
                <p className="mt-1 text-[10px] leading-relaxed text-slate-500">
                    牌库只放抽象概念，不写死任何具体事件。抽到什么质地，就由角色自己长出一段经历。
                </p>
                <div className="mt-2 flex gap-1.5">
                    {filters.map(item => (
                        <button
                            key={item.key}
                            type="button"
                            onClick={() => setFilter(item.key)}
                            className={`flex-1 rounded-lg py-1 text-[10px] font-bold transition ${
                                filter === item.key
                                    ? 'bg-violet-500 text-white'
                                    : 'bg-white text-slate-500 border border-slate-200'
                            }`}
                        >
                            {item.label}
                        </button>
                    ))}
                </div>
            </div>

            {POOL_ORDER.map(pool => {
                const meta = FATE_POOL_META[pool];
                const entries = FATE_FACTORS[pool].filter(entry => match(entry.id));
                return (
                    <section key={pool} className="rounded-2xl border border-slate-200 bg-white p-3">
                        <header className="mb-2 flex items-baseline gap-1.5">
                            <span className="text-[13px] font-black text-slate-700" aria-hidden="true">{meta.glyph}</span>
                            <h4 className="text-xs font-bold text-slate-700">{meta.label}</h4>
                            <span className="text-[10px] text-slate-400">{meta.caption}</span>
                            <span className="ml-auto text-[10px] tabular-nums text-slate-300">{entries.length}</span>
                        </header>
                        {entries.length === 0 ? (
                            <p className="py-3 text-center text-[10px] text-slate-400">这一栏还没有抽到过</p>
                        ) : (
                            <div className="flex flex-wrap gap-1">
                                {entries.map(entry => {
                                    const isUnlocked = unlocked.has(entry.id);
                                    const isRecent = recent.has(entry.id);
                                    return (
                                        <span
                                            key={entry.id}
                                            title={`${entry.tag}${isRecent ? ' · 近三日抽中' : isUnlocked ? ' · 已解锁' : ' · 未抽到'}`}
                                            className={`inline-flex items-center gap-1 rounded-lg px-1.5 py-1 text-[11px] font-medium leading-none ${
                                                isRecent
                                                    ? 'bg-violet-100 text-violet-700 ring-1 ring-violet-300'
                                                    : isUnlocked
                                                        ? 'bg-violet-50 text-violet-600'
                                                        : 'bg-slate-100 text-slate-400'
                                            }`}
                                        >
                                            {!isUnlocked && <LockSimple size={9} weight="bold" aria-hidden="true" />}
                                            {entry.name}
                                        </span>
                                    );
                                })}
                            </div>
                        )}
                    </section>
                );
            })}
        </div>
    );
};

export default FateSpreadLibrary;
