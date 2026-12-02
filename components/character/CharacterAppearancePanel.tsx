import React, { useRef, useState } from 'react';
import type { CharacterAppearanceConfig, ImageApiProtocol } from '../../types';
import { migrateDataUrlToRef } from '../../utils/blobRef';
import { processImage } from '../../utils/file';
import { imageProtocolSupportsReference } from '../../utils/apiConfigNormalize';
import {
    APPEARANCE_REFERENCE_LIMIT,
    APPEARANCE_STYLE_PRESETS,
    normalizeCharacterAppearance,
} from '../../utils/characterAppearance';
import TokenImg from '../os/TokenImg';

/**
 * 神经链接 · 角色设定「外貌 · 发自拍用」。
 *
 * 所有文本都是用户可编辑的空白输入框（只给 placeholder 示例，不写死任何人设）；
 * 图片上传后转成 blobref 令牌，跟随角色档案与完整备份走，不把 base64 常驻在档案里。
 * 参考图外链只是用户自己填的 URL，不在本地存图；发起垫图请求时会原样发给生图接口。
 */
export default function CharacterAppearancePanel({ value, onSave, protocol }: {
    value?: CharacterAppearanceConfig;
    onSave: (next: CharacterAppearanceConfig) => void;
    /** 当前系统生图协议，只用来提示「这套图会不会真的被送进模型」。 */
    protocol?: ImageApiProtocol;
}) {
    const [draft, setDraft] = useState<CharacterAppearanceConfig>(() => normalizeCharacterAppearance(value));
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const faceInput = useRef<HTMLInputElement>(null);
    const referenceInput = useRef<HTMLInputElement>(null);
    const patch = (next: Partial<CharacterAppearanceConfig>) => setDraft(prev => ({ ...prev, ...next }));
    const references = draft.referenceImages || [];
    const supportsReference = imageProtocolSupportsReference(protocol);

    const toRef = async (file: File) => migrateDataUrlToRef(await processImage(file, { maxWidth: 1280, quality: 0.85 }));

    const handleFace = async (event: React.ChangeEvent<HTMLInputElement>) => {
        const file = event.target.files?.[0];
        event.target.value = '';
        if (!file) return;
        setBusy(true);
        try {
            patch({ faceImage: await toRef(file) });
        } finally {
            setBusy(false);
        }
    };

    const handleReferences = async (event: React.ChangeEvent<HTMLInputElement>) => {
        const files = Array.from(event.target.files || []).slice(0, Math.max(0, APPEARANCE_REFERENCE_LIMIT - references.length));
        event.target.value = '';
        if (!files.length) return;
        setBusy(true);
        try {
            const added: string[] = [];
            for (const file of files) added.push(await toRef(file));
            patch({ referenceImages: [...references, ...added].slice(0, APPEARANCE_REFERENCE_LIMIT) });
        } finally {
            setBusy(false);
        }
    };

    const save = () => {
        const url = (draft.referenceUrl || '').trim();
        if (url && !/^https?:\/\/\S+$/i.test(url)) {
            setError('参考图外链只接受 http:// 或 https:// 开头的图片地址');
            return;
        }
        setError(null);
        onSave(normalizeCharacterAppearance({ ...draft, referenceUrl: url }));
    };

    return <div className="bg-white rounded-3xl p-4 shadow-sm border border-slate-100 space-y-4">
        <div className="flex items-start justify-between gap-3">
            <div>
                <p className="text-xs font-bold text-slate-700">外貌 · 发自拍用</p>
                <p className="text-[10px] text-slate-400 mt-0.5">锁脸相片与提示词只在生图时读取，不参与日常对话。</p>
            </div>
            <button type="button" onClick={save} disabled={busy}
                className="shrink-0 px-4 py-1.5 rounded-full bg-primary text-white text-xs font-bold shadow-sm active:scale-95 transition-transform disabled:opacity-50">
                保存
            </button>
        </div>

        <input ref={faceInput} type="file" accept="image/*" className="hidden" onChange={handleFace} />
        <input ref={referenceInput} type="file" accept="image/*" multiple className="hidden" onChange={handleReferences} />

        <div>
            <p className="text-[10px] font-bold text-slate-400 tracking-widest mb-2">唯一主脸 · 锁脸相片</p>
            <div className="flex items-center gap-3">
                <button type="button" onClick={() => faceInput.current?.click()} disabled={busy}
                    className="relative w-20 h-20 rounded-2xl overflow-hidden border border-dashed border-slate-200 bg-slate-50 flex items-center justify-center text-slate-300 active:scale-95 transition-transform disabled:opacity-50">
                    {draft.faceImage
                        ? <TokenImg value={draft.faceImage} className="w-full h-full object-cover" alt="锁脸相片" />
                        : <span className="text-xl">＋</span>}
                </button>
                <div className="space-y-1.5 text-[11px]">
                    <button type="button" onClick={() => faceInput.current?.click()} disabled={busy}
                        className="block text-primary font-bold disabled:opacity-40">{draft.faceImage ? '更换相片' : '上传相片'}</button>
                    {draft.faceImage && <button type="button" onClick={() => patch({ faceImage: undefined })} disabled={busy}
                        className="block text-slate-400 font-bold disabled:opacity-40">删除</button>}
                </div>
            </div>
        </div>

        <div>
            <p className="text-[10px] font-bold text-slate-400 tracking-widest mb-2">参考图扩展 · 最多 {APPEARANCE_REFERENCE_LIMIT} 张</p>
            <div className="flex items-center gap-2 flex-wrap">
                {references.map((image, index) => <div key={`${image}-${index}`} className="relative">
                    <div className="w-16 h-16 rounded-2xl overflow-hidden border border-slate-200 bg-slate-50">
                        <TokenImg value={image} className="w-full h-full object-cover" alt={`参考图 ${index + 1}`} />
                    </div>
                    <button type="button" disabled={busy}
                        onClick={() => patch({ referenceImages: references.filter((_, i) => i !== index) })}
                        className="absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full bg-white border border-slate-200 text-slate-400 text-[10px] shadow-sm active:scale-90 disabled:opacity-40"
                        aria-label={`删除参考图 ${index + 1}`}>✕</button>
                </div>)}
                {references.length < APPEARANCE_REFERENCE_LIMIT && <button type="button" onClick={() => referenceInput.current?.click()} disabled={busy}
                    className="w-16 h-16 rounded-2xl border border-dashed border-slate-200 bg-slate-50 text-slate-300 text-lg active:scale-95 transition-transform disabled:opacity-50">＋</button>}
            </div>
        </div>

        <div>
            <p className="text-[10px] font-bold text-slate-400 tracking-widest mb-2">参考图外链（Image URL）</p>
            <input value={draft.referenceUrl || ''} onChange={e => { patch({ referenceUrl: e.target.value }); setError(null); }}
                placeholder="https://图床.example.com/face.png"
                spellCheck={false}
                className="w-full bg-slate-50 rounded-2xl px-3 py-2.5 text-xs text-slate-700 font-mono outline-none focus:ring-1 focus:ring-primary/20" />
            {error && <p className="mt-1 text-[10px] text-red-500 leading-relaxed">{error}</p>}
            <p className="mt-1.5 text-[10px] text-slate-400 leading-relaxed">
                只接受 http/https 图片地址。外链与本机锁脸照同时存在时，<span className="font-bold text-slate-500">优先使用外链</span>，其次锁脸照，最后扩展参考图。
            </p>
            <p className="mt-1 text-[10px] text-amber-600/90 leading-relaxed">
                隐私提示：外链会随生图请求发送给生图服务商及其图床；本机上传的照片只在垫图协议下才会发送。
            </p>
            {!supportsReference && (
                <p className="mt-1.5 text-[10px] text-amber-700 bg-amber-50 border border-amber-200 rounded-xl px-2.5 py-2 leading-relaxed">
                    当前生图协议是纯文生图（OpenAI /images/generations），参考图与锁脸照不会进入请求，只会拼接文本描述。
                    需要垫图请在「设置 → API 配置 → 生图 API」把协议切到 images/edits 或 Stable Diffusion WebUI。
                </p>
            )}
        </div>

        <div>
            <p className="text-[10px] font-bold text-slate-400 tracking-widest mb-2">渲染风格</p>
            <div className="flex flex-wrap gap-2">
                {APPEARANCE_STYLE_PRESETS.map(style => <button key={style} type="button"
                    onClick={() => patch({ style: draft.style === style ? undefined : style })}
                    className={`px-3 py-1.5 rounded-full text-[11px] font-bold border transition-colors active:scale-95 ${
                        draft.style === style
                            ? 'bg-primary text-white border-primary shadow-sm shadow-primary/20'
                            : 'bg-white text-slate-500 border-slate-200'
                    }`}>
                    {style}
                </button>)}
            </div>
        </div>

        <label className="block text-[10px] font-bold text-slate-400 tracking-widest">面部特征与质感
            <textarea value={draft.faceFeatures || ''} onChange={e => patch({ faceFeatures: e.target.value })} rows={3}
                placeholder="描述发型、五官、眼神、肤色质感等..."
                className="mt-1.5 w-full bg-slate-50 rounded-2xl px-3 py-2.5 text-xs text-slate-700 font-normal tracking-normal resize-none outline-none focus:ring-1 focus:ring-primary/20" />
        </label>

        <label className="block text-[10px] font-bold text-slate-400 tracking-widest">身材特征
            <textarea value={draft.bodyFeatures || ''} onChange={e => patch({ bodyFeatures: e.target.value })} rows={2}
                placeholder="身材比例、体型特征等"
                className="mt-1.5 w-full bg-slate-50 rounded-2xl px-3 py-2.5 text-xs text-slate-700 font-normal tracking-normal resize-none outline-none focus:ring-1 focus:ring-primary/20" />
        </label>

        <label className="block text-[10px] font-bold text-slate-400 tracking-widest">固定着装
            <textarea value={draft.outfit || ''} onChange={e => patch({ outfit: e.target.value })} rows={2}
                placeholder="日常服装风格、材质、禁止穿戴的元素等"
                className="mt-1.5 w-full bg-slate-50 rounded-2xl px-3 py-2.5 text-xs text-slate-700 font-normal tracking-normal resize-none outline-none focus:ring-1 focus:ring-primary/20" />
        </label>

        <label className="block text-[10px] font-bold text-slate-400 tracking-widest">随身携带物品
            <input value={draft.accessories || ''} onChange={e => patch({ accessories: e.target.value })}
                placeholder="常带的道具、饰品等"
                className="mt-1.5 w-full bg-slate-50 rounded-2xl px-3 py-2.5 text-xs text-slate-700 font-normal tracking-normal outline-none focus:ring-1 focus:ring-primary/20" />
        </label>
    </div>;
}
