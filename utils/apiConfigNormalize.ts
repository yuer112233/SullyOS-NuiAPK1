import type { APIConfig, ApiPreset, AudioApiSongQuality, DialogueApiConfig, ImageApiConfig, ImageApiProtocol, ImagePromptPreset, VisionApiConfig, VisionImageQuality } from '../types';
import { normalizeLlmBaseUrl } from './llmEndpoint';

// Clipboard contents can carry zero-width characters that String.trim() does not
// remove. They are never valid at the edges of an API URL, token, or model id.
const EDGE_INVISIBLE_CHARS = /^[\s\u200B-\u200D\u2060\uFEFF]+|[\s\u200B-\u200D\u2060\uFEFF]+$/g;

const cleanEdgeCharacters = (value: unknown): string =>
  String(value ?? '').replace(EDGE_INVISIBLE_CHARS, '');

export const normalizeApiBaseUrl = (value: unknown): string =>
  cleanEdgeCharacters(value).replace(/\/+$/, '');

export const normalizeApiCredential = (value: unknown): string =>
  cleanEdgeCharacters(value);

export const normalizeApiModel = (value: unknown): string =>
  cleanEdgeCharacters(value);

export const normalizeVisionImageQuality = (value: unknown): VisionImageQuality =>
  value === 'high' || value === 'compressed' ? value : 'original';

/** 生图协议白名单。缺省 / 未知一律按 openai 纯文生图处理，保证旧配置路径不变。 */
export const normalizeImageApiProtocol = (value: unknown): ImageApiProtocol =>
  value === 'openai-edits' || value === 'sd-webui' ? value : 'openai';

/** 该协议是否真的能把参考图送进模型（不是只拼提示词）。 */
export const imageProtocolSupportsReference = (protocol: unknown): boolean => {
  const resolved = normalizeImageApiProtocol(protocol);
  return resolved === 'openai-edits' || resolved === 'sd-webui';
};

export const IMAGE_API_PROTOCOL_OPTIONS: Array<{ value: ImageApiProtocol; label: string }> = [
  { value: 'openai', label: 'OpenAI /images/generations（纯文生图）' },
  { value: 'openai-edits', label: 'OpenAI /images/edits（垫图）' },
  { value: 'sd-webui', label: 'Stable Diffusion WebUI（支持反向词 / img2img）' },
];

/** 预设文本上限：只防误粘整段聊天，正常书写完全够用。 */
const MAX_PRESET_NAME = 60;
const MAX_PRESET_POSITIVE = 2000;
const MAX_PRESET_NEGATIVE = 1000;
const MAX_PRESETS = 20;

const cleanPresetText = (value: unknown, limit: number): string =>
  String(value ?? '').replace(/\s+$/g, '').replace(/^\s+/g, '').slice(0, limit);

/** 归一化提示词预设：去空白、丢弃空预设、去重 id、限制数量。 */
export function normalizeImagePromptPresets(value: unknown): ImagePromptPreset[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const presets: ImagePromptPreset[] = [];
  for (let index = 0; index < value.length && presets.length < MAX_PRESETS; index++) {
    const item = value[index] as Partial<ImagePromptPreset> | null | undefined;
    if (!item || typeof item !== 'object') continue;
    const positive = cleanPresetText(item.positive, MAX_PRESET_POSITIVE);
    const negative = cleanPresetText(item.negative, MAX_PRESET_NEGATIVE);
    // 正向和反向都空 = 没有内容的预设，不占位置也不写进备份。
    if (!positive && !negative) continue;
    const name = cleanPresetText(item.name, MAX_PRESET_NAME) || `预设 ${presets.length + 1}`;
    const rawId = typeof item.id === 'string' ? item.id.trim().slice(0, 80) : '';
    let id = rawId || `preset-${index + 1}`;
    while (seen.has(id)) id = `${id}-${presets.length + 1}`;
    seen.add(id);
    presets.push({ id, name, positive, negative });
  }
  return presets;
}

/** 生图配置归一化：协议、预设与生效 id 都跟随 os_api_config，不新增存储键。 */
export function normalizeImageApiConfig(imageApi: ImageApiConfig): ImageApiConfig {
  const protocol = normalizeImageApiProtocol(imageApi.protocol);
  const promptPresets = normalizeImagePromptPresets(imageApi.promptPresets);
  const activePromptPresetId = promptPresets.some(preset => preset.id === imageApi.activePromptPresetId)
    ? imageApi.activePromptPresetId
    : undefined;
  return {
    enabled: imageApi.enabled === true,
    baseUrl: normalizeApiBaseUrl(imageApi.baseUrl),
    apiKey: normalizeApiCredential(imageApi.apiKey),
    model: normalizeApiModel(imageApi.model),
    // openai 是缺省值，不写进配置，保持存量 JSON 与测试口径不变。
    ...(protocol === 'openai' ? {} : { protocol }),
    ...(promptPresets.length ? { promptPresets } : {}),
    ...(activePromptPresetId ? { activePromptPresetId } : {}),
  };
}

const AUDIO_SONG_QUALITIES = ['standard', 'exhigh', 'lossless'] as const;

export const normalizeAudioSongQuality = (value: unknown): AudioApiSongQuality =>
  (AUDIO_SONG_QUALITIES as readonly string[]).includes(String(value))
    ? value as AudioApiSongQuality
    : 'exhigh';

const normalizePositiveInt = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined;

const normalizePresetMeta = (slot: { presetId?: unknown; presetFp?: unknown }) => {
  const presetId = typeof slot.presetId === 'string' ? cleanEdgeCharacters(slot.presetId) : '';
  const presetFp = typeof slot.presetFp === 'string' ? cleanEdgeCharacters(slot.presetFp) : '';
  return {
    ...(presetId ? { presetId } : {}),
    ...(presetId && presetFp ? { presetFp } : {}),
  };
};

export function normalizeDialogueSlot(slot: DialogueApiConfig): DialogueApiConfig {
  const apiType = slot.apiType === 'anthropic' || slot.apiType === 'openai' ? slot.apiType : undefined;
  const maxTokens = normalizePositiveInt(slot.maxTokens);
  return {
    baseUrl: normalizeLlmBaseUrl(normalizeApiBaseUrl(slot.baseUrl), apiType),
    ...(apiType ? { apiType } : {}),
    apiKey: normalizeApiCredential(slot.apiKey),
    model: normalizeApiModel(slot.model),
    ...(typeof slot.stream === 'boolean' ? { stream: slot.stream } : {}),
    ...(typeof slot.temperature === 'number' && Number.isFinite(slot.temperature) ? { temperature: slot.temperature } : {}),
    ...(maxTokens !== undefined ? { maxTokens } : {}),
    ...normalizePresetMeta(slot),
  };
}

const normalizeOptionalDialogueSlot = (slot: DialogueApiConfig | undefined): DialogueApiConfig | undefined => {
  if (!slot || typeof slot !== 'object') return undefined;
  const normalized = normalizeDialogueSlot(slot);
  if (!normalized.presetId && !normalized.baseUrl && !normalized.apiKey && !normalized.model) {
    return undefined;
  }
  return normalized;
};

function normalizeVisionSlot(visionApi: VisionApiConfig): VisionApiConfig {
  const apiType = visionApi.apiType === 'anthropic' || visionApi.apiType === 'openai' ? visionApi.apiType : undefined;
  const maxTokens = normalizePositiveInt(visionApi.maxTokens);
  return {
    enabled: visionApi.enabled === true,
    imageQuality: normalizeVisionImageQuality(visionApi.imageQuality),
    ...(apiType ? { apiType } : {}),
    baseUrl: normalizeLlmBaseUrl(normalizeApiBaseUrl(visionApi.baseUrl), apiType),
    apiKey: normalizeApiCredential(visionApi.apiKey),
    model: normalizeApiModel(visionApi.model),
    ...(typeof visionApi.stream === 'boolean' ? { stream: visionApi.stream } : {}),
    ...(typeof visionApi.temperature === 'number' && Number.isFinite(visionApi.temperature) ? { temperature: visionApi.temperature } : {}),
    ...(maxTokens !== undefined ? { maxTokens } : {}),
    ...normalizePresetMeta(visionApi),
  };
}

export function normalizeApiConfig(config: APIConfig): APIConfig {
  const visionApi = config.visionApi;
  const audioApi = config.audioApi;
  const imageApi = config.imageApi;
  const emotionApi = normalizeOptionalDialogueSlot(config.emotionApi);
  const thinkingTranslationApi = normalizeOptionalDialogueSlot(config.thinkingTranslationApi);
  const meta = normalizePresetMeta(config);
  const next: APIConfig = {
    ...config,
    baseUrl: normalizeLlmBaseUrl(normalizeApiBaseUrl(config.baseUrl), config.apiType),
    apiKey: normalizeApiCredential(config.apiKey),
    model: normalizeApiModel(config.model),
    presetId: meta.presetId,
    presetFp: meta.presetFp,
    emotionApi,
    thinkingTranslationApi,
    ...(visionApi ? { visionApi: normalizeVisionSlot(visionApi) } : {}),
    ...(audioApi ? { audioApi: { enabled: audioApi.enabled === true, baseUrl: normalizeApiBaseUrl(audioApi.baseUrl), apiKey: normalizeApiCredential(audioApi.apiKey), model: normalizeApiModel(audioApi.model), songQuality: normalizeAudioSongQuality(audioApi.songQuality) } } : {}),
    ...(imageApi ? { imageApi: normalizeImageApiConfig(imageApi) } : {}),
    ...(config.minimaxApiKey !== undefined ? { minimaxApiKey: normalizeApiCredential(config.minimaxApiKey) } : {}),
    ...(config.minimaxGroupId !== undefined ? { minimaxGroupId: normalizeApiCredential(config.minimaxGroupId) } : {}),
    ...(config.fishAudioApiKey !== undefined ? { fishAudioApiKey: normalizeApiCredential(config.fishAudioApiKey) } : {}),
    ...(config.elevenLabsApiKey !== undefined ? { elevenLabsApiKey: normalizeApiCredential(config.elevenLabsApiKey) } : {}),
    ...(config.aceStepApiKey !== undefined ? { aceStepApiKey: normalizeApiCredential(config.aceStepApiKey) } : {}),
  };
  if (!next.presetId) delete next.presetId;
  if (!next.presetFp) delete next.presetFp;
  if (!next.emotionApi) delete next.emotionApi;
  if (!next.thinkingTranslationApi) delete next.thinkingTranslationApi;
  return next;
}

/**
 * 主对话配置的一次保存：合并、脱离预设、规范化。OSContext.updateApiConfig 与它的测试共用这一份。
 * 改了连接字段却没显式传 presetId，就是转成单独填写，旧的预设引用要一起去掉。
 */
export function mergeApiConfigUpdate(prev: APIConfig, updates: Partial<APIConfig>): APIConfig {
  const merged: APIConfig = { ...prev, ...updates };
  const touchedMainConn = 'baseUrl' in updates || 'apiKey' in updates || 'model' in updates || 'apiType' in updates;
  if (touchedMainConn && !('presetId' in updates)) {
    delete merged.presetId;
    delete merged.presetFp;
  }
  return normalizeApiConfig(merged);
}

export function normalizeApiPreset(preset: ApiPreset): ApiPreset {
  const normalizedConfig = normalizeApiConfig(preset.config);
  // 预设本身是引用源头，不嵌套指向其他预设，也不携带识图/副 API 等全局附带块。
  delete normalizedConfig.presetId;
  delete normalizedConfig.presetFp;
  delete normalizedConfig.visionApi;
  delete normalizedConfig.emotionApi;
  delete normalizedConfig.thinkingTranslationApi;
  return {
    ...preset,
    name: String(preset.name ?? '').trim(),
    ...(preset.group?.trim() ? { group: preset.group.trim() } : { group: undefined }),
    config: normalizedConfig,
  };
}
