import React, { useEffect, useState } from 'react';
import type { ImagePromptPreset } from '../../types';

interface ImagePromptPresetsProps {
    presets: ImagePromptPreset[];
    activeId?: string;
    disabled?: boolean;
    onChange: (presets: ImagePromptPreset[]) => void;
    /** 设为当前生效预设；传 undefined 表示不使用预设。 */
    onApply: (id: string | undefined) => void;
}

const createPreset = (presets: ImagePromptPreset[]): ImagePromptPreset => ({
    id: `preset-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    name: `预设 ${presets.length + 1}`,
    positive: '',
    negative: '',
});

/**
 * 系统设置 · 生图 API · 提示词预设管理。
 *
 * 只编辑 os_api_config.imageApi.promptPresets，不新建存储键；
 * 文本改动先留在设置页草稿里，点「保存生图 API」才落盘。
 */
export default function ImagePromptPresets({ presets, activeId, disabled, onChange, onApply }: ImagePromptPresetsProps) {
    const [selectedId, setSelectedId] = useState<string>(() => presets[0]?.id || '');

    // 预设被删除或从外部恢复时，选中项跟着落到仍然存在的第一条。
    useEffect(() => {
        if (!presets.length) {
            if (selectedId) setSelectedId('');
            return;
        }
        if (!presets.some(preset => preset.id === selectedId)) setSelectedId(presets[0].id);
    }, [presets, selectedId]);

    const selected = presets.find(preset => preset.id === selectedId);

    const updateSelected = (patch: Partial<ImagePromptPreset>) => {
        if (!selected) return;
        onChange(presets.map(preset => preset.id === selected.id ? { ...preset, ...patch } : preset));
    };

    const addPreset = () => {
        const next = createPreset(presets);
        onChange([...presets, next]);
        setSelectedId(next.id);
    };

    const removePreset = () => {
        if (!selected) return;
        onChange(presets.filter(preset => preset.id !== selected.id));
        if (activeId === selected.id) onApply(undefined);
    };

    return <div className="space-y-2.5">
        <div className="flex items-center justify-between gap-2">
            <div>
                <p className="text-[11px] font-bold text-slate-600">提示词预设</p>
                <p className="text-[9px] text-slate-400 mt-0.5">正向预设拼在每次生图最前排；可保存多套随时切换。</p>
            </div>
            <button type="button" onClick={addPreset} disabled={disabled}
                className="shrink-0 px-3 py-1.5 rounded-full bg-white border border-emerald-200 text-emerald-600 text-[11px] font-bold active:scale-95 transition-transform disabled:opacity-50">
                新建预设
            </button>
        </div>

        {presets.length === 0 ? <div className="rounded-2xl border border-dashed border-slate-200 bg-white/60 px-3 py-4 text-center text-[11px] text-slate-400">
            还没有预设。点「新建预设」写一套正向 / 反向提示词。
        </div> : <>
            <select value={selectedId} onChange={event => setSelectedId(event.target.value)} disabled={disabled}
                className="w-full bg-white/80 border border-slate-200/60 rounded-xl px-3 py-2 text-xs">
                {presets.map(preset => <option key={preset.id} value={preset.id}>
                    {preset.name}{preset.id === activeId ? '（生效中）' : ''}
                </option>)}
            </select>

            {selected && <>
                <div>
                    <label className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mb-1.5 block pl-1">预设名称</label>
                    <input value={selected.name} disabled={disabled}
                        onChange={event => updateSelected({ name: event.target.value })}
                        placeholder="例如：日常自拍"
                        className="w-full bg-white/50 border border-slate-200/60 rounded-xl px-4 py-2 text-sm focus:bg-white transition-all" />
                </div>
                <div>
                    <label className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mb-1.5 block pl-1">正向提示词（拼在最前排）</label>
                    <textarea value={selected.positive} disabled={disabled} rows={4}
                        onChange={event => updateSelected({ positive: event.target.value })}
                        placeholder="例如：电影感照片、柔和自然光、肤色真实…"
                        className="w-full bg-white/50 border border-slate-200/60 rounded-xl px-4 py-2.5 text-xs leading-relaxed resize-none focus:bg-white transition-all" />
                </div>
                <div>
                    <label className="text-[10px] font-bold text-slate-400 uppercase tracking-widest mb-1.5 block pl-1">反向提示词</label>
                    <textarea value={selected.negative} disabled={disabled} rows={3}
                        onChange={event => updateSelected({ negative: event.target.value })}
                        placeholder="例如：多余手指、文字水印、畸形…"
                        className="w-full bg-white/50 border border-slate-200/60 rounded-xl px-4 py-2.5 text-xs leading-relaxed resize-none focus:bg-white transition-all" />
                    <p className="mt-1 text-[9px] text-amber-600/90 leading-relaxed px-1">
                        OpenAI /images/generations 与 /images/edits 没有 negative_prompt 字段，反向词会以「避免出现：…」并入正向提示词；
                        只有 Stable Diffusion WebUI 会作为独立的 negative_prompt 发送。
                    </p>
                </div>
                <div className="flex items-center gap-2">
                    <button type="button" disabled={disabled} onClick={() => onApply(selected.id)}
                        className={`flex-1 py-2 rounded-2xl text-[11px] font-bold active:scale-95 transition-transform disabled:opacity-50 ${
                            activeId === selected.id
                                ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                : 'bg-emerald-500 text-white'
                        }`}>
                        {activeId === selected.id ? '当前已生效' : '应用当前预设'}
                    </button>
                    <button type="button" disabled={disabled} onClick={removePreset}
                        className="px-3 py-2 rounded-2xl text-[11px] font-bold text-slate-400 bg-white border border-slate-200 active:scale-95 transition-transform disabled:opacity-50">
                        删除
                    </button>
                </div>
            </>}
        </>}
    </div>;
}
