import {beforeEach,expect,it,vi} from 'vitest';
import type {CharacterProfile,UserProfile} from '../types';

vi.mock('./imageApi', async importOriginal => {
    const actual = await importOriginal<typeof import('./imageApi')>();
    let sequence = 0;
    return {
        ...actual,
        generateImageWithApi: vi.fn(async () => ({ref: `blobref:b_feed_${++sequence}`})),
    };
});

import {DB} from './db';
import {ensurePublicFriendFeed,readFriendFeed} from './friendFeed';
import {prepareFriendFeedEmotionTask,landFriendFeedEmotionAction,type FriendFeedLanding} from './friendFeedEmotion';
import {generateFriendFeedImageCard,generateFriendFeedPostImages,regenerateFriendFeedPostImage} from './friendFeedImageGeneration';
import {friendPostImages,isFriendImage} from './friendFeedImages';

const a={id:'image-a',name:'阿青',memories:[]} as unknown as CharacterProfile;
const b={id:'image-b',name:'顾夏',memories:[]} as unknown as CharacterProfile;
const cards=[
    {caption:'杯子里的下午',description:'半杯冰水放在窗台上，杯壁凝着水珠。'},
    {caption:'窗边的光',description:'午后的阳光落在木桌上，尘埃在光里浮动。'},
    {caption:'桌角',description:'一只橘子剥了一半，放在摊开的书旁边。'},
];
const config={enabled:true,baseUrl:'https://img.example.com/v1',apiKey:'sk-image',model:'dall-e-3'};

beforeEach(async()=>{
    vi.clearAllMocks();
    await DB.deleteDB();
    localStorage.clear();
    await DB.saveCharacter(a);
    await DB.saveCharacter(b);
    await DB.saveUserProfile({name:'小雨'} as UserProfile);
    await ensurePublicFriendFeed();
});

async function publish(text='今天的光很好'){
    const task=(await prepareFriendFeedEmotionTask(a.id,()=>0))!;
    let landing:FriendFeedLanding|undefined;
    expect(await landFriendFeedEmotionAction(a.id,{requestId:task.id,kind:'post',text,imageCards:cards},'emotion',undefined,l=>{landing=l;})).toBe(true);
    return {post:(await readFriendFeed()).posts[0],landing:landing!};
}

it('gives the character own post up to 3 real images and refreshes pending signatures',async()=>{
    const {post,landing}=await publish();
    expect(landing.post?.id).toBe(post.id);
    // 另一位角色先拿到带签名的浏览请求；补图后签名必须同步，否则评论会被判成过期。
    const pending=(await prepareFriendFeedEmotionTask(b.id,()=>0))!;
    expect(pending).toBeTruthy();

    const count=await generateFriendFeedPostImages({postId:landing.post!.id,cards:landing.post!.cards},{config});

    expect(count).toBe(3);
    const saved=(await readFriendFeed()).posts[0];
    expect(friendPostImages(saved)).toHaveLength(3);
    expect(friendPostImages(saved).every(isFriendImage)).toBe(true);
    expect(await landFriendFeedEmotionAction(b.id,{requestId:pending.id,kind:'comment',postId:post.id,comment:'这张拍得好'},'emotion')).toBe(true);
});

it('never generates images for NPC posts',async()=>{
    const task=(await prepareFriendFeedEmotionTask(a.id,()=>0))!;
    let landing:FriendFeedLanding|undefined;
    expect(await landFriendFeedEmotionAction(a.id,{requestId:task.id,kind:'none',npcActions:[{kind:'post',name:'隔壁吃面',text:'面好了',imageCards:cards}]},'emotion',undefined,l=>{landing=l;})).toBe(true);
    expect(landing?.post).toBeUndefined();
    expect(await generateFriendFeedPostImages({postId:(await readFriendFeed()).posts[0].id,cards},{config})).toBe(0);
    expect(friendPostImages((await readFriendFeed()).posts[0])).toHaveLength(0);
});

it('lets an NPC post use the manual button with only its own scene description',async()=>{
    // 给角色配好外貌，确认 NPC 帖不会被拼进任何角色预设。
    await DB.saveCharacter({...a,appearanceConfig:{style:'写实照片',faceFeatures:'银色短发',faceImage:'blobref:b_face'}} as CharacterProfile);
    const task=(await prepareFriendFeedEmotionTask(a.id,()=>0))!;
    expect(await landFriendFeedEmotionAction(a.id,{requestId:task.id,kind:'none',npcActions:[{kind:'post',name:'隔壁吃面',text:'面好了',imageCards:cards}]},'emotion')).toBe(true);
    const npcPost=(await readFriendFeed()).posts[0];
    expect(npcPost.authorKind).toBe('npc');

    const {generateImageWithApi}=await import('./imageApi');
    vi.mocked(generateImageWithApi).mockResolvedValueOnce({ref:'blobref:b_npc'});
    await expect(generateFriendFeedImageCard(npcPost.id,0,{config})).resolves.toBe('blobref:b_npc');

    const [prompt,,,options]=vi.mocked(generateImageWithApi).mock.calls[0];
    expect(prompt).toBe(cards[0].description);
    expect(prompt).not.toContain('面部特征');
    expect(options).toBeUndefined();
});

it('appends appearance only for the author character own post',async()=>{
    await DB.saveCharacter({...a,appearanceConfig:{style:'写实照片',faceFeatures:'银色短发',faceImage:'blobref:b_face'}} as CharacterProfile);
    const {post}=await publish();
    const {generateImageWithApi}=await import('./imageApi');
    vi.mocked(generateImageWithApi).mockResolvedValueOnce({ref:'blobref:b_self'});

    await generateFriendFeedImageCard(post.id,0,{config});

    const [prompt,,,options]=vi.mocked(generateImageWithApi).mock.calls[0];
    expect(prompt).toContain(cards[0].description);
    expect(prompt).toContain('面部特征与质感：银色短发');
    expect(prompt).toContain('画面风格：写实照片');
    expect(options).toEqual({referenceImages:['blobref:b_face']});
});

it('does nothing when the image API is disabled or incomplete',async()=>{
    const {landing}=await publish();
    expect(await generateFriendFeedPostImages({postId:landing.post!.id,cards:landing.post!.cards},{config:{...config,enabled:false}})).toBe(0);
    expect(await generateFriendFeedPostImages({postId:landing.post!.id,cards:landing.post!.cards},{config:{...config,apiKey:''}})).toBe(0);
    expect(friendPostImages((await readFriendFeed()).posts[0])).toHaveLength(0);
});

it('keeps the post and the successful images when one card fails',async()=>{
    const {landing}=await publish();
    const {generateImageWithApi}=await import('./imageApi');
    vi.mocked(generateImageWithApi)
        .mockResolvedValueOnce({ref:'blobref:b_first'})
        .mockRejectedValueOnce(new Error('接口超时'))
        .mockResolvedValueOnce({ref:'blobref:b_third'});

    expect(await generateFriendFeedPostImages({postId:landing.post!.id,cards:landing.post!.cards},{config})).toBe(2);
    expect(friendPostImages((await readFriendFeed()).posts[0]).map(i=>i.url)).toEqual(['blobref:b_first','blobref:b_third']);
});

it('redraws one image in place without touching the text or other images',async()=>{
    const {post,landing}=await publish();
    await generateFriendFeedPostImages({postId:landing.post!.id,cards:landing.post!.cards},{config});
    const before=(await readFriendFeed()).posts[0];
    const beforeRefs=friendPostImages(before).map(i=>i.url);

    const {generateImageWithApi}=await import('./imageApi');
    vi.mocked(generateImageWithApi).mockResolvedValueOnce({ref:'blobref:b_redraw'});
    await regenerateFriendFeedPostImage(post.id,1,{config,prompt:'改过的海边黄昏'});

    const after=(await readFriendFeed()).posts[0];
    expect(friendPostImages(after).map(i=>i.url)).toEqual([beforeRefs[0],'blobref:b_redraw',beforeRefs[2]]);
    expect(after.text).toBe(before.text);
    expect(after.imageCards?.[1].description).toBe('改过的海边黄昏');
    expect(after.imageCards?.[0]).toEqual(before.imageCards?.[0]);
    expect(after.imageCards?.[2]).toEqual(before.imageCards?.[2]);
});

it('dedupes concurrent redraw clicks for the same image',async()=>{
    const {post,landing}=await publish();
    await generateFriendFeedPostImages({postId:landing.post!.id,cards:landing.post!.cards},{config});
    const {generateImageWithApi}=await import('./imageApi');
    vi.mocked(generateImageWithApi).mockResolvedValueOnce({ref:'blobref:b_once'});

    await Promise.all([
        regenerateFriendFeedPostImage(post.id,0,{config}),
        regenerateFriendFeedPostImage(post.id,0,{config}),
    ]);
    expect(generateImageWithApi).toHaveBeenCalledTimes(4);
});

it('rejects redraw when the card has no usable description',async()=>{
    const {post}=await publish();
    await expect(regenerateFriendFeedPostImage(post.id,8,{config})).rejects.toThrow(/画面描述/);
});

it('draws one text card on demand and attaches the image to the post',async()=>{
    const {post}=await publish();
    const {generateImageWithApi}=await import('./imageApi');
    vi.mocked(generateImageWithApi).mockResolvedValueOnce({ref:'blobref:b_manual'});

    await expect(generateFriendFeedImageCard(post.id,1,{config})).resolves.toBe('blobref:b_manual');

    const saved=(await readFriendFeed()).posts.find(p=>p.id===post.id)!;
    expect(friendPostImages(saved).map(i=>i.url)).toEqual(['blobref:b_manual']);
    // 记住来源卡片，后面按图重抽时才能改回第 2 张卡的描述。
    expect(friendPostImages(saved)[0].cardIndex).toBe(1);
    // 用的是第 2 张卡片自己的画面描述，不是正文或其他卡。
    expect(vi.mocked(generateImageWithApi).mock.calls[0][0]).toBe(cards[1].description);
});

it('redraws a manually generated card against its original caption slot',async()=>{
    const {post}=await publish();
    const {generateImageWithApi}=await import('./imageApi');
    vi.mocked(generateImageWithApi).mockResolvedValueOnce({ref:'blobref:b_card2'});
    await generateFriendFeedImageCard(post.id,1,{config});

    vi.mocked(generateImageWithApi).mockResolvedValueOnce({ref:'blobref:b_card2_new'});
    await regenerateFriendFeedPostImage(post.id,0,{config,prompt:'改成海边黄昏'});

    const saved=(await readFriendFeed()).posts.find(p=>p.id===post.id)!;
    expect(friendPostImages(saved).map(i=>i.url)).toEqual(['blobref:b_card2_new']);
    expect(friendPostImages(saved)[0].cardIndex).toBe(1);
    expect(saved.imageCards?.[1].description).toBe('改成海边黄昏');
    expect(saved.imageCards?.[0].description).toBe(cards[0].description);
});

it('dedupes concurrent clicks for the same text card',async()=>{
    const {post}=await publish();
    const {generateImageWithApi}=await import('./imageApi');
    vi.mocked(generateImageWithApi).mockResolvedValueOnce({ref:'blobref:b_card_once'});

    await Promise.all([
        generateFriendFeedImageCard(post.id,0,{config}),
        generateFriendFeedImageCard(post.id,0,{config}),
    ]);

    expect(generateImageWithApi).toHaveBeenCalledTimes(1);
    expect(friendPostImages((await readFriendFeed()).posts.find(p=>p.id===post.id)!)).toHaveLength(1);
});

it('refuses extra images past the generated limit and cards without descriptions',async()=>{
    const {post,landing}=await publish();
    await expect(generateFriendFeedImageCard(post.id,8,{config})).rejects.toThrow(/画面描述/);
    await generateFriendFeedPostImages({postId:landing.post!.id,cards:landing.post!.cards},{config});
    await expect(generateFriendFeedImageCard(post.id,0,{config})).rejects.toThrow(/上限/);
});

it('requires the shared image API to be configured',async()=>{
    const {post}=await publish();
    await expect(generateFriendFeedImageCard(post.id,0,{config:undefined})).rejects.toThrow(/配置生图 API/);
});
