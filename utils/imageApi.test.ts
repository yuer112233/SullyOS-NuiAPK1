import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ImageApiConfig } from '../types';

const safeFetchJson = vi.fn();
const putImageBlob = vi.fn(async () => 'blobref:b_generated');
const dataUrlToBlob = vi.fn((dataUrl: string) => new Blob([dataUrl], { type: 'image/png' }));
const blobToDataUrl = vi.fn(async () => 'data:image/png;base64,REFERENCE');
const getBlobForRef = vi.fn(async () => null as Blob | null);
const mocks = vi.hoisted(() => ({ recordApiCall: vi.fn(), trackEvent: vi.fn() }));

vi.mock('./safeApi', () => ({ safeFetchJson: (...args: any[]) => safeFetchJson(...args) }));
vi.mock('./blobRef', () => ({
  putImageBlob: (...args: any[]) => (putImageBlob as any)(...args),
  dataUrlToBlob: (value: string) => dataUrlToBlob(value),
  blobToDataUrl: (...args: any[]) => (blobToDataUrl as any)(...args),
  getBlobForRef: (...args: any[]) => (getBlobForRef as any)(...args),
  isBlobRef: (value: unknown) => typeof value === 'string' && value.startsWith('blobref:'),
}));
vi.mock('./apiCallLog', () => ({ recordApiCall: mocks.recordApiCall }));
vi.mock('./analytics', () => ({ trackEvent: mocks.trackEvent }));

import { fetchImageModels, generateImageWithApi, isImageApiReady, maskSecret, sanitizeImagePayloadForLog } from './imageApi';

const config: ImageApiConfig = {
  enabled: true,
  baseUrl: 'https://img.example.com/v1/',
  apiKey: ' sk-image ',
  model: 'dall-e-3',
};

const bodyOf = (callIndex = 0) => JSON.parse(String(safeFetchJson.mock.calls[callIndex][1].body));

describe('image API client', () => {
  beforeEach(() => {
    safeFetchJson.mockReset();
    putImageBlob.mockClear();
    dataUrlToBlob.mockClear();
    blobToDataUrl.mockClear();
    getBlobForRef.mockReset();
    getBlobForRef.mockResolvedValue(null);
    mocks.recordApiCall.mockClear();
    mocks.trackEvent.mockClear();
    vi.unstubAllGlobals();
  });

  it('only treats an enabled config with all three fields as ready', () => {
    expect(isImageApiReady(config)).toBe(true);
    expect(isImageApiReady({ ...config, enabled: false })).toBe(false);
    expect(isImageApiReady({ ...config, baseUrl: ' ' })).toBe(false);
    expect(isImageApiReady({ ...config, apiKey: '' })).toBe(false);
    expect(isImageApiReady({ ...config, model: '  ' })).toBe(false);
    expect(isImageApiReady(undefined)).toBe(false);
  });

  it('posts an OpenAI-compatible request and stores b64_json as a blob ref', async () => {
    safeFetchJson.mockResolvedValueOnce({
      data: [{ b64_json: 'QUJD', revised_prompt: 'a revised prompt' }],
    });

    const result = await generateImageWithApi('  雨夜的天台  ', config, { appName: '消息' });

    expect(result).toEqual({ ref: 'blobref:b_generated', revisedPrompt: 'a revised prompt' });
    expect(safeFetchJson).toHaveBeenCalledTimes(1);
    const [url, options, retries, timeout] = safeFetchJson.mock.calls[0];
    expect(url).toBe('https://img.example.com/v1/images/generations');
    expect(options.headers.Authorization).toBe('Bearer sk-image');
    expect(retries).toBe(0);
    expect(timeout).toBeGreaterThanOrEqual(120_000);
    expect(bodyOf()).toEqual({
      model: 'dall-e-3',
      prompt: '雨夜的天台',
      n: 1,
      size: '1024x1024',
      response_format: 'b64_json',
    });
    expect(dataUrlToBlob).toHaveBeenCalledWith('data:image/png;base64,QUJD');
    expect(putImageBlob).toHaveBeenCalledTimes(1);
    expect(mocks.recordApiCall).toHaveBeenCalledWith(expect.objectContaining({
      url: 'https://img.example.com/v1/images/generations',
      ok: true,
      zeroTokens: true,
      meta: expect.objectContaining({ appName: '消息', purpose: '角色生图' }),
    }));
    expect(mocks.trackEvent).toHaveBeenCalledWith('生图', {来源: '聊天', 结果: '完成'});
  });

  it('masks the API key and reduces data-url images to mime / length summaries', () => {
    expect(maskSecret('sk-1234567890')).toBe('****7890');
    expect(maskSecret('abc')).toBe('****');
    expect(maskSecret('')).toBe('(空)');
    expect(sanitizeImagePayloadForLog({
      model: 'flux',
      prompt: '文本保留',
      image: 'data:image/png;base64,QUJD',
      reference_images: ['data:image/jpeg;base64,QUJDRA=='],
    })).toEqual({
      model: 'flux',
      prompt: '文本保留',
      image: { kind: 'data-url', mime: 'image/png', length: 'data:image/png;base64,QUJD'.length },
      reference_images: [{ kind: 'data-url', mime: 'image/jpeg', length: 'data:image/jpeg;base64,QUJDRA=='.length }],
    });
  });

  it('logs the actual request with a masked key and never prints the image body', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    safeFetchJson.mockResolvedValueOnce({ data: [{ b64_json: 'QUJD' }] });
    await generateImageWithApi('雨夜', config);
    const output = JSON.stringify(info.mock.calls);
    expect(output).toContain('images/generations');
    expect(output).toContain('****mage');
    expect(output).not.toContain('sk-image');
    expect(output).not.toContain('QUJD');
    info.mockRestore();
  });

  it('falls back to the remote url when the endpoint returns no base64', async () => {
    safeFetchJson.mockResolvedValueOnce({ data: [{ url: 'https://cdn.example.com/a.png' }] });
    const fetchMock = vi.fn(async () => new Response(new Blob(['pixels'], { type: 'image/png' }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const result = await generateImageWithApi('海边', config);

    expect(fetchMock).toHaveBeenCalledWith('https://cdn.example.com/a.png');
    expect(result.ref).toBe('blobref:b_generated');
    vi.unstubAllGlobals();
  });

  it('keeps the remote url when downloading it fails', async () => {
    safeFetchJson.mockResolvedValueOnce({ data: [{ url: 'https://cdn.example.com/b.png' }] });
    vi.stubGlobal('fetch', vi.fn(async () => new Response('nope', { status: 403 })));

    const result = await generateImageWithApi('雪地', config);

    expect(result.ref).toBe('https://cdn.example.com/b.png');
    expect(putImageBlob).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it('retries once without response_format when the model rejects that parameter', async () => {
    safeFetchJson
      .mockRejectedValueOnce(new Error('API Error 400: Unknown parameter: response_format'))
      .mockResolvedValueOnce({ data: [{ b64_json: 'QUJD' }] });

    await generateImageWithApi('猫', { ...config, model: 'gpt-image-1' });

    expect(safeFetchJson).toHaveBeenCalledTimes(2);
    expect(bodyOf(0)).toHaveProperty('response_format', 'b64_json');
    expect(bodyOf(1)).not.toHaveProperty('response_format');
  });

  it('deduplicates identical in-flight requests', async () => {
    let release: (value: any) => void = () => {};
    safeFetchJson.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));

    const first = generateImageWithApi('同一条描述', config);
    const second = generateImageWithApi('同一条描述', config);
    release({ data: [{ b64_json: 'QUJD' }] });

    await expect(first).resolves.toEqual({ ref: 'blobref:b_generated', revisedPrompt: undefined });
    await expect(second).resolves.toEqual({ ref: 'blobref:b_generated', revisedPrompt: undefined });
    expect(safeFetchJson).toHaveBeenCalledTimes(1);
  });

  it('explains CORS / network failures in plain language', async () => {
    safeFetchJson.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(generateImageWithApi('街景', config)).rejects.toThrow(/跨域|网络不可达/);
  });

  it('records failed attempts with zero tokens and marks the analytics source', async () => {
    safeFetchJson.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(generateImageWithApi('街景', config, {appName: '哔哔'})).rejects.toThrow(/跨域|网络不可达/);
    expect(mocks.recordApiCall).toHaveBeenCalledWith(expect.objectContaining({ok: false, zeroTokens: true}));
    expect(mocks.trackEvent).toHaveBeenCalledWith('生图', {来源: '哔哔', 结果: '失败'});
  });

  it('rejects incomplete configs and empty prompts', async () => {
    await expect(generateImageWithApi('x', { ...config, enabled: false })).rejects.toThrow(/尚未填写完整/);
    await expect(generateImageWithApi('   ', config)).rejects.toThrow(/描述为空/);
  });

  describe('提示词预设与协议分支', () => {
    const presetConfig: ImageApiConfig = {
      ...config,
      promptPresets: [{ id: 'p1', name: '电影感', positive: '电影感照片，柔和自然光', negative: '水印、畸形手指' }],
      activePromptPresetId: 'p1',
    };

    it('puts the positive preset first and merges the negative prompt for OpenAI generations', async () => {
      safeFetchJson.mockResolvedValueOnce({ data: [{ b64_json: 'QUJD' }] });

      await generateImageWithApi('雨夜的天台', presetConfig);

      const body = bodyOf();
      expect(String(body.prompt).startsWith('电影感照片，柔和自然光')).toBe(true);
      expect(body.prompt).toContain('雨夜的天台');
      expect(body.prompt).toContain('避免出现：水印、畸形手指');
      // DALL·E 3 收未知参数会 400，纯文生图路径绝不能带 negative_prompt。
      expect(body).not.toHaveProperty('negative_prompt');
    });

    it('ignores an active preset id that no longer exists', async () => {
      safeFetchJson.mockResolvedValueOnce({ data: [{ b64_json: 'QUJD' }] });
      await generateImageWithApi('雨夜', { ...presetConfig, activePromptPresetId: 'missing' });
      expect(bodyOf().prompt).toBe('雨夜');
    });

    it('sends negative_prompt separately and uses txt2img for SD WebUI', async () => {
      safeFetchJson.mockResolvedValueOnce({ images: ['QUJD'] });

      await generateImageWithApi('雨夜', { ...presetConfig, protocol: 'sd-webui', apiKey: '', model: '' });

      const [url, options] = safeFetchJson.mock.calls[0] as any[];
      expect(url).toBe('https://img.example.com/v1/sdapi/v1/txt2img');
      const body = JSON.parse(String(options.body));
      expect(String(body.prompt).startsWith('电影感照片，柔和自然光')).toBe(true);
      expect(body.negative_prompt).toBe('水印、畸形手指');
      expect(body.prompt).not.toContain('避免出现');
      expect(body).not.toHaveProperty('init_images');
      expect(putImageBlob).toHaveBeenCalledTimes(1);
    });

    it('uses img2img with init_images when SD WebUI receives a reference image', async () => {
      safeFetchJson.mockResolvedValueOnce({ images: ['QUJD'] });

      await generateImageWithApi('雨夜', { ...presetConfig, protocol: 'sd-webui', apiKey: '', model: '' }, undefined, {
        referenceImages: ['data:image/png;base64,QUJD'],
      });

      const [url, options] = safeFetchJson.mock.calls[0] as any[];
      expect(url).toBe('https://img.example.com/v1/sdapi/v1/img2img');
      const body = JSON.parse(String(options.body));
      expect(body.init_images).toEqual(['data:image/png;base64,REFERENCE']);
      expect(body.denoising_strength).toBe(0.6);
    });

    it('sends OpenAI edits as multipart with the reference image file', async () => {
      const fetchMock = vi.fn(async () => new Response(JSON.stringify({ data: [{ b64_json: 'QUJD' }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }));
      vi.stubGlobal('fetch', fetchMock);

      const result = await generateImageWithApi('自拍', { ...config, protocol: 'openai-edits' }, undefined, {
        referenceImages: ['data:image/png;base64,QUJD'],
      });

      expect(result.ref).toBe('blobref:b_generated');
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0] as any[];
      expect(url).toBe('https://img.example.com/v1/images/edits');
      expect(init.method).toBe('POST');
      expect(init.body).toBeInstanceOf(FormData);
      const form = init.body as FormData;
      expect(form.get('prompt')).toBe('自拍');
      expect(form.get('model')).toBe('dall-e-3');
      expect(form.get('image')).toBeInstanceOf(Blob);
      // 垫图走多部分表单，不能再落到 JSON 的 generations 管线。
      expect(safeFetchJson).not.toHaveBeenCalled();
    });

    it('degrades images/edits to pure text when no reference image exists', async () => {
      const info = vi.spyOn(console, 'info').mockImplementation(() => {});
      safeFetchJson.mockResolvedValueOnce({ data: [{ b64_json: 'QUJD' }] });

      const result = await generateImageWithApi('自拍', { ...config, protocol: 'openai-edits' });

      expect(result.ref).toBe('blobref:b_generated');
      expect(safeFetchJson).toHaveBeenCalledTimes(1);
      expect((safeFetchJson.mock.calls[0] as any[])[0]).toBe('https://img.example.com/v1/images/generations');
      expect(bodyOf()).not.toHaveProperty('image');
      expect(JSON.stringify(info.mock.calls)).toContain('降级');
      info.mockRestore();
    });

    it('degrades to pure text when the reference image cannot be loaded', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      getBlobForRef.mockResolvedValueOnce(null);
      safeFetchJson.mockResolvedValueOnce({ data: [{ b64_json: 'QUJD' }] });

      await generateImageWithApi('自拍', { ...config, protocol: 'openai-edits' }, undefined, {
        referenceImages: ['blobref:b_missing'],
      });

      expect(safeFetchJson).toHaveBeenCalledTimes(1);
      expect((safeFetchJson.mock.calls[0] as any[])[0]).toBe('https://img.example.com/v1/images/generations');
      expect(JSON.stringify(warn.mock.calls)).toContain('降级');
      warn.mockRestore();
    });

    it('falls back to SD txt2img when the reference image cannot be loaded', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      getBlobForRef.mockResolvedValueOnce(null);
      safeFetchJson.mockResolvedValueOnce({ images: ['QUJD'] });

      await generateImageWithApi('雨夜', { ...presetConfig, protocol: 'sd-webui', apiKey: '', model: '' }, undefined, {
        referenceImages: ['blobref:b_missing'],
      });

      const [url, options] = safeFetchJson.mock.calls[0] as any[];
      expect(url).toBe('https://img.example.com/v1/sdapi/v1/txt2img');
      expect(JSON.parse(String(options.body))).not.toHaveProperty('init_images');
      expect(JSON.stringify(warn.mock.calls)).toContain('降级');
      warn.mockRestore();
    });

    it('omits the standard size for unknown relay models', async () => {
      safeFetchJson.mockResolvedValueOnce({ data: [{ b64_json: 'QUJD' }] });

      await generateImageWithApi('风景', { ...config, model: 'flux-dev' });

      expect(bodyOf()).not.toHaveProperty('size');
      expect(bodyOf()).toMatchObject({ model: 'flux-dev', prompt: '风景', n: 1 });
    });

    it('retries without size when the model rejects that parameter', async () => {
      safeFetchJson
        .mockRejectedValueOnce(new Error('API Error 400: Unknown parameter: size'))
        .mockResolvedValueOnce({ data: [{ b64_json: 'QUJD' }] });

      await generateImageWithApi('街景', config);

      expect(safeFetchJson).toHaveBeenCalledTimes(2);
      expect(bodyOf(0)).toHaveProperty('size', '1024x1024');
      expect(bodyOf(1)).not.toHaveProperty('size');
    });

    it('never sends reference images to the pure text-to-image endpoint', async () => {
      safeFetchJson.mockResolvedValueOnce({ data: [{ b64_json: 'QUJD' }] });

      await generateImageWithApi('自拍', config, undefined, {
        referenceImages: ['data:image/png;base64,QUJD'],
      });

      expect(safeFetchJson).toHaveBeenCalledTimes(1);
      expect(bodyOf()).not.toHaveProperty('image');
      expect(bodyOf()).not.toHaveProperty('init_images');
    });
  });

  describe('model list fetch', () => {
    it('lists /models without generating an image', async () => {
      const fetchMock = vi.fn(async () => new Response(JSON.stringify({
        data: [{ id: 'gpt-image-1' }, { id: 'dall-e-3' }, { id: 'gpt-image-1' }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
      vi.stubGlobal('fetch', fetchMock);

      await expect(fetchImageModels({ baseUrl: config.baseUrl, apiKey: config.apiKey })).resolves.toEqual(['gpt-image-1', 'dall-e-3']);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect((fetchMock.mock.calls[0] as any[])[0]).toBe('https://img.example.com/v1/models');
      expect((fetchMock.mock.calls[0] as any[])[1].headers.Authorization).toBe('Bearer sk-image');
      expect(safeFetchJson).not.toHaveBeenCalled();
    });

    it('lists SD WebUI checkpoints without requiring an API key', async () => {
      const fetchMock = vi.fn(async () => new Response(JSON.stringify([
        { title: 'modelA', model_name: 'modelA' },
        { title: 'modelB', model_name: 'modelB' },
      ]), { status: 200, headers: { 'Content-Type': 'application/json' } }));
      vi.stubGlobal('fetch', fetchMock);

      await expect(fetchImageModels({ baseUrl: 'http://127.0.0.1:7860', apiKey: '', protocol: 'sd-webui' }))
        .resolves.toEqual(['modelA', 'modelB']);
      expect((fetchMock.mock.calls[0] as any[])[0]).toBe('http://127.0.0.1:7860/sdapi/v1/sd-models');
    });

    it('surfaces HTTP failures and CORS in plain language', async () => {
      vi.stubGlobal('fetch', vi.fn(async () => new Response('invalid key', { status: 401 })));
      await expect(fetchImageModels({ baseUrl: config.baseUrl, apiKey: config.apiKey })).rejects.toThrow(/HTTP 401.*invalid key/);

      vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
      await expect(fetchImageModels({ baseUrl: config.baseUrl, apiKey: config.apiKey })).rejects.toThrow(/跨域|网络不可达/);
    });
  });
});
