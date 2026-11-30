import { beforeEach, describe, expect, it, vi } from 'vitest';

// 隔离：只测角色独立日记自己的逻辑，DB / 记忆宫殿 / 生图接口全部换成可控替身。
vi.mock('./db', () => ({
    DB: {
        getMessagesByCharId: vi.fn(async () => []),
        saveCharDiary: vi.fn(async () => {}),
        deleteCharDiary: vi.fn(async () => {}),
        getCharDiariesByCharId: vi.fn(async () => []),
    },
}));

const palace = vi.hoisted(() => ({ nodes: [] as any[], byId: new Map<string, any>(), boxes: [] as any[] }));
vi.mock('./memoryPalace/db', () => ({
    MemoryNodeDB: {
        getByCharId: vi.fn(async () => palace.nodes),
        getById: vi.fn(async (id: string) => palace.byId.get(id)),
    },
    EventBoxDB: {
        getByCharId: vi.fn(async () => palace.boxes),
    },
}));

vi.mock('./messageFormat', () => ({
    normalizeMessageContent: (message: any) => String(message.content || ''),
}));

const imageApi = vi.hoisted(() => ({
    ready: true,
    calls: [] as string[],
    results: [] as Array<'ok' | 'fail'>,
}));
vi.mock('./imageApi', () => ({
    isImageApiReady: () => imageApi.ready,
    readStoredImageApiConfig: () => ({ enabled: true }),
    generateImageWithApi: vi.fn(async (prompt: string) => {
        imageApi.calls.push(prompt);
        const next = imageApi.results.shift();
        if (next === 'fail') throw new Error('上游 500');
        return { ref: `blobref:b_${imageApi.calls.length}` };
    }),
}));

import { DB } from './db';
import {
    CHAR_DIARY_IMAGE_LIMIT,
    buildCharacterDiaryImagePrompt,
    buildCharacterDiaryPrompt,
    characterDiaryAppearanceText,
    characterDiaryImagePrompts,
    characterDiaryImageRoom,
    characterDiaryImages,
    collectCharacterDiaryContext,
    createCharacterDiaryEntry,
    diaryRangeBounds,
    fallbackCharacterDiaryScene,
    localDateKey,
    normalizeCharacterDiaryEntry,
    normalizeDiaryText,
    parseCharacterDiaryPayload,
    remainingCharacterDiaryPrompts,
    runCharacterDiaryImages,
} from './characterDiary';

const char = {
    id: 'char-1',
    name: '小雨',
    avatar: '',
    memories: [{ id: 'mem-1', date: '2026-11-27', summary: '一起把阳台的花搬进屋', mood: 'happy' }],
} as any;

const user = { name: '阿澄' } as any;

const at = (day: number, hour: number, minute = 0) => new Date(2026, 10, day, hour, minute, 0).getTime();

const message = (id: number, role: 'user' | 'assistant', content: string, timestamp: number, extra: any = {}) => ({
    id, charId: 'char-1', role, type: 'text', content, timestamp, ...extra,
});

beforeEach(() => {
    palace.nodes = [];
    palace.byId.clear();
    palace.boxes = [];
    imageApi.ready = true;
    imageApi.calls = [];
    imageApi.results = [];
    vi.mocked(DB.getMessagesByCharId).mockResolvedValue([]);
});

describe('日期范围', () => {
    it('同一天按本地时区闭区间，含当天最后一刻', () => {
        const { start, end } = diaryRangeBounds('2026-11-27', '2026-11-27');
        expect(start).toBe(at(27, 0));
        expect(end).toBe(at(28, 0));
        expect(localDateKey(end - 1)).toBe('2026-11-27');
    });

    it('起止写反也按闭区间处理', () => {
        const forward = diaryRangeBounds('2026-11-25', '2026-11-27');
        const backward = diaryRangeBounds('2026-11-27', '2026-11-25');
        expect(backward).toEqual(forward);
    });

    it('非法日期不静默当成今天', () => {
        const { start } = diaryRangeBounds('2026/11/27', '2026-11-27');
        expect(Number.isNaN(start)).toBe(true);
    });
});

describe('上下文取材', () => {
    it('只取范围内的私聊原文，跨日与群聊消息都不进来', async () => {
        vi.mocked(DB.getMessagesByCharId).mockResolvedValue([
            message(1, 'user', '早上好', at(26, 23, 59)),
            message(2, 'user', '今天下雨了', at(27, 9, 12)),
            message(3, 'assistant', '记得带伞', at(27, 9, 13)),
            message(4, 'user', '群里的消息', at(27, 10), { groupId: 'g-1' }),
            message(5, 'user', '第二天的事', at(28, 0, 1)),
        ] as any);

        const context = await collectCharacterDiaryContext(char, '2026-11-27', '2026-11-27', '阿澄');
        expect(context.messageCount).toBe(2);
        expect(context.messages.map(line => line.speaker)).toEqual(['user', 'char']);
        expect(context.messages[0].text).toBe('今天下雨了');
        expect(context.truncatedMessages).toBe(false);
    });

    it('聊天过长时保留最近一段并标记截断', async () => {
        const long = '很长的聊天内容'.repeat(400);
        vi.mocked(DB.getMessagesByCharId).mockResolvedValue(
            Array.from({ length: 60 }, (_, index) => message(index + 1, 'user', long, at(27, 9, index))) as any,
        );
        const context = await collectCharacterDiaryContext(char, '2026-11-27', '2026-11-27', '阿澄');
        expect(context.truncatedMessages).toBe(true);
        expect(context.messages.length).toBeLessThan(60);
        expect(context.messages[context.messages.length - 1].text).toBe(long);
    });

    it('同日期记忆、事件盒与情绪底色一起进上下文', async () => {
        palace.nodes = [
            { id: 'n1', charId: 'char-1', content: '她把湿鞋放在暖气边', mood: 'happy', valence: 0.6, arousal: 0.2, importance: 7, createdAt: at(27, 12), room: 'living_room', tags: [] },
            { id: 'n2', charId: 'char-1', content: '雨停后一起下楼买面', mood: 'happy', importance: 6, createdAt: at(27, 18), room: 'city', tags: [] },
            { id: 'n3', charId: 'char-1', content: '为明天的行程争执了一句', mood: 'anxious', importance: 5, createdAt: at(27, 21), room: 'living_room', tags: [] },
            { id: 'n4', charId: 'char-1', content: '三天前的旧事', mood: 'sad', importance: 9, createdAt: at(24, 10), room: 'city', tags: [] },
        ];
        palace.byId.set('sum-1', { id: 'sum-1', content: '这天下雨，两个人待在家里' });
        palace.boxes = [
            { id: 'box-1', charId: 'char-1', name: '雨天', tags: ['天气'], summaryNodeId: 'sum-1', liveMemoryIds: ['n1'], archivedMemoryIds: [], createdAt: at(27, 20), updatedAt: at(27, 20) },
        ];

        const context = await collectCharacterDiaryContext(char, '2026-11-27', '2026-11-27', '阿澄');
        expect(context.memories.map(item => item.content)).toContain('她把湿鞋放在暖气边');
        expect(context.memories.map(item => item.content)).not.toContain('三天前的旧事');
        expect(context.memories.some(item => item.origin === 'fragment')).toBe(true);
        expect(context.eventBoxes).toEqual([{ name: '雨天', tags: ['天气'], summary: '这天下雨，两个人待在家里' }]);
        expect(context.mood.label).toBe('happy');
        expect(context.mood.others).toContain('anxious');
        expect(typeof context.mood.valence).toBe('number');
    });
});

describe('提示词', () => {
    it('材料全部进提示词，且明确禁止固定主题与虚构', async () => {
        vi.mocked(DB.getMessagesByCharId).mockResolvedValue([
            message(1, 'user', '今天面试没过', at(27, 15)),
            message(2, 'assistant', '先吃饭，明天再投', at(27, 15, 2)),
        ] as any);
        palace.nodes = [
            { id: 'n1', charId: 'char-1', content: '面试前在地铁口吃了两个包子', mood: 'nervous', importance: 6, createdAt: at(27, 8) },
        ];

        const context = await collectCharacterDiaryContext(char, '2026-11-27', '2026-11-27', '阿澄');
        const prompt = buildCharacterDiaryPrompt(char, user, context);

        expect(prompt).toContain('今天面试没过');
        expect(prompt).toContain('面试前在地铁口吃了两个包子');
        expect(prompt).toContain('400～700');
        expect(prompt).toContain('没有任何指定主题');
        expect(prompt).toContain('不许虚构');
        expect(prompt).toContain('已经发生的事实');
        expect(prompt).toContain('"images_prompts"');
    });
});

describe('模型输出解析', () => {
    it('解析带代码块的 JSON，并裁到最多三张配图', () => {
        const payload = parseCharacterDiaryPayload('```json\n' + JSON.stringify({
            text: '今天下了很久的雨。',
            mood: '平静',
            images_prompts: ['窗台上的雨滴', '暖气边的湿鞋', '锅里冒热气的面', '多余的第四条'],
        }) + '\n```');
        expect(payload.text).toBe('今天下了很久的雨。');
        expect(payload.mood).toBe('平静');
        expect(payload.imagesPrompts).toHaveLength(CHAR_DIARY_IMAGE_LIMIT);
    });

    it('模型直接写散文时当正文，不把 JSON 外壳露出来', () => {
        expect(parseCharacterDiaryPayload('今天只是很普通的一天。').text).toBe('今天只是很普通的一天。');
        const broken = '{"text": "雨下了一整天，\\n我没出门。"';
        expect(parseCharacterDiaryPayload(broken).text).toContain('雨下了一整天');
    });

    it('缺 images_prompts 时给空数组，不硬凑配图', () => {
        const payload = parseCharacterDiaryPayload(JSON.stringify({ text: '什么都没发生。' }));
        expect(payload.imagesPrompts).toEqual([]);
    });
});

describe('正文换行', () => {
    it('二次转义的字面量 \\n 还原成真实换行', () => {
        expect(normalizeDiaryText('第一段\\n\\n第二段')).toBe('第一段\n\n第二段');
        expect(normalizeDiaryText('第一段\\r\\n第二段')).toBe('第一段\n第二段');
    });

    it('模型输出被双重转义时，解析结果里不含字面量反斜杠', () => {
        const payload = parseCharacterDiaryPayload('{"text": "第一段\\\\n\\\\n第二段"}');
        expect(payload.text).toBe('第一段\n\n第二段');
        expect(payload.text).not.toContain('\\n');
    });

    it('连续空行收成一个段距，行尾空白清掉', () => {
        expect(normalizeDiaryText('一  \n\n\n\n二')).toBe('一\n\n二');
    });
});

describe('配图链', () => {
    const baseEntry = () => ({
        ...createCharacterDiaryEntry('char-1', '2026-11-27', '2026-11-27', '2026-11-27'),
        text: '今天下了雨。',
        imagesPrompts: ['她把湿鞋放在暖气边', '她端着面站在厨房门口'],
    });
    const charWithAppearance = {
        ...char,
        description: '安静的插画师，习惯穿宽松针织衫',
        appearanceConfig: { faceFeatures: '短碎发，左眼下有一颗小痣', outfit: '米色针织开衫' },
    } as any;

    it('images 是纯字符串数组：只 push 追加，绝不覆盖已有图片', async () => {
        const entry = { ...baseEntry(), images: ['blobref:b_old'] };
        const result = await runCharacterDiaryImages(entry, { char, config: { enabled: true } as any });

        expect(result.entry.images[0]).toBe('blobref:b_old');
        // 已有的一张不重画，只把还没画过的那条方案补上，追加到末尾
        expect(result.entry.images).toEqual(['blobref:b_old', 'blobref:b_1']);
        expect(imageApi.calls).toHaveLength(1);
        expect(result.entry.images.every(item => typeof item === 'string' && item.startsWith('blobref:'))).toBe(true);
    });

    it('满三张后没有空位：方案与按钮都不再追加', () => {
        const entry = { ...baseEntry(), images: ['blobref:a', 'blobref:b', 'blobref:c'] };
        expect(characterDiaryImages(entry)).toHaveLength(CHAR_DIARY_IMAGE_LIMIT);
        expect(characterDiaryImageRoom(entry)).toBe(0);
        expect(remainingCharacterDiaryPrompts(entry)).toEqual([]);
    });

    it('上一版的对象数组读回来压成字符串数组，失败项挪进 imageFailures', () => {
        const legacy = {
            ...baseEntry(),
            images: [
                { url: 'blobref:a', prompt: 'p1', status: 'done' },
                { url: '', prompt: 'p2', status: 'failed', error: '超时' },
                { url: '', prompt: 'p3', status: 'pending' },
                'blobref:c',
            ],
        } as any;
        const normalized = normalizeCharacterDiaryEntry(legacy);
        expect(normalized.images).toEqual(['blobref:a', 'blobref:c']);
        expect(normalized.imageFailures).toEqual([{ prompt: 'p2', error: '超时' }]);
    });

    it('失败只记进 imageFailures，正文与已生成的图都不受影响', async () => {
        imageApi.results = ['ok', 'fail'];
        const result = await runCharacterDiaryImages(baseEntry(), { char, config: { enabled: true } as any });
        expect(result.failed).toBe(1);
        expect(result.generated).toBe(1);
        expect(result.entry.text).toBe('今天下了雨。');
        expect(result.entry.images).toHaveLength(1);
        expect(result.entry.imageFailures?.[0].prompt).toBe('她端着面站在厨房门口');
        expect(result.entry.imageFailures?.[0].error).toContain('上游 500');
    });

    it('单张重试成功后失败记录移除、图片追加到末尾', async () => {
        const entry = {
            ...baseEntry(),
            images: ['blobref:b_old'],
            imageFailures: [{ prompt: '她端着面站在厨房门口', error: '超时' }],
        };
        const result = await runCharacterDiaryImages(entry, {
            char,
            config: { enabled: true } as any,
            prompts: ['她端着面站在厨房门口'],
        });
        expect(result.entry.images).toEqual(['blobref:b_old', 'blobref:b_1']);
        expect(result.entry.imageFailures).toEqual([]);
        expect(imageApi.calls).toHaveLength(1);
    });

    it('取消与失败分开：取消后不再继续请求下一张', async () => {
        let cancelled = false;
        const result = await runCharacterDiaryImages(baseEntry(), {
            char,
            config: { enabled: true } as any,
            isCancelled: () => cancelled,
            onUpdate: entry => { if (entry.images.length === 1) cancelled = true; },
        });
        expect(result.cancelled).toBe(true);
        expect(imageApi.calls).toHaveLength(1);
        expect(result.entry.images).toHaveLength(1);
        expect(result.entry.imageFailures).toEqual([]);
    });

    it('生图接口没配置时明确报错，而不是静默跳过', async () => {
        imageApi.ready = false;
        await expect(runCharacterDiaryImages(baseEntry(), { char, config: { enabled: false } as any }))
            .rejects.toThrow(/生图 API/);
    });

    it('方案用完但没满三张：剩余方案为空，靠正文兜底场景仍能补一张（第 2 条根因）', async () => {
        const entry = {
            ...baseEntry(),
            images: ['blobref:a', 'blobref:b'],
            imageUsedPrompts: ['她把湿鞋放在暖气边', '她端着面站在厨房门口'],
        };
        // 旧逻辑按数量估算，切片为空 → 点击后什么也不发生
        expect(remainingCharacterDiaryPrompts(entry)).toEqual([]);
        expect(characterDiaryImageRoom(entry)).toBe(1);

        const fallback = fallbackCharacterDiaryScene(entry);
        expect(fallback).toContain('日记里写到的这一段');
        const result = await runCharacterDiaryImages(entry, {
            char,
            config: { enabled: true } as any,
            prompts: [fallback],
        });
        expect(result.entry.images).toEqual(['blobref:a', 'blobref:b', 'blobref:b_1']);
        expect(imageApi.calls).toHaveLength(1);
    });

    it('单张重绘原位替换，只动那一张，正文与其它图不变', async () => {
        const entry = {
            ...baseEntry(),
            text: '今天下了雨。\\n\\n她一直没出门。',
            images: ['blobref:a', 'blobref:b'],
            imageUsedPrompts: ['她把湿鞋放在暖气边', '她端着面站在厨房门口'],
        };
        const result = await runCharacterDiaryImages(entry, {
            char,
            config: { enabled: true } as any,
            prompts: ['她端着面站在厨房门口'],
            replaceIndex: 1,
        });
        expect(result.entry.images).toEqual(['blobref:a', 'blobref:b_1']);
        expect(result.entry.imageUsedPrompts).toEqual(['她把湿鞋放在暖气边', '她端着面站在厨房门口']);
        expect(result.entry.text).toContain('她一直没出门');
        expect(imageApi.calls).toHaveLength(1);
    });

    it('重绘失败保留原图，只留一条失败记录', async () => {
        imageApi.results = ['fail'];
        const entry = {
            ...baseEntry(),
            images: ['blobref:a'],
            imageUsedPrompts: ['她把湿鞋放在暖气边'],
        };
        const result = await runCharacterDiaryImages(entry, {
            char,
            config: { enabled: true } as any,
            prompts: ['她把湿鞋放在暖气边'],
            replaceIndex: 0,
        });
        expect(result.entry.images).toEqual(['blobref:a']);
        expect(result.entry.imageFailures).toHaveLength(1);
        expect(result.entry.text).toBe('今天下了雨。');
    });

    it('每张图都能找回自己的画面描述，重绘不串图', () => {
        const entry = {
            ...baseEntry(),
            images: ['blobref:a', 'blobref:c'],
            imageUsedPrompts: ['她把湿鞋放在暖气边', '她端着面站在厨房门口'],
        };
        expect(characterDiaryImagePrompts(entry)).toEqual(['她把湿鞋放在暖气边', '她端着面站在厨房门口']);
    });
});

describe('配图镜头与外貌', () => {
    const scene = '她把湿鞋放在暖气边，蹲下来擦地板';

    it('提示词要求第三人称电影抓拍，主体是角色本人而不是静物', () => {
        const prompt = buildCharacterDiaryImagePrompt(char as any, scene);
        expect(prompt).toContain(scene);
        expect(prompt).toContain('第三人称电影感抓拍');
        expect(prompt).toContain('third-person cinematic candid shot');
        expect(prompt).toContain('画面主体是小雨本人');
        expect(prompt).toContain('不要纯静物');
        expect(prompt).toContain('16:9');
    });

    it('外貌动态取自 appearanceConfig，不写死任何长相', () => {
        const prompt = buildCharacterDiaryImagePrompt(
            { ...char, appearanceConfig: { faceFeatures: '短碎发，左眼下有一颗小痣', outfit: '米色针织开衫' } } as any,
            scene,
        );
        expect(prompt).toContain('短碎发，左眼下有一颗小痣');
        expect(prompt).toContain('米色针织开衫');
        // 换一个角色，长相描述跟着换
        const other = buildCharacterDiaryImagePrompt(
            { ...char, name: '阿岚', appearanceConfig: { faceFeatures: '高马尾，眼尾上挑' } } as any,
            scene,
        );
        expect(other).toContain('高马尾，眼尾上挑');
        expect(other).not.toContain('短碎发');
    });

    it('没有外貌配置时退回角色档案描述', () => {
        const appearance = characterDiaryAppearanceText({
            ...char,
            description: '安静的插画师，习惯穿宽松针织衫',
        } as any);
        expect(appearance).toContain('安静的插画师');
        const bare = characterDiaryAppearanceText({ ...char, description: '' } as any);
        expect(bare).toContain('小雨');
    });

    it('描述里已经写了画幅就不再重复追加', () => {
        const prompt = buildCharacterDiaryImagePrompt(char as any, '16:9 横版：她站在雨里的公交站');
        expect(prompt.match(/16:9/g)).toHaveLength(1);
    });
});
