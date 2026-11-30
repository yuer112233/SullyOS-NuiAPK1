import { describe, expect, it } from 'vitest';
import {
    buildCharacterAppearancePrompt,
    collectAppearanceReferenceImages,
    hasCharacterAppearance,
    normalizeCharacterAppearance,
} from './characterAppearance';

describe('角色外貌配置', () => {
    it('trims user text, keeps at most two reference images and drops unknown style', () => {
        const config = normalizeCharacterAppearance({
            faceImage: ' blobref:b_face ',
            referenceImages: [' blobref:b_one ', '', 'blobref:b_two', 'blobref:b_three'],
            style: '写实照片',
            faceFeatures: '  短发  ',
            bodyFeatures: '',
            outfit: '衬衫',
            accessories: '相机',
        });
        expect(config.faceImage).toBe('blobref:b_face');
        expect(config.referenceImages).toEqual(['blobref:b_one', 'blobref:b_two']);
        expect(config.style).toBe('写实照片');
        expect(config.faceFeatures).toBe('短发');
        expect(config.bodyFeatures).toBe('');
        expect(config.outfit).toBe('衬衫');
        expect(config.accessories).toBe('相机');
        expect(normalizeCharacterAppearance({ style: '未知风格' as any }).style).toBeUndefined();
    });

    it('treats an empty object as not configured and never invents persona text', () => {
        expect(hasCharacterAppearance({})).toBe(false);
        expect(hasCharacterAppearance(undefined)).toBe(false);
        expect(buildCharacterAppearancePrompt('雨后的便利店门口', {})).toBe('雨后的便利店门口');
        expect(buildCharacterAppearancePrompt('', {})).toBe('');
    });

    it('appends only the saved fields plus a face-consistency clause when images exist', () => {
        const prompt = buildCharacterAppearancePrompt('雨后的便利店门口', {
            faceImage: 'blobref:b_face',
            referenceImages: ['blobref:b_ref'],
            style: '二次元插画',
            faceFeatures: '银色短发，浅色眼睛',
            bodyFeatures: '偏瘦高',
            outfit: '深色风衣',
            accessories: '黑色雨伞',
        });
        expect(prompt).toContain('雨后的便利店门口');
        expect(prompt).toContain('画面风格：二次元插画');
        expect(prompt).toContain('面部特征与质感：银色短发，浅色眼睛');
        expect(prompt).toContain('身材特征：偏瘦高');
        expect(prompt).toContain('固定着装：深色风衣');
        expect(prompt).toContain('随身携带物品：黑色雨伞');
        expect(prompt).toContain('锁定的主脸相片和参考图保持高度一致');
    });

    it('keeps only http/https reference urls and ranks them ahead of local photos', () => {
        const config = normalizeCharacterAppearance({
            referenceUrl: ' https://cdn.example.com/face.png ',
            faceImage: 'blobref:b_face',
            referenceImages: ['blobref:b_ref'],
        });
        expect(config.referenceUrl).toBe('https://cdn.example.com/face.png');
        expect(collectAppearanceReferenceImages(config)).toEqual([
            'https://cdn.example.com/face.png',
            'blobref:b_face',
            'blobref:b_ref',
        ]);
        expect(hasCharacterAppearance({ referenceUrl: 'https://cdn.example.com/face.png' })).toBe(true);

        // 非 http/https 一律丢弃，避免把奇怪协议发给第三方。
        expect(normalizeCharacterAppearance({ referenceUrl: 'ftp://example.com/a.png' }).referenceUrl).toBeUndefined();
        expect(normalizeCharacterAppearance({ referenceUrl: 'javascript:alert(1)' }).referenceUrl).toBeUndefined();
    });
});
