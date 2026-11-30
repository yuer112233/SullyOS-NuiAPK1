import React, { useEffect, useRef, useState } from 'react';
import type { DialogueApiConfig } from '../../types';
import { describeDialogueApiFailure, testDialogueApi } from '../../utils/dialogueApiStatus';

/** 系统设置 · API 配置：原版交互的极简连接测试（Hi / max_tokens 10），结果用绿/红卡片回显。 */
export default function ApiConnectionTest({ value }: { value: DialogueApiConfig }) {
    const [testing, setTesting] = useState(false);
    const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
    const abort = useRef<AbortController>();
    useEffect(() => () => { abort.current?.abort(); }, []);
    const run = async () => {
        if (!(value.baseUrl || '').trim() || !String(value.model || '').trim()) {
            setResult({ ok: false, text: '请先填写 Base URL 和模型名称' });
            return;
        }
        abort.current?.abort();
        const controller = new AbortController();
        abort.current = controller;
        setTesting(true);
        setResult(null);
        try {
            const reply = (await testDialogueApi(value, controller.signal, 10)).trim();
            if (controller.signal.aborted) return;
            const shown = reply.length > 60 ? `${reply.slice(0, 60)}…` : reply;
            setResult({ ok: true, text: `模型回复: "${shown}"` });
        } catch (error) {
            if (controller.signal.aborted) return;
            const raw = error instanceof Error ? error.message : String(error);
            const status = raw.match(/HTTP\s+(\d{3})/)?.[1];
            setResult({ ok: false, text: status ? `HTTP ${status} · ${describeDialogueApiFailure(error)}` : describeDialogueApiFailure(error) });
        } finally {
            if (!controller.signal.aborted) setTesting(false);
        }
    };
    return <div className="mt-3">
        <div className="flex justify-center">
            <button type="button" onClick={run} disabled={testing}
                className="px-6 py-2 rounded-full border border-slate-200 bg-white text-xs font-bold text-slate-600 shadow-sm active:scale-95 transition disabled:opacity-50">
                {testing ? '正在测试...' : '🧪 测试连接'}
            </button>
        </div>
        {result && <div role="status" className="mt-2 flex items-start justify-between gap-3"
            style={{
                background: result.ok ? '#eef9f0' : '#fdf2f2',
                border: `1px solid ${result.ok ? '#c3e8ca' : '#f8b4b4'}`,
                borderRadius: 8,
                padding: '8px 12px',
            }}>
            <span className="text-[11px] font-bold whitespace-nowrap" style={{ color: result.ok ? '#1a7f37' : '#c0392b' }}>
                {result.ok ? '✅ 连接成功' : '❌ 连接失败'}
            </span>
            <span className="text-[11px] break-words text-right" style={{ color: result.ok ? '#2f6b45' : '#a94442' }}>
                {result.text}
            </span>
        </div>}
    </div>;
}
