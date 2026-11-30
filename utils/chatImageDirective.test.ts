import { describe, expect, it } from 'vitest';
import { parseChatImageDirectives, stripChatImageDirectives, takeChatImageDirective } from './chatImageDirective';

describe('chat image directive', () => {
  it('parses prompt and caption, including full-width colons', () => {
    expect(parseChatImageDirectives('[[IMAGE：雨夜的天台 | 刚拍的]]')).toEqual([
      { prompt: '雨夜的天台', caption: '刚拍的', raw: '[[IMAGE：雨夜的天台 | 刚拍的]]' },
    ]);
  });

  it('allows the caption to be omitted and collapses whitespace', () => {
    const [directive] = parseChatImageDirectives('  [[IMAGE:   窗边  的猫 ]] ');
    expect(directive.prompt).toBe('窗边 的猫');
    expect(directive.caption).toBeUndefined();
  });

  it('keeps a pipe that belongs to the description when no caption follows', () => {
    expect(parseChatImageDirectives('[[IMAGE: 左|右 构图]]')[0]).toMatchObject({
      prompt: '左',
      caption: '右 构图',
    });
  });

  it('drops empty or malformed tags', () => {
    expect(parseChatImageDirectives('[[IMAGE:   ]]')).toEqual([]);
    expect(parseChatImageDirectives('[[IMAGE 没有冒号]]')).toEqual([]);
    expect(parseChatImageDirectives('普通聊天没有标签')).toEqual([]);
  });

  it('strips every tag and tidies the leftover blank lines', () => {
    const raw = '第一段\n[[IMAGE: 画面一 | 说明一]]\n\n[[IMAGE: 画面二]]\n最后一段';
    expect(stripChatImageDirectives(raw)).toBe('第一段\n\n最后一段');
  });

  it('takes only the first directive and reports the dropped ones', () => {
    const result = takeChatImageDirective('看看\n[[IMAGE: 一]]\n[[IMAGE: 二]]');
    expect(result.directive?.prompt).toBe('一');
    expect(result.droppedCount).toBe(1);
    expect(result.text).toBe('看看');
  });

  it('caps the description length', () => {
    const [directive] = parseChatImageDirectives(`[[IMAGE: ${'雨'.repeat(3000)}]]`);
    expect(directive.prompt).toHaveLength(2000);
  });
});
