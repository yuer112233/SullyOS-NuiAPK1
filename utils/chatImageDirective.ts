/**
 * 聊天 / 哔哔共用的生图指令：[`[[IMAGE: 画面描述 | 可选说明]]`]。
 *
 * 这一层只做文本处理 —— 抽出第一条、把标签从正文里剥干净、限制长度。
 * 真正要不要生图、谁来调接口由调用方决定。
 */
export interface ChatImageDirective {
  /** 交给生图接口的画面描述。 */
  prompt: string;
  /** 气泡 / 帖子下面显示的一句话，可省略。 */
  caption?: string;
  /** 原始标签文本，排查时用。 */
  raw: string;
}

/** 描述上限与 imageApi 的清洗口径保持同量级，避免整段聊天被塞进接口。 */
const MAX_PROMPT_LENGTH = 2000;
const MAX_CAPTION_LENGTH = 120;

const IMAGE_TAG_PATTERN = /\[\[\s*IMAGE\s*[：:]\s*([\s\S]*?)\]\]/gi;

const normalizeInlineText = (value: string): string => value.replace(/\s+/g, ' ').trim();

/** 解析正文中的全部生图标签（畸形 / 空描述的条目直接丢弃）。 */
export function parseChatImageDirectives(text: string): ChatImageDirective[] {
  const source = String(text || '');
  if (!source || !/\[\[\s*IMAGE\s*[：:]/i.test(source)) return [];
  const directives: ChatImageDirective[] = [];
  for (const match of source.matchAll(IMAGE_TAG_PATTERN)) {
    const body = match[1] || '';
    const separator = body.indexOf('|');
    const prompt = normalizeInlineText(separator >= 0 ? body.slice(0, separator) : body);
    const caption = normalizeInlineText(separator >= 0 ? body.slice(separator + 1) : '');
    if (!prompt) continue;
    directives.push({
      prompt: prompt.slice(0, MAX_PROMPT_LENGTH),
      ...(caption ? { caption: caption.slice(0, MAX_CAPTION_LENGTH) } : {}),
      raw: match[0],
    });
  }
  return directives;
}

/** 从正文中移除全部生图标签，并收掉因此留下的空行。 */
export function stripChatImageDirectives(text: string): string {
  return String(text || '')
    .replace(IMAGE_TAG_PATTERN, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * 一条回复最多出一张图：取第一条有效指令，其余标签一并剥掉。
 * `droppedCount` 用于提示模型一次只写一条（目前只记录，不打断正文）。
 */
export function takeChatImageDirective(text: string): {
  directive?: ChatImageDirective;
  text: string;
  droppedCount: number;
} {
  const directives = parseChatImageDirectives(text);
  return {
    directive: directives[0],
    text: stripChatImageDirectives(text),
    droppedCount: Math.max(0, directives.length - 1),
  };
}
