import { describe, expect, it } from 'vitest';
import {
  flattenApiMessagesToText,
  isMessageContentValidationError,
  sanitizeApiMessages,
} from './promptMessageCleanup';

describe('sanitizeApiMessages', () => {
  it('drops messages that would break strict OpenAI-compatible content validation', () => {
    const result = sanitizeApiMessages([
      { role: 'system', content: '人格设定' },
      { role: 'user', content: null },
      { role: 'assistant', content: undefined },
      { role: 'assistant', content: '   ' },
      { role: 'user', content: [] },
      { role: 'user', content: '' },
      { role: 'user', content: '你好' },
    ]);

    expect(result).toEqual([
      { role: 'system', content: '人格设定' },
      { role: 'user', content: '你好' },
    ]);
  });

  it('keeps well-formed rich content and drops malformed parts', () => {
    const result = sanitizeApiMessages([
      {
        role: 'user',
        content: [
          { type: 'text', text: '看这张' },
          { type: 'image_url', image_url: { url: 'blobref:abc' } },
          { type: 'image_url', image_url: { url: '' } },
          { type: 'input_audio' },
          { type: 'tool_call' },
        ],
      },
    ]);

    expect(result[0].content).toEqual([
      { type: 'text', text: '看这张' },
      { type: 'image_url', image_url: { url: 'blobref:abc' } },
    ]);
  });

  it('flattens rich content on assistant/system messages and keeps it on user messages', () => {
    const result = sanitizeApiMessages([
      { role: 'assistant', content: [{ type: 'text', text: '给你看' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,x' } }] },
      { role: 'system', content: [{ type: 'text', text: '系统记录' }] },
      { role: 'user', content: [{ type: 'text', text: '看这张' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,x' } }] },
    ]);

    expect(result[0].content).toBe('给你看\n[图片]');
    expect(result[1].content).toBe('系统记录');
    expect(Array.isArray(result[2].content)).toBe(true);
  });

  it('stringifies bare objects instead of letting them reach the provider', () => {
    const result = sanitizeApiMessages([{ role: 'user', content: { text: '卡片' } }]);
    expect(result[0].content).toBe('{"text":"卡片"}');
  });
});

describe('flattenApiMessagesToText', () => {
  it('turns image and audio parts into readable placeholders', () => {
    const flat = flattenApiMessagesToText([
      {
        role: 'user',
        content: [
          { type: 'text', text: '这是我的猫' },
          { type: 'image_url', image_url: { url: 'data:image/png;base64,xx' } },
        ],
      },
      { role: 'assistant', content: [{ type: 'input_audio', input_audio: { data: 'aaa', format: 'wav' } }] },
      { role: 'user', content: '纯文字' },
    ]);

    expect(flat[0].content).toBe('这是我的猫\n[图片]');
    expect(flat[1].content).toBe('[语音]');
    expect(flat[2].content).toBe('纯文字');
  });
});

describe('isMessageContentValidationError', () => {
  it('recognises the SiliconFlow 20015 payload', () => {
    expect(isMessageContentValidationError(
      new Error('{"code":20015,"message":"Input should be a valid string"}'),
    )).toBe(true);
    expect(isMessageContentValidationError(new Error('HTTP 500 upstream error'))).toBe(false);
  });
});
