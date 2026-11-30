import { describe, expect, it } from 'vitest';
import { ChatPrompts, CHAT_IMAGE_GENERATION_GUIDE } from './chatPrompts';

const userProfile = { name: '小明' } as any;
const character = { id: 'char-image-prompt', name: '阿一' } as any;

const build = (options: Record<string, unknown>) => ChatPrompts.buildSystemPromptParts(
  character, userProfile, [], [], [], [],
  undefined, undefined, undefined, undefined, undefined, undefined, options,
);

describe('聊天生图提示词门禁', () => {
  it('开启且配置齐全时教角色使用 [[IMAGE]] 标签', async () => {
    const parts = await build({ imageGeneration: true });
    expect(parts.stable).toContain('[[IMAGE: 画面描述 | 一句配文]]');
    expect(parts.stable).toContain(CHAT_IMAGE_GENERATION_GUIDE);
  });

  it('未开启时完全不提生图，避免角色写出没人执行的标签', async () => {
    const parts = await build({});
    expect(parts.stable).not.toContain('[[IMAGE:');
    expect(parts.stable).not.toContain('发照片 / 自拍');
  });
});
