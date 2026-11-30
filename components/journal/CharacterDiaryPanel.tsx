/**
 * 角色独立日记面板（「日记」App 顶部第二个 Tab）。
 *
 * 与交换日记的界面完全分开：这里没有"我的那一页"，只有角色自己写的日记。
 * 触发全部由用户点击（撰写 / 重新生成 / 补充配图 / 单张重试），模块内不注册任何定时器。
 *
 * 配图规则（改之前先读）：
 *   - `entry.images` 是纯 blobref 字符串数组，只 push 追加、绝不覆盖历史图片，上限 3 张；
 *   - 失败只记进 `imageFailures`，正文与已生成的图都不回滚；
 *   - 满 3 张后「补充生成配图」直接隐藏。
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { APIConfig, CharacterDiaryEntry, CharacterProfile, UserProfile } from '../../types';
import { DB } from '../../utils/db';
import TokenImg from '../os/TokenImg';
import { ImageViewer } from '../chat/ChatImage';
import { useBackGuard } from '../../hooks/useBackGuard';
import { useConfirmDialog } from '../../hooks/useConfirmDialog';
import { ContextBuilder } from '../../utils/context';
import { safeResponseJson } from '../../utils/safeApi';
import { extractLlmContent } from '../../utils/llmContent';
import { trackEvent } from '../../utils/analytics';
import { isImageApiReady } from '../../utils/imageApi';
import {
    CHAR_DIARY_IMAGE_LIMIT,
    buildCharacterDiaryCardPayload,
    buildCharacterDiaryPrompt,
    characterDiaryImagePrompts,
    characterDiaryImageRoom,
    characterDiaryImages,
    collectCharacterDiaryContext,
    createCharacterDiaryEntry,
    fallbackCharacterDiaryScene,
    localDateKey,
    normalizeCharacterDiaryEntry,
    normalizeDiaryText,
    parseCharacterDiaryPayload,
    remainingCharacterDiaryPrompts,
    runCharacterDiaryImages,
} from '../../utils/characterDiary';

interface Props {
    char: CharacterProfile;
    apiConfig: APIConfig;
    userProfile: UserProfile;
    addToast: (message: string, type?: 'success' | 'error' | 'info') => void;
}

type BusyPhase = null | 'context' | 'text' | 'images';

const dateLabel = (key: string): string => {
    const [y, m, d] = key.split('-');
    return `${y} 年 ${Number(m)} 月 ${Number(d)} 日`;
};

const shortDate = (key: string): { month: string; day: string } => {
    const parts = key.split('-');
    return { month: parts[1] || '', day: parts[2] || '' };
};

const CharacterDiaryPanel: React.FC<Props> = ({ char, apiConfig, userProfile, addToast }) => {
    const { requestConfirm, confirmDialog } = useConfirmDialog({ portal: true });
    const [entries, setEntries] = useState<CharacterDiaryEntry[]>([]);
    const [loading, setLoading] = useState(true);
    const [view, setView] = useState<'list' | 'entry'>('list');
    const [selected, setSelected] = useState<CharacterDiaryEntry | null>(null);
    const [editing, setEditing] = useState(false);
    const [draft, setDraft] = useState('');
    const [busy, setBusy] = useState<BusyPhase>(null);
    const [deleting, setDeleting] = useState<CharacterDiaryEntry | null>(null);
    const [preview, setPreview] = useState<number | null>(null);
    const [pendingImages, setPendingImages] = useState(0);
    const [redrawIndex, setRedrawIndex] = useState<number | null>(null);
    const today = localDateKey(Date.now());
    const [rangeFrom, setRangeFrom] = useState(today);
    const [rangeTo, setRangeTo] = useState(today);

    const cancelledRef = useRef(false);
    const abortRef = useRef<AbortController | null>(null);

    // 子视图返回：全屏预览 → 详情 → 列表；没有子视图时交回 App。
    useBackGuard([
        [preview !== null, () => setPreview(null)],
        [!!deleting, () => setDeleting(null)],
        [view === 'entry', () => { setView('list'); setSelected(null); setEditing(false); }],
    ]);

    const loadEntries = useCallback(async () => {
        const list = await DB.getCharDiariesByCharId(char.id).catch(() => [] as CharacterDiaryEntry[]);
        const normalized = list.map(normalizeCharacterDiaryEntry);
        setEntries(normalized.sort((a, b) => b.date.localeCompare(a.date) || b.updatedAt - a.updatedAt));
        setLoading(false);
    }, [char.id]);

    useEffect(() => {
        setLoading(true);
        setView('list');
        setSelected(null);
        void loadEntries();
    }, [loadEntries]);

    // 切角色 / 卸载时中断正在生成的请求，避免把结果写到别的角色名下。
    useEffect(() => () => {
        cancelledRef.current = true;
        abortRef.current?.abort();
    }, [char.id]);

    const upsertLocal = useCallback((entry: CharacterDiaryEntry) => {
        setEntries(prev => {
            const next = prev.filter(item => item.id !== entry.id);
            next.push(entry);
            return next.sort((a, b) => b.date.localeCompare(a.date) || b.updatedAt - a.updatedAt);
        });
    }, []);

    const requestDiaryText = async (
        from: string,
        to: string,
        entryBase: CharacterDiaryEntry,
    ): Promise<CharacterDiaryEntry> => {
        if (!apiConfig.apiKey || !apiConfig.baseUrl) throw new Error('请先配置对话 API');
        setBusy('context');
        const context = await collectCharacterDiaryContext(char, from, to, userProfile.name);
        if (!context.messageCount && !context.memories.length) {
            throw new Error('这段日期没有聊天记录，也没有检索到相关记忆，TA 没有可写的素材');
        }
        if (cancelledRef.current) throw new DOMException('cancelled', 'AbortError');

        setBusy('text');
        const controller = new AbortController();
        abortRef.current = controller;
        const prompt = buildCharacterDiaryPrompt(char, userProfile, context);
        const response = await fetch(`${apiConfig.baseUrl.replace(/\/+$/, '')}/chat/completions`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${apiConfig.apiKey}` },
            body: JSON.stringify({
                model: apiConfig.model,
                messages: await ContextBuilder.buildCharacterRequest({ char, user: userProfile }, [
                    { role: 'system', content: prompt },
                    { role: 'user', content: `请按上面的材料与输出格式，写下 ${to} 这天的日记。` },
                ]),
                temperature: 0.9,
            }),
            signal: controller.signal,
            __sullyMeta: {
                appId: 'journal',
                appName: '交换日记',
                charId: char.id,
                charName: char.name,
                purpose: '角色独立日记',
            },
        } as RequestInit);
        if (!response.ok) throw new Error(`API 调用失败（${response.status}）`);
        const data = await safeResponseJson(response);
        const payload = parseCharacterDiaryPayload(extractLlmContent(data).trim());
        if (!payload.text.trim()) throw new Error('模型没有返回日记正文');

        return {
            ...entryBase,
            date: to,
            contextFrom: from,
            contextTo: to,
            text: payload.text.trim(),
            mood: payload.mood,
            imagesPrompts: payload.imagesPrompts,
            context: {
                messages: context.messageCount,
                memories: context.memories.length,
                eventBoxes: context.eventBoxes.length,
                truncatedMessages: context.truncatedMessages,
            },
            updatedAt: Date.now(),
        };
    };

    /**
     * 画配图：只画传入的画面描述（默认画还没尝试过的），成功一张 push 一张。
     * 传 replaceIndex 时是「原位重绘」：只替换那一张，正文与其它图都不动。
     */
    const runImagesFor = async (entry: CharacterDiaryEntry, prompts?: string[], replaceIndex?: number) => {
        const redrawing = typeof replaceIndex === 'number';
        const queue = prompts ?? (redrawing ? [] : remainingCharacterDiaryPrompts(entry));
        if (!queue.length) return entry;
        if (!isImageApiReady(apiConfig.imageApi)) {
            addToast('生图 API 还没配置，先去「设置 → API 配置 → 图像」补上', 'info');
            return entry;
        }
        setBusy('images');
        if (redrawing) setRedrawIndex(replaceIndex!); else setPendingImages(queue.length);
        cancelledRef.current = false;
        try {
            const result = await runCharacterDiaryImages(entry, {
                config: apiConfig.imageApi,
                char,
                prompts: queue,
                replaceIndex,
                isCancelled: () => cancelledRef.current,
                onUpdate: next => {
                    setSelected(current => (current && current.id === next.id ? next : current));
                    upsertLocal(next);
                    void DB.saveCharDiary(next);
                },
            });
            await DB.saveCharDiary(result.entry);
            upsertLocal(result.entry);
            return result.entry;
        } finally {
            setPendingImages(0);
            setRedrawIndex(null);
        }
    };

    const handleGenerate = async (from: string, to: string) => {
        const entry = createCharacterDiaryEntry(char.id, to, from, to);
        cancelledRef.current = false;
        setView('entry');
        setSelected(entry);
        setEditing(false);
        trackEvent('撰写角色独立日记');
        try {
            const written = await requestDiaryText(from, to, entry);
            await DB.saveCharDiary(written);
            upsertLocal(written);
            setSelected(written);
            const withImages = await runImagesFor(written);
            setSelected(withImages);
            const failed = withImages.imageFailures?.length || 0;
            addToast(failed ? `日记已保存，${failed} 张配图没画成` : '日记已写好', failed ? 'info' : 'success');
            trackEvent('生成角色独立日记配图', {
                结果: failed ? '部分失败' : characterDiaryImages(withImages).length ? '完成' : '无配图',
            });
        } catch (error) {
            const aborted = error instanceof DOMException && error.name === 'AbortError';
            if (aborted) {
                addToast('已取消生成', 'info');
                setView('list');
                setSelected(null);
                return;
            }
            addToast(error instanceof Error ? error.message : '生成失败', 'error');
            setView('list');
            setSelected(null);
        } finally {
            abortRef.current = null;
            setBusy(null);
        }
    };

    const handleRegenerate = async (entry: CharacterDiaryEntry) => {
        const confirmed = await requestConfirm({
            title: '整篇重新生成？',
            message: `会按 ${entry.contextFrom}～${entry.contextTo} 的材料重写整篇正文，现有 ${characterDiaryImages(entry).length} 张配图也会一起换掉。只换某张图请用缩略图上的「重绘」。`,
            confirmText: '重写整篇',
            cancelText: '先不重写',
            variant: 'danger',
        });
        if (!confirmed) return;
        cancelledRef.current = false;
        setEditing(false);
        trackEvent('重新生成角色独立日记');
        try {
            const written = await requestDiaryText(entry.contextFrom, entry.contextTo, entry);
            const fresh: CharacterDiaryEntry = {
                ...written,
                // 重新生成正文即重开一篇：旧图与旧的失败记录都清掉，避免图文对不上。
                images: [],
                imageFailures: [],
                chatCardMessageId: entry.chatCardMessageId,
            };
            await DB.saveCharDiary(fresh);
            upsertLocal(fresh);
            setSelected(fresh);
            const withImages = await runImagesFor(fresh);
            setSelected(withImages);
            addToast('已重新写好', 'success');
        } catch (error) {
            const aborted = error instanceof DOMException && error.name === 'AbortError';
            addToast(aborted ? '已取消生成' : (error instanceof Error ? error.message : '生成失败'), aborted ? 'info' : 'error');
        } finally {
            abortRef.current = null;
            setBusy(null);
        }
    };

    /** 单张重试：只重画这一条失败描述，其它图不动。 */
    const handleRetryImage = async (entry: CharacterDiaryEntry, prompt: string) => {
        try {
            const updated = await runImagesFor(entry, [prompt]);
            setSelected(updated);
            addToast(
                updated.imageFailures?.some(item => item.prompt === prompt) ? '这张还是没画成，可以再试' : '配图已补上',
                updated.imageFailures?.some(item => item.prompt === prompt) ? 'error' : 'success',
            );
        } catch (error) {
            addToast(error instanceof Error ? error.message : '配图失败', 'error');
        } finally {
            setBusy(null);
        }
    };

    /**
     * 已生成图片的「重绘」：原位替换该下标，正文与其它图片完全不动。
     * 复用它当初的画面描述；老数据没有描述时从正文里取一段，保证一定发得出请求。
     */
    const handleRedrawImage = async (entry: CharacterDiaryEntry, index: number) => {
        const before = characterDiaryImages(entry);
        const prompt = characterDiaryImagePrompts(entry)[index] || fallbackCharacterDiaryScene(entry);
        if (!prompt) {
            addToast('这张图没有可复用的画面描述', 'info');
            return;
        }
        try {
            const updated = await runImagesFor(entry, [prompt], index);
            setSelected(updated);
            const after = characterDiaryImages(updated)[index];
            if (after && after !== before[index]) addToast('这张已经重画好了', 'success');
            else addToast('重绘没成功，原图已保留，可以再试一次', 'error');
        } catch (error) {
            addToast(error instanceof Error ? error.message : '重绘失败', 'error');
        } finally {
            setBusy(null);
        }
    };

    /**
     * 「补充生成配图」：优先画方案里还没用过的描述；方案用完了就从正文里取一段兜底，
     * 保证未满三张时点击一定有反应（之前这里返回空队列，点了像卡死）。
     */
    const handleFillImages = async () => {
        if (!selected || busy) return;
        if (characterDiaryImageRoom(selected) <= 0) {
            addToast('这篇已经有三张配图了', 'info');
            return;
        }
        const planned = remainingCharacterDiaryPrompts(selected);
        const queue = planned.length ? planned : [fallbackCharacterDiaryScene(selected)].filter(Boolean);
        if (!queue.length) {
            addToast('这篇日记里没有可取的画面，先补几句正文再试', 'info');
            return;
        }
        try {
            const before = characterDiaryImages(selected).length;
            const updated = await runImagesFor(selected, queue);
            setSelected(updated);
            const added = characterDiaryImages(updated).length - before;
            if (added > 0) addToast(`已补 ${added} 张配图`, 'success');
            else addToast('这次没画成，可以点失败的那张再试', 'error');
        } catch (error) {
            addToast(error instanceof Error ? error.message : '配图失败', 'error');
        } finally {
            setBusy(null);
        }
    };

    const handleSaveEdit = async () => {
        if (!selected) return;
        const next: CharacterDiaryEntry = { ...selected, text: normalizeDiaryText(draft), updatedAt: Date.now() };
        await DB.saveCharDiary(next);
        upsertLocal(next);
        setSelected(next);
        setDraft(next.text);
        setEditing(false);
        addToast('已保存', 'success');
        trackEvent('保存角色独立日记');
    };

    const handleDelete = async () => {
        if (!deleting) return;
        if (deleting.chatCardMessageId) {
            try { await DB.deleteMessage(deleting.chatCardMessageId); }
            catch (error) { console.warn('[CharacterDiary] 聊天卡片删除失败（可能已不存在）:', error); }
        }
        await DB.deleteCharDiary(deleting.id);
        setEntries(prev => prev.filter(item => item.id !== deleting.id));
        setDeleting(null);
        setView('list');
        setSelected(null);
        addToast('日记已删除', 'success');
        trackEvent('删除角色独立日记');
    };

    /** 一键同步进聊天：做成卡片，角色之后的对话与记忆管线都能读到。 */
    const handleSyncToChat = async (entry: CharacterDiaryEntry) => {
        const card = buildCharacterDiaryCardPayload(entry, char, userProfile);
        try {
            if (entry.chatCardMessageId) {
                await DB.updateMessage(entry.chatCardMessageId, JSON.stringify(card));
                await DB.updateMessageMetadata(entry.chatCardMessageId, prev => ({
                    ...(prev || {}),
                    scoreCard: card,
                    source: 'character-diary',
                }));
            } else {
                const messageId = await DB.saveMessage({
                    charId: char.id,
                    role: 'system',
                    type: 'score_card',
                    content: JSON.stringify(card),
                    metadata: { scoreCard: card, source: 'character-diary' },
                });
                const next = { ...entry, chatCardMessageId: messageId, updatedAt: Date.now() };
                await DB.saveCharDiary(next);
                upsertLocal(next);
                setSelected(current => (current && current.id === next.id ? next : current));
            }
            addToast('已同步到聊天', 'success');
            trackEvent('角色日记同步到聊天');
        } catch (error) {
            addToast(error instanceof Error ? error.message : '同步失败', 'error');
        }
    };

    const openEntry = (entry: CharacterDiaryEntry) => {
        setSelected(entry);
        setDraft(entry.text);
        setEditing(false);
        setView('entry');
    };

    const busyText = busy === 'context'
        ? '正在整理这天的聊天与记忆…'
        : busy === 'text' ? `${char.name} 正在写日记…`
        : busy === 'images' ? '正在画配图…' : '';

    // ── 列表视图 ──────────────────────────────────
    if (view === 'list') {
        return (
            <div className="sully-char-diary flex-1 overflow-y-auto px-5 pb-24 pt-4 no-scrollbar">
                {/* 撰写区：先选取材范围，再让角色动笔 */}
                <div className="rounded-2xl border border-amber-100 bg-white p-4 shadow-sm">
                    <div className="flex items-center justify-between">
                        <div>
                            <div className="text-[10px] font-bold uppercase tracking-widest text-amber-500">Character Diary</div>
                            <div className="text-sm font-bold text-amber-900">写一篇 {char.name} 自己的日记</div>
                        </div>
                        {busy && (
                            <button
                                onClick={() => { cancelledRef.current = true; abortRef.current?.abort(); }}
                                className="px-3 py-1.5 rounded-full text-[11px] font-bold bg-slate-100 text-slate-500 active:scale-95"
                            >
                                取消
                            </button>
                        )}
                    </div>
                    <p className="mt-1.5 text-[11px] leading-relaxed text-slate-400">
                        取材只用这段日期的真实聊天与记忆检索结果，不套固定主题。
                    </p>
                    <div className="mt-3 flex items-center gap-2">
                        <label className="flex-1">
                            <span className="block text-[9px] font-bold text-slate-400 mb-1">起始日期</span>
                            <input
                                type="date"
                                value={rangeFrom}
                                max={rangeTo}
                                onChange={e => setRangeFrom(e.target.value || today)}
                                className="w-full rounded-xl border border-slate-200 px-2.5 py-2 text-[12px] text-slate-600"
                            />
                        </label>
                        <span className="mt-4 text-slate-300">~</span>
                        <label className="flex-1">
                            <span className="block text-[9px] font-bold text-slate-400 mb-1">结束日期</span>
                            <input
                                type="date"
                                value={rangeTo}
                                min={rangeFrom}
                                onChange={e => setRangeTo(e.target.value || today)}
                                className="w-full rounded-xl border border-slate-200 px-2.5 py-2 text-[12px] text-slate-600"
                            />
                        </label>
                    </div>
                    <button
                        onClick={() => { void handleGenerate(rangeFrom, rangeTo); }}
                        disabled={!!busy}
                        className="mt-3 w-full py-3 rounded-2xl bg-amber-500 text-white text-sm font-bold shadow-sm active:scale-[0.98] disabled:opacity-60"
                    >
                        {busy ? busyText : '撰写今日日记'}
                    </button>
                </div>

                <div className="mt-5 space-y-3">
                    {loading && <div className="text-center text-xs text-slate-400 py-6">读取中…</div>}
                    {!loading && entries.length === 0 && (
                        <div className="text-center text-xs text-slate-400 py-10 leading-relaxed">
                            还没有 {char.name} 自己的日记。<br />选好日期点上面那个按钮，让 TA 写一篇。
                        </div>
                    )}
                    {entries.map(entry => {
                        const mmdd = shortDate(entry.date);
                        const images = characterDiaryImages(entry);
                        return (
                            <div
                                key={entry.id}
                                onClick={() => openEntry(entry)}
                                className="flex items-start gap-3 rounded-2xl border border-slate-100 bg-white p-3.5 shadow-sm active:scale-[0.99] cursor-pointer"
                            >
                                <div className="w-12 h-12 shrink-0 rounded-xl bg-amber-50 border border-amber-100 flex flex-col items-center justify-center text-amber-800">
                                    <span className="text-[9px] font-bold opacity-60">{Number(mmdd.month)}月</span>
                                    <span className="text-lg font-bold leading-none">{Number(mmdd.day)}</span>
                                </div>
                                <div className="flex-1 min-w-0">
                                    <p className="text-[13px] text-slate-700 leading-snug line-clamp-2">{entry.text || '(还没有正文)'}</p>
                                    <div className="mt-1.5 flex items-center gap-2 flex-wrap">
                                        {entry.mood && <span className="text-[9px] px-1.5 py-0.5 rounded bg-amber-50 text-amber-600">{entry.mood}</span>}
                                        {images.length > 0 && <span className="text-[9px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-500">配图 {images.length}</span>}
                                        {!!entry.imageFailures?.length && <span className="text-[9px] px-1.5 py-0.5 rounded bg-red-50 text-red-400">{entry.imageFailures.length} 张待重试</span>}
                                        {entry.chatCardMessageId && <span className="text-[9px] px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-600">已同步聊天</span>}
                                    </div>
                                </div>
                                <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor" className="w-4 h-4 text-slate-300 mt-1 shrink-0">
                                    <path strokeLinecap="round" strokeLinejoin="round" d="m8.25 4.5 7.5 7.5-7.5 7.5" />
                                </svg>
                            </div>
                        );
                    })}
                </div>
                {confirmDialog}
            </div>
        );
    }

    // ── 详情 / 编辑视图 ───────────────────────────
    const images = selected ? characterDiaryImages(selected) : [];
    const hasRoom = selected ? characterDiaryImageRoom(selected) > 0 : false;
    return (
        <div className="sully-char-diary-detail flex-1 overflow-y-auto px-5 pb-24 pt-3 no-scrollbar">
            <div className="flex items-center justify-between">
                <button
                    onClick={() => { setView('list'); setSelected(null); setEditing(false); }}
                    className="p-2 -ml-2 rounded-full text-amber-800 active:bg-amber-100/60"
                    aria-label="返回角色日记列表"
                >
                    <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor" className="w-5 h-5">
                        <path strokeLinecap="round" strokeLinejoin="round" d="M15.75 19.5 8.25 12l7.5-7.5" />
                    </svg>
                </button>
                <div className="text-xs font-bold text-amber-900">{selected ? dateLabel(selected.date) : ''}</div>
                <button
                    onClick={() => selected && setDeleting(selected)}
                    className="p-2 rounded-full text-slate-300 hover:text-red-500"
                    aria-label="删除这篇日记"
                >
                    <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.8} stroke="currentColor" className="w-4 h-4">
                        <path strokeLinecap="round" strokeLinejoin="round" d="m14.74 9-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 0 1-2.244 2.077H8.084a2.25 2.25 0 0 1-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 0 0-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 0 1 3.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 0 0-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 0 0-7.5 0" />
                    </svg>
                </button>
            </div>

            {busy && (
                <div className="mt-2 flex items-center justify-between rounded-xl bg-amber-50 px-3 py-2">
                    <span className="text-[11px] font-bold text-amber-700">{busyText}</span>
                    <button
                        onClick={() => { cancelledRef.current = true; abortRef.current?.abort(); }}
                        className="px-3 py-1 rounded-full text-[10px] font-bold bg-white text-slate-500 active:scale-95"
                    >取消</button>
                </div>
            )}

            {selected && (
                <>
                    <div className="mt-3 rounded-2xl bg-white border border-amber-100 shadow-sm p-4">
                        <div className="flex items-center justify-between">
                            <div className="text-[10px] font-bold uppercase tracking-widest text-amber-500">
                                {char.name} · 日记
                            </div>
                            {selected.mood && (
                                <span className="text-[9px] px-2 py-0.5 rounded-full bg-amber-50 text-amber-600">{selected.mood}</span>
                            )}
                        </div>

                        {editing ? (
                            <textarea
                                value={draft}
                                onChange={e => setDraft(e.target.value)}
                                className="mt-3 w-full min-h-[45vh] resize-none rounded-xl bg-amber-50/40 p-3 text-[14px] leading-loose text-slate-700 outline-none"
                            />
                        ) : (
                            <div className="mt-3 whitespace-pre-wrap text-[14px] leading-loose text-slate-700" style={{ fontFamily: 'ui-serif, Georgia, serif' }}>
                                {selected.text || (busy ? (
                                    <span className="block space-y-2">
                                        <span className="block h-3 rounded bg-amber-50 animate-pulse" />
                                        <span className="block h-3 rounded bg-amber-50 animate-pulse" />
                                        <span className="block h-3 w-3/4 rounded bg-amber-50 animate-pulse" />
                                    </span>
                                ) : <span className="text-slate-300 italic">（还没有正文）</span>)}
                            </div>
                        )}

                        {selected.context && (
                            <p className="mt-3 text-[10px] text-slate-400 leading-relaxed">
                                取材：聊天 {selected.context.messages} 条 · 记忆 {selected.context.memories} 条 · 事件盒 {selected.context.eventBoxes} 个
                                {selected.context.truncatedMessages ? '（聊天过长，仅用最近一段）' : ''}
                            </p>
                        )}
                    </div>

                    {/* 已生成的图：横向等宽平铺，圆角 8px；点击看大图，右上角小按钮原位重绘 */}
                    {(images.length > 0 || pendingImages > 0 || redrawIndex !== null || !!selected.imageFailures?.length) && (
                        <div className="mt-3 grid grid-cols-3 gap-2">
                            {images.map((url, index) => (
                                redrawIndex === index ? (
                                    <div key={`redraw-${index}`} className="aspect-video rounded-lg bg-amber-100/70 animate-pulse flex items-center justify-center text-[9px] font-bold text-amber-600">
                                        重绘中…
                                    </div>
                                ) : (
                                    <div key={`${url}-${index}`} className="relative aspect-video rounded-lg overflow-hidden bg-amber-50 border border-amber-100">
                                        <button
                                            onClick={() => setPreview(index)}
                                            className="w-full h-full active:scale-[0.98]"
                                            aria-label="查看配图大图"
                                        >
                                            <TokenImg value={url} className="w-full h-full object-cover" />
                                        </button>
                                        <button
                                            onClick={event => { event.stopPropagation(); void handleRedrawImage(selected, index); }}
                                            disabled={!!busy}
                                            className="absolute top-1 right-1 px-1.5 py-0.5 rounded-md bg-black/45 text-white text-[9px] font-bold backdrop-blur-sm active:scale-95 disabled:opacity-50"
                                            aria-label={`重绘第 ${index + 1} 张配图`}
                                            title="只重画这一张，正文不动"
                                        >重绘</button>
                                    </div>
                                )
                            ))}
                            {Array.from({ length: pendingImages }).map((_, index) => (
                                <div key={`pending-${index}`} className="aspect-video rounded-lg bg-amber-100/70 animate-pulse" />
                            ))}
                            {(selected.imageFailures || []).map((failure, index) => (
                                <button
                                    key={`failed-${index}-${failure.prompt.slice(0, 12)}`}
                                    onClick={() => { void handleRetryImage(selected, failure.prompt); }}
                                    disabled={!!busy}
                                    title={failure.error}
                                    className="aspect-video rounded-lg border border-dashed border-red-200 bg-red-50/60 flex flex-col items-center justify-center gap-1 text-[10px] font-bold text-red-400 disabled:opacity-60"
                                >
                                    <span>配图失败</span>
                                    <span className="text-[9px] font-normal">点这里重试</span>
                                </button>
                            ))}
                        </div>
                    )}

                    <div className="mt-4 grid grid-cols-2 gap-2">
                        {editing ? (
                            <>
                                <button
                                    onClick={() => { setEditing(false); setDraft(selected.text); }}
                                    className="py-2.5 rounded-xl bg-slate-100 text-slate-500 text-xs font-bold"
                                >取消</button>
                                <button
                                    onClick={() => { void handleSaveEdit(); }}
                                    className="py-2.5 rounded-xl bg-amber-500 text-white text-xs font-bold"
                                >保存正文</button>
                            </>
                        ) : (
                            <>
                                <button
                                    onClick={() => { setDraft(selected.text); setEditing(true); }}
                                    className="py-2.5 rounded-xl bg-slate-100 text-slate-600 text-xs font-bold active:scale-[0.98]"
                                >编辑正文</button>
                                <button
                                    onClick={() => { void handleSyncToChat(selected); }}
                                    className="py-2.5 rounded-xl bg-emerald-50 text-emerald-700 text-xs font-bold active:scale-[0.98]"
                                >{selected.chatCardMessageId ? '更新聊天卡片' : '同步到聊天'}</button>
                                {/* 满三张后不再出现，避免追加溢出 */}
                                {hasRoom && (
                                    <button
                                        onClick={() => { void handleFillImages(); }}
                                        disabled={!!busy}
                                        className="col-span-2 py-2.5 rounded-xl bg-slate-100 text-slate-600 text-xs font-bold active:scale-[0.98] disabled:opacity-50"
                                    >补充生成配图 ({images.length}/{CHAR_DIARY_IMAGE_LIMIT})</button>
                                )}
                            </>
                        )}
                    </div>
                    {busy === 'images' && <div className="mt-2 text-center text-[11px] text-amber-600">正在按角色本人取景画配图…</div>}

                    {/* 整篇重写单独放底部，和上面只动图的按钮分开，避免误触覆盖正文 */}
                    {!editing && (
                        <div className="mt-6 rounded-2xl border border-red-100 bg-red-50/40 p-3.5">
                            <div className="text-[10px] font-bold uppercase tracking-widest text-red-400">Danger Zone</div>
                            <p className="mt-1 text-[11px] leading-relaxed text-slate-500">
                                重新生成会按同样日期重新写整篇正文，现有 {images.length} 张配图也会一起换掉。只想换某张图，用上面缩略图右上角的「重绘」。
                            </p>
                            <button
                                onClick={() => { void handleRegenerate(selected); }}
                                disabled={!!busy}
                                className="mt-2.5 w-full py-2.5 rounded-xl border border-red-200 bg-white text-red-500 text-xs font-bold active:scale-[0.98] disabled:opacity-60"
                            >整篇重新生成</button>
                        </div>
                    )}
                </>
            )}

            {preview !== null && images[preview] && (
                <ImageViewer
                    value={images[preview]}
                    fallback={images[preview]}
                    name={`${char.name}-${selected?.date || ''}-${preview + 1}`}
                    onClose={() => setPreview(null)}
                />
            )}

            {deleting && (
                <div className="fixed inset-0 z-[210] bg-black/40 flex items-center justify-center px-6" role="dialog">
                    <div className="w-full max-w-sm rounded-2xl bg-white p-5">
                        <div className="text-sm font-bold text-slate-800">删除这篇日记？</div>
                        <p className="mt-2 text-xs leading-relaxed text-slate-500">
                            {dateLabel(deleting.date)} 的日记将被删除，聊天里的同步卡片也会一起移除，无法恢复。
                        </p>
                        <div className="mt-4 flex gap-2">
                            <button onClick={() => setDeleting(null)} className="flex-1 py-2.5 rounded-xl bg-slate-100 text-slate-500 text-xs font-bold">取消</button>
                            <button onClick={() => { void handleDelete(); }} className="flex-1 py-2.5 rounded-xl bg-red-500 text-white text-xs font-bold">删除</button>
                        </div>
                    </div>
                </div>
            )}
            {confirmDialog}
        </div>
    );
};

export default CharacterDiaryPanel;
