import { afterEach, describe, expect, it, vi } from 'vitest';

// 语音缓存走 IndexedDB，单元测试里没必要真落盘。
vi.mock('./ttsCache', () => ({
  hashTtsParams: () => 'fish-tts-test-key',
  getCachedTts: async () => null,
  saveCachedTts: async () => {},
}));

import { synthesizeSpeechFishDetailed } from './fishAudioTts';

const character = {
  id: 'c1',
  name: '测试角色',
  voiceProfile: { fishReferenceId: 'a'.repeat(32) },
} as any;
const apiConfig = { fishAudioApiKey: 'fish-secret', fishAudioModel: 's2.1-pro' } as any;
const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

describe('fishAudioTts proxy routing', () => {
  it('falls back to the shared worker proxy when the site has no /api serverless route', async () => {
    const calls: string[] = [];
    globalThis.fetch = vi.fn(async (input: any) => {
      const url = String(input);
      calls.push(url);
      if (url === '/api/fishaudio/tts') {
        // 单文件容器静态服务把未知路由重写成 index.html
        return new Response('<!DOCTYPE html><html><body>index</body></html>', {
          status: 200,
          headers: { 'content-type': 'text/html' },
        });
      }
      return new Response(new Uint8Array([1, 2, 3, 4]), {
        status: 200,
        headers: { 'content-type': 'audio/mpeg' },
      });
    }) as any;

    const { blob } = await synthesizeSpeechFishDetailed('你好呀', character, apiConfig);

    expect(calls[0]).toBe('/api/fishaudio/tts');
    expect(calls[1]).toContain('/fishaudio/tts?model=s2.1-pro');
    expect(blob?.size).toBe(4);
  });

  it('also retries through the worker when the local proxy answers 404', async () => {
    const calls: string[] = [];
    globalThis.fetch = vi.fn(async (input: any) => {
      const url = String(input);
      calls.push(url);
      if (url === '/api/fishaudio/tts') return new Response('not found', { status: 404 });
      return new Response(new Uint8Array([9, 9]), { status: 200, headers: { 'content-type': 'audio/mpeg' } });
    }) as any;

    const { blob } = await synthesizeSpeechFishDetailed('再来一句', character, apiConfig);

    expect(calls.length).toBe(2);
    expect(blob?.size).toBe(2);
  });

  it('surfaces real upstream errors instead of falling back or faking audio', async () => {
    const calls: string[] = [];
    globalThis.fetch = vi.fn(async (input: any) => {
      calls.push(String(input));
      return new Response('{"error":"invalid api key"}', { status: 401 });
    }) as any;

    await expect(synthesizeSpeechFishDetailed('失败', character, apiConfig)).rejects.toThrow(/401/);
    // 401 是上游真实报错（Key 无效），不该再拿 worker 重试一遍
    expect(calls).toEqual(['/api/fishaudio/tts']);
  });
});
