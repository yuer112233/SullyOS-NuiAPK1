import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
    ArrowsClockwise, Camera, Check, DownloadSimple, ImageSquare, MagicWand, Plus, Sparkle, X,
} from '@phosphor-icons/react';
import TokenImg from '../../components/os/TokenImg';
import type { APIConfig, CharacterProfile, UserProfile } from '../../types';
import { dataUrlToBlob, getBlobForRef, isBlobRef } from '../../utils/blobRef';
import { fetchBlobForShare, shareOrDownloadBlob } from '../../utils/shareExport';
import { isImageApiReady } from '../../utils/imageApi';
import {
    expandPhotoScene,
    generateCouplePhoto,
    generatePhotoIdeas,
    generateWardrobeItems,
    type CoupleSpaceData,
    type PhotoLayout,
    type PhotoOptions,
    type PhotoSize,
    type PhotoStyle,
} from '../../utils/coupleSpace';
import { Chip, EmptyHint, GlassCard, SectionTitle, SOFT_BUTTON } from './ui';

export interface PhotoStudioProps {
    char: CharacterProfile;
    user: UserProfile;
    apiConfig: APIConfig;
    data: CoupleSpaceData;
    mutate: (fn: (prev: CoupleSpaceData) => CoupleSpaceData) => void;
    addToast: (message: string, type?: 'success' | 'error' | 'info') => void;
}

const THEME_CHIPS = ['题材', '情绪', '古装', '婚纱照', '结婚登记照', '毕业照', '旗袍', '杂志封面', '电影海报', '复古手账风', '拆解叙事', '自己写'];
const STYLES: PhotoStyle[] = ['照片', '油画', '日系动画', '3D动画'];
const LAYOUTS: PhotoLayout[] = ['单张', '四宫格', '拍立得'];
const SIZES: PhotoSize[] = ['跟随设置', '竖', '方', '横'];

const errorText = (error: unknown, fallback: string) => error instanceof Error ? error.message : fallback;

function Segmented<T extends string>({ label, value, options, onChange }: {
    label: string;
    value: T;
    options: readonly T[];
    onChange: (value: T) => void;
}) {
    return (
        <div>
            <div className="mb-1.5 text-[11px] font-bold text-stone-500">{label}</div>
            <div className="flex flex-wrap gap-1.5">
                {options.map(option => (
                    <Chip key={option} active={value === option} onClick={() => onChange(option)}>{option}</Chip>
                ))}
            </div>
        </div>
    );
}

interface WardrobeSectionProps {
    owner: string;
    items: string[];
    selected: string[];
    onToggle: (item: string) => void;
    onAdd: (item: string) => void;
    onRemove: (item: string) => void;
    aiStyle: string;
    setAiStyle: (value: string) => void;
    onAi: () => void;
    aiLoading: boolean;
}

const WardrobeSection: React.FC<WardrobeSectionProps> = ({
    owner, items, selected, onToggle, onAdd, onRemove, aiStyle, setAiStyle, onAi, aiLoading,
}) => {
    const [draft, setDraft] = useState('');
    const add = () => {
        const value = draft.trim();
        if (!value) return;
        onAdd(value.slice(0, 40));
        setDraft('');
    };

    return (
        <div className="rounded-2xl border border-white/70 bg-white/40 p-3">
            <div className="mb-2 flex items-center justify-between">
                <div className="text-xs font-black text-stone-700">{owner} 的穿搭</div>
                <div className="text-[10px] text-stone-400">可多选拼搭</div>
            </div>
            <div className="flex flex-wrap gap-1.5">
                {items.length === 0 && (
                    <span className="text-[11px] leading-relaxed text-stone-400">
                        衣橱还是空的。先在下面手动加一条，或让 AI 按风格生成。
                    </span>
                )}
                {items.map(item => {
                    const active = selected.includes(item);
                    return (
                        <span
                            key={item}
                            className={`inline-flex items-center gap-1 rounded-full border pl-2.5 pr-1 py-1 text-[11px] font-bold transition ${
                                active ? 'border-rose-400 bg-rose-500/90 text-white' : 'border-white/80 bg-white/65 text-stone-600'
                            }`}
                        >
                            <button type="button" onClick={() => onToggle(item)} className="max-w-[150px] truncate">
                                {item}
                            </button>
                            <button
                                type="button"
                                onClick={() => onRemove(item)}
                                title="从衣橱移除"
                                className={`grid h-4 w-4 place-items-center rounded-full ${active ? 'bg-white/25' : 'bg-stone-100 text-stone-400'}`}
                            >
                                <X size={9} weight="bold" />
                            </button>
                        </span>
                    );
                })}
            </div>
            <div className="mt-2.5 flex items-center gap-1.5">
                <input
                    value={draft}
                    onChange={event => setDraft(event.target.value)}
                    onKeyDown={event => { if (event.key === 'Enter') add(); }}
                    maxLength={40}
                    placeholder="新增一条服饰词条"
                    className="min-w-0 flex-1 rounded-full border border-white/80 bg-white/65 px-3 py-1.5 text-[11px] text-stone-700 outline-none focus:border-rose-300"
                />
                <button type="button" onClick={add} className={`${SOFT_BUTTON} bg-white/75 text-stone-600`}>
                    <Plus size={11} weight="bold" /> 加入
                </button>
            </div>
            <div className="mt-2 flex items-center gap-1.5">
                <input
                    value={aiStyle}
                    onChange={event => setAiStyle(event.target.value)}
                    maxLength={60}
                    placeholder="风格或需求，如：夏日、正式、旅行"
                    className="min-w-0 flex-1 rounded-full border border-white/80 bg-white/65 px-3 py-1.5 text-[11px] text-stone-700 outline-none focus:border-rose-300"
                />
                <button type="button" onClick={onAi} disabled={aiLoading} className={`${SOFT_BUTTON} bg-gradient-to-r from-rose-400 to-amber-400 text-white`}>
                    <MagicWand size={11} weight="fill" /> {aiLoading ? '生成中' : '衣橱 AI'}
                </button>
            </div>
        </div>
    );
};

const PhotoStudio: React.FC<PhotoStudioProps> = ({ char, user, apiConfig, data, mutate, addToast }) => {
    const userName = data.userNickname || user.name;
    const charName = data.charNickname || char.name;

    const [themes, setThemes] = useState<string[]>([]);
    const [customTheme, setCustomTheme] = useState('');
    const [ideas, setIdeas] = useState<string[]>([]);
    const [ideaLoading, setIdeaLoading] = useState(false);
    const [scene, setScene] = useState('');
    const [charOutfits, setCharOutfits] = useState<string[]>([]);
    const [userOutfits, setUserOutfits] = useState<string[]>([]);
    const [charStyle, setCharStyle] = useState('');
    const [userStyle, setUserStyle] = useState('');
    const [wardrobeLoading, setWardrobeLoading] = useState<'char' | 'user' | null>(null);
    const [style, setStyle] = useState<PhotoStyle>('照片');
    const [layout, setLayout] = useState<PhotoLayout>('单张');
    const [size, setSize] = useState<PhotoSize>('跟随设置');
    const [expand, setExpand] = useState(false);
    const [generating, setGenerating] = useState(false);
    const [expandedScene, setExpandedScene] = useState('');
    const [latest, setLatest] = useState<{ ref: string; prompt: string } | null>(null);
    const [savingRef, setSavingRef] = useState<string | null>(null);
    const aliveRef = useRef(true);

    useEffect(() => () => { aliveRef.current = false; }, []);

    const imageReady = isImageApiReady(apiConfig.imageApi);
    const photos = useMemo(
        () => [...data.photos].sort((a, b) => b.createdAt - a.createdAt),
        [data.photos],
    );

    const toggleTheme = (theme: string) => {
        setThemes(prev => prev.includes(theme) ? prev.filter(item => item !== theme) : [...prev, theme]);
    };

    const ideaToThemes = async () => {
        setIdeaLoading(true);
        try {
            const list = await generatePhotoIdeas(char, user, apiConfig);
            setIdeas(list);
            if (!list.length) addToast('这次没有想出题材，再试一次', 'info');
        } catch (error) {
            addToast(errorText(error, '题材生成失败'), 'error');
        } finally {
            setIdeaLoading(false);
        }
    };

    const toggleOutfit = (who: 'char' | 'user', item: string) => {
        const setter = who === 'char' ? setCharOutfits : setUserOutfits;
        setter(prev => prev.includes(item) ? prev.filter(value => value !== item) : [...prev, item]);
    };

    const addWardrobeItem = (who: 'char' | 'user', item: string) => {
        mutate(prev => ({
            ...prev,
            wardrobe: { ...prev.wardrobe, [who]: Array.from(new Set([...prev.wardrobe[who], item])) },
        }));
        const setter = who === 'char' ? setCharOutfits : setUserOutfits;
        setter(prev => prev.includes(item) ? prev : [...prev, item]);
    };

    const removeWardrobeItem = (who: 'char' | 'user', item: string) => {
        mutate(prev => ({
            ...prev,
            wardrobe: { ...prev.wardrobe, [who]: prev.wardrobe[who].filter(value => value !== item) },
        }));
        const setter = who === 'char' ? setCharOutfits : setUserOutfits;
        setter(prev => prev.filter(value => value !== item));
    };

    const wardrobeAi = async (who: 'char' | 'user') => {
        setWardrobeLoading(who);
        try {
            const items = await generateWardrobeItems(char, user, apiConfig, {
                who,
                style: who === 'char' ? charStyle : userStyle,
                existing: data.wardrobe[who],
            });
            if (!aliveRef.current) return;
            if (!items.length) {
                addToast('这次没有生成新的词条', 'info');
                return;
            }
            mutate(prev => ({
                ...prev,
                wardrobe: { ...prev.wardrobe, [who]: Array.from(new Set([...prev.wardrobe[who], ...items])) },
            }));
            const setter = who === 'char' ? setCharOutfits : setUserOutfits;
            setter(prev => Array.from(new Set([...prev, ...items])));
            addToast(`已加入 ${items.length} 条衣橱词条`, 'success');
        } catch (error) {
            addToast(errorText(error, '衣橱生成失败'), 'error');
        } finally {
            setWardrobeLoading(null);
        }
    };

    const shoot = async () => {
        const custom = customTheme.trim();
        const themeList = Array.from(new Set([
            ...themes.filter(item => item !== '自己写'),
            ...(custom ? [custom] : []),
        ]));
        if (!scene.trim() && !themeList.length) {
            addToast('先写点场景，或至少选一个题材', 'error');
            return;
        }
        setGenerating(true);
        setExpandedScene('');
        try {
            let sceneUsed = scene;
            if (expand) {
                sceneUsed = await expandPhotoScene(char, user, apiConfig, scene);
                if (!aliveRef.current) return;
                setExpandedScene(sceneUsed);
            }
            const options: PhotoOptions = {
                themes: themeList,
                scene,
                charOutfits,
                userOutfits,
                style,
                layout,
                size,
            };
            const shot = await generateCouplePhoto(char, user, options, apiConfig.imageApi, sceneUsed);
            if (!aliveRef.current) return;
            setLatest({ ref: shot.ref, prompt: shot.prompt });
            mutate(prev => ({
                ...prev,
                photos: [{
                    id: `photo-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                    ref: shot.ref,
                    prompt: shot.prompt,
                    createdAt: Date.now(),
                }, ...prev.photos].slice(0, 60),
            }));
            addToast('拍好了', 'success');
        } catch (error) {
            addToast(errorText(error, '生图失败'), 'error');
        } finally {
            setGenerating(false);
        }
    };

    const savePhoto = async (ref: string) => {
        setSavingRef(ref);
        try {
            let blob: Blob | null = null;
            if (isBlobRef(ref) || ref.startsWith('data:') || /^https?:\/\//i.test(ref)) {
                blob = isBlobRef(ref)
                    ? await getBlobForRef(ref)
                    : ref.startsWith('data:')
                        ? dataUrlToBlob(ref)
                        : await fetchBlobForShare(ref);
            }
            if (!blob) throw new Error('这张照片的本地文件已经不在了');
            const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 16);
            const result = await shareOrDownloadBlob({
                blob,
                fileName: `情侣合影-${stamp}.png`,
                shareTitle: '情侣合影',
            });
            addToast(result === 'cancelled' ? '已取消保存' : '照片已保存', result === 'cancelled' ? 'info' : 'success');
        } catch (error) {
            addToast(errorText(error, '保存失败'), 'error');
        } finally {
            setSavingRef(null);
        }
    };

    return (
        <div className="space-y-4">
            <GlassCard className="p-4">
                <SectionTitle
                    title={`${charName} × ${userName} 的专属照相馆`}
                    hint="题材、穿搭、场景都会动态读取当前角色与你的资料"
                    action={(
                        <button type="button" onClick={ideaToThemes} disabled={ideaLoading} className={`${SOFT_BUTTON} bg-white/75 text-stone-600`}>
                            <Sparkle size={12} weight="fill" /> {ideaLoading ? '正在想…' : '让 AI 想几个题材'}
                        </button>
                    )}
                />
                <div className="flex flex-wrap gap-1.5">
                    {THEME_CHIPS.map(theme => (
                        <Chip key={theme} active={themes.includes(theme)} onClick={() => toggleTheme(theme)}>{theme}</Chip>
                    ))}
                </div>
                {themes.includes('自己写') && (
                    <input
                        value={customTheme}
                        onChange={event => setCustomTheme(event.target.value)}
                        maxLength={60}
                        placeholder="写下你自己的题材，例如：雨夜便利店门口的合影"
                        className="mt-2 w-full rounded-2xl border border-white/80 bg-white/65 px-3.5 py-2 text-xs text-stone-700 outline-none focus:border-rose-300"
                    />
                )}
                {ideas.length > 0 && (
                    <div className="mt-3 rounded-2xl border border-white/70 bg-white/45 p-3">
                        <div className="mb-1.5 text-[11px] font-bold text-stone-500">AI 想到的题材 · 点一下加进选题</div>
                        <div className="flex flex-wrap gap-1.5">
                            {ideas.map(idea => (
                                <Chip key={idea} active={themes.includes(idea)} onClick={() => toggleTheme(idea)}>{idea}</Chip>
                            ))}
                        </div>
                    </div>
                )}
            </GlassCard>

            <GlassCard className="p-4">
                <SectionTitle title="场景与事件描述" hint="在哪儿、什么时候、你们在做什么" />
                <textarea
                    value={scene}
                    onChange={event => setScene(event.target.value)}
                    rows={4}
                    maxLength={1500}
                    placeholder="在这张里干什么（在哪儿、什么时候、你们在做什么）"
                    className="w-full resize-none rounded-2xl border border-white/80 bg-white/55 px-3.5 py-3 text-sm leading-relaxed text-stone-800 outline-none focus:border-rose-300"
                />
            </GlassCard>

            <GlassCard className="p-4">
                <SectionTitle title="动态双人衣橱" hint="角色衣橱来自角色卡服装设定，你的衣橱来自已保存的搭配" />
                <div className="grid gap-3 lg:grid-cols-2">
                    <WardrobeSection
                        owner={charName}
                        items={data.wardrobe.char}
                        selected={charOutfits}
                        onToggle={item => toggleOutfit('char', item)}
                        onAdd={item => addWardrobeItem('char', item)}
                        onRemove={item => removeWardrobeItem('char', item)}
                        aiStyle={charStyle}
                        setAiStyle={setCharStyle}
                        onAi={() => void wardrobeAi('char')}
                        aiLoading={wardrobeLoading === 'char'}
                    />
                    <WardrobeSection
                        owner={userName}
                        items={data.wardrobe.user}
                        selected={userOutfits}
                        onToggle={item => toggleOutfit('user', item)}
                        onAdd={item => addWardrobeItem('user', item)}
                        onRemove={item => removeWardrobeItem('user', item)}
                        aiStyle={userStyle}
                        setAiStyle={setUserStyle}
                        onAi={() => void wardrobeAi('user')}
                        aiLoading={wardrobeLoading === 'user'}
                    />
                </div>
            </GlassCard>

            <GlassCard className="p-4">
                <SectionTitle title="画风与排版" hint="尺寸会写进画面构图，最终像素由生图模型决定" />
                <div className="grid gap-3 sm:grid-cols-3">
                    <Segmented label="画风" value={style} options={STYLES} onChange={setStyle} />
                    <Segmented label="构图排版" value={layout} options={LAYOUTS} onChange={setLayout} />
                    <Segmented label="画面尺寸" value={size} options={SIZES} onChange={setSize} />
                </div>
                <label className="mt-4 flex cursor-pointer items-start gap-2.5 rounded-2xl border border-white/70 bg-white/45 px-3.5 py-3">
                    <input
                        type="checkbox"
                        checked={expand}
                        onChange={event => setExpand(event.target.checked)}
                        className="mt-0.5 h-4 w-4 accent-rose-500"
                    />
                    <span className="text-[11px] leading-relaxed text-stone-600">
                        让 AI 先把这一句写成画面（在哪儿、环境、你们在干什么以及彼此的动作细节，每次多一次文字调用，让画质画风更好）
                    </span>
                </label>
                {!imageReady && (
                    <div className="mt-2 text-[10px] font-bold text-amber-600">
                        生图接口还没配置好：请到设置 → API 配置 → 生图里填写。
                    </div>
                )}
                <button
                    type="button"
                    onClick={shoot}
                    disabled={generating}
                    className={`${SOFT_BUTTON} mt-3 w-full bg-gradient-to-r from-rose-500 to-amber-500 py-3 text-sm text-white shadow-lg shadow-rose-200`}
                >
                    <Camera size={17} weight="fill" /> {generating ? '正在冲洗这张合影…' : '拍一张'}
                </button>
                {expandedScene && (
                    <details className="mt-2 rounded-2xl border border-white/60 bg-white/35 px-3 py-2">
                        <summary className="cursor-pointer text-[10px] font-bold text-stone-500">AI 扩写后的画面</summary>
                        <p className="mt-1 whitespace-pre-wrap text-[11px] leading-relaxed text-stone-600">{expandedScene}</p>
                    </details>
                )}
            </GlassCard>

            <GlassCard className="p-4">
                <SectionTitle title="成片" hint={latest ? '刚拍好的这一张' : '还没有拍新的合影'} />
                {latest ? (
                    <div className="space-y-2">
                        <div className="overflow-hidden rounded-2xl border border-white/70 bg-white/40">
                            <TokenImg value={latest.ref} alt="情侣合影" className="w-full object-contain" />
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                            <button type="button" onClick={() => void savePhoto(latest.ref)} disabled={savingRef === latest.ref} className={`${SOFT_BUTTON} bg-white/75 text-stone-600`}>
                                <DownloadSimple size={13} weight="bold" /> {savingRef === latest.ref ? '保存中' : '保存照片'}
                            </button>
                            <button type="button" onClick={() => setLatest(null)} className={`${SOFT_BUTTON} bg-white/60 text-stone-500`}>
                                <ArrowsClockwise size={13} /> 收起
                            </button>
                        </div>
                        <details className="rounded-2xl border border-white/60 bg-white/35 px-3 py-2">
                            <summary className="cursor-pointer text-[10px] font-bold text-stone-500">生图提示词</summary>
                            <p className="mt-1 whitespace-pre-wrap text-[10px] leading-relaxed text-stone-500">{latest.prompt}</p>
                        </details>
                    </div>
                ) : photos.length ? (
                    <EmptyHint>从下面的合影里点一张，就可以在这里放大保存。</EmptyHint>
                ) : (
                    <EmptyHint>选好题材和穿搭后点「拍一张」，成片会出现在这里，也会存档到下方。</EmptyHint>
                )}
            </GlassCard>

            <GlassCard className="p-4">
                <SectionTitle title="合影存档" hint={`本机共 ${photos.length} 张`} />
                {photos.length === 0 ? (
                    <EmptyHint>拍过的合影会留在这里，只保存在本机。</EmptyHint>
                ) : (
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                        {photos.map(photo => (
                            <div key={photo.id} className="group relative overflow-hidden rounded-2xl border border-white/70 bg-white/40">
                                <button type="button" onClick={() => { setLatest({ ref: photo.ref, prompt: photo.prompt }); setExpandedScene(''); }} className="block w-full">
                                    <TokenImg value={photo.ref} alt="合影存档" className="aspect-square w-full object-cover" />
                                </button>
                                <div className="absolute inset-x-0 bottom-0 flex items-center justify-between bg-gradient-to-t from-black/55 to-transparent px-2 py-1.5">
                                    <span className="text-[9px] text-white/85">
                                        {new Date(photo.createdAt).toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' })}
                                    </span>
                                    <button
                                        type="button"
                                        onClick={() => void savePhoto(photo.ref)}
                                        disabled={savingRef === photo.ref}
                                        className="grid h-6 w-6 place-items-center rounded-full bg-white/80 text-stone-700"
                                        title="保存照片"
                                    >
                                        {savingRef === photo.ref ? <Check size={11} weight="bold" /> : <DownloadSimple size={11} weight="bold" />}
                                    </button>
                                </div>
                            </div>
                        ))}
                    </div>
                )}
                {photos.length > 0 && (
                    <div className="mt-2 flex items-center gap-1 text-[10px] text-stone-400">
                        <ImageSquare size={11} /> 点图片可放大，右下角按钮保存到设备
                    </div>
                )}
            </GlassCard>
        </div>
    );
};

export default PhotoStudio;
