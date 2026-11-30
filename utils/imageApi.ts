/**
 * 生图 API 客户端 —— 兼容 OpenAI images 协议的独立端点。
 *
 * 只做一件事：把一句画面描述变成可落库的图片值（`blobref:` 令牌，或接口直接
 * 返回的远程地址）。聊天与哔哔各自负责决定「什么时候该生图」，这里不管是谁调的。
 *
 * 约定：
 *   · 统一 POST `{baseUrl}/images/generations`，不跟随主对话 API 的站点选择；
 *   · 优先要 b64_json，拿到后写进 blob_assets（跟着现有图片备份链路走）；
 *     接口只给 url 时先尝试下载存本地，下载失败退回直接存远程地址；
 *   · 不自动重试（maxRetries=0）：超时不代表上游没出图，重发可能重复扣费；
 *   · 同一模型 + 同一描述在并发中只发一次，避免重 roll / 多入口同时触发。
 */
import type { ImageApiConfig, ImageApiProtocol, ImagePromptPreset } from '../types';
import {
  imageProtocolSupportsReference,
  normalizeApiBaseUrl,
  normalizeImageApiConfig,
  normalizeImageApiProtocol,
} from './apiConfigNormalize';
import { blobToDataUrl, dataUrlToBlob, getBlobForRef, isBlobRef, putImageBlob } from './blobRef';
import { safeFetchJson } from './safeApi';
import { recordApiCall, type ApiCallMeta } from './apiCallLog';
import { trackEvent } from './analytics';

/** 生成结果：ref 直接当作图片消息 content / 哔哔图片字段用。 */
export interface GeneratedImage {
  ref: string;
  /** 部分模型会改写提示词，保留下来便于排查「为什么画成这样」。 */
  revisedPrompt?: string;
}

/** 调用方额外信息：锁脸照 / 参考图候选（已按优先级排好），仅垫图协议会真正使用。 */
export interface ImageGenerationOptions {
  referenceImages?: string[];
}

/** 生图通常比对话慢，但也不该无限等；超时就当本次失败。 */
const IMAGE_REQUEST_TIMEOUT_MS = 120_000;
/** 提示词上限，避免把整段聊天记录塞进生图接口。 */
const MAX_IMAGE_PROMPT_LENGTH = 3500;

/** 反向提示词上限；SD WebUI 用它，其它协议并入正向时也会被正向上限一起截断。 */
const MAX_NEGATIVE_PROMPT_LENGTH = 1000;

const inFlightImages = new Map<string, Promise<GeneratedImage>>();

export const isImageApiReady = (config?: ImageApiConfig | null): config is ImageApiConfig => {
  if (!config || config.enabled !== true) return false;
  if (!normalizeApiBaseUrl(config.baseUrl)) return false;
  // SD WebUI 本地/局域网端点常常没有 Key，模型也用当前加载的那个，所以只要求地址。
  if (normalizeImageApiProtocol(config.protocol) === 'sd-webui') return true;
  return !!String(config.apiKey || '').trim() && !!String(config.model || '').trim();
};

/**
 * 从全局设置里读生图配置。哔哔这类后台流程没有 OSContext，但仍要跟随当前用户空间，
 * 所以直接读共享键 `os_api_config`，不另存副本。
 */
export function readStoredImageApiConfig(): ImageApiConfig | undefined {
  try {
    if (typeof localStorage === 'undefined') return undefined;
    const raw = localStorage.getItem('os_api_config');
    if (!raw) return undefined;
    const stored = JSON.parse(raw)?.imageApi;
    if (!stored || typeof stored !== 'object') return undefined;
    // 走统一归一化，协议 / 提示词预设与设置页保持同一口径。
    return normalizeImageApiConfig(stored as ImageApiConfig);
  } catch {
    return undefined;
  }
}

/** API Key 只留尾号，日志与报错里都不出现完整 Key。 */
export const maskSecret = (value: string): string => {
  const key = String(value || '').trim();
  if (!key) return '(空)';
  return key.length <= 4 ? '****' : `****${key.slice(-4)}`;
};

/**
 * 生图请求体的日志副本：图片二进制 / Base64 只保留 mime 与长度。
 * 目前 `/images/generations` 是纯文生图，请求体里没有图片字段；
 * 之后若接 images/edits 等垫图端点，这里会把这些字段自动收成摘要。
 */
export const sanitizeImagePayloadForLog = (value: unknown): unknown => {
  if (typeof value === 'string') {
    if (/^data:/.test(value)) {
      const mime = /^data:([^;,]*)/.exec(value)?.[1] || 'unknown';
      return { kind: 'data-url', mime, length: value.length };
    }
    return value;
  }
  if (Array.isArray(value)) return value.map(sanitizeImagePayloadForLog);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>)
      .map(([key, item]) => [key, sanitizeImagePayloadForLog(item)]));
  }
  return value;
};

/** 把一次真实请求打到浏览器控制台：F12 → Console，过滤 `[IMAGE]` 即可看到。 */
const logImageRequest = (
  url: string,
  body: Record<string, unknown>,
  apiKey: string,
  contentType = 'application/json',
) => {
  try {
    console.info('[IMAGE] 生图请求', {
      url,
      headers: {
        'Content-Type': contentType,
        Authorization: `Bearer ${maskSecret(apiKey)}`,
      },
      body: sanitizeImagePayloadForLog(body),
    });
  } catch { /* 日志本身不能影响生图 */ }
};

/** 响应摘要：只看字段形态，不打印图片内容，用来判断中转站是否真的按所选协议处理。 */
const logImageResponse = (url: string, response: any) => {
  try {
    const rows = Array.isArray(response?.data) ? response.data : [];
    const item = rows[0];
    console.info('[IMAGE] 生图响应', {
      url,
      dataLength: rows.length,
      itemKeys: item && typeof item === 'object' ? Object.keys(item) : [],
      hasB64: typeof item?.b64_json === 'string',
      hasUrl: typeof item?.url === 'string',
      hasRevisedPrompt: typeof item?.revised_prompt === 'string',
      imagesLength: Array.isArray(response?.images) ? response.images.length : 0,
    });
  } catch { /* 同上 */ }
};

/**
 * 拉取生图模型列表：只请求模型清单，不真正生图、不消耗绘图额度。
 *   · openai / openai-edits → `GET /models`；
 *   · sd-webui → `GET /sdapi/v1/sd-models`（无 Key 也允许）。
 * 仅用于设置页填充模型下拉；连通性验证交给实际生图请求。
 */
export async function fetchImageModels(
  config: Pick<ImageApiConfig, 'baseUrl' | 'apiKey' | 'protocol'>,
  timeoutMs = 15_000,
): Promise<string[]> {
  const baseUrl = normalizeApiBaseUrl(config.baseUrl);
  if (!baseUrl) throw new Error('请先填写 Base URL');
  const protocol = normalizeImageApiProtocol(config.protocol);
  const apiKey = String(config.apiKey || '').trim();
  if (!apiKey && protocol !== 'sd-webui') throw new Error('请先填写 API Key');

  const endpoint = protocol === 'sd-webui' ? `${baseUrl}/sdapi/v1/sd-models` : `${baseUrl}/models`;
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1000, timeoutMs));
  try {
    const response = await fetch(endpoint, { method: 'GET', headers, signal: controller.signal });
    if (!response.ok) {
      const detail = (await response.text().catch(() => '')).replace(/\s+/g, ' ').trim().slice(0, 160);
      throw new Error(`HTTP ${response.status}${detail ? `：${detail}` : ''}`);
    }
    const data: any = await response.json().catch(() => null);
    if (protocol === 'sd-webui') {
      const rows = Array.isArray(data) ? data : Array.isArray(data?.data) ? data.data : [];
      return Array.from(new Set(rows
        .map((row: any) => typeof row === 'string' ? row : row?.title || row?.model_name)
        .filter((id: unknown): id is string => typeof id === 'string' && !!id.trim())
        .map((id: string) => id.trim())));
    }
    const rows = Array.isArray(data?.data) ? data.data : Array.isArray(data?.models) ? data.models : [];
    const ids: string[] = rows
      .map((row: any) => typeof row === 'string' ? row : row?.id || row?.name)
      .filter((id: unknown): id is string => typeof id === 'string' && !!id.trim())
      .map((id: string) => id.trim());
    return Array.from(new Set(ids));
  } catch (error) {
    if ((error as any)?.name === 'AbortError') throw new Error('连接超时，请检查 Base URL 与网络');
    throw friendlyImageError(error);
  } finally {
    clearTimeout(timer);
  }
}

const resolveActivePromptPreset = (config: ImageApiConfig): ImagePromptPreset | undefined => {
  const presets = config.promptPresets || [];
  if (!presets.length) return undefined;
  return presets.find(preset => preset.id === config.activePromptPresetId);
};

interface ComposedImagePrompt {
  positive: string;
  negative: string;
  /** 反向词无法单独传，只能并入正向约束。 */
  mergedNegative: boolean;
}

/**
 * 组装最终提示词：
 *   · 正向预设永远拼在最前排，其次才是本轮的画面描述（已含角色外貌配置）；
 *   · sd-webui 支持 negative_prompt，单独发；
 *   · openai / openai-edits 没有该字段（DALL·E 3 收未知参数会 400），反向词以
 *     「避免出现：…」并入正向，并在日志里明确记录，绝不假装生效。
 */
const composeImagePrompt = (basePrompt: string, config: ImageApiConfig): ComposedImagePrompt => {
  const preset = resolveActivePromptPreset(config);
  const presetPositive = String(preset?.positive || '').trim();
  const negative = String(preset?.negative || '').replace(/\s+/g, ' ').trim().slice(0, MAX_NEGATIVE_PROMPT_LENGTH);
  const protocol = normalizeImageApiProtocol(config.protocol);
  const supportsNegative = protocol === 'sd-webui';
  const mergedNegative = !!negative && !supportsNegative;

  const parts = [presetPositive, String(basePrompt || '').trim()].filter(Boolean);
  if (mergedNegative) parts.push(`避免出现：${negative}`);
  return {
    positive: cleanImagePrompt(parts.join('\n')),
    negative,
    mergedNegative,
  };
};

/** 参考图值 → Blob：blobref 读本机库、data URL 直接转、http(s) 外链下载。 */
const loadReferenceBlob = async (value: string): Promise<{ blob: Blob; sources: string }> => {
  const raw = String(value || '').trim();
  if (!raw) throw new Error('参考图为空');
  if (isBlobRef(raw)) {
    const blob = await getBlobForRef(raw);
    if (!blob || !blob.size) throw new Error('本机参考图已丢失，请在神经连接 → 外貌里重新上传');
    return { blob, sources: 'blobref' };
  }
  if (raw.startsWith('data:')) {
    try {
      return { blob: dataUrlToBlob(raw), sources: 'data-url' };
    } catch {
      throw new Error('参考图数据无法解析，请重新上传');
    }
  }
  if (/^https?:\/\//i.test(raw)) {
    let response: Response;
    try {
      response = await fetch(raw);
    } catch {
      throw new Error('参考图外链下载失败（图床可能不允许跨域），请换支持 CORS 的图床或改用本地上传');
    }
    if (!response.ok) throw new Error(`参考图外链下载失败：HTTP ${response.status}`);
    const blob = await response.blob();
    if (!blob.size) throw new Error('参考图外链内容为空');
    if (!/^image\//i.test(blob.type || '')) throw new Error('参考图外链不是图片');
    return { blob, sources: 'url' };
  }
  throw new Error('参考图只支持本机上传或 http/https 外链');
};

const blobFileName = (blob: Blob): string => {
  const type = (blob.type || 'image/png').toLowerCase();
  const ext = type.includes('jpeg') ? 'jpg' : type.includes('webp') ? 'webp' : type.includes('gif') ? 'gif' : 'png';
  return `reference.${ext}`;
};

/** 带超时的裸 fetch，用于 multipart（不能走 safeFetchJson 的 JSON 管线）。 */
const fetchWithTimeout = async (url: string, init: RequestInit): Promise<Response> => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('timeout')), IMAGE_REQUEST_TIMEOUT_MS);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (error) {
    if ((error as any)?.name === 'AbortError') throw new Error('生图请求超时');
    throw friendlyImageError(error);
  } finally {
    clearTimeout(timer);
  }
};

const readJsonResponse = async (response: Response): Promise<any> => {
  if (!response.ok) {
    const detail = (await response.text().catch(() => '')).replace(/\s+/g, ' ').trim().slice(0, 200);
    throw new Error(`HTTP ${response.status}${detail ? `：${detail}` : ''}`);
  }
  try {
    return await response.json();
  } catch {
    throw new Error('生图接口返回的不是 JSON');
  }
};

const cleanImagePrompt = (prompt: string): string =>
  String(prompt || '').replace(/\s+/g, ' ').trim().slice(0, MAX_IMAGE_PROMPT_LENGTH);

/**
 * 把接口错误翻成人话。浏览器直连第三方生图端点最常见的失败是 CORS，
 * 原始信息只有一个 "Failed to fetch"，不说清楚用户会以为是自己的 Key 错了。
 */
const friendlyImageError = (error: unknown): Error => {
  const message = error instanceof Error ? error.message : String(error || '');
  if (/failed to fetch|networkerror|load failed|network request failed/i.test(message)) {
    return new Error('生图请求失败：接口拒绝浏览器直连（跨域）或网络不可达，请确认 Base URL 支持 CORS');
  }
  return error instanceof Error ? error : new Error(message || '生图请求失败');
};

/** 从 data[0] 里取出图片：优先 base64，其次远程地址。 */
const storeGeneratedImage = async (item: any): Promise<GeneratedImage> => {
  const revisedPrompt = typeof item?.revised_prompt === 'string' && item.revised_prompt.trim()
    ? item.revised_prompt.trim()
    : undefined;

  const b64 = typeof item?.b64_json === 'string' ? item.b64_json.trim() : '';
  if (b64) {
    const dataUrl = b64.startsWith('data:') ? b64 : `data:image/png;base64,${b64}`;
    const token = await putImageBlob(dataUrlToBlob(dataUrl));
    return { ref: token, revisedPrompt };
  }

  const remoteUrl = typeof item?.url === 'string' ? item.url.trim() : '';
  if (!remoteUrl) throw new Error('生图接口没有返回图片');

  // 能下载就存本地（远程地址常带有效期）；下载失败仍返回原地址，让图片至少能显示。
  try {
    const response = await fetch(remoteUrl);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const blob = await response.blob();
    if (!blob.size) throw new Error('空图片');
    const token = await putImageBlob(blob);
    return { ref: token, revisedPrompt };
  } catch {
    return { ref: remoteUrl, revisedPrompt };
  }
};

/** 依次尝试参考图候选：外链失败时还能退回本机锁脸照，而不是整次生图直接挂掉。 */
const pickReferenceBlob = async (candidates: string[]): Promise<{ blob: Blob; sources: string }> => {
  let lastError: Error | null = null;
  for (const value of candidates) {
    try {
      return await loadReferenceBlob(value);
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error || '参考图不可用'));
    }
  }
  throw lastError || new Error('没有可用的参考图');
};

/**
 * 参考图全部取不到时的统一降级：不把「下载失败」升级成整次生图失败，
 * 而是退回纯文本生图。日志明确记录，避免用户以为垫图生效了。
 */
const loadFirstUsableReference = async (
  candidates: string[],
  protocol: ImageApiProtocol,
): Promise<{ blob: Blob; sources: string } | null> => {
  if (!candidates.length) return null;
  try {
    return await pickReferenceBlob(candidates);
  } catch (error) {
    console.warn('[IMAGE] 参考图不可用，已降级为纯文生图', {
      protocol,
      references: candidates.length,
      message: error instanceof Error ? error.message : String(error || ''),
    });
    return null;
  }
};

/** OpenAI 官方图片模型支持 1024x1024；未知中转模型不猜尺寸，避免 400。 */
const supportsStandardImageSize = (model: string): boolean => /dall-e-[23]|gpt-image-1/i.test(model);

interface OpenAiParamOptions {
  responseFormat: boolean;
  size: boolean;
}

/** 只有和参数相关的拒绝才值得摘参数重试；鉴权、网络、超时等错误直接抛。 */
const isParameterRejection = (message: string): boolean =>
  /response_format|negative_prompt|\bsize\b|unsupported|unknown (?:parameter|field)|invalid (?:parameter|value)|参数/i.test(message);

/**
 * 按参数能力发送，遇到 400 逐项摘掉不支持的参数（response_format → size）。
 * 每次被拒绝都发生在出图之前，重发不会重复扣费；最多三次，仍失败就如实报错。
 */
const sendWithParameterFallback = async <T>(
  send: (options: OpenAiParamOptions) => Promise<T>,
  initial: OpenAiParamOptions,
): Promise<T> => {
  const options = {...initial};
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await send(options);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error || '');
      if (!isParameterRejection(message)) throw friendlyImageError(error);
      const before = `${options.responseFormat}:${options.size}`;
      if (/response_format/i.test(message)) options.responseFormat = false;
      else if (/(^|[^a-z_])size([^a-z_]|$)/i.test(message)) options.size = false;
      else options.responseFormat = false;
      if (`${options.responseFormat}:${options.size}` === before) {
        if (options.size) options.size = false;
        else throw friendlyImageError(error);
      }
    }
  }
  throw new Error('生图请求失败：模型拒绝了全部可选参数，请在设置里切换到兼容的模型或协议');
};

interface ImageRunContext {
  config: ImageApiConfig;
  composed: ComposedImagePrompt;
  callMeta: ApiCallMeta;
  apiKey: string;
  baseUrl: string;
}

/** 纯文生图：保持原有 /images/generations 行为不变。 */
const runOpenAiGenerations = async (ctx: ImageRunContext): Promise<GeneratedImage> => {
  const url = `${ctx.baseUrl}/images/generations`;
  const headers = {
    'Content-Type': 'application/json',
    'Authorization': `Bearer ${ctx.apiKey}`,
  };
  const buildBody = (options: OpenAiParamOptions): string => JSON.stringify({
    model: ctx.config.model.trim(),
    prompt: ctx.composed.positive,
    n: 1,
    // 官方模型才带标准尺寸；Flux / SD 等中转模型不带，免得被当成非法参数。
    ...(options.size ? {size: '1024x1024'} : {}),
    ...(options.responseFormat ? {response_format: 'b64_json'} : {}),
  });
  // 每次真正发出的 HTTP 尝试都记一笔（生图没有 token，显式标 0）；
  // 调用记录面板因此能看到「发了 / 成了 / 失败了」，而不是只剩成功结果。
  const send = async (options: OpenAiParamOptions) => {
    const body = buildBody(options);
    const startedAt = Date.now();
    logImageRequest(url, JSON.parse(body), ctx.apiKey);
    try {
      const response = await safeFetchJson(url, {method: 'POST', headers, body}, 0, IMAGE_REQUEST_TIMEOUT_MS, ctx.callMeta);
      logImageResponse(url, response);
      recordApiCall({url, body: JSON.parse(body), ok: true, response, durationMs: Date.now() - startedAt, meta: ctx.callMeta, zeroTokens: true});
      return response;
    } catch (error) {
      console.warn('[IMAGE] 生图请求失败', {url, message: error instanceof Error ? error.message : String(error || '')});
      recordApiCall({url, body: JSON.parse(body), ok: false, durationMs: Date.now() - startedAt, meta: ctx.callMeta, zeroTokens: true});
      throw error;
    }
  };

  const data = await sendWithParameterFallback(send, {
    responseFormat: true,
    size: supportsStandardImageSize(ctx.config.model),
  });
  const item = Array.isArray(data?.data) ? data.data[0] : null;
  if (!item) throw new Error('生图接口返回格式不兼容（缺少 data[0]）');
  return storeGeneratedImage(item);
};

/**
 * OpenAI 垫图：/images/edits 必须是 multipart 文件，不接受 URL 字段。
 * 外链会先下载成 Blob 再作为文件上传；只有确认取到图时调用方才会走到这里。
 */
const runOpenAiEdits = async (
  ctx: ImageRunContext,
  reference: { blob: Blob; sources: string },
): Promise<GeneratedImage> => {
  const { blob, sources } = reference;
  const url = `${ctx.baseUrl}/images/edits`;

  const buildForm = (options: OpenAiParamOptions): FormData => {
    const form = new FormData();
    form.append('model', ctx.config.model.trim());
    form.append('prompt', ctx.composed.positive);
    form.append('n', '1');
    if (options.size) form.append('size', '1024x1024');
    if (options.responseFormat) form.append('response_format', 'b64_json');
    form.append('image', blob, blobFileName(blob));
    return form;
  };
  // 日志里只留图片摘要（来源 / mime / 字节数），不打印任何图片内容。
  const summary = {
    model: ctx.config.model.trim(),
    prompt: ctx.composed.positive,
    n: 1,
    size: supportsStandardImageSize(ctx.config.model) ? '1024x1024' : '(默认)',
    image: { source: sources, mime: blob.type || 'image/png', bytes: blob.size },
  };
  const headers: Record<string, string> = ctx.apiKey ? { Authorization: `Bearer ${ctx.apiKey}` } : {};

  const send = async (options: OpenAiParamOptions) => {
    const startedAt = Date.now();
    logImageRequest(url, summary, ctx.apiKey, 'multipart/form-data');
    try {
      const response = await fetchWithTimeout(url, { method: 'POST', headers, body: buildForm(options) });
      const data = await readJsonResponse(response);
      logImageResponse(url, data);
      recordApiCall({url, body: summary, ok: true, response: data, durationMs: Date.now() - startedAt, meta: ctx.callMeta, zeroTokens: true});
      return data;
    } catch (error) {
      console.warn('[IMAGE] 生图请求失败', {url, message: error instanceof Error ? error.message : String(error || '')});
      recordApiCall({url, body: summary, ok: false, durationMs: Date.now() - startedAt, meta: ctx.callMeta, zeroTokens: true});
      throw error;
    }
  };

  const data = await sendWithParameterFallback(send, {
    responseFormat: true,
    size: supportsStandardImageSize(ctx.config.model),
  });
  const item = Array.isArray(data?.data) ? data.data[0] : null;
  if (!item) throw new Error('生图接口返回格式不兼容（缺少 data[0]）');
  return storeGeneratedImage(item);
};

/**
 * Stable Diffusion WebUI：有可用参考图走 /img2img（init_images 必须 base64），
 * 没有走 /txt2img；negative_prompt 是该协议的正式字段，单独发送。
 */
const runSdWebui = async (
  ctx: ImageRunContext,
  reference: { blob: Blob; sources: string } | null,
): Promise<GeneratedImage> => {
  const initImage = reference ? await blobToDataUrl(reference.blob) : null;
  const url = `${ctx.baseUrl}/sdapi/v1/${initImage ? 'img2img' : 'txt2img'}`;
  const requestBody: Record<string, unknown> = {
    prompt: ctx.composed.positive,
    width: 1024,
    height: 1024,
    ...(ctx.composed.negative ? { negative_prompt: ctx.composed.negative } : {}),
    ...(initImage ? { init_images: [initImage], denoising_strength: 0.6 } : {}),
  };
  const body = JSON.stringify(requestBody);
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (ctx.apiKey) headers.Authorization = `Bearer ${ctx.apiKey}`;

  const startedAt = Date.now();
  // 调用记录只存摘要：init_images 可能是几 MB 的 base64，不能整段进日志库。
  const loggedBody = sanitizeImagePayloadForLog(requestBody) as Record<string, unknown>;
  logImageRequest(url, requestBody, ctx.apiKey);
  try {
    const data = await safeFetchJson(url, {method: 'POST', headers, body}, 0, IMAGE_REQUEST_TIMEOUT_MS, ctx.callMeta);
    logImageResponse(url, data);
    recordApiCall({url, body: loggedBody, ok: true, response: data, durationMs: Date.now() - startedAt, meta: ctx.callMeta, zeroTokens: true});
    const images = Array.isArray(data?.images) ? data.images : [];
    const raw = typeof images[0] === 'string' ? images[0].trim() : '';
    if (!raw) throw new Error('SD WebUI 没有返回图片（images 为空）');
    const dataUrl = raw.startsWith('data:') ? raw : `data:image/png;base64,${raw}`;
    return { ref: await putImageBlob(dataUrlToBlob(dataUrl)) };
  } catch (error) {
    console.warn('[IMAGE] 生图请求失败', {url, message: error instanceof Error ? error.message : String(error || '')});
    recordApiCall({url, body: loggedBody, ok: false, durationMs: Date.now() - startedAt, meta: ctx.callMeta, zeroTokens: true});
    throw friendlyImageError(error);
  }
};

/**
 * 调一次生图接口。调用方负责前置判断（聊天的标签抽取、哔哔的主帖检查），
 * 这里只校验配置是否完整，并按协议选择端点。
 *
 * 协议不支持参考图时不会假装把图传上去：只保留文本，并在控制台明确记录；
 * 反向词在 openai / openai-edits 下并入正向，只有 sd-webui 会单独发送。
 */
export async function generateImageWithApi(
  prompt: string,
  config: ImageApiConfig,
  meta?: ApiCallMeta,
  options?: ImageGenerationOptions,
): Promise<GeneratedImage> {
  if (!isImageApiReady(config)) {
    throw new Error('生图 API 已开启，但 URL、Key 或模型尚未填写完整');
  }
  const protocol = normalizeImageApiProtocol(config.protocol);
  const composed = composeImagePrompt(prompt, config);
  if (!composed.positive) throw new Error('生图描述为空');
  if (composed.mergedNegative) {
    console.info('[IMAGE] 反向提示词已并入正向（该协议没有 negative_prompt 字段）', {
      protocol,
      negativeLength: composed.negative.length,
    });
  }
  const referenceImages = (options?.referenceImages || [])
    .map(value => String(value || '').trim())
    .filter(Boolean);
  if (referenceImages.length && !imageProtocolSupportsReference(protocol)) {
    console.info('[IMAGE] 参考图未使用（当前协议只做纯文生图）', {
      protocol,
      references: referenceImages.length,
    });
  }

  const requestKey = [
    config.model.trim(),
    protocol,
    composed.positive,
    composed.negative,
    referenceImages[0] || '',
  ].join('\n');
  const existing = inFlightImages.get(requestKey);
  if (existing) return existing;

  const request = (async () => {
    const analyticsSource = meta?.appName === '哔哔'
      ? '哔哔'
      : meta?.appName === '情侣空间'
        ? '情侣空间'
        : '聊天';
    // 只有真的取到一张参考图才算「可垫图」；没填、外链失败、本机图丢失都退回纯文本。
    const reference = protocol === 'openai' ? null : await loadFirstUsableReference(referenceImages, protocol);
    const effectiveProtocol = protocol === 'openai-edits' && !reference ? 'openai' : protocol;
    if (protocol === 'openai-edits' && !reference) {
      console.info('[IMAGE] images/edits 没有可用参考图，已降级为 images/generations', {
        references: referenceImages.length,
      });
    }
    const ctx: ImageRunContext = {
      config,
      composed,
      callMeta: {...meta, purpose: meta?.purpose || '角色生图'},
      apiKey: String(config.apiKey || '').trim(),
      baseUrl: normalizeApiBaseUrl(config.baseUrl),
    };
    try {
      const generated = effectiveProtocol === 'sd-webui'
        ? await runSdWebui(ctx, reference)
        : effectiveProtocol === 'openai-edits'
          ? await runOpenAiEdits(ctx, reference!)
          : await runOpenAiGenerations(ctx);
      trackEvent('生图', {来源: analyticsSource, 结果: '完成'});
      return generated;
    } catch (error) {
      trackEvent('生图', {来源: analyticsSource, 结果: '失败'});
      throw error;
    }
  })();

  inFlightImages.set(requestKey, request);
  try {
    return await request;
  } finally {
    inFlightImages.delete(requestKey);
  }
}
