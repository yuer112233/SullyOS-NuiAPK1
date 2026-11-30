/**
 * 剥离历史里旧的双语标签：`%%BILINGUAL%%` 形态整条在标记处截断（只留原文侧），
 * `<翻译>` XML 形态只留 <原文>。
 */
export function cleanApiMessages(
    apiMessages: Array<{ role: string; content: any }>,
): Array<{ role: string; content: any }> {
    return apiMessages.map((msg: any) => {
        if (typeof msg.content !== 'string') return msg;
        let c: string = msg.content;
        if (c.toLowerCase().includes('%%bilingual%%')) {
            const idx = c.toLowerCase().indexOf('%%bilingual%%');
            c = c.substring(0, idx).trim();
        }
        if (c.includes('<翻译>')) {
            c = c.replace(/<翻译>\s*<原文>([\s\S]*?)<\/原文>\s*<译文>[\s\S]*?<\/译文>\s*<\/翻译>/g, '$1').trim();
        }
        return { ...msg, content: c };
    });
}

/**
 * 单条多模态 content 的拍平内核：保留 text 部分，丢弃 image_url/base64。
 * 「图片消息 → 文字占位」这条规则全仓库只此一份——本地 stripImages 路径
 * （flattenImageContentParts）和即时对话超预算降级路径（activeMsgClient 的
 * toFirePackChatMessages）都从这里出，两条路的产物永远同源。
 */
export function flattenContentPartsToText(parts: any[]): string {
    const text = parts
        .filter((part: any) => part?.type === 'text')
        .map((part: any) => part.text || '')
        .join('\n')
        .trim();
    return text || '[图片]';
}

/**
 * 把多模态图片消息压平成纯文本：保留 text 部分，丢弃 image_url/base64。
 */
export function flattenImageContentParts(
    apiMessages: Array<{ role: string; content: any }>,
): Array<{ role: string; content: any }> {
    return apiMessages.map((msg) => {
        if (!Array.isArray(msg.content)) return msg;
        return { ...msg, content: flattenContentPartsToText(msg.content) };
    });
}

/**
 * 一条消息的 content 归一化：只留「字符串」或「合法富内容数组」。
 * OpenAI 兼容端（硅基流动等）对 content 做严格校验，null / 空数组 / 裸对象
 * 都会以 `Input should be a valid string` 400 打回，这里提前收干净。
 */
const normalizeContentShape = (content: any): string | any[] | null => {
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) {
        const parts = content.filter((part: any) => {
            if (!part || typeof part !== 'object' || typeof part.type !== 'string') return false;
            if (part.type === 'text') return typeof part.text === 'string';
            if (part.type === 'image_url') return typeof part.image_url?.url === 'string' && !!part.image_url.url;
            if (part.type === 'input_audio') return typeof part.input_audio?.data === 'string' && !!part.input_audio.data;
            return false;
        });
        return parts.length ? parts : null;
    }
    if (content == null) return null;
    // 数字 / 裸对象：宁可序列化也别让整轮 400
    try {
        return typeof content === 'object' ? JSON.stringify(content) : String(content);
    } catch {
        return null;
    }
};

/** 富内容数组 → 可读文本：图片 [图片]、语音 [语音]，其余按 text 拼接。 */
const contentPartsToText = (content: any[]): string => content
    .map((part: any) => {
        if (part?.type === 'text') return typeof part.text === 'string' ? part.text : '';
        if (part?.type === 'image_url') return '[图片]';
        if (part?.type === 'input_audio') return '[语音]';
        return '';
    })
    .filter((s: string) => !!s.trim())
    .join('\n')
    .trim();

/**
 * 发请求前的消息整形：丢掉坏消息、把 content 收成字符串或合法富内容数组。
 * 全量富内容（图片/音频）默认保留，调用方需要纯文字时再走 flattenApiMessagesToText。
 */
export function sanitizeApiMessages<T extends { role?: string; content?: any }>(
    messages: readonly T[],
): Array<T> {
    const out: Array<T> = [];
    for (const msg of messages || []) {
        if (!msg || typeof msg !== 'object') continue;
        const role = typeof msg.role === 'string' ? msg.role : '';
        if (!role) continue;
        let content = normalizeContentShape((msg as any).content);
        if (content == null) continue;
        // 富内容只对 user 消息有意义：assistant / system 带图片或音频数组会被
        // 不少 OpenAI 兼容端直接判成非法 content（硅基流动 20015）。
        if (Array.isArray(content) && role !== 'user') content = contentPartsToText(content) || null;
        if (content == null) continue;
        // 空内容的消息没有任何信息量，留着只会让上游校验失败
        if (typeof content === 'string' && !content.trim()) continue;
        out.push({ ...msg, role, content } as T);
    }
    return out;
}

/**
 * 富内容全量拍平：图片 → [图片]，语音 → [语音]，其余按 text 拼接。
 * 用于上游明确拒绝富内容时的纯文字重试。
 */
export function flattenApiMessagesToText<T extends { content?: any }>(
    messages: readonly T[],
): Array<T> {
    return (messages || []).map((msg) => {
        const content = (msg as any)?.content;
        if (!Array.isArray(content)) return msg;
        return { ...msg, content: contentPartsToText(content) || '[媒体]' } as T;
    });
}

/** 上游把 content 当成强字符串校验时的报错（硅基流动 code 20015 等）。 */
export function isMessageContentValidationError(error: unknown): boolean {
    const message = error instanceof Error ? error.message : String(error || '');
    return /input should be a valid string|valid string[\s\S]{0,40}content|code\s*:?\s*"?20015|invalid content|unsupported content|content type[\s\S]{0,20}(not supported|invalid)/i.test(message);
}
