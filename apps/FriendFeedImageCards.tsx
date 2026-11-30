import React from 'react';
import {ImageSquare,ArrowDownRight,Sparkle} from '@phosphor-icons/react';
import type {FriendImageCard} from '../utils/friendFeedImages';
import './friendFeedImageCards.css';

/**
 * 文字配图卡：默认只展示作者写的画面描述，不猜像素。
 * 传入 onGenerate 时，卡片操作栏出现「生成图片」，点击后由外层调用全局生图接口；
 * 生成成功会把真图挂回动态，卡片随即被图片网格替换。
 */
export default function FriendFeedImageCards({cards=[],onGenerate,generatingIndex=null,busy=false,error}:{
    cards?:FriendImageCard[];onGenerate?:(index:number)=>void;generatingIndex?:number|null;busy?:boolean;error?:string;
}) {
    if(!cards.length)return null;
    return <div className="ff-image-cards" data-count={cards.length} aria-label="配图">{cards.map((card,i)=><details className="ff-image-card" key={i} onClick={e=>e.stopPropagation()}>
        <summary aria-label={`查看配图：${card.caption||`画面 ${i+1}`}`}>
            <span className="ff-image-card-top"><span><ImageSquare size={15} weight="light"/>配图</span><span className="ff-image-card-index">{String(i+1).padStart(2,'0')}<small> / {String(cards.length).padStart(2,'0')}</small></span></span>
            <span className="ff-image-card-frame"><strong>{card.caption||'这一刻'}</strong><span className="ff-image-card-excerpt">{card.description}</span></span>
            <span className="ff-image-card-bottom"><span>描述</span><span className="ff-image-card-more"><span className="ff-image-card-expand">展开</span><span className="ff-image-card-collapse">收起</span><ArrowDownRight size={15}/></span></span>
            {onGenerate&&<span className="ff-image-card-cta" onClick={e=>e.stopPropagation()}>
                <button type="button" className="ff-image-card-generate" disabled={busy}
                    aria-label={`生成第 ${i+1} 张配图`}
                    onClick={e=>{e.preventDefault();e.stopPropagation();onGenerate(i);}}>
                    <Sparkle size={14} weight="fill"/>{generatingIndex===i?'生成中…':'生成图片'}
                </button>
            </span>}
        </summary>
        <p className="ff-image-card-full">{card.description}</p>
    </details>)}{error&&<p className="ff-image-card-error" role="alert">{error}</p>}</div>;
}
