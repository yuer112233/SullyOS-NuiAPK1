import React, { useEffect, useMemo, useState } from 'react';
import { CalendarBlank, CheckCircle, Circle, PencilSimple, Plus, Trophy } from '@phosphor-icons/react';
import Modal from '../../components/os/Modal';
import type { CoupleSpaceData, CoupleWish } from '../../utils/coupleSpace';
import { EmptyHint, GlassCard, SectionTitle, SOFT_BUTTON, TwoStepDeleteButton } from './ui';

export interface WishListProps {
    data: CoupleSpaceData;
    mutate: (fn: (prev: CoupleSpaceData) => CoupleSpaceData) => void;
    addToast: (message: string, type?: 'success' | 'error' | 'info') => void;
}

interface EditorState {
    id?: string;
    title: string;
    note: string;
    dueDate: string;
}

const emptyEditor = (): EditorState => ({ title: '', note: '', dueDate: '' });

const WishList: React.FC<WishListProps> = ({ data, mutate, addToast }) => {
    const [editor, setEditor] = useState<EditorState | null>(null);
    const [confirmId, setConfirmId] = useState<string | null>(null);

    useEffect(() => {
        if (!confirmId) return;
        const timer = window.setTimeout(() => setConfirmId(null), 4000);
        return () => window.clearTimeout(timer);
    }, [confirmId]);

    const ongoing = useMemo(
        () => data.wishes.filter(wish => !wish.done).sort((a, b) => b.createdAt - a.createdAt),
        [data.wishes],
    );
    const done = useMemo(
        () => data.wishes.filter(wish => wish.done).sort((a, b) => (b.doneAt || 0) - (a.doneAt || 0)),
        [data.wishes],
    );

    const save = () => {
        if (!editor) return;
        const title = editor.title.trim();
        if (!title) {
            addToast('先写愿望标题', 'error');
            return;
        }
        const payload = {
            title: title.slice(0, 200),
            note: editor.note.trim().slice(0, 1000) || undefined,
            dueDate: /^\d{4}-\d{2}-\d{2}$/.test(editor.dueDate) ? editor.dueDate : undefined,
        };
        mutate(prev => {
            if (editor.id) {
                return {
                    ...prev,
                    wishes: prev.wishes.map(wish => wish.id === editor.id ? { ...wish, ...payload } : wish),
                };
            }
            return {
                ...prev,
                wishes: [...prev.wishes, {
                    id: `wish-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                    ...payload,
                    done: false,
                    createdAt: Date.now(),
                }],
            };
        });
        setEditor(null);
        addToast(editor.id ? '愿望已更新' : '已加入心愿清单', 'success');
    };

    const toggle = (wish: CoupleWish) => {
        mutate(prev => ({
            ...prev,
            wishes: prev.wishes.map(item => item.id === wish.id
                ? { ...item, done: !item.done, doneAt: item.done ? undefined : Date.now() }
                : item),
        }));
        if (!wish.done) addToast('达成一件，记下来了', 'success');
    };

    const remove = (wish: CoupleWish) => {
        if (confirmId !== wish.id) {
            setConfirmId(wish.id);
            return;
        }
        mutate(prev => ({ ...prev, wishes: prev.wishes.filter(item => item.id !== wish.id) }));
        setConfirmId(null);
        addToast('已删除愿望', 'success');
    };

    const today = new Date();
    const todayKey = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;

    const renderWish = (wish: CoupleWish) => {
        const overdue = !wish.done && !!wish.dueDate && wish.dueDate < todayKey;
        return (
            <div key={wish.id} className="rounded-2xl border border-white/70 bg-white/50 px-3.5 py-3">
                <div className="flex items-start gap-2.5">
                    <button type="button" onClick={() => toggle(wish)} className="mt-0.5 shrink-0">
                        {wish.done
                            ? <CheckCircle size={19} weight="fill" className="text-emerald-500" />
                            : <Circle size={19} className="text-stone-400" />}
                    </button>
                    <div className="min-w-0 flex-1">
                        <div className={`text-sm font-bold ${wish.done ? 'text-stone-400 line-through' : 'text-stone-800'}`}>
                            {wish.title}
                        </div>
                        {wish.note && (
                            <p className="mt-1 whitespace-pre-wrap text-xs leading-relaxed text-stone-600">{wish.note}</p>
                        )}
                        <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[10px] text-stone-400">
                            {wish.dueDate && (
                                <span className={`inline-flex items-center gap-1 ${overdue ? 'text-rose-500' : ''}`}>
                                    <CalendarBlank size={10} />
                                    {wish.dueDate}{overdue ? ' · 已过期' : ''}
                                </span>
                            )}
                            {wish.done && wish.doneAt && (
                                <span className="inline-flex items-center gap-1 text-emerald-600">
                                    <Trophy size={10} />
                                    {new Date(wish.doneAt).toLocaleDateString('zh-CN')} 达成
                                </span>
                            )}
                        </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                        <button
                            type="button"
                            onClick={() => setEditor({ id: wish.id, title: wish.title, note: wish.note || '', dueDate: wish.dueDate || '' })}
                            className="rounded-full p-1.5 text-stone-400 hover:text-stone-700"
                        >
                            <PencilSimple size={14} />
                        </button>
                        <TwoStepDeleteButton confirmed={confirmId === wish.id} onConfirm={() => remove(wish)} />
                    </div>
                </div>
            </div>
        );
    };

    return (
        <div className="space-y-4">
            <GlassCard className="p-4">
                <SectionTitle
                    title="心愿清单与待办约定"
                    hint="想一起完成的事，勾选后自动记下达成时间"
                    action={
                        <button type="button" onClick={() => setEditor(emptyEditor())} className={`${SOFT_BUTTON} bg-rose-500 text-white`}>
                            <Plus size={13} weight="bold" /> 新建愿望
                        </button>
                    }
                />
                {data.wishes.length === 0 ? (
                    <EmptyHint>
                        还没有写下想一起完成的事。可以是一件很小的事，比如一起做一顿饭、去看一次海。
                    </EmptyHint>
                ) : (
                    <div className="space-y-4">
                        <div>
                            <div className="mb-2 flex items-center gap-2 text-xs font-black text-stone-600">
                                进行中 <span className="rounded-full bg-white/70 px-1.5 text-[10px] text-stone-500">{ongoing.length}</span>
                            </div>
                            <div className="space-y-2.5">
                                {ongoing.length ? ongoing.map(renderWish) : <EmptyHint>进行中的愿望都清空了，去新建一个吧。</EmptyHint>}
                            </div>
                        </div>
                        <div>
                            <div className="mb-2 flex items-center gap-2 text-xs font-black text-stone-600">
                                已达成 <span className="rounded-full bg-white/70 px-1.5 text-[10px] text-stone-500">{done.length}</span>
                            </div>
                            <div className="space-y-2.5">
                                {done.length ? done.map(renderWish) : <EmptyHint>达成之后会归档到这里。</EmptyHint>}
                            </div>
                        </div>
                    </div>
                )}
            </GlassCard>

            <Modal
                isOpen={!!editor}
                title={editor?.id ? '编辑愿望' : '新建愿望'}
                onClose={() => setEditor(null)}
                footer={(
                    <>
                        <button type="button" onClick={() => setEditor(null)} className={`${SOFT_BUTTON} flex-1 bg-stone-100 text-stone-500`}>取消</button>
                        <button type="button" onClick={save} className={`${SOFT_BUTTON} flex-1 bg-rose-500 text-white`}>保存</button>
                    </>
                )}
            >
                {editor && (
                    <div className="space-y-3">
                        <label className="block">
                            <span className="mb-1 block text-[11px] font-bold text-stone-500">标题</span>
                            <input
                                value={editor.title}
                                onChange={event => setEditor({ ...editor, title: event.target.value })}
                                maxLength={200}
                                placeholder="想一起完成的事"
                                className="w-full rounded-2xl border border-stone-200 bg-stone-50 px-3 py-2 text-sm text-stone-800 outline-none focus:border-rose-300"
                            />
                        </label>
                        <label className="block">
                            <span className="mb-1 block text-[11px] font-bold text-stone-500">备注</span>
                            <textarea
                                value={editor.note}
                                onChange={event => setEditor({ ...editor, note: event.target.value })}
                                rows={3}
                                maxLength={1000}
                                placeholder="想怎么完成、为什么想一起做"
                                className="w-full resize-none rounded-2xl border border-stone-200 bg-stone-50 px-3 py-2 text-sm leading-relaxed text-stone-800 outline-none focus:border-rose-300"
                            />
                        </label>
                        <label className="block">
                            <span className="mb-1 block text-[11px] font-bold text-stone-500">预计时间</span>
                            <input
                                type="date"
                                value={editor.dueDate}
                                onChange={event => setEditor({ ...editor, dueDate: event.target.value })}
                                className="w-full rounded-2xl border border-stone-200 bg-stone-50 px-3 py-2 text-sm text-stone-800 outline-none focus:border-rose-300"
                            />
                        </label>
                    </div>
                )}
            </Modal>
        </div>
    );
};

export default WishList;
