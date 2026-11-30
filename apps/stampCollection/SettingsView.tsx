import React, { useState } from 'react';
import { ArrowCounterClockwise, Coins, Drop, Palette, SlidersHorizontal, Sparkle } from '@phosphor-icons/react';
import {
    STAMP_ART_STYLES,
    STAMP_AUTOMATION_FIELDS,
    STAMP_ECONOMY_FIELDS,
    STAMP_TIMELINES,
    defaultStampSettings,
    type StampArtStyle,
    type StampAutomation,
    type StampEconomy,
    type StampSettings,
    type StampTimeline,
} from '../../utils/stampConfig';
import type { StampCollectionData } from '../../utils/stampCollection';
import { PaperCard, SectionHeading, SoftButton, StampChip } from './ui';

export interface SettingsViewProps {
    data: StampCollectionData;
    mutate: (fn: (prev: StampCollectionData) => StampCollectionData) => void;
    addToast: (message: string, type?: 'success' | 'error' | 'info') => void;
}

const SettingsView: React.FC<SettingsViewProps> = ({ data, mutate, addToast }) => {
    const settings = data.settings;
    const [resetArmed, setResetArmed] = useState(false);

    const update = (patch: (prev: StampSettings) => StampSettings) => {
        mutate(prev => ({ ...prev, settings: patch(prev.settings) }));
    };

    const setRules = (patch: Partial<StampSettings['rules']>) => update(prev => ({ ...prev, rules: { ...prev.rules, ...patch } }));
    const setAutomation = (key: keyof StampAutomation, value: boolean) =>
        update(prev => ({ ...prev, automation: { ...prev.automation, [key]: value } }));
    const setEconomy = (key: keyof StampEconomy, value: number) =>
        update(prev => ({ ...prev, economy: { ...prev.economy, [key]: value } }));

    return (
        <div className="space-y-4">
            <PaperCard className="p-4">
                <SectionHeading
                    eyebrow="POOL RULES"
                    title="卡池规则"
                    hint="这些设定会同时进入文案与画面提示词，不需要改代码。"
                    action={<SlidersHorizontal size={18} weight="fill" color="#a17b52" />}
                />

                <label className="mt-1 block text-[10px] font-black tracking-widest text-[#8a6c4f]">主题名</label>
                <input
                    value={settings.rules.themeName}
                    onChange={event => setRules({ themeName: event.target.value.slice(0, 30) })}
                    maxLength={30}
                    className="mt-1 w-full rounded-xl border border-[#d9c6a6] bg-[#fffdf7] px-3 py-2 text-[12px] font-bold text-[#4a3223] outline-none focus:border-[#a9744f]"
                    placeholder="例如：只此一册"
                />

                <label className="mt-3 block text-[10px] font-black tracking-widest text-[#8a6c4f]">世界观简述</label>
                <textarea
                    value={settings.rules.worldview}
                    onChange={event => setRules({ worldview: event.target.value.slice(0, 1200) })}
                    rows={4}
                    className="mt-1 w-full resize-none rounded-xl border border-[#d9c6a6] bg-[#fffdf7] px-3 py-2 text-[11px] leading-relaxed text-[#4a3223] outline-none focus:border-[#a9744f]"
                    placeholder="写清楚这个世界里你们是谁、在哪、靠什么维系关系。留空则由角色设定自行推断。"
                />

                <label className="mt-3 block text-[10px] font-black tracking-widest text-[#8a6c4f]">时间线</label>
                <div className="mt-1 flex flex-wrap gap-1.5">
                    {STAMP_TIMELINES.map(item => (
                        <StampChip
                            key={item.id}
                            active={settings.rules.timeline === item.id}
                            title={item.hint}
                            onClick={() => setRules({ timeline: item.id as StampTimeline })}
                        >
                            {item.label}
                        </StampChip>
                    ))}
                </div>
                {settings.rules.timeline === 'custom' && (
                    <input
                        value={settings.rules.timelineCustom}
                        onChange={event => setRules({ timelineCustom: event.target.value.slice(0, 300) })}
                        maxLength={300}
                        className="mt-2 w-full rounded-xl border border-[#d9c6a6] bg-[#fffdf7] px-3 py-2 text-[11px] text-[#4a3223] outline-none focus:border-[#a9744f]"
                        placeholder="例如：毕业那年的夏天，还没告白"
                    />
                )}

                <label className="mt-3 flex items-center gap-1.5 text-[10px] font-black tracking-widest text-[#8a6c4f]">
                    <Palette size={12} weight="fill" /> 卡面画风
                </label>
                <div className="mt-1.5 grid grid-cols-2 gap-1.5 sm:grid-cols-3">
                    {STAMP_ART_STYLES.map(style => {
                        const active = settings.rules.artStyle === style.id;
                        return (
                            <button
                                key={style.id}
                                type="button"
                                onClick={() => setRules({ artStyle: style.id as StampArtStyle })}
                                className={`flex items-center gap-2 rounded-xl border px-2.5 py-2 text-left transition ${
                                    active ? 'border-[#8a5a3b] bg-[#fff7e6]' : 'border-[#e0cfb2] bg-[#fffaf0]/70'
                                }`}
                            >
                                <span className="h-4 w-4 shrink-0 rounded-full border border-white/70" style={{ background: style.swatch }} />
                                <span className="text-[11px] font-black text-[#4a3223]">{style.label}</span>
                            </button>
                        );
                    })}
                </div>
                <p className="mt-1.5 text-[9px] leading-relaxed text-[#a2805e]">
                    {STAMP_ART_STYLES.find(item => item.id === settings.rules.artStyle)?.prompt}
                </p>
            </PaperCard>

            <PaperCard className="p-4">
                <SectionHeading eyebrow="AUTOMATION" title="自动化" hint="开关即时生效，写进配置，不写死在组件里。" />
                <div className="space-y-1.5">
                    {STAMP_AUTOMATION_FIELDS.map(field => (
                        <button
                            key={field.key}
                            type="button"
                            onClick={() => setAutomation(field.key, !settings.automation[field.key])}
                            className="flex w-full items-center justify-between gap-3 rounded-xl px-1 py-1.5 text-left transition hover:bg-[#f7ecd5]/60"
                        >
                            <span className="min-w-0">
                                <span className="block text-[11px] font-black text-[#4a3223]">{field.label}</span>
                                <span className="block text-[9px] leading-relaxed text-[#a2805e]">{field.hint}</span>
                            </span>
                            <span
                                className={`relative h-5 w-9 shrink-0 rounded-full transition ${
                                    settings.automation[field.key] ? 'bg-[#8a5a3b]' : 'bg-[#d6c3a4]'
                                }`}
                            >
                                <span
                                    className={`absolute top-0.5 h-4 w-4 rounded-full bg-[#fffaf0] shadow transition ${
                                        settings.automation[field.key] ? 'left-[18px]' : 'left-0.5'
                                    }`}
                                />
                            </span>
                        </button>
                    ))}
                </div>
            </PaperCard>

            <PaperCard className="p-4">
                <SectionHeading
                    eyebrow="ECONOMY"
                    title="邮资与印泥"
                    hint="产出与消耗都在这张表里，改完立刻按新数值结算。"
                    action={<Coins size={18} weight="fill" color="#a17b52" />}
                />
                <div className="space-y-1.5">
                    {STAMP_ECONOMY_FIELDS.map(field => (
                        <div key={field.key} className="flex items-center justify-between gap-2 rounded-xl px-1 py-1">
                            <div className="min-w-0">
                                <div className="text-[11px] font-black text-[#4a3223]">{field.label}</div>
                                <div className="text-[9px] text-[#a2805e]">{field.hint}</div>
                            </div>
                            <div className="flex shrink-0 items-center gap-1">
                                <span className="text-[#a2805e]">
                                    {field.unit === 'inkpad' ? <Drop size={11} weight="fill" /> : <Coins size={11} weight="fill" />}
                                </span>
                                <input
                                    type="number"
                                    min={field.min}
                                    max={field.max}
                                    value={settings.economy[field.key]}
                                    onChange={event => {
                                        const next = Number(event.target.value);
                                        if (!Number.isFinite(next)) return;
                                        setEconomy(field.key, Math.max(field.min, Math.min(field.max, Math.round(next))));
                                    }}
                                    className="w-16 rounded-lg border border-[#d9c6a6] bg-[#fffdf7] px-2 py-1 text-right text-[11px] font-black text-[#4a3223] outline-none focus:border-[#a9744f]"
                                />
                            </div>
                        </div>
                    ))}
                </div>
                <p className="mt-2 flex items-start gap-1 text-[9px] leading-relaxed text-[#a2805e]">
                    <Sparkle size={11} className="mt-[1px] shrink-0" />
                    聊天发言、空间打卡、收到信件、交换日记这些动作已经预留了上报入口，数值统一读这里。
                </p>
            </PaperCard>

            <PaperCard className="p-4">
                <SectionHeading eyebrow="RESET" title="恢复默认" hint="只重置规则、开关与数值，不碰已收藏的邮票。" />
                {resetArmed ? (
                    <div className="grid grid-cols-2 gap-2">
                        <SoftButton onClick={() => setResetArmed(false)}>再想想</SoftButton>
                        <SoftButton
                            tone="ink"
                            onClick={() => {
                                mutate(prev => ({ ...prev, settings: defaultStampSettings() }));
                                setResetArmed(false);
                                addToast('已恢复默认配置', 'success');
                            }}
                        >
                            确认恢复
                        </SoftButton>
                    </div>
                ) : (
                    <SoftButton onClick={() => setResetArmed(true)}>
                        <ArrowCounterClockwise size={12} weight="bold" /> 恢复默认配置
                    </SoftButton>
                )}
            </PaperCard>
        </div>
    );
};

export default SettingsView;
