/**
 * 情侣空间（CoupleSpace）—— 一级模块 App。
 *
 * 一个「当前角色 × 当前用户」的二人空间：看板、守则、心愿、调解室与专属照相馆。
 * 所有称谓 / 外貌 / 穿搭 / 日程都从 OSContext 的实时角色与用户资料读取，
 * 数据按角色存 localStorage（用户空间切换由 Storage 门面自动隔离）。
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
    ArrowLeft, Camera, ChatCircleDots, HeartStraight, ListChecks, Star,
} from '@phosphor-icons/react';
import { useOS } from '../context/OSContext';
import { useBackGuard } from '../hooks/useBackGuard';
import { dataUrlToBlob, putImageBlob } from '../utils/blobRef';
import { processImage } from '../utils/file';
import {
    ensureCoupleSpace,
    saveCoupleSpace,
    type CoupleSpaceData,
} from '../utils/coupleSpace';
import HomeBoard from './coupleSpace/HomeBoard';
import RulesBoard from './coupleSpace/RulesBoard';
import WishList from './coupleSpace/WishList';
import MediationRoom from './coupleSpace/MediationRoom';
import PhotoStudio from './coupleSpace/PhotoStudio';
import { Avatar, GLASS, SOFT_BUTTON } from './coupleSpace/ui';

const NAV = [
    { id: 'home', label: '空间', icon: HeartStraight },
    { id: 'rules', label: '守则', icon: ListChecks },
    { id: 'wishes', label: '心愿', icon: Star },
    { id: 'mediation', label: '调解室', icon: ChatCircleDots },
    { id: 'studio', label: '照相馆', icon: Camera },
] as const;

type Tab = typeof NAV[number]['id'];

type ImageField = 'background' | 'charAvatar' | 'userAvatar';

const CoupleSpaceApp: React.FC = () => {
    const {
        closeApp, characters, activeCharacterId, setActiveCharacterId,
        userProfile, apiConfig, isDataLoaded, addToast,
    } = useOS();
    const char = characters.find(item => item.id === activeCharacterId) || characters[0] || null;
    const userRef = useRef(userProfile);
    userRef.current = userProfile;
    const charIdRef = useRef(char?.id);
    charIdRef.current = char?.id;

    const [tab, setTab] = useState<Tab>('home');
    const [data, setData] = useState<CoupleSpaceData | null>(null);
    const [customizeOpen, setCustomizeOpen] = useState(false);
    const [uploading, setUploading] = useState<ImageField | null>(null);

    useEffect(() => {
        if (!isDataLoaded || !char) {
            setData(null);
            return;
        }
        setData(ensureCoupleSpace(char, userRef.current));
    }, [char?.id, isDataLoaded]);

    const mutate = useCallback((fn: (prev: CoupleSpaceData) => CoupleSpaceData) => {
        setData(prev => {
            if (!prev || !char) return prev;
            const next = fn(prev);
            saveCoupleSpace(char.id, next);
            return next;
        });
    }, [char?.id]);

    useBackGuard([
        [customizeOpen, () => setCustomizeOpen(false)],
        [tab !== 'home', () => setTab('home')],
    ]);

    const patch = (updates: Partial<CoupleSpaceData>) => mutate(prev => ({ ...prev, ...updates }));

    const uploadImage = async (file: File, field: ImageField, maxWidth: number) => {
        setUploading(field);
        try {
            const dataUrl = await processImage(file, { maxWidth });
            const ref = await putImageBlob(dataUrlToBlob(dataUrl));
            if (!char || charIdRef.current !== char.id) return;
            patch({ [field]: ref } as Partial<CoupleSpaceData>);
            addToast('图片已更新', 'success');
        } catch (error) {
            addToast(error instanceof Error ? error.message : '图片读取失败', 'error');
        } finally {
            setUploading(null);
        }
    };

    const resetImage = (field: ImageField) => {
        const key = field === 'background' ? 'background'
            : field === 'charAvatar' ? 'charAvatar' : 'userAvatar';
        mutate(prev => ({ ...prev, [key]: undefined }));
    };

    const headerBack = () => {
        if (tab !== 'home') setTab('home');
        else closeApp();
    };

    if (!char || !data) {
        return (
            <div className="flex h-full w-full flex-col items-center justify-center gap-3 bg-gradient-to-br from-rose-100 to-amber-50 px-8 text-center">
                <HeartStraight size={40} className="text-rose-400" />
                <p className="text-sm text-stone-600">
                    {isDataLoaded ? '还没有角色。先去「神经链接」创建一个角色，再回来布置情侣空间。' : '正在读取你们的空间…'}
                </p>
                <button type="button" onClick={closeApp} className={`${SOFT_BUTTON} bg-white/80 text-stone-600`}>返回桌面</button>
            </div>
        );
    }

    const charName = data.charNickname || char.name;
    const userName = data.userNickname || userProfile.name;

    const renderModule = () => {
        switch (tab) {
            case 'rules':
                return <RulesBoard data={data} mutate={mutate} addToast={addToast} />;
            case 'wishes':
                return <WishList data={data} mutate={mutate} addToast={addToast} />;
            case 'mediation':
                return (
                    <MediationRoom
                        key={char.id}
                        char={char}
                        user={userProfile}
                        apiConfig={apiConfig}
                        data={data}
                        mutate={mutate}
                        addToast={addToast}
                    />
                );
            case 'studio':
                return (
                    <PhotoStudio
                        key={char.id}
                        char={char}
                        user={userProfile}
                        apiConfig={apiConfig}
                        data={data}
                        mutate={mutate}
                        addToast={addToast}
                    />
                );
            case 'home':
            default:
                return (
                    <HomeBoard
                        key={char.id}
                        char={char}
                        user={userProfile}
                        data={data}
                        mutate={mutate}
                        onCustomize={() => setCustomizeOpen(true)}
                    />
                );
        }
    };

    return (
        <div className="relative flex h-full w-full flex-col overflow-hidden text-stone-800">
            <div className="pointer-events-none absolute inset-0 bg-gradient-to-br from-rose-100 via-amber-50 to-sky-100" />
            <div className="pointer-events-none absolute -left-16 -top-20 h-64 w-64 rounded-full bg-rose-300/35 blur-3xl" />
            <div className="pointer-events-none absolute -right-20 top-1/3 h-72 w-72 rounded-full bg-amber-200/40 blur-3xl" />
            <div className="pointer-events-none absolute bottom-0 left-1/3 h-56 w-56 rounded-full bg-sky-200/40 blur-3xl" />

            <div className="relative z-10 flex min-h-0 flex-1">
                {/* 桌面端侧栏 */}
                <aside className="hidden w-48 shrink-0 flex-col gap-1.5 border-r border-white/50 px-3 md:flex" style={{ paddingTop: 'calc(var(--chrome-top, 0px) + 0.75rem)' }}>
                    <div className="mb-3 flex items-center gap-2 px-2">
                        <HeartStraight size={22} weight="fill" className="text-rose-500" />
                        <div className="min-w-0">
                            <div className="text-sm font-black text-stone-800">情侣空间</div>
                            <div className="truncate text-[10px] text-stone-500">{charName} × {userName}</div>
                        </div>
                    </div>
                    {NAV.map(item => {
                        const Icon = item.icon;
                        const active = tab === item.id;
                        return (
                            <button
                                key={item.id}
                                type="button"
                                onClick={() => setTab(item.id)}
                                className={`flex items-center gap-2.5 rounded-2xl px-3 py-2.5 text-left text-xs font-bold transition ${
                                    active ? 'bg-white/80 text-rose-600 shadow-sm' : 'text-stone-500 hover:bg-white/50'
                                }`}
                            >
                                <Icon size={16} weight={active ? 'fill' : 'regular'} />
                                {item.label}
                            </button>
                        );
                    })}
                    <button
                        type="button"
                        onClick={closeApp}
                        className="mt-auto mb-3 flex items-center gap-2 rounded-2xl px-3 py-2 text-[11px] font-bold text-stone-400 hover:bg-white/40"
                    >
                        <ArrowLeft size={13} /> 返回桌面
                    </button>
                </aside>

                <div className="flex min-h-0 min-w-0 flex-1 flex-col">
                    <header className="shrink-0 border-b border-white/40 bg-white/25 backdrop-blur-md" style={{ paddingTop: 'var(--chrome-top, 0px)' }}>
                        <div className="flex items-center gap-2 px-4 py-2.5 md:px-6">
                            <button
                                type="button"
                                onClick={headerBack}
                                className="rounded-full p-2 text-stone-600 transition hover:bg-white/60 active:scale-90 md:hidden"
                            >
                                <ArrowLeft size={20} weight="bold" />
                            </button>
                            <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5 text-base font-black text-stone-800">
                                    <HeartStraight size={17} weight="fill" className="text-rose-500" />
                                    {NAV.find(item => item.id === tab)?.label === '空间' ? '情侣空间' : NAV.find(item => item.id === tab)?.label}
                                </div>
                                <div className="truncate text-[10px] text-stone-500">{charName} × {userName}</div>
                            </div>
                            <div className="flex -space-x-2">
                                <Avatar value={data.charAvatar || char.avatar} fallback={charName} size={28} />
                                <Avatar value={data.userAvatar || userProfile.avatar} fallback={userName} size={28} />
                            </div>
                        </div>
                    </header>

                    <main className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-6 pt-4 md:px-6">
                        <div className="mx-auto w-full max-w-4xl">{renderModule()}</div>
                    </main>

                    {/* 移动端底部导航 */}
                    <nav className="shrink-0 border-t border-white/50 bg-white/40 backdrop-blur-xl md:hidden" style={{ paddingBottom: 'var(--safe-bottom, 0px)' }}>
                        <div className="flex items-stretch">
                            {NAV.map(item => {
                                const Icon = item.icon;
                                const active = tab === item.id;
                                return (
                                    <button
                                        key={item.id}
                                        type="button"
                                        onClick={() => setTab(item.id)}
                                        className={`flex flex-1 flex-col items-center gap-1 py-2.5 text-[10px] font-bold transition ${
                                            active ? 'text-rose-600' : 'text-stone-400'
                                        }`}
                                    >
                                        <Icon size={19} weight={active ? 'fill' : 'regular'} />
                                        {item.label}
                                    </button>
                                );
                            })}
                        </div>
                    </nav>
                </div>
            </div>

            {customizeOpen && (
                <div className="fixed inset-0 z-[120] flex items-end justify-center sm:items-center">
                    <div className="absolute inset-0 bg-black/35 backdrop-blur-sm" onClick={() => setCustomizeOpen(false)} />
                    <div
                        className="relative max-h-[88vh] w-full max-w-lg overflow-y-auto overscroll-contain rounded-t-[2rem] px-5 pb-5 pt-4 sm:rounded-[2rem]"
                        style={{ ...GLASS, background: 'rgba(255,253,252,0.95)', paddingBottom: 'calc(var(--safe-bottom, 0px) + 1.25rem)' }}
                    >
                        <div className="mb-3 flex items-center justify-between">
                            <div>
                                <div className="text-base font-black text-stone-800">空间定制</div>
                                <div className="text-[10px] text-stone-500">背景、头像、昵称、纪念信息都只保存在本机</div>
                            </div>
                            <button type="button" onClick={() => setCustomizeOpen(false)} className={`${SOFT_BUTTON} bg-white/80 text-stone-500`}>完成</button>
                        </div>

                        {characters.length > 1 && (
                            <label className="mb-4 block">
                                <span className="mb-1 block text-[11px] font-bold text-stone-500">当前角色</span>
                                <select
                                    value={char.id}
                                    onChange={event => setActiveCharacterId(event.target.value)}
                                    className="w-full rounded-2xl border border-white/80 bg-white/80 px-3 py-2 text-sm text-stone-800 outline-none"
                                >
                                    {characters.map(item => (
                                        <option key={item.id} value={item.id}>{item.name}</option>
                                    ))}
                                </select>
                            </label>
                        )}

                        <div className="space-y-4">
                            <div>
                                <div className="mb-1 text-[11px] font-bold text-stone-500">情侣空间背景大图</div>
                                <div className="flex gap-2">
                                    <label className={`${SOFT_BUTTON} flex-1 bg-white/80 text-stone-600`}>
                                        {uploading === 'background' ? '读取中…' : data.background ? '更换背景' : '上传背景'}
                                        <input
                                            type="file"
                                            accept="image/*"
                                            className="hidden"
                                            onChange={event => {
                                                const file = event.target.files?.[0];
                                                event.target.value = '';
                                                if (file) void uploadImage(file, 'background', 1600);
                                            }}
                                        />
                                    </label>
                                    {data.background && (
                                        <button type="button" onClick={() => resetImage('background')} className={`${SOFT_BUTTON} bg-white/60 text-stone-500`}>清除</button>
                                    )}
                                </div>
                            </div>

                            <div className="grid gap-3 sm:grid-cols-2">
                                {[
                                    { field: 'charAvatar' as const, title: `${charName} 的头像`, fallback: char.avatar, label: '角色头像' },
                                    { field: 'userAvatar' as const, title: `${userName} 的头像`, fallback: userProfile.avatar, label: '用户头像' },
                                ].map(item => (
                                    <div key={item.field}>
                                        <div className="mb-1 text-[11px] font-bold text-stone-500">{item.label}</div>
                                        <div className="flex items-center gap-2">
                                            <Avatar value={data[item.field] || item.fallback} fallback={item.title} size={40} />
                                            <label className={`${SOFT_BUTTON} bg-white/80 text-stone-600`}>
                                                {uploading === item.field ? '读取中…' : '上传'}
                                                <input
                                                    type="file"
                                                    accept="image/*"
                                                    className="hidden"
                                                    onChange={event => {
                                                        const file = event.target.files?.[0];
                                                        event.target.value = '';
                                                        if (file) void uploadImage(file, item.field, 600);
                                                    }}
                                                />
                                            </label>
                                            {data[item.field] && (
                                                <button type="button" onClick={() => resetImage(item.field)} className={`${SOFT_BUTTON} bg-white/60 text-stone-500`}>默认</button>
                                            )}
                                        </div>
                                    </div>
                                ))}
                            </div>

                            <div className="grid gap-3 sm:grid-cols-2">
                                <label className="block">
                                    <span className="mb-1 block text-[11px] font-bold text-stone-500">{charName} 的显示昵称</span>
                                    <input
                                        value={data.charNickname || ''}
                                        onChange={event => patch({ charNickname: event.target.value.slice(0, 30) || undefined })}
                                        placeholder={char.name}
                                        className="w-full rounded-2xl border border-white/80 bg-white/80 px-3 py-2 text-sm text-stone-800 outline-none focus:border-rose-300"
                                    />
                                </label>
                                <label className="block">
                                    <span className="mb-1 block text-[11px] font-bold text-stone-500">{userName} 的显示昵称</span>
                                    <input
                                        value={data.userNickname || ''}
                                        onChange={event => patch({ userNickname: event.target.value.slice(0, 30) || undefined })}
                                        placeholder={userProfile.name}
                                        className="w-full rounded-2xl border border-white/80 bg-white/80 px-3 py-2 text-sm text-stone-800 outline-none focus:border-rose-300"
                                    />
                                </label>
                            </div>

                            <label className="block">
                                <span className="mb-1 block text-[11px] font-bold text-stone-500">相识 / 相恋起始日</span>
                                <input
                                    type="date"
                                    value={data.startDate}
                                    onChange={event => {
                                        if (/^\d{4}-\d{2}-\d{2}$/.test(event.target.value)) patch({ startDate: event.target.value });
                                    }}
                                    className="w-full rounded-2xl border border-white/80 bg-white/80 px-3 py-2 text-sm text-stone-800 outline-none focus:border-rose-300"
                                />
                            </label>

                            <div className="grid gap-3 sm:grid-cols-2">
                                <label className="block">
                                    <span className="mb-1 block text-[11px] font-bold text-stone-500">专属暗号</span>
                                    <input
                                        value={data.secretCode || ''}
                                        onChange={event => patch({ secretCode: event.target.value.slice(0, 40) || undefined })}
                                        placeholder="只有你们懂的暗号"
                                        className="w-full rounded-2xl border border-white/80 bg-white/80 px-3 py-2 text-sm text-stone-800 outline-none focus:border-rose-300"
                                    />
                                </label>
                                <label className="block">
                                    <span className="mb-1 block text-[11px] font-bold text-stone-500">纪念铭牌</span>
                                    <input
                                        value={data.plaque || ''}
                                        onChange={event => patch({ plaque: event.target.value.slice(0, 40) || undefined })}
                                        placeholder="刻在看板上的一句话"
                                        className="w-full rounded-2xl border border-white/80 bg-white/80 px-3 py-2 text-sm text-stone-800 outline-none focus:border-rose-300"
                                    />
                                </label>
                            </div>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
};

export default CoupleSpaceApp;
