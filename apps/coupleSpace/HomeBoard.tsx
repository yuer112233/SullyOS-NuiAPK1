import React, { useEffect, useRef, useState } from 'react';
import { ArrowRight, CalendarBlank, Clock, MapPin, PencilSimple, Sparkle, Stamp } from '@phosphor-icons/react';
import { AppID } from '../../types';
import type { CharacterProfile, UserProfile } from '../../types';
import { useOS } from '../../context/OSContext';
import { useBlobRefUrl } from '../../utils/blobRef';
import {
    type CoupleSpaceData,
    type CoupleScheduleView,
    daysTogether,
    getCoupleScheduleView,
    readRecentUserRecord,
} from '../../utils/coupleSpace';
import { Avatar, Chip, EmptyHint, GlassCard, SectionTitle, SOFT_BUTTON } from './ui';

const QUICK_STATUS = ['在线', '在忙', '摸鱼中', '刚下班', '准备睡觉', '心情不错'];

export interface HomeBoardProps {
    char: CharacterProfile;
    user: UserProfile;
    data: CoupleSpaceData;
    mutate: (fn: (prev: CoupleSpaceData) => CoupleSpaceData) => void;
    onCustomize: () => void;
}

const HomeBoard: React.FC<HomeBoardProps> = ({ char, user, data, mutate, onCustomize }) => {
    const { addToast, openApp } = useOS();
    const bgUrl = useBlobRefUrl(data.background);
    const charName = data.charNickname || char.name;
    const userName = data.userNickname || user.name;
    const [schedule, setSchedule] = useState<CoupleScheduleView | null>(null);
    const [statusDraft, setStatusDraft] = useState(data.userStatus || '');
    const [editingStatus, setEditingStatus] = useState(false);
    const [reading, setReading] = useState(false);
    const statusRef = useRef<HTMLInputElement | null>(null);

    useEffect(() => { setStatusDraft(data.userStatus || ''); }, [data.userStatus]);

    useEffect(() => {
        let alive = true;
        const load = async () => {
            try {
                const view = await getCoupleScheduleView(char);
                if (alive) setSchedule(view);
            } catch {
                if (alive) setSchedule(null);
            }
        };
        void load();
        const timer = window.setInterval(() => { void load(); }, 60_000);
        return () => { alive = false; window.clearInterval(timer); };
    }, [char.id]);

    const applyStatus = (text: string) => {
        const value = text.trim();
        mutate(prev => ({ ...prev, userStatus: value || undefined, statusUpdatedAt: Date.now() }));
    };

    const saveStatus = () => {
        applyStatus(statusDraft);
        setEditingStatus(false);
        addToast('状态已更新', 'success');
    };

    const readRecent = async () => {
        setReading(true);
        try {
            const recent = await readRecentUserRecord(char.id);
            if (!recent) {
                addToast('最近还没有可读取的记录', 'info');
                return;
            }
            setStatusDraft(recent);
            setEditingStatus(true);
            window.setTimeout(() => statusRef.current?.focus(), 30);
        } finally {
            setReading(false);
        }
    };

    const day = daysTogether(data.startDate);
    const current = schedule?.current;
    const next = schedule?.next;

    return (
        <div className="space-y-4">
            {/* 主视觉看板 */}
            <div
                className="relative overflow-hidden rounded-[2rem] min-h-[250px] flex flex-col justify-between"
                style={{
                    background: bgUrl ? undefined : 'linear-gradient(135deg, #f9c9cd 0%, #f7e6c4 55%, #d9e7f5 100%)',
                    boxShadow: '0 20px 50px rgba(130, 70, 90, 0.18)',
                    border: '1px solid rgba(255,255,255,0.6)',
                }}
            >
                {bgUrl && (
                    <div
                        className="absolute inset-0 bg-cover bg-center"
                        style={{ backgroundImage: `url("${bgUrl}")` }}
                    />
                )}
                <div className="absolute inset-0 bg-gradient-to-t from-stone-900/55 via-stone-900/10 to-white/15" />
                <div className="relative flex items-start justify-between p-4">
                    <div className="flex flex-wrap items-center gap-1.5">
                        {data.secretCode && (
                            <span className="rounded-full bg-black/25 px-3 py-1 text-[10px] font-bold text-white/90 backdrop-blur-sm">
                                暗号 · {data.secretCode}
                            </span>
                        )}
                        {data.plaque && (
                            <span className="rounded-full bg-black/25 px-3 py-1 text-[10px] font-bold text-white/90 backdrop-blur-sm">
                                {data.plaque}
                            </span>
                        )}
                    </div>
                    <button
                        type="button"
                        onClick={onCustomize}
                        className="inline-flex items-center gap-1 rounded-full bg-white/80 px-3 py-1.5 text-[11px] font-bold text-stone-700 shadow-sm active:scale-95"
                    >
                        <PencilSimple size={12} weight="bold" />
                        空间定制
                    </button>
                </div>

                <div className="relative px-5 pb-5">
                    <div className="flex items-end justify-center gap-6">
                        <div className="flex flex-col items-center gap-2">
                            <Avatar value={data.charAvatar || char.avatar} fallback={charName} size={64} />
                            <span className="max-w-[110px] truncate text-xs font-bold text-white drop-shadow">{charName}</span>
                        </div>
                        <div className="mb-6 text-2xl drop-shadow-sm">💞</div>
                        <div className="flex flex-col items-center gap-2">
                            <Avatar value={data.userAvatar || user.avatar} fallback={userName} size={64} />
                            <span className="max-w-[110px] truncate text-xs font-bold text-white drop-shadow">{userName}</span>
                        </div>
                    </div>
                    <div className="mt-4 text-center">
                        <div className="text-[11px] font-bold tracking-[0.3em] text-white/80">相伴第</div>
                        <div className="text-4xl font-black leading-tight text-white drop-shadow">{day}</div>
                        <div className="text-[11px] font-bold tracking-[0.3em] text-white/80">天</div>
                        <div className="mt-1 text-[10px] text-white/70">起始于 {data.startDate}</div>
                    </div>
                </div>
            </div>

            {/* 集邮社快捷入口：复用情侣空间的日期与纪念日，不另建一套。 */}
            <button
                type="button"
                onClick={() => openApp(AppID.StampCollection)}
                className="flex w-full items-center gap-3 rounded-[1.6rem] border border-white/70 bg-gradient-to-r from-amber-50/90 via-rose-50/85 to-sky-50/80 px-4 py-3.5 text-left shadow-sm transition active:scale-[0.99]"
            >
                <span className="grid h-10 w-10 shrink-0 place-items-center rounded-2xl bg-amber-200/70 text-stone-700">
                    <Stamp size={20} weight="fill" />
                </span>
                <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1.5 text-sm font-black text-stone-800">
                        集邮社
                        <span className="rounded-full bg-rose-500/90 px-1.5 py-[1px] text-[8px] font-black tracking-wider text-white">NEW</span>
                    </span>
                    <span className="mt-0.5 block text-[10px] leading-relaxed text-stone-500">
                        把你们的日常、生日与纪念日做成会讲故事的邮票
                    </span>
                </span>
                <ArrowRight size={16} weight="bold" className="shrink-0 text-stone-400" />
            </button>

            {/* 双方实时状态 */}
            <div className="grid gap-3 md:grid-cols-2">
                <GlassCard className="p-4">
                    <SectionTitle
                        title={`${userName} 此刻`}
                        hint="可以手动写，也可以点快捷标签或读取近期记录"
                        action={
                            <button type="button" onClick={readRecent} disabled={reading} className={`${SOFT_BUTTON} bg-white/70 text-stone-600`}>
                                <Sparkle size={12} weight="fill" /> {reading ? '读取中' : '读取近期记录'}
                            </button>
                        }
                    />
                    {editingStatus ? (
                        <div className="space-y-2">
                            <input
                                ref={statusRef}
                                value={statusDraft}
                                onChange={event => setStatusDraft(event.target.value)}
                                onKeyDown={event => { if (event.key === 'Enter') saveStatus(); }}
                                maxLength={80}
                                placeholder="此刻在做什么、心情怎样"
                                className="w-full rounded-2xl border border-white/80 bg-white/70 px-3 py-2 text-sm text-stone-800 outline-none focus:border-rose-300"
                            />
                            <div className="flex items-center gap-2">
                                <button type="button" onClick={saveStatus} className={`${SOFT_BUTTON} bg-rose-500 text-white`}>保存</button>
                                <button type="button" onClick={() => setEditingStatus(false)} className={`${SOFT_BUTTON} bg-white/70 text-stone-500`}>取消</button>
                            </div>
                        </div>
                    ) : (
                        <button
                            type="button"
                            onClick={() => setEditingStatus(true)}
                            className="w-full rounded-2xl border border-white/70 bg-white/45 px-3 py-3 text-left text-sm text-stone-700 active:scale-[0.99]"
                        >
                            {data.userStatus || <span className="text-stone-400">还没写状态 · 点一下开始</span>}
                        </button>
                    )}
                    <div className="mt-3 flex flex-wrap gap-1.5">
                        {QUICK_STATUS.map(tag => (
                            <Chip
                                key={tag}
                                active={data.userStatus === tag}
                                onClick={() => { setStatusDraft(tag); applyStatus(tag); }}
                            >
                                {tag}
                            </Chip>
                        ))}
                    </div>
                    {!!data.statusUpdatedAt && (
                        <div className="mt-2 text-[10px] text-stone-400">
                            更新于 {new Date(data.statusUpdatedAt).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}
                        </div>
                    )}
                </GlassCard>

                <GlassCard className="p-4">
                    <SectionTitle
                        title={`${charName} 此刻`}
                        hint={schedule ? `按角色当地日历读取 · ${schedule.dateKey}` : '正在读取角色日程'}
                        action={
                            <button type="button" onClick={() => openApp(AppID.Schedule)} className={`${SOFT_BUTTON} bg-white/70 text-stone-600`}>
                                <CalendarBlank size={12} weight="fill" /> 日程表
                            </button>
                        }
                    />
                    {current ? (
                        <div className="rounded-2xl bg-white/50 border border-white/70 px-3.5 py-3">
                            <div className="flex items-start gap-2.5">
                                <span className="text-2xl leading-none">{current.emoji || '🕒'}</span>
                                <div className="min-w-0">
                                    <div className="text-sm font-bold text-stone-800">{current.activity}</div>
                                    {current.description && <div className="mt-0.5 text-xs leading-relaxed text-stone-600">{current.description}</div>}
                                    <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[10px] text-stone-500">
                                        <span className="inline-flex items-center gap-1"><Clock size={10} /> {current.startTime} 起</span>
                                        {current.location && <span className="inline-flex items-center gap-1"><MapPin size={10} /> {current.location}</span>}
                                    </div>
                                </div>
                            </div>
                        </div>
                    ) : (
                        <EmptyHint>
                            {schedule
                                ? '今天的日程还没写到这里，等角色生成后会自动出现。'
                                : '还没有读到角色今天的日程。先去日程表生成或确认今天的安排。'}
                        </EmptyHint>
                    )}
                    {next && (
                        <div className="mt-2 rounded-2xl border border-white/60 bg-white/35 px-3.5 py-2 text-[11px] text-stone-600">
                            下一项 · {next.startTime} {next.emoji || ''} {next.activity}
                            {next.location ? `（${next.location}）` : ''}
                        </div>
                    )}
                </GlassCard>
            </div>
        </div>
    );
};

export default HomeBoard;
