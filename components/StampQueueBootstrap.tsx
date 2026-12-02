/**
 * 集邮社后台队列的全局挂载点。
 *
 * 挂在 OSProvider 里（与 Amsg2DebugPanel 同层），只要应用还活着就持续消费：
 *  - 抽卡文案、02/03 段预生成、卡面生图；
 *  - 不依赖「集邮社」页面或卡片详情弹窗是否挂载，返回桌面 / 切到别的 App 都不中断；
 *  - 结果直接写 localStorage，页面再次打开时读回最新状态。
 */
import React, { useEffect } from 'react';
import { useOS } from '../context/OSContext';
import { startStampQueue } from '../utils/stampQueue';

const StampQueueBootstrap: React.FC = () => {
    const { characters, activeCharacterId, userProfile, apiConfig, isDataLoaded } = useOS();
    const char = characters.find(item => item.id === activeCharacterId) || characters[0] || null;

    useEffect(() => {
        if (!isDataLoaded || !char || !userProfile) return;
        startStampQueue(char.id, { char, user: userProfile, apiConfig });
    }, [isDataLoaded, char?.id, userProfile?.id, apiConfig]);

    return null;
};

export default StampQueueBootstrap;
