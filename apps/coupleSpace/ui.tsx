import React from 'react';
import TokenImg from '../../components/os/TokenImg';
import { isImageValue } from '../../utils/blobRef';

/** 全站统一的浅色毛玻璃卡片：背景透出壁纸，边界用高光描边。 */
export const GLASS: React.CSSProperties = {
    background: 'linear-gradient(135deg, rgba(255,255,255,0.78), rgba(255,255,255,0.52))',
    border: '1px solid rgba(255,255,255,0.72)',
    boxShadow: '0 10px 32px rgba(120, 72, 84, 0.10)',
    backdropFilter: 'blur(20px)',
    WebkitBackdropFilter: 'blur(20px)',
};

export const SOFT_BUTTON = 'inline-flex items-center justify-center gap-1.5 rounded-full px-3.5 py-2 text-xs font-bold transition active:scale-95 disabled:opacity-50';

export const GlassCard: React.FC<{
    className?: string;
    style?: React.CSSProperties;
    children: React.ReactNode;
}> = ({ className = '', style, children }) => (
    <div className={`rounded-3xl ${className}`} style={{ ...GLASS, ...style }}>{children}</div>
);

export const SectionTitle: React.FC<{
    title: string;
    hint?: string;
    action?: React.ReactNode;
}> = ({ title, hint, action }) => (
    <div className="flex items-end justify-between gap-3 mb-3">
        <div className="min-w-0">
            <h2 className="text-base font-black tracking-wide text-stone-800">{title}</h2>
            {hint && <p className="text-[11px] leading-relaxed text-stone-500 mt-0.5">{hint}</p>}
        </div>
        {action}
    </div>
);

export const EmptyHint: React.FC<{ children: React.ReactNode }> = ({ children }) => (
    <div className="rounded-2xl border border-dashed border-stone-300/80 bg-white/40 px-4 py-6 text-center text-xs leading-relaxed text-stone-500">
        {children}
    </div>
);

export const Chip: React.FC<{
    active?: boolean;
    onClick?: () => void;
    children: React.ReactNode;
    title?: string;
}> = ({ active, onClick, children, title }) => (
    <button
        type="button"
        title={title}
        onClick={onClick}
        className={`rounded-full px-3 py-1.5 text-[11px] font-bold border transition active:scale-95 ${
            active
                ? 'bg-rose-500/90 text-white border-rose-400 shadow-sm shadow-rose-200'
                : 'bg-white/65 text-stone-600 border-white/80 hover:bg-white/90'
        }`}
    >
        {children}
    </button>
);

export const Avatar: React.FC<{
    value?: string;
    fallback: string;
    size?: number;
    className?: string;
}> = ({ value, fallback, size = 56, className = '' }) => {
    const style: React.CSSProperties = { width: size, height: size };
    if (isImageValue(value)) {
        return (
            <TokenImg
                value={value}
                alt={fallback}
                className={`rounded-full object-cover ring-2 ring-white/80 shadow ${className}`}
                style={style}
            />
        );
    }
    return (
        <div
            className={`rounded-full grid place-items-center bg-gradient-to-br from-rose-200 to-amber-100 text-stone-700 font-black ring-2 ring-white/80 shadow ${className}`}
            style={{ ...style, fontSize: Math.max(14, size * 0.36) }}
        >
            {(value || fallback || '·').slice(0, 2)}
        </div>
    );
};

export const TwoStepDeleteButton: React.FC<{
    confirmed: boolean;
    onConfirm: () => void;
    label?: string;
}> = ({ confirmed, onConfirm, label = '删除' }) => (
    <button
        type="button"
        onClick={onConfirm}
        className={`rounded-full px-2.5 py-1 text-[10px] font-bold border transition ${
            confirmed
                ? 'bg-rose-600 text-white border-rose-500'
                : 'bg-white/60 text-stone-500 border-white/80 hover:text-rose-600'
        }`}
    >
        {confirmed ? '确认删除' : label}
    </button>
);
