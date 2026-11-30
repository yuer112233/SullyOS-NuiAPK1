import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ImageApiConfig } from '../types';

const generateImageWithApi = vi.fn(async (_prompt: string, _config?: ImageApiConfig) => ({ ref: 'blobref:b_selfie' }));

vi.mock('./imageApi', () => ({
  isImageApiReady: (config: any) => !!config?.enabled,
  generateImageWithApi: (prompt: string, config?: ImageApiConfig) => generateImageWithApi(prompt, config),
}));

import { applyAssistantPostProcessing, type PostProcessCtx } from './applyAssistantPostProcessing';
import { DB } from './db';

const imageApi: ImageApiConfig = {
  enabled: true,
  baseUrl: 'https://img.example.com/v1',
  apiKey: 'sk-image',
  model: 'dall-e-3',
};

const makeCtx = (charId: string): PostProcessCtx => ({
  char: { id: charId, name: '测试角色' } as any,
  userProfile: { name: '我' } as any,
  emojis: [],
  contextMsgs: [],
  fullMessages: [],
  initialData: {},
  historyMsgCount: 0,
  xhsCaches: {
    xsecTokenCache: new Map(),
    noteTitleCache: new Map(),
    commentUserIdCache: new Map(),
    commentAuthorNameCache: new Map(),
    commentParentIdCache: new Map(),
  },
  api: {
    baseUrl: 'http://localhost:0',
    headers: {},
    effectiveApi: { baseUrl: 'http://localhost:0', apiKey: '', model: 'test' },
  },
  imageApi,
  hooks: {
    setMessages: vi.fn(),
    addToast: vi.fn(),
  },
});

const waitForImageMessage = async (charId: string, timeoutMs = 2000) => {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    const messages = await DB.getRecentMessagesByCharId(charId, 50);
    const image = messages.find(m => m.type === 'image');
    if (image) return { messages, image };
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  return { messages: await DB.getRecentMessagesByCharId(charId, 50), image: undefined };
};

describe('聊天 [[IMAGE]] 落库', () => {
  beforeEach(() => {
    generateImageWithApi.mockClear();
    generateImageWithApi.mockResolvedValue({ ref: 'blobref:b_selfie' });
  });

  it('接入生图 API 后把标签变成一条图片消息，正文里不留标签', async () => {
    const charId = `c-image-${Date.now()}`;
    await applyAssistantPostProcessing('给你看\n[[IMAGE: 窗外的雨 | 刚拍的]]\n好看吗', makeCtx(charId));

    const { messages, image } = await waitForImageMessage(charId);
    expect(image?.content).toBe('blobref:b_selfie');
    expect((image?.metadata as any)?.imageCaption).toBe('刚拍的');
    expect((image?.metadata as any)?.imagePrompt).toBe('窗外的雨');
    expect(generateImageWithApi).toHaveBeenCalledTimes(1);

    const text = messages.filter(m => m.type === 'text').map(m => String(m.content));
    expect(text.join('\n')).not.toContain('[[IMAGE');
    expect(text.join('\n')).toContain('给你看');
    expect(text.join('\n')).toContain('好看吗');
  }, 20000);

  it('未接入生图 API 时只剥标签，不落图片也不调接口', async () => {
    const charId = `c-image-off-${Date.now()}`;
    const ctx = makeCtx(charId);
    delete (ctx as any).imageApi;
    await applyAssistantPostProcessing('看看\n[[IMAGE: 窗外的雨 | 刚拍的]]', ctx);
    await new Promise(resolve => setTimeout(resolve, 100));

    const messages = await DB.getRecentMessagesByCharId(charId, 50);
    expect(messages.filter(m => m.type === 'image')).toHaveLength(0);
    expect(messages.every(m => !String(m.content).includes('[[IMAGE'))).toBe(true);
    expect(generateImageWithApi).not.toHaveBeenCalled();
  }, 20000);

  it('一条回复最多出一张图，多余标签只剥不画', async () => {
    const charId = `c-image-cap-${Date.now()}`;
    await applyAssistantPostProcessing('三连拍\n[[IMAGE: 一]]\n[[IMAGE: 二]]\n[[IMAGE: 三]]', makeCtx(charId));

    await waitForImageMessage(charId);
    expect(generateImageWithApi).toHaveBeenCalledTimes(1);
    const messages = await DB.getRecentMessagesByCharId(charId, 50);
    expect(messages.filter(m => m.type === 'image')).toHaveLength(1);
    expect(messages.every(m => !String(m.content).includes('[[IMAGE'))).toBe(true);
  }, 20000);

  it('生成期间只通过内存回调通知占位开始与结束，不写占位消息', async () => {
    const charId = `c-image-status-${Date.now()}`;
    const statuses: string[] = [];
    const ctx = makeCtx(charId);
    ctx.hooks.onChatImageStatus = status => statuses.push(status.phase);
    await applyAssistantPostProcessing('拍一张\n[[IMAGE: 窗前 | 随手拍]]', ctx);

    const { messages } = await waitForImageMessage(charId);
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(statuses).toEqual(['start', 'done']);
    expect(messages.filter(m => m.type === 'image' && !m.content)).toHaveLength(0);
  }, 20000);
});
