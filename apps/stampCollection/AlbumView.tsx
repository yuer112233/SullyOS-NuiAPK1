import React, { useMemo, useState } from 'react';
import { CaretLeft, CaretRight } from '@phosphor-icons/react';
import { STAMP_PALETTE } from '../../utils/stampConfig';
import type { StampCard, StampRarity } from '../../utils/stampCollection';
import { StampCardTile, StampChip } from './ui';

export interface AlbumViewProps {
    cards: StampCard[];
    onOpenCard: (card: StampCard) => void;
    onRetryAll?: () => void;
}

const PAGE_SIZE = 18;
type Filter = 'all' | StampRarity;

const FILTERS: Array<{ id: Filter; label: string }> = [
    { id: 'all', label: '全部' },
    { id: 'SSR', label: 'SSR' },
    { id: 'SR', label: 'SR' },
    { id: 'R', label: 'R' },
];

const AlbumView: React.FC<AlbumViewProps> = ({ cards, onOpenCard, onRetryAll }) => {
    const [filter, setFilter] = useState<Filter>('all');
    const [page, setPage] = useState(0);

    const filtered = useMemo(
        () => (filter === 'all' ? cards : cards.filter(card => card.rarity === filter)),
        [cards, filter],
    );
    const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
    const safePage = Math.min(page, pageCount - 1);
    const visible = filtered.slice(safePage * PAGE_SIZE, safePage * PAGE_SIZE + PAGE_SIZE);
    const broken = cards.filter(card => card.status === 'failed').length;

    return (
        <div className="space-y-2.5">
            {broken > 0 && (
                <button
                    type="button"
                    onClick={onRetryAll}
                    className="w-full rounded-[3px] border border-dashed py-2 text-center text-[10px] font-bold"
                    style={{ borderColor: '#c98a6a', color: STAMP_PALETTE.danger, background: '#fbf1e9' }}
                >
                    有 {broken} 张没写好 · 一起重写
                </button>
            )}

            <div className="flex items-center justify-center gap-1.5">
                {FILTERS.map(item => (
                    <StampChip
                        key={item.id}
                        active={filter === item.id}
                        onClick={() => { setFilter(item.id); setPage(0); }}
                    >
                        {item.label}
                    </StampChip>
                ))}
            </div>

            {visible.length === 0 ? (
                <div
                    className="rounded-md border border-dashed px-4 py-10 text-center text-[11px]"
                    style={{ borderColor: STAMP_PALETTE.line, color: STAMP_PALETTE.textSub }}
                >
                    这一页还是空的。去「寄信」抽一张回来吧。
                </div>
            ) : (
                <div className="grid grid-cols-3 gap-x-2 gap-y-3">
                    {visible.map(card => (
                        <StampCardTile
                            key={card.id}
                            card={card}
                            onClick={() => onOpenCard(card)}
                            perfColor={STAMP_PALETTE.paper}
                        />
                    ))}
                </div>
            )}

            {pageCount > 1 && (
                <div className="flex items-center justify-center gap-3 pb-1 text-[10px] font-bold" style={{ color: STAMP_PALETTE.textSub }}>
                    <button
                        type="button"
                        onClick={() => setPage(Math.max(0, safePage - 1))}
                        disabled={safePage === 0}
                        className="inline-flex items-center gap-1 rounded-full px-3 py-1 disabled:opacity-35"
                        style={{ border: `1px solid ${STAMP_PALETTE.line}` }}
                    >
                        <CaretLeft size={11} weight="bold" /> 上一页
                    </button>
                    <span className="tabular-nums">{safePage + 1} / {pageCount}</span>
                    <button
                        type="button"
                        onClick={() => setPage(Math.min(pageCount - 1, safePage + 1))}
                        disabled={safePage >= pageCount - 1}
                        className="inline-flex items-center gap-1 rounded-full px-3 py-1 disabled:opacity-35"
                        style={{ border: `1px solid ${STAMP_PALETTE.line}` }}
                    >
                        下一页 <CaretRight size={11} weight="bold" />
                    </button>
                </div>
            )}
        </div>
    );
};

export default AlbumView;
