import React, { useEffect, useState } from 'react';
import { CheckCircle, Circle, PencilSimple, Plus, SealCheck } from '@phosphor-icons/react';
import Modal from '../../components/os/Modal';
import type { CoupleRule, CoupleSpaceData } from '../../utils/coupleSpace';
import { Chip, EmptyHint, GlassCard, SectionTitle, SOFT_BUTTON, TwoStepDeleteButton } from './ui';

export interface RulesBoardProps {
    data: CoupleSpaceData;
    mutate: (fn: (prev: CoupleSpaceData) => CoupleSpaceData) => void;
    addToast: (message: string, type?: 'success' | 'error' | 'info') => void;
}

const Stamp: React.FC<{ done: boolean }> = ({ done }) => (
    <span
        className={`inline-block -rotate-6 select-none rounded-md border-2 px-2 py-0.5 text-[10px] font-black tracking-widest ${
            done ? 'border-emerald-500/70 text-emerald-600' : 'border-rose-500/70 text-rose-600'
        }`}
        style={{ boxShadow: 'inset 0 0 0 1px rgba(255,255,255,0.6)' }}
    >
        {done ? '已达成' : '严格执行中'}
    </span>
);

const RulesBoard: React.FC<RulesBoardProps> = ({ data, mutate, addToast }) => {
    const [editing, setEditing] = useState<CoupleRule | null>(null);
    const [text, setText] = useState('');
    const [open, setOpen] = useState(false);
    const [confirmId, setConfirmId] = useState<string | null>(null);

    useEffect(() => {
        if (!confirmId) return;
        const timer = window.setTimeout(() => setConfirmId(null), 4000);
        return () => window.clearTimeout(timer);
    }, [confirmId]);

    const startAdd = () => {
        setEditing(null);
        setText('');
        setOpen(true);
    };

    const startEdit = (rule: CoupleRule) => {
        setEditing(rule);
        setText(rule.text);
        setOpen(true);
    };

    const save = () => {
        const value = text.trim();
        if (!value) {
            addToast('先写点内容', 'error');
            return;
        }
        mutate(prev => {
            if (editing) {
                return {
                    ...prev,
                    rules: prev.rules.map(rule => rule.id === editing.id ? { ...rule, text: value } : rule),
                };
            }
            return {
                ...prev,
                rules: [
                    ...prev.rules,
                    {
                        id: `rule-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                        text: value,
                        status: 'active',
                        createdAt: Date.now(),
                    },
                ],
            };
        });
        setOpen(false);
        addToast(editing ? '守则已更新' : '已加入一条守则', 'success');
    };

    const toggle = (rule: CoupleRule) => {
        mutate(prev => ({
            ...prev,
            rules: prev.rules.map(item => item.id === rule.id
                ? { ...item, status: item.status === 'done' ? 'active' : 'done', doneAt: item.status === 'done' ? undefined : Date.now() }
                : item),
        }));
    };

    const remove = (rule: CoupleRule) => {
        if (confirmId !== rule.id) {
            setConfirmId(rule.id);
            return;
        }
        mutate(prev => ({ ...prev, rules: prev.rules.filter(item => item.id !== rule.id) }));
        setConfirmId(null);
        addToast('已删除守则', 'success');
    };

    return (
        <div className="space-y-4">
            <GlassCard className="p-4">
                <SectionTitle
                    title="我们的相处守则"
                    hint="约定、雷区底线、专属称呼要求，都可以写在这里"
                    action={
                        <button type="button" onClick={startAdd} className={`${SOFT_BUTTON} bg-rose-500 text-white`}>
                            <Plus size={13} weight="bold" /> 新增守则
                        </button>
                    }
                />
                {data.rules.length === 0 ? (
                    <EmptyHint>
                        还没有写下任何守则。第一次可以先写一条你们都想遵守的小约定，
                        之后随时可以补上雷区和专属称呼。
                    </EmptyHint>
                ) : (
                    <div className="space-y-2.5">
                        {data.rules.map(rule => {
                            const done = rule.status === 'done';
                            return (
                                <div key={rule.id} className="rounded-2xl border border-white/70 bg-white/50 px-3.5 py-3">
                                    <div className="flex items-start justify-between gap-3">
                                        <button
                                            type="button"
                                            onClick={() => toggle(rule)}
                                            className="flex min-w-0 flex-1 items-start gap-2 text-left"
                                        >
                                            {done
                                                ? <CheckCircle size={17} weight="fill" className="mt-0.5 shrink-0 text-emerald-500" />
                                                : <Circle size={17} className="mt-0.5 shrink-0 text-stone-400" />}
                                            <span className={`text-sm leading-relaxed ${done ? 'text-stone-400 line-through' : 'text-stone-700'}`}>
                                                {rule.text}
                                            </span>
                                        </button>
                                        <Stamp done={done} />
                                    </div>
                                    <div className="mt-2 flex items-center justify-between">
                                        <div className="flex items-center gap-1.5 text-[10px] text-stone-400">
                                            <SealCheck size={11} />
                                            {done && rule.doneAt
                                                ? `达成于 ${new Date(rule.doneAt).toLocaleDateString('zh-CN')}`
                                                : '点左侧圆圈可切换达成状态'}
                                        </div>
                                        <div className="flex items-center gap-1.5">
                                            <button type="button" onClick={() => startEdit(rule)} className="rounded-full p-1.5 text-stone-400 hover:text-stone-700">
                                                <PencilSimple size={14} />
                                            </button>
                                            <TwoStepDeleteButton confirmed={confirmId === rule.id} onConfirm={() => remove(rule)} />
                                        </div>
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                )}
            </GlassCard>

            <Modal
                isOpen={open}
                title={editing ? '编辑守则' : '新增守则'}
                onClose={() => setOpen(false)}
                footer={(
                    <>
                        <button type="button" onClick={() => setOpen(false)} className={`${SOFT_BUTTON} flex-1 bg-stone-100 text-stone-500`}>取消</button>
                        <button type="button" onClick={save} className={`${SOFT_BUTTON} flex-1 bg-rose-500 text-white`}>保存</button>
                    </>
                )}
            >
                <textarea
                    value={text}
                    onChange={event => setText(event.target.value)}
                    rows={5}
                    maxLength={500}
                    placeholder="例如：吵架不过夜；不拿对方的家人开玩笑；在外人面前先站在对方这边……"
                    className="w-full resize-none rounded-2xl border border-stone-200 bg-stone-50 px-3 py-2.5 text-sm leading-relaxed text-stone-800 outline-none focus:border-rose-300"
                />
                <div className="mt-2 flex flex-wrap gap-1.5">
                    <Chip onClick={() => setText(prev => `${prev}${prev ? '\n' : ''}雷区：`)}>插入雷区</Chip>
                    <Chip onClick={() => setText(prev => `${prev}${prev ? '\n' : ''}称呼：`)}>插入称呼</Chip>
                </div>
            </Modal>
        </div>
    );
};

export default RulesBoard;
