import { describe, expect, it } from 'vitest';
import type { CharacterProfile, FateSpreadEvent } from '../types';
import { FATE_FACTORS, FATE_FACTOR_COUNT, FATE_THEMES } from './fateSpreadLexicon';
import {
    buildFateSpreadInjectionText,
    canAutoDrawFateSpread,
    drawFateSpread,
    drawFateActorMode,
    FATE_FACTOR_DAILY_LIMIT,
    fateDateKey,
    fateEventStatus,
    findRunningFateEvent,
    formatFateClock,
    isFateSpreadOn,
    planFateWindow,
    resolveFateSpreadConfig,
    FATE_MAX_DAILY_CAP,
} from './fateSpread';

/** 可复现的伪随机数，避免统计类断言在 CI 上抖。 */
function seeded(seed: number): () => number {
    let state = seed >>> 0;
    return () => {
        state = (state * 1664525 + 1013904223) >>> 0;
        return state / 0x100000000;
    };
}

function makeEvent(patch: Partial<FateSpreadEvent> & Pick<FateSpreadEvent, 'id' | 'themeId' | 'date'>): FateSpreadEvent {
    const startAt = patch.startAt ?? 1_800_000_000_000;
    return {
        charId: 'c1',
        startAt,
        endAt: startAt + 60 * 60 * 1000,
        themeName: FATE_THEMES.find(t => t.id === patch.themeId)?.name || '测试主题',
        title: '标题',
        location: '地点',
        innerOs: '心里话',
        description: '描述',
        draw: {
            themeId: patch.themeId,
            themeName: '测试主题',
            field: { id: 'field:窗口期', name: '窗口期', tag: '节奏', slot: 'field' },
            heart: { id: 'heart:迟疑', name: '迟疑', tag: '情绪', slot: 'heart' },
            momentum: { id: 'momentum:收敛', name: '收敛', tag: '节奏', slot: 'momentum' },
            actors: 'free',
        },
        createdAt: startAt,
        source: 'auto',
        ...patch,
    };
}

describe('命运牌阵 · 词库', () => {
    it('至少有 300 个抽象因子，且同池 id 不重复', () => {
        expect(FATE_FACTOR_COUNT).toBeGreaterThanOrEqual(300);
        for (const pool of ['field', 'heart', 'momentum'] as const) {
            const ids = FATE_FACTORS[pool].map(f => f.id);
            expect(new Set(ids).size).toBe(ids.length);
            expect(ids.length).toBeGreaterThan(90);
        }
    });

    it('有 6 个命运主题方向，id 不重复', () => {
        expect(FATE_THEMES).toHaveLength(6);
        expect(new Set(FATE_THEMES.map(t => t.id)).size).toBe(6);
    });
});

describe('命运牌阵 · 抽牌', () => {
    it('一次抽牌给出主题与三张不同池的因子', () => {
        const draw = drawFateSpread({ todayKey: '2026-11-28', random: seeded(7) });
        expect(FATE_THEMES.some(t => t.id === draw.themeId)).toBe(true);
        expect(draw.field.slot).toBe('field');
        expect(draw.heart.slot).toBe('heart');
        expect(draw.momentum.slot).toBe('momentum');
        expect(new Set([draw.field.id, draw.heart.id, draw.momentum.id]).size).toBe(3);
        expect(['free', 'familiar', 'stranger', 'solo']).toContain(draw.actors);
    });

    it('人物权重接近 45 / 25 / 20 / 10', () => {
        const random = seeded(99);
        const counts = { free: 0, familiar: 0, stranger: 0, solo: 0 };
        const total = 8000;
        for (let i = 0; i < total; i++) counts[drawFateActorMode(random)] += 1;
        expect(counts.free / total).toBeCloseTo(0.45, 1);
        expect(counts.familiar / total).toBeCloseTo(0.25, 1);
        expect(counts.stranger / total).toBeCloseTo(0.20, 1);
        expect(counts.solo / total).toBeCloseTo(0.10, 1);
    });

    it('当日已出现两次的因子不会再被抽到', () => {
        const repeated = 'field:窗口期';
        const today = '2026-11-28';
        const events = [
            makeEvent({
                id: 'e1', themeId: 'duty', date: today,
                draw: {
                    themeId: 'duty', themeName: '事业与职责', actors: 'free',
                    field: { id: repeated, name: '窗口期', tag: '节奏', slot: 'field' },
                    heart: { id: 'heart:迟疑', name: '迟疑', tag: '情绪', slot: 'heart' },
                    momentum: { id: 'momentum:收敛', name: '收敛', tag: '节奏', slot: 'momentum' },
                },
            }),
            makeEvent({
                id: 'e2', themeId: 'duty', date: today,
                draw: {
                    themeId: 'duty', themeName: '事业与职责', actors: 'free',
                    field: { id: repeated, name: '窗口期', tag: '节奏', slot: 'field' },
                    heart: { id: 'heart:克制', name: '克制', tag: '情绪', slot: 'heart' },
                    momentum: { id: 'momentum:回潮', name: '回潮', tag: '转折', slot: 'momentum' },
                },
            }),
        ];
        for (let seed = 1; seed <= 200; seed++) {
            const draw = drawFateSpread({ todayKey: today, recentEvents: events, random: seeded(seed) });
            expect(draw.field.id).not.toBe(repeated);
        }
        expect(FATE_FACTOR_DAILY_LIMIT).toBe(2);
    });

    it('近 7 天反复出现的主题会被降权', () => {
        const now = Date.UTC(2026, 10, 28, 4, 0, 0);
        const today = '2026-11-28';
        const repeatedTheme = 'duty';
        const events = Array.from({ length: 8 }, (_, i) => makeEvent({
            id: `r${i}`, themeId: repeatedTheme, date: '2026-11-27',
            startAt: now - (i + 1) * 3 * 60 * 60 * 1000,
            endAt: now - (i + 1) * 3 * 60 * 60 * 1000 + 60 * 60 * 1000,
        }));
        const random = seeded(2026);
        let repeated = 0;
        const runs = 3000;
        for (let i = 0; i < runs; i++) {
            const draw = drawFateSpread({ todayKey: today, recentEvents: events, now, random });
            if (draw.themeId === repeatedTheme) repeated += 1;
        }
        // 不降权时应接近 1/6；降权后应明显更低。
        expect(repeated / runs).toBeLessThan(0.12);
    });

    it('时间窗落在 30–120 分钟之间，且起点对齐整分钟', () => {
        const random = seeded(31);
        for (let i = 0; i < 500; i++) {
            const now = 1_800_000_000_000 + i * 60_000;
            const { startAt, endAt } = planFateWindow(now, random);
            const minutes = (endAt - startAt) / 60000;
            expect(minutes).toBeGreaterThanOrEqual(30);
            expect(minutes).toBeLessThanOrEqual(120);
            expect(startAt % 60000).toBe(0);
        }
    });
});

describe('命运牌阵 · 配置与风控', () => {
    const char = { fateSpreadConfig: { enabled: true, autoDraw: true, dailyCap: 12 } } as CharacterProfile;

    it('未开启时默认关闭，关闭时不抽牌', () => {
        expect(isFateSpreadOn(null)).toBe(false);
        expect(isFateSpreadOn({ fateSpreadConfig: {} } as CharacterProfile)).toBe(false);
        expect(isFateSpreadOn(char)).toBe(true);
    });

    it('每日上限收口在 1–48，默认 12', () => {
        expect(resolveFateSpreadConfig(null)).toEqual({ enabled: false, autoDraw: true, dailyCap: 12 });
        expect(resolveFateSpreadConfig({ fateSpreadConfig: { dailyCap: 999 } } as CharacterProfile).dailyCap).toBe(FATE_MAX_DAILY_CAP);
        expect(resolveFateSpreadConfig({ fateSpreadConfig: { dailyCap: 0 } } as CharacterProfile).dailyCap).toBe(1);
    });

    it('达到上限或跨天时给出正确的放行结果', () => {
        const today = '2026-11-28';
        const reached = { ...char, fateSpreadUsage: { date: today, count: 12 } } as CharacterProfile;
        expect(canAutoDrawFateSpread(reached, today).allowed).toBe(false);
        expect(canAutoDrawFateSpread(reached, '2026-11-29').allowed).toBe(true);
        expect(canAutoDrawFateSpread({ ...char, fateSpreadUsage: { date: today, count: 3 } } as CharacterProfile, today).allowed).toBe(true);
        const autoOff = { ...char, fateSpreadConfig: { enabled: true, autoDraw: false } } as CharacterProfile;
        expect(canAutoDrawFateSpread(autoOff, today).allowed).toBe(false);
    });
});

describe('命运牌阵 · 渲染', () => {
    const at = Date.UTC(2026, 10, 28, 5, 30, 0);

    it('只在进行中或即将开始时注入，结束后不再注入', () => {
        const event = makeEvent({ id: 'e', themeId: 'mood', date: '2026-11-28', startAt: at, endAt: at + 60 * 60 * 1000 });
        expect(fateEventStatus(event, at + 1000)).toBe('running');
        expect(fateEventStatus(event, at - 60 * 1000)).toBe('upcoming');
        expect(fateEventStatus(event, at + 2 * 60 * 60 * 1000)).toBe('past');
        expect(buildFateSpreadInjectionText(event, at + 2 * 60 * 60 * 1000)).toBe('');
    });

    it('注入文本带主题、标题、内心 OS，并说明不是台词', () => {
        const event = makeEvent({ id: 'e', themeId: 'mood', date: '2026-11-28', startAt: at, endAt: at + 60 * 60 * 1000 });
        const text = buildFateSpreadInjectionText(event, at + 1000);
        expect(text).toContain('命运牌阵');
        expect(text).toContain(event.title);
        expect(text).toContain(event.innerOs);
        expect(text).toContain('不是台词');
    });

    it('找到当前正在进行的事件', () => {
        const a = makeEvent({ id: 'a', themeId: 'duty', date: '2026-11-28', startAt: at - 3600_000, endAt: at - 1000 });
        const b = makeEvent({ id: 'b', themeId: 'duty', date: '2026-11-28', startAt: at - 1000, endAt: at + 3600_000 });
        expect(findRunningFateEvent([a, b], at)?.id).toBe('b');
        expect(findRunningFateEvent([a], at)).toBeNull();
    });

    it('按角色时区显示起止时刻', () => {
        // 2026-11-28 05:30 UTC = 上海 13:30
        expect(formatFateClock(at, { customTimezoneEnabled: true, customTimezone: 'Asia/Shanghai' } as CharacterProfile)).toBe('13:30');
        expect(fateDateKey({ customTimezoneEnabled: true, customTimezone: 'Asia/Shanghai' } as CharacterProfile, new Date(at))).toBe('2026-11-28');
    });
});
