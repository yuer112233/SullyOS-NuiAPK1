/**
 * 把聊天里的 [[IMAGE]] 指令真正变成一条图片消息。
 *
 * 与正文管线解耦：生图慢，不能卡住打字节奏；失败只 toast，不重试、不改正文。
 * 图片消息单独落库、单独取当前时间，不复用正文那轮的 messageTimestamp ——
 * 出图往往比文字晚十几秒，时间戳跟着文字会让聊天记录顺序看起来错乱。
 */
import type { ApiCallMeta } from './apiCallLog';
import { DB } from './db';
import { generateImageWithApi, isImageApiReady } from './imageApi';
import { buildCharacterAppearancePrompt, collectAppearanceReferenceImages } from './characterAppearance';
import type { ChatImageDirective } from './chatImageDirective';
import type { ImageApiConfig } from '../types';

export interface ChatImageGenerationInput {
  charId: string;
  directive: ChatImageDirective;
  config?: ImageApiConfig | null;
  /** 图片落库后刷新消息列表。 */
  onSaved: () => void | Promise<void>;
  /** 失败提示；默认静默。 */
  onError?: (message: string) => void;
  /** 本轮回复已被取消 / 重掷时不要再插图片。 */
  isCancelled?: () => boolean;
  meta?: ApiCallMeta;
}

export async function generateChatImageMessage(input: ChatImageGenerationInput): Promise<void> {
  const { charId, directive, config, onSaved, onError, isCancelled, meta } = input;
  if (!isImageApiReady(config)) return;
  if (isCancelled?.()) return;

  try {
    // 发自拍 / 生图时把神经链接里保存的外貌文本与风格拼进正向提示词；
    // 角色已删除或没配过时原样使用模型给的画面描述。
    const character = await DB.getCharacter(charId).catch(() => undefined);
    const appearance = character?.appearanceConfig;
    if (appearance) {
      // 只报告有没有配置，不打印图片令牌；请求体里是否带图看 imageApi 的 [IMAGE] 日志。
      console.info('[IMAGE] 外貌配置读取', {
        faceLock: !!appearance.faceImage,
        references: appearance.referenceImages?.length || 0,
        referenceUrl: !!appearance.referenceUrl,
        style: appearance.style || null,
      });
    }
    const prompt = buildCharacterAppearancePrompt(directive.prompt, appearance);
    // 参考图候选按「外链 > 本机锁脸照 > 扩展参考图」排好；是否真的能垫图由协议决定，
    // 纯文生图协议会明确忽略并在控制台记录，不会假装把图传上去。
    const referenceImages = collectAppearanceReferenceImages(appearance);
    const { ref } = await generateImageWithApi(prompt, config, meta, { referenceImages });
    if (isCancelled?.()) return;
    await DB.saveMessage({
      charId,
      role: 'assistant',
      type: 'image',
      content: ref,
      metadata: {
        generatedImage: true,
        imagePrompt: prompt,
        ...(directive.caption ? { imageCaption: directive.caption } : {}),
      },
    } as any);
    await onSaved();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error || '未知错误');
    console.warn('[IMAGE] 聊天配图生成失败', { charId, prompt: directive.prompt, message });
    onError?.(`配图没画出来：${message}`);
  }
}
