/**
 * STT 热词强替换管线（前端前置拦截）。
 *
 * 位置：语音识别拿到 final text 之后、上屏与发给大模型之前。
 * 目标：把「消易/交易/小米/小姨/飘逸」这类近音漂移，按可配置的正则规则强替换回正确的人名。
 *
 * 规则来源分三层，按顺序执行：
 *   1) DEFAULT_STT_REPLACE_RULES —— 本文件里的默认正则（等价于 stt_replace_rules.json 的出厂内容）
 *   2) 用户在设置面板里新增/改写的规则 —— 存 localStorage，可覆盖默认
 *   3) 旧版「错词=正确词」纯文本词典 —— 保留兼容，最后兜底
 *
 * 替换词里可以用 {char} 占位当前角色名，避免把名字写死在规则里。
 */
import { applySttCorrections } from './speechToText';

export const STT_REPLACE_STORAGE_KEY = 'os_stt_replace_rules_v1';
/** 存储结构版本：升级内置规则时用它做迁移，避免老用户还跑旧表。 */
export const STT_RULES_VERSION = 4;
/** 替换词占位符：运行时替换成当前角色名。 */
export const STT_CHAR_TOKEN = '{char}';

export type SttRuleScope = 'any' | 'short' | 'call';

export interface SttReplaceRule {
    id: string;
    /** 正则源码（不带斜杠）或 /源码/flags 形式。 */
    pattern: string;
    /** 替换成的文本，支持 {char} 占位。 */
    replacement: string;
    enabled?: boolean;
    /**
     * 触发范围：
     *  any   —— 无条件全局替换；
     *  short —— 整句 ≤ 12 字；
     *  call  —— 整句就是这个称呼，或带呼叫前缀 / 被标点隔断。
     */
    scope?: SttRuleScope;
    /** 仅短句生效（等同 scope=short，保留兼容）。 */
    onlyWhenShort?: boolean;
    /** 越小越先执行；内置兜底规则为 0。 */
    priority?: number;
    note?: string;
}

/** 出厂规则：可整体导出成 stt_replace_rules.json，也可被设置面板逐条改写。 */
export const DEFAULT_STT_REPLACE_RULES: SttReplaceRule[] = [
    {
        id: 'default-name-xiaoyi',
        // xiao yi 同音 / 近音 / 连读误识别的全量兜底，优先于普通词典。
        // 首字覆盖 小萧消晓肖笑宵筱校效孝潇箫啸淆；第二字覆盖 yi 的全部常见同音字，
        // 包括「萧逸」被识别成「晓逸 / 萧亦 / 小依」这类以前漏掉的情况。
        pattern: '一点消音|[小萧消销硝嚣枭骁晓肖笑宵筱校效孝潇箫啸淆交][一乙医雨宇羽语艺益役疫音易义议意毅逸亦奕依怡以已忆轶溢译异翼亿谊仪宜疑弈绎驿沂漪抑屹]|[飘漂]移|香叶',
        replacement: STT_CHAR_TOKEN,
        priority: 0,
        scope: 'call',
        note: '小一 / 小艺 / 晓逸 / 萧亦 / 消易 / 交易 / 一点消音 → 人名（仅呼叫或短句）',
    },
    {
        id: 'default-xiao-yi',
        pattern: '小[姨仪宜]',
        replacement: STT_CHAR_TOKEN,
        priority: 1,
        scope: 'call',
        note: '小姨 / 小仪 / 小宜 → 人名（仅呼叫或短句）',
    },
    {
        id: 'default-xiao-mi',
        pattern: '小[米米][交易]?[eE]?',
        replacement: STT_CHAR_TOKEN,
        priority: 1,
        scope: 'call',
        note: '小米 / 米米 / 小米交易 → 人名（仅呼叫或短句）',
    },
];

const makeId = () => `rule_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;

const normalizeRule = (raw: any): SttReplaceRule | null => {
    if (!raw || typeof raw !== 'object') return null;
    const pattern = typeof raw.pattern === 'string' ? raw.pattern.trim() : '';
    const replacement = typeof raw.replacement === 'string' ? raw.replacement : '';
    if (!pattern || !replacement) return null;
    return {
        id: typeof raw.id === 'string' && raw.id ? raw.id : makeId(),
        pattern,
        replacement,
        enabled: raw.enabled !== false,
        onlyWhenShort: raw.onlyWhenShort === true,
        scope: raw.scope === 'any' || raw.scope === 'short' || raw.scope === 'call'
            ? raw.scope
            : (raw.onlyWhenShort === true ? 'short' : 'any'),
        priority: typeof raw.priority === 'number' && Number.isFinite(raw.priority) ? raw.priority : 1,
        note: typeof raw.note === 'string' ? raw.note.slice(0, 60) : undefined,
    };
};

/** 旧版内置规则（v1 默认表）丢弃，换成 v2 的兜底表；用户自己加的规则原样保留。 */
function migrateRules(stored: SttReplaceRule[]): SttReplaceRule[] {
    const userRules = stored.filter(rule => !rule.id.startsWith('default-'));
    return [...DEFAULT_STT_REPLACE_RULES.map(rule => ({ ...rule })), ...userRules];
}

/** 读取生效规则：内置兜底表 + 用户规则，带版本迁移。 */
export function loadSttReplaceRules(): SttReplaceRule[] {
    const fallback = DEFAULT_STT_REPLACE_RULES.map(rule => ({ ...rule }));
    try {
        const raw = localStorage.getItem(STT_REPLACE_STORAGE_KEY);
        if (!raw) return fallback;
        const parsed = JSON.parse(raw);
        // 旧格式：直接存数组。
        if (Array.isArray(parsed)) {
            const migrated = migrateRules(parsed.map(normalizeRule).filter((rule): rule is SttReplaceRule => !!rule));
            saveSttReplaceRules(migrated);
            return migrated;
        }
        const rawRules: unknown[] = Array.isArray(parsed?.rules) ? parsed.rules : [];
        const storedRules = rawRules
            .map(item => normalizeRule(item))
            .filter((rule): rule is SttReplaceRule => !!rule);
        if (parsed?.version === STT_RULES_VERSION) {
            return storedRules.length ? storedRules : fallback;
        }
        const migrated = migrateRules(storedRules);
        saveSttReplaceRules(migrated);
        return migrated;
    } catch {
        return fallback;
    }
}

export function saveSttReplaceRules(rules: SttReplaceRule[]): void {
    try {
        const clean = rules.map(normalizeRule).filter(Boolean);
        localStorage.setItem(STT_REPLACE_STORAGE_KEY, JSON.stringify({ version: STT_RULES_VERSION, rules: clean }));
    } catch {
        // 存储写失败不影响通话主链路。
    }
}

export function createSttReplaceRule(pattern: string, replacement: string, note?: string): SttReplaceRule {
    return { id: makeId(), pattern: pattern.trim(), replacement, enabled: true, priority: 1, note };
}

export function resetSttReplaceRules(): SttReplaceRule[] {
    const rules = DEFAULT_STT_REPLACE_RULES.map(rule => ({ ...rule }));
    saveSttReplaceRules(rules);
    return rules;
}

/** 把 /源码/flags 或裸源码编译成正则；失败返回 null（跳过该条，绝不让整句丢失）。 */
function compile(pattern: string): { regex: RegExp; source: string } | null {
    const text = pattern.trim();
    if (!text) return null;
    const literal = /^\/(.+)\/([gimsuy]*)$/.exec(text);
    try {
        if (literal) {
            const flags = literal[2].includes('g') ? literal[2] : `${literal[2]}g`;
            return { regex: new RegExp(literal[1], flags), source: literal[1] };
        }
        return { regex: new RegExp(text, 'g'), source: text };
    } catch {
        return null;
    }
}

/** 呼叫前缀：这些词后面跟名字，才算在喊人。 */
const CALL_PREFIX = /(呼叫|叫|喊|找|艾特|@)$/;
/** 名字后面常见的接话词：识别成「小雨你在吗」时也能认出这是在叫名字。 */
const AFTER_NAME = /^[你您他她它在啊呀呢吗哈好吧嘛哦诶喂快别帮给我咱]/;
/** 词与词之间的隔断：标点、空白、引号。 */
const BOUNDARY = /[\s，,。.！!？?、;；:：~～…—\-\/()（）「」『』"“”']/;
const TRAILING_PUNCT = /[，,。.！!？?\s、~～…]+$/;

/**
 * 单条规则的替换执行器。
 * scope 决定触发范围：
 *  - any：无条件全局替换（用户自建规则默认）；
 *  - short：整句 ≤ 12 字才替换；
 *  - call：只在「整句就是这个名字」或「呼叫/叫/喊/找/艾特 + 名字」或名字被标点空格隔断时替换，
 *          保证「下小雨」「做交易」这类正常叙述不被误伤。
 */
export function applySttReplaceRule(text: string, rule: SttReplaceRule, charName = ''): string {
    const compiled = compile(rule.pattern);
    if (!compiled || !text) return text;
    const replacement = charName ? rule.replacement.split(STT_CHAR_TOKEN).join(charName) : rule.replacement;
    if (!replacement) return text;

    const scope = rule.scope || (rule.onlyWhenShort ? 'short' : 'any');
    if (scope === 'short' && text.trim().length > 12) return text;

    const regex = compiled.regex;
    regex.lastIndex = 0;
    if (scope === 'any') {
        return text.replace(regex, () => replacement);
    }

    const core = text.trim().replace(TRAILING_PUNCT, '');
    let out = '';
    let last = 0;
    let match: RegExpExecArray | null;
    // eslint-disable-next-line no-cond-assign
    while ((match = regex.exec(text))) {
        const start = match.index;
        const end = start + match[0].length;
        const wholeSentence = core === match[0];
        const prevChar = start > 0 ? text[start - 1] : '';
        const nextChar = end < text.length ? text[end] : '';
        const beforeOk = start === 0 || BOUNDARY.test(prevChar) || CALL_PREFIX.test(text.slice(Math.max(0, start - 3), start));
        const afterOk = end >= text.length || BOUNDARY.test(nextChar) || AFTER_NAME.test(nextChar);
        out += text.slice(last, start);
        out += wholeSentence || (beforeOk && afterOk) ? replacement : match[0];
        last = end;
        if (match[0].length === 0) regex.lastIndex += 1;
    }
    out += text.slice(last);
    return out;
}

/** 规则是否命中（设置面板里给用户即时预览用）。 */
export function sttRuleMatches(rule: SttReplaceRule, text: string, charName?: string): boolean {
    if (!text) return false;
    const safe = rule.enabled === false ? { ...rule, enabled: true } : rule;
    return applySttReplaceRule(text, safe, charName) !== text;
}

export interface SanitizeSttTextOptions {
    /** 当前角色名，用于展开 {char}。 */
    charName?: string;
    /** 旧版「错词=正确词」词典，最后兜底。 */
    legacyDictionary?: string;
    /** 显式传入规则（测试用），不传则读本地配置。 */
    rules?: SttReplaceRule[];
}

/**
 * 前置过滤：STT final text → 干净文本。
 * 纯字符串处理，不发网络请求，失败也只会退化成原文。
 */
export function sanitizeSttText(rawText: string, options: SanitizeSttTextOptions = {}): string {
    const text = (rawText || '').trim();
    if (!text) return text;

    const charName = (options.charName || '').trim();
    const rules = (options.rules || loadSttReplaceRules())
        .filter(rule => rule.enabled !== false && !!rule.pattern && !!rule.replacement)
        // 先按优先级（内置兜底 0 最先），同优先级长的正则优先，避免短规则先吃掉长规则。
        .sort((a, b) => (a.priority ?? 1) - (b.priority ?? 1) || b.pattern.length - a.pattern.length);

    let result = text;
    for (const rule of rules) {
        // scope 约束（call/short）在 applySttReplaceRule 内统一处理。
        result = applySttReplaceRule(result, rule, charName);
    }

    if (options.legacyDictionary) {
        result = applySttCorrections(result, options.legacyDictionary);
    }
    return result.trim();
}
