/**
 * Unified speech-to-text (STT) — used by the Call app for voice input.
 *
 * Supports three user-selectable STT routes:
 *   - 'minimax'    → MiniMax official ASR (`POST /v1/speech_to_text`, model `asr-1.0`)
 *   - 'fishaudio'  → Fish Audio official ASR (`POST /v1/asr`, model `transcribe-1-pro`)
 *   - 'elevenlabs' → ElevenLabs official Scribe (`POST /v1/speech-to-text`, model `scribe_v2`)
 *
 * Strict policy:
 *   - Paid STT providers are only selectable/usable when the corresponding official platform
 *     API Key is configured.
 *   - Never fall back to unrelated third-party dialogue LLM endpoints or non-MiniMax keys.
 */
import { Capacitor } from '@capacitor/core';
import type { APIConfig, SttProvider } from '../types';
import { normalizeApiKey } from './minimaxApiKey';
import { getMinimaxRegion, normalizeMinimaxRegion } from './minimaxEndpoint';
import { getProxyWorkerUrl } from './proxyWorker';
import { isStaticWebDeployment } from './staticWebDeployment';
import { formatUnknownError } from './errorSelfCheck';
import { summarizeHtmlErrorBody } from './networkFailureDiagnosis';

export interface SttCallbacks {
  onPartial?: (text: string) => void;
  /** Fired once with the final transcript when recognition settles. */
  onFinal?: (text: string) => void;
  /** Fired when an API provider starts/finishes uploading & transcribing recorded audio. */
  onTranscribing?: (transcribing: boolean) => void;
  /** Fired on any recognition error (already turned into a friendly message). */
  onError?: (message: string) => void;
  /** Fired when the session ends for any reason (success, error, or stop). */
  onEnd?: () => void;
  /** Cloud mode only: mic input level 0..1, ~10 times/sec — drives the waveform UI. */
  onLevel?: (level: number) => void;
  /** Cloud mode only: recording stopped, upload/recognition in flight — show a busy state. */
  onRecognizing?: () => void;
  /** Cloud mode only: 录音结束、拿到完整音频 Blob（面试音频说话状态分析用；系统/浏览器识别拿不到音频流，不触发）。 */
  onAudioBlob?: (blob: Blob) => void;
}

export interface SttSession {
  /** Stop listening (and trigger transcription for API providers). Safe to call multiple times. */
  stop: () => void;
}

/**
 * Fork 保留的通用云端 STT 配置（OpenAI 兼容 /v1/audio/transcriptions，如 SiliconFlow
 * SenseVoice / Groq Whisper）。上游改成了官方三厂商模型（SttProvider），但 fork 的
 * 兼容任意端点的云端识别（如 CallApp 的 sttOverride）走 startCloudStt。
 */
export interface SttProviderConfig {
  provider?: 'system' | 'cloud';
  baseUrl?: string;
  apiKey?: string;
  model?: string;
  /** 专属识别热词（prompt），原样作为 /audio/transcriptions 的 prompt 参数发出去 */
  prompt?: string;
}

export interface SttProviderOption {
  id: SttProvider;
  label: string;
  shortLabel: string;
  desc: string;
  keyHint: string;
}

export const STT_PROVIDER_OPTIONS: SttProviderOption[] = [
  {
    id: 'minimax',
    label: 'MiniMax ASR',
    shortLabel: 'MiniMax',
    desc: '海螺官方 asr-1.0 · 支持中/粤/英/日等多语种与中英混说',
    keyHint: '需先填写 MiniMax API Key',
  },
  {
    id: 'fishaudio',
    label: '鱼声 Fish ASR',
    shortLabel: '鱼声 Fish',
    desc: '官方 transcribe-1-pro · 口语与多语种转写准确',
    keyHint: '需先填写鱼声 Fish Audio Key',
  },
  {
    id: 'elevenlabs',
    label: 'ElevenLabs Scribe',
    shortLabel: 'ElevenLabs',
    desc: '官方 Scribe v2 · 90+ 语种高精度语音转写',
    keyHint: '需先填写 ElevenLabs API Key',
  },
];

const isNative = (): boolean => {
  try { return Capacitor.isNativePlatform(); } catch { return false; }
};

const useStaticWorker = (): boolean => {
  if (typeof window === 'undefined') return false;
  return isStaticWebDeployment(window.location.protocol, window.location.hostname);
};

/**
 * Check whether a baseUrl explicitly points to an official MiniMax API domain.
 * Prevents accidentally treating a third-party OpenAI/DeepSeek dialogue key as a MiniMax key.
 */
export const isOfficialMiniMaxBaseUrl = (baseUrl?: string | null): boolean => {
  const raw = (baseUrl || '').trim();
  if (!raw) return false;
  try {
    const parsed = new URL(raw.includes('://') ? raw : `https://${raw}`);
    return /(^|\.)(minimaxi\.com|minimax\.io|minimax\.cn|minimax\.chat)$/i.test(parsed.hostname);
  } catch {
    return /(minimaxi\.com|minimax\.io|minimax\.cn|minimax\.chat)/i.test(raw);
  }
};

/**
 * Strictly resolve MiniMax API Key for STT:
 * Only accepts dedicated `minimaxApiKey`, or main `apiKey` when `baseUrl` is an official MiniMax domain.
 */
export const resolveMiniMaxSttApiKey = (apiConfig?: Partial<APIConfig> | null): string => {
  if (!apiConfig) return '';
  const dedicated = normalizeApiKey(apiConfig.minimaxApiKey || '');
  if (dedicated) return dedicated;
  if (isOfficialMiniMaxBaseUrl(apiConfig.baseUrl)) {
    return normalizeApiKey(apiConfig.apiKey || '');
  }
  return '';
};

export const resolveFishAudioSttApiKey = (apiConfig?: Partial<APIConfig> | null): string =>
  normalizeApiKey(apiConfig?.fishAudioApiKey || '');

export const resolveElevenLabsSttApiKey = (apiConfig?: Partial<APIConfig> | null): string =>
  normalizeApiKey(apiConfig?.elevenLabsApiKey || '');

export const isSttProviderConfigured = (
  provider: SttProvider,
  apiConfig?: Partial<APIConfig> | null,
): boolean => {
  if (provider === 'minimax') return Boolean(resolveMiniMaxSttApiKey(apiConfig));
  if (provider === 'fishaudio') return Boolean(resolveFishAudioSttApiKey(apiConfig));
  if (provider === 'elevenlabs') return Boolean(resolveElevenLabsSttApiKey(apiConfig));
  return false;
};

export const getConfiguredApiSttProviders = (
  apiConfig?: Partial<APIConfig> | null,
): Array<'minimax' | 'fishaudio' | 'elevenlabs'> => {
  const providers: Array<'minimax' | 'fishaudio' | 'elevenlabs'> = ['elevenlabs', 'fishaudio', 'minimax'];
  return providers.filter((p) => isSttProviderConfigured(p, apiConfig));
};

export const hasAnyApiSttConfigured = (apiConfig?: Partial<APIConfig> | null): boolean =>
  getConfiguredApiSttProviders(apiConfig).length > 0;

/** A saved system-recognition choice requires a new opt-in before using a paid API. */
export const resolveSttProvider = (apiConfig?: Partial<APIConfig> | null): SttProvider | null => {
  const explicit = apiConfig?.sttProvider;
  if (explicit === 'browser') return null;
  if (explicit && isSttProviderConfigured(explicit, apiConfig)) {
    return explicit;
  }

  const tts = apiConfig?.ttsProvider;
  if (tts === 'elevenlabs' || tts === 'fishaudio' || tts === 'minimax') {
    if (isSttProviderConfigured(tts, apiConfig)) {
      return tts;
    }
  }

  return getConfiguredApiSttProviders(apiConfig)[0] ?? null;
};

export const getSttProviderLabel = (provider: SttProvider | null): string =>
  STT_PROVIDER_OPTIONS.find((option) => option.id === provider)?.shortLabel ?? '未选择语音识别平台';

/** Whether microphone audio capture (`getUserMedia`) is available for API STT. */
export const isAudioRecordingSupported = (): boolean =>
  typeof navigator !== 'undefined' &&
  !!navigator.mediaDevices &&
  typeof navigator.mediaDevices.getUserMedia === 'function';

const microphoneError = (raw: string): string => {
  if (/not.?allowed|permission|denied/i.test(raw)) return '麦克风权限被拒绝，请在浏览器或系统设置里放行';
  if (/not.?found|audio-capture/i.test(raw)) return '找不到可用麦克风';
  return `无法启动麦克风（${raw}）`;
};

/**
 * Downsample mono Float32 PCM samples to targetSampleRate (default 16kHz)
 * and encode as a 16-bit PCM WAV Blob (`audio/wav`).
 */
export const encodeWavFromFloat32 = (
  samples: Float32Array,
  sourceSampleRate: number,
  targetSampleRate = 16000,
): Blob => {
  const srcRate = Math.max(1, Math.floor(sourceSampleRate || targetSampleRate));
  const dstRate = Math.max(1, Math.floor(targetSampleRate));

  let resampled: Float32Array;
  if (srcRate === dstRate || samples.length === 0) {
    resampled = samples;
  } else {
    const ratio = srcRate / dstRate;
    const newLength = Math.max(1, Math.round(samples.length / ratio));
    resampled = new Float32Array(newLength);
    for (let i = 0; i < newLength; i += 1) {
      const start = Math.floor(i * ratio);
      const end = Math.min(samples.length, Math.max(start + 1, Math.floor((i + 1) * ratio)));
      let sum = 0;
      for (let j = start; j < end; j += 1) {
        sum += samples[j];
      }
      resampled[i] = sum / (end - start);
    }
  }

  const numSamples = resampled.length;
  const buffer = new ArrayBuffer(44 + numSamples * 2);
  const view = new DataView(buffer);

  const writeString = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i += 1) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeString(0, 'RIFF');
  view.setUint32(4, 36 + numSamples * 2, true);
  writeString(8, 'WAVE');
  writeString(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true);  // PCM format = 1
  view.setUint16(22, 1, true);  // Mono = 1 channel
  view.setUint32(24, dstRate, true);
  view.setUint32(28, dstRate * 2, true); // byte rate (sampleRate * blockAlign)
  view.setUint16(32, 2, true);  // block align (1 channel * 2 bytes)
  view.setUint16(34, 16, true); // bits per sample = 16
  writeString(36, 'data');
  view.setUint32(40, numSamples * 2, true);

  let offset = 44;
  for (let i = 0; i < numSamples; i += 1) {
    const clamped = Math.max(-1, Math.min(1, resampled[i]));
    view.setInt16(offset, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
    offset += 2;
  }

  return new Blob([buffer], { type: 'audio/wav' });
};

const shouldRetryWithWorker = (res: Response): boolean => {
  if (res.status === 404 || res.status === 405) return true;
  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  return contentType.includes('text/html') || contentType.includes('application/xhtml+xml');
};

const postSttMultipart = async (
  localProxyPath: string,
  workerPath: string,
  buildFormData: () => FormData,
  headers: Record<string, string>,
): Promise<Response> => {
  const workerUrl = `${getProxyWorkerUrl()}${workerPath}`;
  if (isNative() || useStaticWorker()) {
    return fetch(workerUrl, {
      method: 'POST',
      headers,
      body: buildFormData(),
    });
  }

  try {
    const res = await fetch(localProxyPath, {
      method: 'POST',
      headers,
      body: buildFormData(),
    });
    if (shouldRetryWithWorker(res)) {
      return fetch(workerUrl, {
        method: 'POST',
        headers,
        body: buildFormData(),
      });
    }
    return res;
  } catch {
    return fetch(workerUrl, {
      method: 'POST',
      headers,
      body: buildFormData(),
    });
  }
};

const extractApiErrorDetail = (rawText: string): string => {
  const trimmed = (rawText || '').trim();
  if (!trimmed) return '';
  if (/^\s*<(?:!doctype|html|head|body)\b/i.test(trimmed)) {
    return summarizeHtmlErrorBody(trimmed).headline.slice(0, 180);
  }
  try {
    const parsed = JSON.parse(trimmed);
    const extracted = formatUnknownError(parsed, '');
    if (extracted) return extracted.slice(0, 180);
  } catch {
    // plain text
  }
  return trimmed.slice(0, 180);
};

const formatSttHttpError = (providerLabel: string, status: number, rawText: string): string => {
  const detail = extractApiErrorDetail(rawText);
  const lower = `${rawText || ''}\n${detail}`.toLowerCase();
  if (status === 402 || lower.includes('insufficient_balance') || lower.includes('quota') || lower.includes('credits') || lower.includes('payment')) {
    return `${providerLabel} 账户余额或配额不足`;
  }
  if (lower.includes('unusual_activity') || lower.includes('free tier')) {
    return `${providerLabel} 触发风控或免费额度限制${detail ? `（${detail}）` : ''}`;
  }
  if (status === 401 || lower.includes('invalid api key') || lower.includes('invalid_api_key') || lower.includes('unauthorized') || lower.includes('authorized_error')) {
    return `${providerLabel} API Key 无效或未开通语音识别权限，请前往「设置 → 语音与写歌」检查`;
  }
  if (status === 403) {
    return `${providerLabel} 拒绝访问，请检查 Key 权限${detail ? `（${detail}）` : ''}`;
  }
  if (status === 429 || lower.includes('rate_limit') || lower.includes('too many requests')) {
    return `${providerLabel} 请求过于频繁，请稍后再试`;
  }
  return `${providerLabel} 语音转写失败 (HTTP ${status})${detail ? `：${detail}` : ''}`;
};

/**
 * Strip Fish Audio `transcribe-1-pro` speaker turn prefixes such as `<|speaker:0|>`.
 */
export const cleanFishAsrText = (raw: string): string =>
  (raw || '').replace(/<\|speaker:\d+\|>/gi, '').replace(/\s+/g, ' ').trim();

/**
 * Send a recorded WAV blob to the specified paid STT provider and return the transcript.
 */
export async function transcribeAudioWithProvider(
  wavBlob: Blob,
  provider: 'minimax' | 'fishaudio' | 'elevenlabs',
  lang: string,
  apiConfig?: Partial<APIConfig> | null,
): Promise<string> {
  const normalizedLang = (lang || '').trim().toLowerCase();

  if (provider === 'minimax') {
    const apiKey = resolveMiniMaxSttApiKey(apiConfig);
    if (!apiKey) {
      throw new Error('未配置官方 MiniMax API Key，请在「设置 → 语音与写歌」填写，或切换至 ElevenLabs / 鱼声 Fish');
    }
    const region = normalizeMinimaxRegion(apiConfig?.minimaxRegion || getMinimaxRegion());
    const headers: Record<string, string> = {
      Authorization: `Bearer ${apiKey}`,
      'X-MiniMax-Region': region,
    };
    if (normalizedLang === 'yue') {
      headers['language'] = 'yue';
    }

    const res = await postSttMultipart(
      '/api/minimax/stt',
      `/minimax/stt?region=${encodeURIComponent(region)}`,
      () => {
        const form = new FormData();
        form.append('model', 'asr-1.0');
        form.append('response_format', 'json');
        form.append('file', wavBlob, 'speech.wav');
        return form;
      },
      headers,
    );

    const rawText = await res.text();
    if (!res.ok) {
      throw new Error(formatSttHttpError('MiniMax ASR', res.status, rawText));
    }

    let data: any;
    try {
      data = JSON.parse(rawText);
    } catch {
      throw new Error('MiniMax ASR 返回格式异常');
    }
    if (data?.type === 'error' || data?.error) {
      throw new Error(formatSttHttpError('MiniMax ASR', Number(data?.error?.http_code) || 400, rawText));
    }
    if (data?.base_resp?.status_code && data.base_resp.status_code !== 0) {
      throw new Error(formatSttHttpError('MiniMax ASR', 400, rawText));
    }
    return String(data?.text || '').trim();
  }

  if (provider === 'fishaudio') {
    const apiKey = resolveFishAudioSttApiKey(apiConfig);
    if (!apiKey) {
      throw new Error('未配置鱼声 Fish Audio API Key，请在「设置 → 语音与写歌」填写');
    }
    const model = 'transcribe-1-pro';
    const res = await postSttMultipart(
      '/api/fishaudio/stt',
      `/fishaudio/stt?model=${encodeURIComponent(model)}`,
      () => {
        const form = new FormData();
        form.append('audio', wavBlob, 'speech.wav');
        form.append('ignore_timestamps', 'true');
        form.append('tag_audio_events', 'false');
        if (normalizedLang === 'yue') {
          form.append('language', 'yue');
        }
        return form;
      },
      {
        Authorization: `Bearer ${apiKey}`,
        model,
      },
    );

    const rawText = await res.text();
    if (!res.ok) {
      throw new Error(formatSttHttpError('鱼声 Fish ASR', res.status, rawText));
    }

    let data: any;
    try {
      data = JSON.parse(rawText);
    } catch {
      throw new Error('鱼声 Fish ASR 返回格式异常');
    }
    return cleanFishAsrText(String(data?.text || ''));
  }

  // provider === 'elevenlabs'
  const apiKey = resolveElevenLabsSttApiKey(apiConfig);
  if (!apiKey) {
    throw new Error('未配置 ElevenLabs API Key，请在「设置 → 语音与写歌」填写');
  }

  const res = await postSttMultipart(
    '/api/elevenlabs/stt',
    '/elevenlabs/stt',
    () => {
      const form = new FormData();
      form.append('model_id', 'scribe_v2');
      form.append('tag_audio_events', 'false');
      if (normalizedLang === 'yue') {
        form.append('language_code', 'yue');
      }
      form.append('file', wavBlob, 'speech.wav');
      return form;
    },
    {
      'xi-api-key': apiKey,
    },
  );

  const rawText = await res.text();
  if (!res.ok) {
    throw new Error(formatSttHttpError('ElevenLabs Scribe', res.status, rawText));
  }

  let data: any;
  try {
    data = JSON.parse(rawText);
  } catch {
    throw new Error('ElevenLabs Scribe 返回格式异常');
  }
  return String(data?.text || '').trim();
}

const MAX_RECORDING_MS = 60_000;
const MIN_RECORDING_SAMPLES_AT_16K = 3200; // ~0.2s

/**
 * 云端 STT 走 WebView 的 getUserMedia。排查记录：RECORD_AUDIO 已由 speech-recognition 插件
 * 声明、用户在系统设置里也授了、Capacitor 的 BridgeWebChromeClient.onPermissionRequest 也会
 * grant AUDIO_CAPTURE —— 三样都齐，但部分机型 WebView 首次 getUserMedia 仍会秒拒
 * NotAllowedError。根因是那一刻 App 进程并没真正握住 RECORD_AUDIO（系统里显示“已允许”≠
 * 运行时已授予）。这里在录音前用原生插件主动请求一次 RECORD_AUDIO，把权限当场落到进程上，
 * 再交给 getUserMedia。非原生环境（普通浏览器）直接跳过，交给浏览器自身的权限流程。
 */
const ensureNativeMicPermission = async (): Promise<void> => {
  if (!isNative()) return;
  try {
    const { SpeechRecognition } = await import('@capacitor-community/speech-recognition');
    let st: string | undefined;
    try { st = (await SpeechRecognition.checkPermissions())?.speechRecognition; } catch { st = undefined; }
    if (st !== 'granted') {
      // 请求本身失败也不拦（个别 ROM 返回非标准状态），继续交给 getUserMedia 实测
      try { await SpeechRecognition.requestPermissions(); } catch { /* noop */ }
    }
  } catch { /* 插件缺失/加载失败都不拦，让 getUserMedia 去实测 */ }
};

const startApiStt = async (
  provider: 'minimax' | 'fishaudio' | 'elevenlabs',
  lang: string,
  apiConfig: Partial<APIConfig> | null | undefined,
  cb: SttCallbacks,
): Promise<SttSession> => {
  if (!isAudioRecordingSupported()) {
    cb.onError?.('当前环境不支持麦克风录音，请检查浏览器权限或改用 HTTPS 访问');
    cb.onEnd?.();
    return { stop: () => {} };
  }

  // 原生 App：录音前先把 RECORD_AUDIO 真正落到进程上（见 ensureNativeMicPermission 注释）
  await ensureNativeMicPermission();

  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
  } catch (e: any) {
    cb.onError?.(microphoneError(e?.name || e?.message || 'unknown'));
    cb.onEnd?.();
    return { stop: () => {} };
  }

  const AudioCtx = (window as any).AudioContext || (window as any).webkitAudioContext;
  if (!AudioCtx) {
    stream.getTracks().forEach((t) => t.stop());
    cb.onError?.('当前浏览器不支持 WebAudio 录音');
    cb.onEnd?.();
    return { stop: () => {} };
  }

  const audioCtx: AudioContext = new AudioCtx();
  if (audioCtx.state === 'suspended') {
    await audioCtx.resume().catch(() => {});
  }

  const source = audioCtx.createMediaStreamSource(stream);
  const processor = audioCtx.createScriptProcessor(4096, 1, 1);
  const recordedChunks: Float32Array[] = [];
  let totalSamples = 0;
  let stopped = false;

  processor.onaudioprocess = (event: AudioProcessingEvent) => {
    if (stopped) return;
    const input = event.inputBuffer.getChannelData(0);
    const copy = new Float32Array(input.length);
    copy.set(input);
    recordedChunks.push(copy);
    totalSamples += copy.length;
  };

  source.connect(processor);
  processor.connect(audioCtx.destination);

  const stopRecordingAndTranscribe = async () => {
    if (stopped) return;
    stopped = true;
    window.clearTimeout(autoStopTimer);

    try {
      processor.disconnect();
      source.disconnect();
    } catch { /* ignore */ }
    stream.getTracks().forEach((t) => t.stop());
    const sampleRate = audioCtx.sampleRate || 48000;
    audioCtx.close().catch(() => {});

    const merged = new Float32Array(totalSamples);
    let offset = 0;
    for (const chunk of recordedChunks) {
      merged.set(chunk, offset);
      offset += chunk.length;
    }

    const estimated16kSamples = Math.round((totalSamples / sampleRate) * 16000);
    if (estimated16kSamples < MIN_RECORDING_SAMPLES_AT_16K) {
      cb.onError?.('录音时间太短啦，点一下麦克风开始说话，说完再点一下结束识别');
      cb.onEnd?.();
      return;
    }

    cb.onTranscribing?.(true);
    try {
      const wavBlob = encodeWavFromFloat32(merged, sampleRate, 16000);
      const transcript = await transcribeAudioWithProvider(wavBlob, provider, lang, apiConfig);
      if (transcript) {
        cb.onFinal?.(transcript);
      } else {
        cb.onError?.('没听清刚才那句话，请靠近麦克风再试一次');
      }
    } catch (err: any) {
      cb.onError?.(err?.message || '语音转写失败');
    } finally {
      cb.onTranscribing?.(false);
      cb.onEnd?.();
    }
  };

  const autoStopTimer = window.setTimeout(() => {
    void stopRecordingAndTranscribe();
  }, MAX_RECORDING_MS);

  return {
    stop: () => {
      void stopRecordingAndTranscribe();
    },
  };
};

export const startStt = async (
  lang: string,
  cb: SttCallbacks,
  apiConfig?: Partial<APIConfig> | null,
): Promise<SttSession> => {
  const language = lang || 'zh-CN';
  const provider = resolveSttProvider(apiConfig);
  if (!provider) throw new Error('请先在「语音与写歌」填写平台 Key，并选择通话语音转文字平台');
  return startApiStt(provider, language, apiConfig, cb);
};

// ─────────────────────────────────────────────────────────────────────────────
// Fork：通用云端 STT（OpenAI 兼容 /v1/audio/transcriptions）
// 上游走官方三厂商模型；这条是 fork 的通话场景 sttOverride 通道——任意兼容端点（SiliconFlow SenseVoice / Groq Whisper / OpenAI Whisper）都行，
// 并额外提供 onLevel（波形）与 onAudioBlob（完整音频给说话状态分析）两个回调。
// ─────────────────────────────────────────────────────────────────────────────

const resolveTranscriptionUrl = (baseUrl: string): string => {
  const b = (baseUrl || '').trim().replace(/\/+$/, '');
  if (!b) return '';
  if (/\/audio\/transcriptions$/i.test(b)) return b;
  if (/\/v\d+$/i.test(b)) return `${b}/audio/transcriptions`;
  return `${b}/v1/audio/transcriptions`;
};

const DEFAULT_CLOUD_STT_BASE = 'https://api.siliconflow.cn/v1';
/** 云端识别默认模型：硅基流动免费且中文效果好，留空时就是它。 */
export const DEFAULT_CLOUD_STT_MODEL = 'FunAudioLLM/SenseVoiceSmall';

/** 按站点补全云端识别模型；显式填写的自定义模型优先。 */
export const resolveCloudSttModel = (baseUrl?: string, model?: string): string => {
  const explicit = (model || '').trim();
  const host = (baseUrl || '').toLowerCase();
  if (explicit) {
    if (host.includes('siliconflow') && /^(whisper-large-v3|whisper-large-v3-turbo|whisper-1)$/i.test(explicit)) {
      return DEFAULT_CLOUD_STT_MODEL;
    }
    return explicit;
  }
  if (host.includes('groq')) return 'whisper-large-v3';
  if (host.includes('api.openai.com')) return 'whisper-1';
  return DEFAULT_CLOUD_STT_MODEL;
};

/** 热词输入（逗号 / 顿号 / 换行分隔）→ prompt 文本；`爸爸=抱抱` 两侧都算候选词。 */
export const buildSttPrompt = (raw?: string | null): string => {
  const tokens = String(raw || '')
    .split(/[,，、;；\n\r]+/)
    .map(token => token.trim())
    .filter(Boolean);
  if (!tokens.length) return '';
  const words: string[] = [];
  for (const token of tokens) {
    for (const side of token.split('=')) {
      const word = side.trim();
      if (word) words.push(word);
    }
  }
  return Array.from(new Set(words)).join('、');
};

export interface SttCorrectionRule { from: string; to: string }

/** `错词=正确词` 每行一条 → 纠错规则（忽略空行、注释与不成对的条目）。 */
export const parseSttCorrections = (raw?: string | null): SttCorrectionRule[] => {
  return String(raw || '')
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => !!line && !line.startsWith('#') && line.includes('='))
    .map(line => {
      const index = line.indexOf('=');
      return { from: line.slice(0, index).trim(), to: line.slice(index + 1).trim() };
    })
    .filter(rule => !!rule.from && !!rule.to && rule.from !== rule.to);
};

/** 转写结果按纠错词典全局替换（长的优先，避免短词先吃掉长词）。 */
export const applySttCorrections = (text: string, dictionary?: string | SttCorrectionRule[] | null): string => {
  if (!text) return text;
  const rules = Array.isArray(dictionary) ? dictionary : parseSttCorrections(dictionary);
  if (!rules.length) return text;
  const sorted = [...rules].sort((a, b) => b.from.length - a.from.length);
  let result = text;
  for (const rule of sorted) result = result.split(rule.from).join(rule.to);
  return result;
};

/** 用户在设置里显式选了「云端识别」（硅基流动 SenseVoice 这类 OpenAI 兼容端点）。 */
export const isCloudSttSelected = (apiConfig?: Partial<APIConfig> | null): boolean =>
  apiConfig?.sttCloudMode === 'cloud'
  || (apiConfig as { sttProvider?: string } | undefined)?.sttProvider === 'cloud';

export const resolveCloudSttConfig = (
  apiConfig?: Partial<APIConfig> | null,
): SttProviderConfig | null => {
  const apiKey = normalizeApiKey(apiConfig?.sttApiKey || '');
  if (!apiKey) return null;
  return { provider: 'cloud', baseUrl: apiConfig?.sttBaseUrl, apiKey, model: apiConfig?.sttModel };
};

/** 把一段录音送到 OpenAI 兼容的 /v1/audio/transcriptions 端点，返回文字。 */
export const transcribeAudioCloud = async (
  blob: Blob,
  cfg: SttProviderConfig,
  fileName = 'voice.webm',
): Promise<string> => {
  if (!cfg.apiKey) throw new Error('先在设置→语音与写歌里填云端识别的 API Key');
  const baseUrl = cfg.baseUrl?.trim() || DEFAULT_CLOUD_STT_BASE;
  const url = resolveTranscriptionUrl(baseUrl);
  const model = resolveCloudSttModel(baseUrl, cfg.model);
  const prompt = (cfg.prompt || '').trim();

  const send = async (withPrompt: boolean): Promise<Response> => {
    const fd = new FormData();
    fd.append('file', blob, fileName);
    fd.append('model', model);
    if (withPrompt && prompt) fd.append('prompt', prompt);
    try {
      return await fetch(url, {
        method: 'POST',
        headers: { Authorization: `Bearer ${cfg.apiKey}` },
        body: fd,
      });
    } catch (err: any) {
      throw new Error(`连不上云端识别接口 ${url}（${err?.message || '网络错误'}），请检查站点地址或网络`);
    }
  };

  let resp = await send(prompt.length > 0);
  let body = '';
  if (!resp.ok) {
    body = await resp.text().catch(() => '');
    // 站不认 prompt 时去掉热词重试，不让可选增强拖垮整轮识别。
    if (prompt && /prompt/i.test(body)) {
      resp = await send(false);
      body = resp.ok ? '' : await resp.text().catch(() => '');
    }
  }
  if (!resp.ok) {
    if (/model does not exist|20012|model[\s\S]{0,40}not\s+(exist|found)/i.test(body)) {
      throw new Error(`识别模型不存在：当前发出 model=${model}（接口 ${url}）。请在「设置 → 语音与写歌 → 语音识别」改成本站支持的模型，硅基流动用 ${DEFAULT_CLOUD_STT_MODEL}。`);
    }
    const detail = extractApiErrorDetail(body);
    throw new Error(`识别接口返回 ${resp.status}：${detail || '无详情'}`);
  }
  const data = await resp.json().catch(() => ({}));
  return typeof data?.text === 'string' ? data.text.trim() : '';
};

export const startCloudStt = async (lang: string, cb: SttCallbacks, cfg: SttProviderConfig): Promise<SttSession> => {
  if (!cfg.apiKey) throw new Error('先在设置→其他 API 里填云端 STT 的 API Key');
  if (typeof MediaRecorder === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    throw new Error('当前环境不支持录音（MediaRecorder 不可用）');
  }

  // 关键修复：录音前先确保原生 RECORD_AUDIO 真正落到进程上，规避“设置里已允许、
  // getUserMedia 仍秒拒 NotAllowed”的机型坑（见 ensureNativeMicPermission 注释）。
  await ensureNativeMicPermission();

  const stream = await navigator.mediaDevices.getUserMedia({ audio: true }).catch((err: any) => {
    // 不能把所有失败都说成"权限被拒绝"。按错误名区分，给准确可操作文案；
    // 附 [错误名/平台/安全上下文] 诊断尾巴，别再掩盖真因。
    const name = err?.name || '';
    const secure = typeof window !== 'undefined' && (window as any).isSecureContext === false ? '/insecure' : '';
    const diag = ` [${name || 'Unknown'}${isNative() ? '/native' : '/web'}${secure}]`;
    if (/NotAllowed|Security/i.test(name)) throw new Error('麦克风权限被拒绝，去系统设置里允许一下' + diag);
    if (/NotFound|Overconstrained/i.test(name)) throw new Error('没找到可用麦克风（设备无麦风/被禁用）' + diag);
    if (/NotReadable|AbortError/i.test(name)) throw new Error('麦克风被其它应用占用了，关掉那边再试' + diag);
    throw new Error(`无法开启录音（${name || '未知错误'}）` + diag);
  });

  // ── 实时音量：AnalyserNode 取时域 RMS，~100ms 一次推给 UI 画波形 ──
  let audioCtx: AudioContext | null = null;
  let levelTimer: ReturnType<typeof setInterval> | null = null;
  try {
    const Ctx = (window as any).AudioContext || (window as any).webkitAudioContext;
    if (Ctx) {
      audioCtx = new Ctx();
      const srcNode = audioCtx!.createMediaStreamSource(stream);
      const analyser = audioCtx!.createAnalyser();
      analyser.fftSize = 512;
      srcNode.connect(analyser);
      const buf = new Uint8Array(analyser.fftSize);
      levelTimer = setInterval(() => {
        analyser.getByteTimeDomainData(buf);
        let sum = 0;
        for (let i = 0; i < buf.length; i += 1) {
          const v = (buf[i] - 128) / 128;
          sum += v * v;
        }
        // RMS 平时说话大概 0.02~0.2，放大到 0..1 好看些
        const level = Math.min(1, Math.sqrt(sum / buf.length) * 4);
        cb.onLevel?.(level);
      }, 100);
    }
  } catch { /* 波形是锦上添花，失败不影响录音 */ }

  const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', '']
    .find(m => !m || (typeof MediaRecorder.isTypeSupported === 'function' && MediaRecorder.isTypeSupported(m))) ?? '';
  const recorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
  const chunks: Blob[] = [];
  recorder.ondataavailable = (e: BlobEvent) => { if (e.data && e.data.size > 0) chunks.push(e.data); };

  let stopped = false;
  const releaseMic = () => {
    if (levelTimer) { clearInterval(levelTimer); levelTimer = null; }
    try { audioCtx?.close(); } catch { /* ignore */ }
    audioCtx = null;
    try { stream.getTracks().forEach(t => t.stop()); } catch { /* ignore */ }
  };

  recorder.onstop = async () => {
    releaseMic();
    // 录音结束 → 进入「识别中」，UI 据此显示思考态而不是瞎等
    cb.onRecognizing?.();
    try {
      const blob = new Blob(chunks, { type: mime || 'audio/webm' });
      if (blob.size < 1024) {
        cb.onError?.('没录到声音，再试一次？');
        cb.onEnd?.();
        return;
      }
      // 把完整音频交给调用方（面试场景后台分析说话状态）；不影响下方 STT 转写
      cb.onAudioBlob?.(blob);
      const ext = /mp4/.test(mime) ? 'm4a' : 'webm';
      const text = await transcribeAudioCloud(blob, cfg, `voice.${ext}`);
      if (text) cb.onFinal?.(text);
      else cb.onError?.('没有识别到内容，再说一次？');
    } catch (e: any) {
      const raw = (e && (e.message || String(e))) || '识别失败';
      cb.onError?.(typeof raw === 'string' ? raw : String(raw));
    }
    cb.onEnd?.();
  };

  // timeslice：定期落盘，录很长也不丢数据
  recorder.start(250);

  return {
    stop: () => {
      if (stopped) return;
      stopped = true;
      try { recorder.stop(); } catch { releaseMic(); cb.onEnd?.(); }
    },
  };
};

// ─────────────────────────────────────────────────────────────────────────────
// 免提对讲：开一次麦，靠音量判断开口/停顿，停顿够久自动断句、转写并发送。
// 云端识别与官方 ASR 共用同一套整句上传逻辑。
// ─────────────────────────────────────────────────────────────────────────────

/** 说完后多久没声音就断句（微信语音通话体感约 1 秒出头）。 */
export const HANDS_FREE_SILENCE_MS = 1200;

export interface HandsFreeSttOptions {
  lang?: string;
  apiConfig?: Partial<APIConfig> | null;
  /** 云端识别链（OpenAI 兼容端点）。传了就走云端，不再看 apiConfig 的厂商 Key。 */
  cloud?: SttProviderConfig | null;
  /** 停顿多久自动断句，默认 HANDS_FREE_SILENCE_MS。 */
  silenceMs?: number;
  /** 单句最长录音，超时强制断句。 */
  maxSpeechMs?: number;
  /** 短于这个时长的声音当环境噪声丢掉，不上传。 */
  minSpeechMs?: number;
  /** 检测到开口（用来把 UI 从「听」切到「在说」）。 */
  onSpeechStart?: () => void;
}

const concatFloat32 = (chunks: Float32Array[]): Float32Array => {
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const merged = new Float32Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.length;
  }
  return merged;
};

/** 开一次免提收音会话：听到人说话 → 停顿 → 自动断句上传识别 → onFinal/onEnd。 */
export const startHandsFreeStt = async (
  options: HandsFreeSttOptions,
  cb: SttCallbacks,
): Promise<SttSession> => {
  const lang = options.lang || 'zh-CN';
  const silenceMs = options.silenceMs ?? HANDS_FREE_SILENCE_MS;
  const maxSpeechMs = options.maxSpeechMs ?? 20_000;
  const minSpeechMs = options.minSpeechMs ?? 400;
  const cloud = options.cloud?.apiKey ? options.cloud : null;
  const provider = cloud ? null : resolveSttProvider(options.apiConfig);
  if (!cloud && (provider === 'browser' || !provider)) {
    throw new Error('免提对讲需要云端识别或已配置 Key 的语音识别，请在「设置 → 语音与写歌」里配置');
  }
  if (!isAudioRecordingSupported()) {
    throw new Error('当前环境不支持麦克风录音，请检查浏览器权限或改用 HTTPS 访问');
  }

  await ensureNativeMicPermission();

  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
  } catch (e: any) {
    throw new Error(microphoneError(e?.name || e?.message || 'permission-denied'));
  }

  const AudioCtx = (window as any).AudioContext || (window as any).webkitAudioContext;
  if (!AudioCtx) {
    stream.getTracks().forEach((t) => t.stop());
    throw new Error('当前浏览器不支持 WebAudio 录音');
  }

  const audioCtx: AudioContext = new AudioCtx();
  if (audioCtx.state === 'suspended') await audioCtx.resume().catch(() => {});
  const source = audioCtx.createMediaStreamSource(stream);
  const processor = audioCtx.createScriptProcessor(2048, 1, 1);

  const chunks: Float32Array[] = [];
  const preroll: Float32Array[] = [];
  let speechActive = false;
  let speechStartedAt = 0;
  let lastVoiceAt = 0;
  let noiseFloor = 0.006;
  let lastLevelAt = 0;
  let finished = false;

  const release = () => {
    try { processor.disconnect(); source.disconnect(); } catch { /* ignore */ }
    try { stream.getTracks().forEach((t) => t.stop()); } catch { /* ignore */ }
    audioCtx.close().catch(() => {});
  };

  const finish = async () => {
    if (finished) return;
    finished = true;
    const sampleRate = audioCtx.sampleRate || 48000;
    release();
    const merged = concatFloat32(chunks);
    const speechMs = Math.round((merged.length / sampleRate) * 1000);
    if (speechMs < minSpeechMs) {
      cb.onEnd?.();
      return;
    }
    cb.onTranscribing?.(true);
    try {
      const wav = encodeWavFromFloat32(merged, sampleRate, 16000);
      const text = cloud
        ? await transcribeAudioCloud(wav, cloud, 'speech.wav')
        : await transcribeAudioWithProvider(wav, provider as 'minimax' | 'fishaudio' | 'elevenlabs', lang, options.apiConfig);
      if (text.trim()) cb.onFinal?.(text.trim());
    } catch (err: any) {
      cb.onError?.(err?.message || '语音转写失败');
    } finally {
      cb.onTranscribing?.(false);
      cb.onEnd?.();
    }
  };

  processor.onaudioprocess = (event: AudioProcessingEvent) => {
    if (finished) return;
    const input = event.inputBuffer.getChannelData(0);
    const copy = new Float32Array(input.length);
    copy.set(input);
    let sum = 0;
    for (let i = 0; i < copy.length; i += 1) sum += copy[i] * copy[i];
    const rms = Math.sqrt(sum / copy.length);
    const now = Date.now();
    const threshold = Math.min(0.06, Math.max(0.01, noiseFloor * 2.5));
    if (rms > threshold) {
      if (!speechActive) {
        speechActive = true;
        speechStartedAt = now;
        // 开口前留一点点前缀，避免吞掉第一个字
        chunks.push(...preroll.splice(0));
        options.onSpeechStart?.();
      }
      lastVoiceAt = now;
      chunks.push(copy);
    } else {
      noiseFloor = noiseFloor * 0.95 + rms * 0.05;
      if (speechActive) {
        chunks.push(copy);
        if (now - lastVoiceAt >= silenceMs) { void finish(); return; }
      } else {
        preroll.push(copy);
        if (preroll.length > 6) preroll.shift(); // ≈250ms 环形缓冲
      }
    }
    if (speechActive && now - speechStartedAt >= maxSpeechMs) { void finish(); return; }
    if (now - lastLevelAt >= 90) {
      lastLevelAt = now;
      cb.onLevel?.(Math.min(1, rms * 6));
    }
  };

  source.connect(processor);
  processor.connect(audioCtx.destination);

  return {
    stop: () => {
      if (finished) return;
      if (!speechActive) {
        finished = true;
        release();
        cb.onEnd?.();
        return;
      }
      void finish();
    },
  };
};
