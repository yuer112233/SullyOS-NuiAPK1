import { describe, expect, it } from 'vitest';
import { autoPostGapMs, evaluateAutoPostGate, isBusyFriendSchedule } from './friendFeedAutoPost';
import type { ScheduleSlot } from '../types';

const settings = {autoPostEnabled: true, autoPostDailyLimit: 3, autoPostRespectSchedule: true};
const HOUR = 60 * 60 * 1000;
const now = new Date('2026-11-26T12:00:00+08:00').getTime();
const slot = (activity: string, description = ''): ScheduleSlot => ({startTime: '09:00', activity, description});

describe('friend feed auto post gate', () => {
    it('respects the master switch', () => {
        expect(evaluateAutoPostGate({posts: [], charId: 'c1', settings: {...settings, autoPostEnabled: false}, now})).toBe('disabled');
    });

    it('stops at the rolling 24-hour limit', () => {
        const posts = [1, 2, 3].map(hours => ({authorId: 'c1', createdAt: now - hours * HOUR}));
        expect(evaluateAutoPostGate({posts, charId: 'c1', settings, now})).toBe('daily-limit');
        expect(evaluateAutoPostGate({posts: [10, 20].map(hours => ({authorId: 'c1', createdAt: now - hours * HOUR})), charId: 'c1', settings, now})).toBe('ok');
    });

    it('ignores NPC posts and other characters', () => {
        const posts: {authorId: string; authorKind?: string; createdAt: number}[] = [
            ...[1, 2, 3].map(hours => ({authorId: 'c1', authorKind: 'npc', createdAt: now - hours * HOUR})),
            {authorId: 'c2', createdAt: now - 2 * HOUR},
        ];
        expect(evaluateAutoPostGate({posts, charId: 'c1', settings, now})).toBe('ok');
    });

    it('spreads posts by the daily limit', () => {
        const gap = autoPostGapMs(3);
        expect(evaluateAutoPostGate({posts: [{authorId: 'c1', createdAt: now - HOUR}], charId: 'c1', settings, now})).toBe('gap');
        expect(evaluateAutoPostGate({posts: [{authorId: 'c1', createdAt: now - gap - HOUR}], charId: 'c1', settings, now})).toBe('ok');
        expect(autoPostGapMs(1)).toBe(24 * HOUR);
        expect(autoPostGapMs(5)).toBeGreaterThanOrEqual(90 * 60 * 1000);
    });

    it('delays during busy schedule slots and night hours', () => {
        expect(evaluateAutoPostGate({posts: [], charId: 'c1', settings, now, hasSchedule: true,
            slot: slot('上班', '在公司开会'), wallClock: new Date('2026-11-26T10:00:00+08:00')})).toBe('busy');
        expect(evaluateAutoPostGate({posts: [], charId: 'c1', settings, now, hasSchedule: true,
            slot: slot('自由活动'), wallClock: new Date('2026-11-26T03:00:00+08:00')})).toBe('busy');
        expect(evaluateAutoPostGate({posts: [], charId: 'c1', settings, now, hasSchedule: true,
            slot: slot('自由活动'), wallClock: new Date('2026-11-26T15:00:00+08:00')})).toBe('ok');
    });

    it('allows posting when no schedule exists', () => {
        expect(evaluateAutoPostGate({posts: [], charId: 'c1', settings, now, hasSchedule: false,
            wallClock: new Date('2026-11-26T10:00:00+08:00')})).toBe('ok');
    });

    it('classifies sleep and work as busy', () => {
        expect(isBusyFriendSchedule(slot('睡觉'), 23)).toBe(true);
        expect(isBusyFriendSchedule(slot('工作', '整理文件'), 14)).toBe(true);
        expect(isBusyFriendSchedule(slot('散步'), 14)).toBe(false);
    });
});
