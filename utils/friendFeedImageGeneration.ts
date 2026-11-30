/**
 * 哔哔主帖配图：把帖子里的 imageCards 文字描述交给生图 API 画成真图。
 *
 * 自动补图只处理角色自己的主帖（发帖时顺手排图）；手动「生成图片」对所有动态
 * （角色本人、NPC、路人、外部同步）开放，默认跟随模型写的 imageCards 张数，
 * 最多 FRIEND_GENERATED_IMAGE_LIMIT 张。生成是异步补挂：先让帖子按文字发出去，
 * 画好一张存一张，全部失败也不影响帖子本身。只有作者能解析成角色时才追加外貌预设，
 * NPC / 路人 / 用户帖只画卡片里的场景描述。
 *
 * 追加 images 后必须刷新浏览请求里的 postSignature —— 签名包含 images，
 * 不刷新会被下一轮评论 / 接话判成「目标已变化」。
 */
import type { CharacterProfile, ImageApiConfig } from '../types';
import type { FriendFeedImage } from './friendFeedSource';
import { mutateFriendFeed, readFriendFeed, type FriendPost } from './friendFeed';
import { refreshFriendFeedPostSignatures } from './friendFeedEmotion';
import { FRIEND_GENERATED_IMAGE_LIMIT, friendPostImages, type FriendImageCard } from './friendFeedImages';
import { generateImageWithApi, isImageApiReady, readStoredImageApiConfig } from './imageApi';
import { buildCharacterAppearancePrompt, collectAppearanceReferenceImages } from './characterAppearance';
import { DB } from './db';
import { trackEvent } from './analytics';

/**
 * 判断这条动态是不是「角色本人帖」：只认作者归属，不看文案关键词。
 * NPC / 路人 / 外部同步 / 用户自己的帖子都不算，绝不追加角色外貌预设。
 */
const resolvePostCharacter = async (post: FriendPost): Promise<CharacterProfile | undefined> => {
  if (post.authorKind === 'npc' || post.authorKind === 'external') return undefined;
  if (!post.authorId || post.authorId === 'user') return undefined;
  return DB.getCharacter(post.authorId).catch(() => undefined);
};

const withCharacterAppearance = (character: CharacterProfile | undefined, prompt: string): string =>
  character ? buildCharacterAppearancePrompt(prompt, character.appearanceConfig) : prompt;

const characterReferenceImages = (character?: CharacterProfile): string[] =>
  character ? collectAppearanceReferenceImages(character.appearanceConfig) : [];

/** 只有角色本人帖且确实配过参考图时才传，其他动态保持纯场景描述。 */
const referenceOptions = (character?: CharacterProfile) => {
  const references = characterReferenceImages(character);
  return references.length ? {referenceImages: references} : undefined;
};

export interface FriendFeedImageTask {
  postId: string;
  cards: FriendImageCard[];
}

export async function generateFriendFeedPostImages(
  task: FriendFeedImageTask,
  options?: {config?: ImageApiConfig | null; isCancelled?: () => boolean},
): Promise<number> {
  const config = options?.config ?? readStoredImageApiConfig();
  if (!isImageApiReady(config)) return 0;

  const feed = await readFriendFeed();
  const post = feed.posts.find(p => p.id === task.postId);
  if (!post || post.authorKind === 'npc') return 0;
  // 自动配图仍是「角色自己发帖」才有；手动按钮对所有动态开放。
  const character = await resolvePostCharacter(post);
  const refs = referenceOptions(character);

  const existing = friendPostImages(post).length;
  const room = Math.max(0, FRIEND_GENERATED_IMAGE_LIMIT - existing);
  const cards = task.cards
    .filter(card => !!card?.description?.trim())
    .slice(0, room);
  if (!cards.length) return 0;

  const generated: FriendFeedImage[] = [];
  for (const card of cards) {
    if (options?.isCancelled?.()) break;
    try {
      const prompt = withCharacterAppearance(character, card.description.trim());
      const {ref} = await generateImageWithApi(prompt, config, {
        appName: '哔哔',
        charName: post.authorName,
        purpose: '角色主帖配图',
      }, refs);
      generated.push({url: ref, thumbnail: ref});
    } catch (error) {
      // 单张失败不影响其它张，也不回滚已经发出去的帖子。
      console.warn('[Friend feed] 主帖配图失败', {postId: task.postId, message: error instanceof Error ? error.message : String(error)});
    }
  }
  if (!generated.length) return 0;

  let appended = 0;
  await mutateFriendFeed(state => {
    const target = state.posts.find(p => p.id === task.postId);
    if (!target) return;
    const used = friendPostImages(target).length;
    const additions = generated.slice(0, Math.max(0, FRIEND_GENERATED_IMAGE_LIMIT - used));
    if (!additions.length) return;
    target.images = [...(target.images || []), ...additions];
    appended = additions.length;
  });
  if (!appended) return 0;
  await refreshFriendFeedPostSignatures(task.postId);
  return appended;
}

// 同一张图正在重抽时，重复点击直接复用同一个请求，避免并发扣两次额度。
const inFlightRedraws = new Map<string, Promise<void>>();

/** 同一张文字配图正在首次生成时，重复点击复用同一个请求。 */
const inFlightCardGenerations = new Map<string, Promise<string>>();

/**
 * 手动把某条动态里第 index 张「文字配图」画成真图，并挂到这条动态上。
 *
 * 与自动配图共用同一套全局生图配置（`os_api_config.imageApi`，含协议、Key、
 * 模型与提示词预设），不需要在哔哔里重复配置。成功后写回帖子触发订阅刷新，
 * 文字卡片会被真实图片网格替换；点开图片即可查看大图。
 */
export function generateFriendFeedImageCard(
  postId: string,
  index: number,
  options?: {config?: ImageApiConfig | null; prompt?: string},
): Promise<string> {
  const key = `${postId}:card:${index}`;
  const running = inFlightCardGenerations.get(key);
  if (running) return running;
  const task = (async () => {
    const config = options?.config ?? readStoredImageApiConfig();
    if (!isImageApiReady(config)) throw new Error('请先在系统设置里配置生图 API');
    const feed = await readFriendFeed();
    const post = feed.posts.find(p => p.id === postId);
    if (!post) throw new Error('这条动态已经不在了');
    const used = friendPostImages(post).length;
    if (used >= FRIEND_GENERATED_IMAGE_LIMIT) throw new Error(`这条动态的配图已达上限（${FRIEND_GENERATED_IMAGE_LIMIT} 张）`);
    const prompt = (options?.prompt?.trim() || post.imageCards?.[index]?.description || '').trim();
    if (!prompt) throw new Error('这张配图还没有画面描述');
    // NPC / 路人 / 外部帖也能手动画，但只按卡片场景描述，不追加任何角色人物预设。
    const character = await resolvePostCharacter(post);
    const {ref} = await generateImageWithApi(withCharacterAppearance(character, prompt), config, {
      appName: '哔哔',
      charName: post.authorName,
      purpose: '角色主帖配图',
    }, referenceOptions(character));
    let appended = false;
    await mutateFriendFeed(state => {
      const target = state.posts.find(p => p.id === postId);
      if (!target) return;
      const current = friendPostImages(target).length;
      if (current >= FRIEND_GENERATED_IMAGE_LIMIT) return;
      const raw = Array.isArray(target.images) ? target.images : [];
      // 极端并发下同一结果已经挂上去了就不再重复追加。
      if (raw.some(image => image?.url === ref)) return;
      target.images = [...raw, {url: ref, thumbnail: ref, cardIndex: index}];
      appended = true;
    });
    if (!appended) throw new Error('这条动态的配图已发生变化，请刷新后再试');
    await refreshFriendFeedPostSignatures(postId);
    return ref;
  })().finally(() => inFlightCardGenerations.delete(key));
  inFlightCardGenerations.set(key, task);
  return task;
}

/** 只重画指定帖子里的第 index 张图，保留正文和其他配图；可带用户改过的描述。 */
export function regenerateFriendFeedPostImage(
  postId: string,
  index: number,
  options?: {config?: ImageApiConfig | null; prompt?: string},
): Promise<void> {
  const key = `${postId}:${index}`;
  const running = inFlightRedraws.get(key);
  if (running) return running;
  const task = (async () => {
    const config = options?.config ?? readStoredImageApiConfig();
    if (!isImageApiReady(config)) throw new Error('请先在设置中配置生图 API');
    const feed = await readFriendFeed();
    const post = feed.posts.find(p => p.id === postId);
    if (!post) throw new Error('这条动态已经不在了');
    // 手动生成图带 cardIndex 时，可见图下标不一定等于文字卡下标（可能先画了第 2 张）。
    const visibleBefore = friendPostImages(post);
    const cardIndex = typeof visibleBefore[index]?.cardIndex === 'number' ? visibleBefore[index]!.cardIndex! : index;
    const prompt = (options?.prompt?.trim() || post.imageCards?.[cardIndex]?.description || '').trim();
    if (!prompt) throw new Error('这张图没有可用的画面描述');
    // 重抽同样按作者判定：角色本人帖保留外貌一致性，NPC / 路人帖只用场景描述。
    const character = await resolvePostCharacter(post);
    const {ref} = await generateImageWithApi(withCharacterAppearance(character, prompt), config, {
      appName: '哔哔',
      charName: post.authorName,
      purpose: '角色主帖配图重抽',
    }, referenceOptions(character));
    let replaced = false;
    await mutateFriendFeed(state => {
      const target = state.posts.find(p => p.id === postId);
      if (!target) return;
      const raw = Array.isArray(target.images) ? target.images : [];
      const visible = friendPostImages(target);
      const current = visible[index];
      const rawIndex = current ? raw.indexOf(current) : -1;
      if (rawIndex < 0) return;
      // 保留卡片映射，重抽后描述仍然对应原来那张文字卡。
      const next: FriendFeedImage = {
        url: ref,
        thumbnail: ref,
        ...(typeof current.cardIndex === 'number' ? {cardIndex: current.cardIndex} : {}),
      };
      raw[rawIndex] = next;
      target.images = raw;
      if (options?.prompt?.trim() && target.imageCards?.[cardIndex]) {
        target.imageCards = target.imageCards.map((card, i) => i === cardIndex ? {...card, description: prompt} : card);
      }
      replaced = true;
    });
    if (!replaced) throw new Error('这条动态的配图已经被改动，请刷新后再试');
    await refreshFriendFeedPostSignatures(postId);
    trackEvent('重抽图片', { 来源: '哔哔' });
  })().finally(() => inFlightRedraws.delete(key));
  inFlightRedraws.set(key, task);
  return task;
}
