import { describe, expect, it } from 'vitest';
import {
  normalizeApiBaseUrl,
  normalizeApiConfig,
  normalizeApiCredential,
  normalizeImageApiProtocol,
  normalizeImagePromptPresets,
  normalizeVisionImageQuality,
} from './apiConfigNormalize';

describe('API config normalization', () => {
  it('defaults missing or invalid image quality to original and preserves explicit choices on save/import', () => {
    for (const quality of [undefined, null, '', 'unknown']) expect(normalizeVisionImageQuality(quality)).toBe('original');
    for (const imageQuality of ['original', 'high', 'compressed'] as const) {
      const config = normalizeApiConfig({ baseUrl: '', apiKey: '', model: '', visionApi: { enabled: false, baseUrl: '', apiKey: '', model: '', imageQuality } });
      expect(config.visionApi?.imageQuality).toBe(imageQuality);
      expect(normalizeApiConfig(JSON.parse(JSON.stringify(config))).visionApi?.imageQuality).toBe(imageQuality);
    }
  });
  it('removes pasted whitespace and invisible edge characters from credentials', () => {
    expect(normalizeApiCredential(' \n\u200Bsk-example\u2060\r ')).toBe('sk-example');
  });

  it('normalizes the base URL without touching its path', () => {
    expect(normalizeApiBaseUrl('  https://api.example.com/v1///\u200B ')).toBe('https://api.example.com/v1');
  });

  it('normalizes the image generation API without touching the dialogue endpoint', () => {
    const config = normalizeApiConfig({
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'main-key',
      model: 'main-model',
      imageApi: {
        enabled: true,
        baseUrl: ' https://img.example.com/v1///\u200B ',
        apiKey: '\uFEFFsk-img\u2060',
        model: ' dall-e-3 ',
      },
    });
    expect(config.imageApi).toEqual({
      enabled: true,
      baseUrl: 'https://img.example.com/v1',
      apiKey: 'sk-img',
      model: 'dall-e-3',
    });
    expect(config.baseUrl).toBe('https://api.example.com/v1');
    expect(config.model).toBe('main-model');
  });

  it('drops the image API block when it is absent and coerces a non-true flag to off', () => {
    expect(normalizeApiConfig({ baseUrl: '', apiKey: '', model: '' }).imageApi).toBeUndefined();
    const config = normalizeApiConfig({
      baseUrl: '', apiKey: '', model: '',
      // 兼容旧数据/手改：非布尔真值一律视为关闭
      imageApi: { enabled: 'yes' as unknown as boolean, baseUrl: '', apiKey: '', model: '' },
    });
    expect(config.imageApi?.enabled).toBe(false);
  });

  it('keeps unrelated API settings intact', () => {
    expect(normalizeApiConfig({
      baseUrl: ' https://api.example.com/v1/ ',
      apiKey: '\uFEFFsk-test\u200B',
      model: ' gpt-test ',
      stream: true,
      temperature: 0.7,
      minimaxApiKey: 'mini-key',
      visionApi: {
        enabled: true,
        baseUrl: ' https://vision.example.com/v1/// ',
        apiKey: '\u200Bvision-key\u2060',
        model: ' vision-model ',
      },
    })).toEqual({
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'sk-test',
      model: 'gpt-test',
      stream: true,
      temperature: 0.7,
      minimaxApiKey: 'mini-key',
      visionApi: {
        enabled: true,
        baseUrl: 'https://vision.example.com/v1',
        apiKey: 'vision-key',
        model: 'vision-model',
        imageQuality: 'original',
      },
    });
  });

  it('normalizes the image protocol and prompt presets without adding orphan fields', () => {
    expect(normalizeImageApiProtocol('sd-webui')).toBe('sd-webui');
    expect(normalizeImageApiProtocol('openai-edits')).toBe('openai-edits');
    expect(normalizeImageApiProtocol('midjourney')).toBe('openai');
    expect(normalizeImageApiProtocol(undefined)).toBe('openai');

    const presets = normalizeImagePromptPresets([
      { id: 'a', name: '  ', positive: ' 电影感 ', negative: ' 水印 ' },
      { id: '', name: '空预设', positive: '', negative: '' },
    ]);
    expect(presets).toEqual([{ id: 'a', name: '预设 1', positive: '电影感', negative: '水印' }]);

    const config = normalizeApiConfig({
      baseUrl: '', apiKey: '', model: '',
      imageApi: {
        enabled: true,
        baseUrl: ' https://img.example.com/v1 ',
        apiKey: 'k',
        model: 'm',
        protocol: 'sd-webui',
        promptPresets: presets,
        activePromptPresetId: 'missing',
      },
    });
    expect(config.imageApi?.protocol).toBe('sd-webui');
    // 生效 id 指向不存在的预设时直接丢弃，避免生图时静默拼错。
    expect(config.imageApi?.activePromptPresetId).toBeUndefined();
    expect(config.imageApi?.promptPresets).toEqual(presets);
  });

  it('omits the default openai protocol so existing configs stay byte-compatible', () => {
    const config = normalizeApiConfig({
      baseUrl: '', apiKey: '', model: '',
      imageApi: { enabled: true, baseUrl: 'https://img.example.com/v1', apiKey: 'k', model: 'm', protocol: 'openai' },
    });
    expect(config.imageApi).not.toHaveProperty('protocol');
  });
});
