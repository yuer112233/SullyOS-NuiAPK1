import type { CharacterAppearanceConfig, CharacterAppearanceStyle } from '../types';

/** 神经链接「外貌·发自拍用」可选风格标签（只是渲染风格，不含任何具体人设）。 */
export const APPEARANCE_STYLE_PRESETS: CharacterAppearanceStyle[] = ['写实照片', '旗舰参考图', '二次元插画'];

/** 参考图上限（主脸之外，1~2 张）。 */
export const APPEARANCE_REFERENCE_LIMIT = 2;

const MAX_TEXT = 600;
const MAX_URL = 2000;

const cleanText = (value: unknown): string =>
    typeof value === 'string' ? value.trim().slice(0, MAX_TEXT) : '';

/** 参考图外链只接受 http/https；其它协议（file:、javascript: 等）一律丢弃。 */
const cleanHttpUrl = (value: unknown): string => {
    const url = typeof value === 'string' ? value.trim().slice(0, MAX_URL) : '';
    return /^https?:\/\/\S+$/i.test(url) ? url : '';
};

/**
 * 归一化角色外貌配置：去空白、限制参考图数量、丢弃未知风格。
 * 文本只做裁剪，不填充任何默认人设。
 */
export function normalizeCharacterAppearance(raw?: CharacterAppearanceConfig | null): CharacterAppearanceConfig {
    const images = Array.isArray(raw?.referenceImages)
        ? raw!.referenceImages.filter((item): item is string => typeof item === 'string' && !!item.trim())
            .map(item => item.trim())
            .slice(0, APPEARANCE_REFERENCE_LIMIT)
        : [];
    const style = raw?.style && APPEARANCE_STYLE_PRESETS.includes(raw.style) ? raw.style : undefined;
    const referenceUrl = cleanHttpUrl(raw?.referenceUrl);
    return {
        ...(raw?.faceImage?.trim() ? { faceImage: raw.faceImage.trim() } : {}),
        ...(images.length ? { referenceImages: Array.from(new Set(images)) } : {}),
        ...(referenceUrl ? { referenceUrl } : {}),
        ...(style ? { style } : {}),
        faceFeatures: cleanText(raw?.faceFeatures),
        bodyFeatures: cleanText(raw?.bodyFeatures),
        outfit: cleanText(raw?.outfit),
        accessories: cleanText(raw?.accessories),
    };
}

/** 是否有任何可用的外貌配置（纯空对象视为未配置）。 */
export function hasCharacterAppearance(raw?: CharacterAppearanceConfig | null): boolean {
    const cfg = normalizeCharacterAppearance(raw);
    return !!(cfg.faceImage || cfg.referenceImages?.length || cfg.referenceUrl || cfg.style
        || cfg.faceFeatures || cfg.bodyFeatures || cfg.outfit || cfg.accessories);
}

/**
 * 生图时可用的参考图候选，按优先级排好：外链 > 本机锁脸照 > 扩展参考图。
 *
 * 外链排第一是因为它是用户显式填写的「当前想用的那张」；本机锁脸照是长期一致性基线，
 * 没有外链时才用。真正的协议支持判断在 imageApi 里，纯文生图会明确忽略这批图。
 */
export function collectAppearanceReferenceImages(raw?: CharacterAppearanceConfig | null): string[] {
    const cfg = normalizeCharacterAppearance(raw);
    const list: string[] = [];
    if (cfg.referenceUrl) list.push(cfg.referenceUrl);
    if (cfg.faceImage) list.push(cfg.faceImage);
    if (cfg.referenceImages?.length) list.push(...cfg.referenceImages);
    return Array.from(new Set(list));
}

/**
 * 把用户填写的外观配置拼进生图正向提示词。
 * 只使用用户保存的文本与风格标签；未配置时原样返回原提示词。
 */
export function buildCharacterAppearancePrompt(basePrompt: string, raw?: CharacterAppearanceConfig | null): string {
    const base = String(basePrompt || '').trim();
    const cfg = normalizeCharacterAppearance(raw);
    if (!hasCharacterAppearance(cfg)) return base;
    const parts: string[] = [];
    if (base) parts.push(base);
    if (cfg.style) parts.push(`画面风格：${cfg.style}`);
    if (cfg.faceFeatures) parts.push(`面部特征与质感：${cfg.faceFeatures}`);
    if (cfg.bodyFeatures) parts.push(`身材特征：${cfg.bodyFeatures}`);
    if (cfg.outfit) parts.push(`固定着装：${cfg.outfit}`);
    if (cfg.accessories) parts.push(`随身携带物品：${cfg.accessories}`);
    if (cfg.faceImage || cfg.referenceImages?.length || cfg.referenceUrl) parts.push('人物外观需与锁定的主脸相片和参考图保持高度一致。');
    return parts.join('\n');
}
