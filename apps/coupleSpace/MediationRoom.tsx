import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ChatCircleDots, DownloadSimple, FloppyDisk, Sparkle, Trash } from '@phosphor-icons/react';
import type { APIConfig, CharacterProfile, UserProfile } from '../../types';
import { useOS } from '../../context/OSContext';
import { getLocalDateKey } from '../../utils/localDate';
import { shareOrDownloadFile } from '../../utils/shareExport';
import {
    EMOTION_META,
    generateInnerVoice,
    type CoupleEmotionTone,
    type CoupleMediation,
    type CoupleSpaceData,
} from '../../utils/coupleSpace';
import { Chip, EmptyHint, GlassCard, SectionTitle, SOFT_BUTTON } from './ui';

export interface MediationRoomProps {
    char: CharacterProfile;
    user: UserProfile;
    apiConfig: APIConfig;
    data: CoupleSpaceData;
    mutate: (fn: (prev: CoupleSpaceData) => CoupleSpaceData) => void;
    addToast: (message: string, type?: 'success' | 'error' | 'info') => void;
}

const TONES = Object.keys(EMOTION_META) as CoupleEmotionTone[];

const emotionLabel = (tone: CoupleEmotionTone) => `${EMOTION_META[tone].emoji} ${EMOTION_META[tone].label}`;

const MediationRoom: React.FC<MediationRoomProps> = ({ char, user, apiConfig, data, mutate, addToast }) => {
    const { updateCharacter } = useOS();
    const userName = data.userNickname || user.name;
    const charName = data.charNickname || char.name;

    const [userTone, setUserTone] = useState<CoupleEmotionTone>('calm');
    const [charTone, setCharTone] = useState<CoupleEmotionTone>('calm');
    const [words, setWords] = useState('');
    const [generating, setGenerating] = useState(false);
    const [innerVoice, setInnerVoice] = useState('');
    const [agreement, setAgreement] = useState('');
    const [recordId, setRecordId] = useState<string | null>(null);
    const [recordCreatedAt, setRecordCreatedAt] = useState<number | null>(null);
    const [savedToMemory, setSavedToMemory] = useState(false);
    const [confirmId, setConfirmId] = useState<string | null>(null);
    const aliveRef = useRef(true);

    useEffect(() => () => { aliveRef.current = false; }, []);

    useEffect(() => {
        if (!confirmId) return;
        const timer = window.setTimeout(() => setConfirmId(null), 4000);
        return () => window.clearTimeout(timer);
    }, [confirmId]);

    const gap = Math.abs(EMOTION_META[userTone].score - EMOTION_META[charTone].score);

    const history = useMemo(
        () => [...data.mediations].sort((a, b) => b.createdAt - a.createdAt),
        [data.mediations],
    );

    const generate = async () => {
        setGenerating(true);
        setSavedToMemory(false);
        try {
            const result = await generateInnerVoice(char, user, apiConfig, { userTone, charTone, userWords: words });
            if (!aliveRef.current) return;
            const id = `mediate-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
            const createdAt = Date.now();
            setInnerVoice(result.innerVoice);
            setAgreement(result.agreement);
            setRecordId(id);
            setRecordCreatedAt(createdAt);
            mutate(prev => ({
                ...prev,
                mediations: [{
                    id,
                    createdAt,
                    userTone,
                    charTone,
                    userWords: words.trim(),
                    innerVoice: result.innerVoice,
                    agreement: result.agreement,
                }, ...prev.mediations].slice(0, 50),
            }));
            addToast('心声回执已生成', 'success');
        } catch (error) {
            addToast(error instanceof Error ? error.message : '生成失败，请稍后再试', 'error');
        } finally {
            setGenerating(false);
        }
    };

    const syncAgreement = (value: string) => {
        setAgreement(value);
        if (!recordId) return;
        mutate(prev => ({
            ...prev,
            mediations: prev.mediations.map(item => item.id === recordId ? { ...item, agreement: value } : item),
        }));
    };

    const buildExport = (record: CoupleMediation) => [
        '# 心声复盘',
        '',
        `- 时间：${new Date(record.createdAt).toLocaleString('zh-CN')}`,
        `- ${userName} 的情绪：${emotionLabel(record.userTone)}`,
        `- ${charName} 的情绪：${emotionLabel(record.charTone)}`,
        `- 情绪温差：${Math.abs(EMOTION_META[record.userTone].score - EMOTION_META[record.charTone].score)}`,
        '',
        `## ${userName} 想说的`,
        record.userWords || '（只记录了情绪，没有写具体经过）',
        '',
        `## ${charName} 的未消音心声`,
        record.innerVoice,
        '',
        '## 和解确认协议',
        record.agreement || '（还没有写下约定）',
    ].join('\n');

    const exportRecord = async (record: CoupleMediation) => {
        try {
            const result = await shareOrDownloadFile({
                content: buildExport(record),
                fileName: `情侣空间-心声复盘-${getLocalDateKey(new Date(record.createdAt))}.md`,
                mimeType: 'text/markdown',
                shareTitle: '心声复盘',
            });
            addToast(result === 'cancelled' ? '已取消导出' : '复盘已导出', result === 'cancelled' ? 'info' : 'success');
        } catch (error) {
            addToast(error instanceof Error ? error.message : '导出失败', 'error');
        }
    };

    const writeMemory = () => {
        if (!innerVoice) return;
        const summary = [
            `【心声复盘】${userName}（${EMOTION_META[userTone].label}）× ${charName}（${EMOTION_META[charTone].label}）。`,
            words.trim() ? `经过：${words.trim().slice(0, 260)}。` : '',
            `心声：${innerVoice.slice(0, 320)}。`,
            agreement.trim() ? `和解：${agreement.trim().slice(0, 160)}。` : '',
        ].filter(Boolean).join('');
        updateCharacter(char.id, prev => ({
            memories: [...(prev.memories || []), {
                id: `couple-mediate-${Date.now()}`,
                date: getLocalDateKey(),
                summary: summary.slice(0, 900),
                mood: EMOTION_META[charTone].label,
            }],
        }));
        setSavedToMemory(true);
        addToast('已写入角色的核心记忆', 'success');
    };

    const removeRecord = (record: CoupleMediation) => {
        if (confirmId !== record.id) {
            setConfirmId(record.id);
            return;
        }
        mutate(prev => ({ ...prev, mediations: prev.mediations.filter(item => item.id !== record.id) }));
        if (recordId === record.id) {
            setRecordId(null);
            setInnerVoice('');
            setAgreement('');
        }
        setConfirmId(null);
        addToast('已删除这段复盘', 'success');
    };

    return (
        <div className="space-y-4">
            <GlassCard className="p-4">
                <SectionTitle
                    title="当前情绪温差记录"
                    hint="先各自认领此刻的情绪，再写下发生了什么"
                    action={<span className="rounded-full bg-white/70 px-2.5 py-1 text-[10px] font-black text-rose-600">温差 {gap}</span>}
                />
                <div className="space-y-3">
                    <div>
                        <div className="mb-1.5 text-[11px] font-bold text-stone-500">{userName} 此刻</div>
                        <div className="flex flex-wrap gap-1.5">
                            {TONES.map(tone => (
                                <Chip key={tone} active={userTone === tone} onClick={() => setUserTone(tone)}>{emotionLabel(tone)}</Chip>
                            ))}
                        </div>
                    </div>
                    <div>
                        <div className="mb-1.5 text-[11px] font-bold text-stone-500">你感觉 {charName} 此刻</div>
                        <div className="flex flex-wrap gap-1.5">
                            {TONES.map(tone => (
                                <Chip key={tone} active={charTone === tone} onClick={() => setCharTone(tone)}>{emotionLabel(tone)}</Chip>
                            ))}
                        </div>
                    </div>
                    <div className="h-2 overflow-hidden rounded-full bg-white/60">
                        <div
                            className="h-full rounded-full bg-gradient-to-r from-sky-400 via-amber-400 to-rose-500 transition-all"
                            style={{ width: `${Math.max(6, (gap / 4) * 100)}%` }}
                        />
                    </div>
                </div>
                <textarea
                    value={words}
                    onChange={event => setWords(event.target.value)}
                    rows={4}
                    maxLength={1200}
                    placeholder={`发生了什么、你在意的是哪一句；也可以只留下情绪，不说经过。`}
                    className="mt-4 w-full resize-none rounded-2xl border border-white/80 bg-white/55 px-3.5 py-3 text-sm leading-relaxed text-stone-800 outline-none focus:border-rose-300"
                />
                <div className="mt-3 flex flex-wrap items-center gap-2">
                    <button type="button" onClick={generate} disabled={generating} className={`${SOFT_BUTTON} bg-rose-500 text-white`}>
                        <Sparkle size={13} weight="fill" /> {generating ? '正在听 ta 的心里话…' : `${charName} 的未消音心声`}
                    </button>
                    <span className="text-[10px] text-stone-400">会结合角色人设、世界书、记忆与近期聊天生成</span>
                </div>
            </GlassCard>

            <GlassCard className="p-4">
                <SectionTitle title="半私密对话舱" hint="这一步只有你们两个人看得到" />
                {innerVoice ? (
                    <div className="space-y-3">
                        <div className="relative rounded-2xl border border-white/70 bg-gradient-to-br from-rose-50/80 to-amber-50/60 px-4 py-4">
                            <ChatCircleDots size={18} weight="fill" className="mb-2 text-rose-400" />
                            <p className="whitespace-pre-wrap text-sm leading-relaxed text-stone-700">{innerVoice}</p>
                            <div className="mt-2 text-right text-[10px] font-bold text-stone-400">—— {charName} 没有说出口的部分</div>
                        </div>
                        <label className="block">
                            <span className="mb-1 block text-[11px] font-bold text-stone-500">和解确认协议</span>
                            <textarea
                                value={agreement}
                                onChange={event => syncAgreement(event.target.value)}
                                rows={3}
                                maxLength={600}
                                placeholder="写下你们都愿意遵守的那一条"
                                className="w-full resize-none rounded-2xl border border-white/80 bg-white/60 px-3.5 py-2.5 text-sm leading-relaxed text-stone-800 outline-none focus:border-rose-300"
                            />
                        </label>
                        <div className="flex flex-wrap gap-2">
                            <button
                                type="button"
                                onClick={() => recordId && exportRecord({
                                    id: recordId,
                                    createdAt: recordCreatedAt || Date.now(),
                                    userTone,
                                    charTone,
                                    userWords: words.trim(),
                                    innerVoice,
                                    agreement,
                                })}
                                className={`${SOFT_BUTTON} bg-white/75 text-stone-600`}
                            >
                                <DownloadSimple size={13} weight="bold" /> 导出本段复盘
                            </button>
                            <button type="button" onClick={writeMemory} disabled={savedToMemory} className={`${SOFT_BUTTON} bg-emerald-500 text-white`}>
                                <FloppyDisk size={13} weight="fill" /> {savedToMemory ? '已写入记忆' : '写入核心记忆'}
                            </button>
                        </div>
                    </div>
                ) : (
                    <EmptyHint>
                        闹别扭、卡住或说不出口的时候，先认领情绪，再让角色把没消音的那部分写出来。
                        生成后可以导出，也可以手动选择是否写入核心记忆。
                    </EmptyHint>
                )}
            </GlassCard>

            {history.length > 0 && (
                <GlassCard className="p-4">
                    <SectionTitle title="过往复盘" hint="只保存在本机，可随时导出或删除" />
                    <div className="space-y-2">
                        {history.map(record => (
                            <details key={record.id} className="rounded-2xl border border-white/70 bg-white/45 px-3.5 py-2.5">
                                <summary className="cursor-pointer list-none text-xs font-bold text-stone-600">
                                    {new Date(record.createdAt).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}
                                    <span className="ml-2 font-normal text-stone-400">
                                        {emotionLabel(record.userTone)} × {emotionLabel(record.charTone)}
                                    </span>
                                </summary>
                                <p className="mt-2 line-clamp-3 whitespace-pre-wrap text-xs leading-relaxed text-stone-500">{record.innerVoice}</p>
                                <div className="mt-2 flex items-center gap-2">
                                    <button type="button" onClick={() => exportRecord(record)} className="rounded-full bg-white/70 px-2.5 py-1 text-[10px] font-bold text-stone-500">
                                        <DownloadSimple size={11} className="mr-1 inline" /> 导出
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => removeRecord(record)}
                                        className={`rounded-full px-2.5 py-1 text-[10px] font-bold ${confirmId === record.id ? 'bg-rose-600 text-white' : 'bg-white/70 text-stone-500'}`}
                                    >
                                        <Trash size={11} className="mr-1 inline" /> {confirmId === record.id ? '确认删除' : '删除'}
                                    </button>
                                </div>
                            </details>
                        ))}
                    </div>
                </GlassCard>
            )}
        </div>
    );
};

export default MediationRoom;
