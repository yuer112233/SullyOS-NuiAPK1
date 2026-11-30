import React, {useEffect, useRef, useState} from 'react';
import {CaretLeft, CaretRight, X, MagnifyingGlassPlus, MagnifyingGlassMinus, ImageSquare} from '@phosphor-icons/react';
import {useLocalBackHandler} from '../hooks/useLocalBackHandler';
import type {FriendFeedImage} from '../utils/friendFeedSource';
import {getProxyWorkerUrl, PROXY_WORKER_CHANGED_EVENT} from '../utils/proxyWorker';
import './friendFeedImages.css';
import {isFriendImage, isLocalFriendImage} from '../utils/friendFeedImages';
import {useBlobRefUrl} from '../utils/blobRef';
import FriendFeedImageCards from './FriendFeedImageCards';
import type {FriendImageCard} from '../utils/friendFeedImages';

function Photo({image, full = false, alt}: {image: FriendFeedImage; full?: boolean; alt: string}) {
    const [failed, setFailed] = useState(0), [proxy,setProxy] = useState(getProxyWorkerUrl);
    useEffect(() => {const changed=()=>{setProxy(getProxyWorkerUrl());setFailed(0);};
        const storage=(e:StorageEvent)=>{if(e.key==='sully_proxy_worker_url_v1'||e.key===null)changed();};
        window.addEventListener(PROXY_WORKER_CHANGED_EVENT,changed);window.addEventListener('storage',storage);
        return()=>{window.removeEventListener(PROXY_WORKER_CHANGED_EVENT,changed);window.removeEventListener('storage',storage);};},[]);
    const original = full && failed < 2 ? image.url : image.thumbnail;
    const local = isLocalFriendImage(original);
    const localUrl = useBlobRefUrl(local ? original : undefined);
    const src = local ? localUrl : failed === 0 ? original : proxy.replace(/\/+$/,'')+'/weibo-image?url='+encodeURIComponent(original);
    if (failed >= 3) return <span className="ff-photo-unavailable"><ImageSquare size={24}/>图片暂时无法加载
        {full && !local && <a href={image.url} target="_blank" rel="noopener noreferrer">查看原图 ↗</a>}</span>;
    return <img src={src} alt={alt} loading={full ? 'eager' : 'lazy'} decoding="async" referrerPolicy="no-referrer"
        onError={() => setFailed(n => local ? 3 : n === 0 ? 1 : full && n === 1 && image.url !== image.thumbnail ? 2 : 3)}/>;
}

function Viewer({images, captions, initial, onClose, onEdit}: {images: FriendFeedImage[]; captions?: string[]; initial: number; onClose: () => void; onEdit?: (index: number) => void}) {
    const [index, setIndex] = useState(initial), [zoom, setZoom] = useState(false);
    const dialog = useRef<HTMLDialogElement>(null);
    const move = (step: number) => {setIndex(n => (n + step + images.length) % images.length); setZoom(false);};
    useLocalBackHandler(() => {onClose(); return true;}, 100);
    useEffect(() => {
        const previous = document.activeElement as HTMLElement | null;
        const element = dialog.current!; element.showModal();
        return () => {element.close(); previous?.focus();};
    }, []);
    return <dialog ref={dialog} className="ff-photo-viewer" aria-label="动态配图预览" onCancel={e => {e.preventDefault(); onClose();}}
        onClick={e => {if (e.target === e.currentTarget) onClose();}}
        onKeyDown={e => {if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {e.preventDefault(); move(e.key === 'ArrowLeft' ? -1 : 1);}}}>
        <header><button type="button" onClick={onClose} aria-label="关闭配图预览" autoFocus><X size={24}/></button>
            <span aria-live="polite">{index + 1} / {images.length}</span>
            <button type="button" onClick={() => setZoom(v => !v)} aria-label={zoom ? '缩小配图' : '放大配图'}>
                {zoom ? <MagnifyingGlassMinus size={23}/> : <MagnifyingGlassPlus size={23}/>}</button></header>
        <div className={`ff-photo-stage${zoom ? ' is-zoomed' : ''}`} key={`${index}:${zoom}`}>
            <Photo key={images[index].url} image={images[index]} full alt={`动态配图 ${index + 1}`}/>
        </div>
        {!!captions?.[index] && <p className="ff-photo-caption-full">{captions[index]}</p>}
        {onEdit && <button type="button" className="ff-photo-edit-entry" onClick={() => {onClose(); onEdit(index);}}>编辑描述并重绘</button>}
        {images.length > 1 && <footer><button type="button" aria-label="上一张配图" onClick={() => move(-1)}><CaretLeft size={22}/></button>
            <span>查看完整配图</span><button type="button" aria-label="下一张配图" onClick={() => move(1)}><CaretRight size={22}/></button></footer>}
    </dialog>;
}

export default function FriendFeedImages({images, imageCards, previewLimit = 9, carousel = false, onRegenerateImage, onGenerateImage}: {images: FriendFeedImage[]; imageCards?:FriendImageCard[]; previewLimit?: 4 | 9; carousel?: boolean; onRegenerateImage?: (index: number, prompt?: string) => Promise<void>; onGenerateImage?: (index: number) => Promise<unknown>}) {
    const [opened, setOpened] = useState<number | null>(null);
    const [editIndex, setEditIndex] = useState<number | null>(null);
    const [promptDraft, setPromptDraft] = useState('');
    const [saving, setSaving] = useState(false);
    const [editError, setEditError] = useState('');
    const [generateIndex, setGenerateIndex] = useState<number | null>(null);
    const [generateError, setGenerateError] = useState('');
    const [slide, setSlide] = useState(0), strip = useRef<HTMLDivElement>(null);
    const pressTimer = useRef<number | null>(null), longPressed = useRef(false);
    const safe = images.filter(isFriendImage).slice(0,18);
    /** 把一张文字卡交给外层生图；成功后父级数据刷新，这里会自然切到图片网格。 */
    const generateCard = async (index: number) => {
        if (!onGenerateImage || generateIndex !== null) return;
        setGenerateIndex(index);
        setGenerateError('');
        try { await onGenerateImage(index); }
        catch (error: any) { setGenerateError(error?.message || '生成失败，请稍后再试'); }
        finally { setGenerateIndex(null); }
    };
    if (!safe.length) return <FriendFeedImageCards cards={imageCards} onGenerate={onGenerateImage ? generateCard : undefined}
        generatingIndex={generateIndex} busy={generateIndex !== null} error={generateError}/>;
    // 生成图带 cardIndex 时按映射取文字卡；旧数据没有映射时，数量一致才按下标配对。
    const cardAt = (imageIndex: number) => {
        const image = safe[imageIndex];
        const cardIndex = typeof image?.cardIndex === 'number'
            ? image.cardIndex
            : (imageCards?.length === safe.length ? imageIndex : -1);
        return cardIndex >= 0 ? imageCards?.[cardIndex] : undefined;
    };
    const openEditor = (index: number) => {
        const card = cardAt(index);
        if (!onRegenerateImage || !card?.description?.trim()) return;
        setEditIndex(index);
        setPromptDraft(card.description.trim());
        setEditError('');
    };
    const clearPress = () => {if (pressTimer.current !== null) {window.clearTimeout(pressTimer.current); pressTimer.current = null;}};
    const startPress = (index: number) => {
        if (!onRegenerateImage || !cardAt(index)?.description?.trim()) return;
        longPressed.current = false;
        clearPress();
        pressTimer.current = window.setTimeout(() => {longPressed.current = true; openEditor(index);}, 550);
    };
    const confirmRedraw = async () => {
        if (!onRegenerateImage || editIndex === null) return;
        const prompt = promptDraft.trim();
        if (!prompt) {setEditError('描述不能为空'); return;}
        setSaving(true); setEditError('');
        try { await onRegenerateImage(editIndex, prompt); setEditIndex(null); }
        catch (error: any) { setEditError(error?.message || '重绘失败，请稍后再试'); }
        finally { setSaving(false); }
    };
    const captions = safe.map((_, i) => cardAt(i)?.caption?.trim() || '');
    const limit = carousel ? safe.length : previewLimit;
    return <><div ref={strip} className={`ff-photo-grid${carousel ? ' ff-photo-carousel' : ''}`} data-count={Math.min(safe.length,limit)} aria-label="动态配图"
        onScroll={carousel ? e => setSlide(Math.max(0, Math.min(safe.length - 1, Math.round(e.currentTarget.scrollLeft / Math.max(1, e.currentTarget.clientWidth))))) : undefined}>
        {safe.slice(0,limit).map((image, i) => <button type="button" key={`${i}:${image.url}`} aria-label={`查看配图 ${i + 1}，共 ${safe.length} 张`}
            onPointerDown={() => startPress(i)}
            onPointerUp={clearPress} onPointerCancel={clearPress} onPointerLeave={clearPress}
            onContextMenu={event => {if (onRegenerateImage && cardAt(i)?.description?.trim()) {event.preventDefault(); openEditor(i);}}}
            onClick={() => {if (longPressed.current) {longPressed.current = false; return;} setOpened(i);}}><Photo image={image} alt={captions[i] || `动态配图 ${i + 1}`}/>
            {!!captions[i] && <span className="ff-photo-caption">{captions[i]}</span>}
            {i === limit-1 && safe.length > limit && <span className="ff-photo-extra">+{safe.length - limit}</span>}</button>)}
    </div>
    {carousel && safe.length > 1 && <div className="ff-carousel-controls"><button type="button" aria-label="轮播上一张" disabled={slide === 0}
        onClick={() => strip.current?.scrollTo({left: (slide - 1) * strip.current.clientWidth})}><CaretLeft size={16}/></button><span>{slide + 1} / {safe.length} · 左右滑动</span>
        <button type="button" aria-label="轮播下一张" disabled={slide >= safe.length - 1} onClick={() => strip.current?.scrollTo({left: (slide + 1) * strip.current.clientWidth})}><CaretRight size={16}/></button></div>}
    {opened !== null && <Viewer images={safe} captions={captions} initial={Math.min(opened,safe.length-1)} onClose={() => setOpened(null)}
        onEdit={onRegenerateImage && cardAt(opened)?.description?.trim() ? openEditor : undefined}/>}
    {editIndex !== null && <div className="ff-photo-edit-backdrop" onClick={() => {if (!saving) setEditIndex(null);}}>
        <div className="ff-photo-edit" role="dialog" aria-modal="true" aria-label="编辑配图描述" onClick={event => event.stopPropagation()}>
            <h3>编辑配图描述</h3>
            <p>第 {editIndex + 1} 张图 · 只重绘这张，不动正文和其他配图。</p>
            <textarea value={promptDraft} rows={6} maxLength={600} disabled={saving} autoFocus
                onChange={event => setPromptDraft(event.target.value)} placeholder="描述构图、主体、光线和可见细节…"/>
            {editError && <p className="ff-photo-edit-error" role="alert">{editError}</p>}
            <div className="ff-photo-edit-actions">
                <button type="button" disabled={saving} onClick={() => setEditIndex(null)}>取消</button>
                <button type="button" className="is-primary" disabled={saving} onClick={() => void confirmRedraw()}>{saving ? '重绘中…' : '确认重绘'}</button>
            </div>
        </div>
    </div>}</>;
}
