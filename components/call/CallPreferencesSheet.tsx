import React, { useState } from 'react';
import { CaretDown, ChatCircleDots, Gear, Microphone, Phone, SpeakerHigh, X } from '@phosphor-icons/react';
import type { CallPreferences } from '../../utils/callPreferences';
import type { APIConfig, SttProvider } from '../../types';
import { STT_PROVIDER_OPTIONS, isSttProviderConfigured, resolveSttProvider } from '../../utils/speechToText';
import {
  createSttReplaceRule,
  loadSttReplaceRules,
  resetSttReplaceRules,
  sanitizeSttText,
  saveSttReplaceRules,
  type SttReplaceRule,
} from '../../utils/sttReplaceRules';

interface CallPreferencesSheetProps {
  incrementalVoice?: boolean;
  onIncrementalChange?: (enabled: boolean) => void;
  preferences: CallPreferences;
  apiConfig?: Partial<APIConfig>;
  onSttProviderChange?: (provider: SttProvider) => void;
  /** 通话专属识别热词（STT prompt） */
  sttPrompt?: string;
  onSttPromptChange?: (value: string) => void;
  /** 谐音自动纠错词典（每行 `错词=正确词`） */
  sttCorrections?: string;
  onSttCorrectionsChange?: (value: string) => void;
  /** 当前角色名：规则里的 {char} 占位在预览时展开成它 */
  charName?: string;
  accentColor: string;
  lightTheme: boolean;
  onChange: (preferences: CallPreferences) => void;
  onOpenSystemSettings: () => void;
  onClose: () => void;
}

const CallPreferencesSheet: React.FC<CallPreferencesSheetProps> = ({
  preferences,
  incrementalVoice,
  onIncrementalChange,
  apiConfig,
  onSttProviderChange,
  sttPrompt,
  onSttPromptChange,
  sttCorrections,
  onSttCorrectionsChange,
  charName,
  accentColor,
  lightTheme,
  onChange,
  onOpenSystemSettings,
  onClose,
}) => {
  const activeSttProvider = resolveSttProvider(apiConfig);
  const [showSttDictionary, setShowSttDictionary] = useState(true);
  const hasSttDictionary = true;
  // 热词强替换规则：直接读写本地配置，改完立即对下一句 STT final text 生效。
  const [replaceRules, setReplaceRules] = useState<SttReplaceRule[]>(() => loadSttReplaceRules());
  const [newPattern, setNewPattern] = useState('');
  const [newReplacement, setNewReplacement] = useState('');
  const [testText, setTestText] = useState('');

  const commitRules = (next: SttReplaceRule[]) => {
    setReplaceRules(next);
    saveSttReplaceRules(next);
  };
  const toggleRule = (id: string) => {
    commitRules(replaceRules.map(rule => (rule.id === id ? { ...rule, enabled: rule.enabled === false } : rule)));
  };
  const removeRule = (id: string) => {
    commitRules(replaceRules.filter(rule => rule.id !== id));
  };
  const addRule = () => {
    const pattern = newPattern.trim();
    const replacement = newReplacement.trim();
    if (!pattern || !replacement) return;
    commitRules([...replaceRules, createSttReplaceRule(pattern, replacement)]);
    setNewPattern('');
    setNewReplacement('');
  };
  const previewText = testText.trim()
    ? sanitizeSttText(testText, { rules: replaceRules, charName })
    : '';
  return (
    <div
      className="absolute inset-0 z-[80] flex items-end bg-black/60 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="call-preferences-title"
      data-testid="call-preferences-sheet"
      onClick={onClose}
    >
      <style>{`
        @keyframes sully-call-settings-in { from { opacity: 0; transform: translateY(18px) } to { opacity: 1; transform: translateY(0) } }
        .sully-call-settings-sheet { animation: sully-call-settings-in 220ms cubic-bezier(.2,.8,.2,1) both; }
        @media (prefers-reduced-motion: reduce) { .sully-call-settings-sheet { animation-duration: .01ms; } }
      `}</style>
      <section
        className={`sully-call-settings-sheet max-h-[88dvh] w-full overflow-y-auto overscroll-contain rounded-t-[1.75rem] border-t px-5 pt-4 shadow-2xl ${lightTheme ? 'border-[#262239]/10 bg-[#f7f5fb]' : 'border-white/12 bg-[#120c22]'}`}
        style={{ paddingBottom: 'max(1.25rem, var(--safe-bottom, 0px))' }}
        onClick={event => event.stopPropagation()}
      >
        <div className={`mx-auto mb-4 h-1 w-10 rounded-full ${lightTheme ? 'bg-[#262239]/15' : 'bg-white/15'}`} aria-hidden />
        <header className="flex items-start justify-between gap-4">
          <div>
            <div className={`text-[9px] font-semibold tracking-[0.28em] ${lightTheme ? 'text-[#262239]/45' : 'text-white/35'}`}>CALL PREFERENCES</div>
            <h2 id="call-preferences-title" className={`mt-1 text-lg font-semibold ${lightTheme ? 'text-[#262239]' : 'text-white/90'}`}>通话偏好</h2>
            <p className={`mt-1 text-[11px] leading-5 ${lightTheme ? 'text-[#262239]/60' : 'text-white/40'}`}>只影响语音和视频通话，不改变聊天页的语音设置。</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full border transition active:scale-90 ${lightTheme ? 'border-[#262239]/12 bg-[#262239]/[0.04] text-[#262239]/60' : 'border-white/12 bg-white/[0.04] text-white/55'}`}
            aria-label="关闭通话偏好"
          >
            <X size={15} weight="bold" />
          </button>
        </header>

        <div className={`mt-5 divide-y border-y ${lightTheme ? 'divide-[#262239]/10 border-[#262239]/10' : 'divide-white/10 border-white/10'}`}>
          <div className="py-3">
            <div className="flex items-center gap-3">
              <span
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border"
                style={{ color: accentColor, borderColor: `${accentColor}66`, background: `${accentColor}14` }}
              >
                <Phone size={17} weight="fill" />
              </span>
              <span className="min-w-0 flex-1">
                <span className={`block text-[13px] font-medium ${lightTheme ? 'text-[#262239]/90' : 'text-white/85'}`}>谁先开口</span>
                <span className={`mt-0.5 block text-[10px] leading-4 ${lightTheme ? 'text-[#262239]/55' : 'text-white/38'}`}>选择电话接通后由谁先说第一句话。</span>
              </span>
            </div>
            <div className="ml-12 mt-3 grid grid-cols-2 gap-2" role="group" aria-label="谁先开口">
              {([
                { value: true, label: '对方先说' },
                { value: false, label: '我先说' },
              ]).map(option => {
                const selected = preferences.characterInitiative === option.value;
                return (
                  <button
                    key={option.label}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => onChange({ ...preferences, characterInitiative: option.value })}
                    className={`rounded-xl border py-2 text-xs font-medium transition active:scale-[.98] ${lightTheme ? 'text-[#262239]/75' : 'text-white/70'}`}
                    style={selected
                      ? { color: accentColor, borderColor: `${accentColor}88`, background: `${accentColor}18`, boxShadow: `inset 0 0 12px ${accentColor}14` }
                      : { borderColor: lightTheme ? 'rgba(38,34,57,.12)' : 'rgba(255,255,255,.1)', background: lightTheme ? 'rgba(38,34,57,.025)' : 'rgba(255,255,255,.025)' }}
                  >
                    {option.label}
                  </button>
                );
              })}
            </div>
          </div>

          {incrementalVoice !== undefined && <label className="flex items-center gap-3 py-3">
            <span className="min-w-0 flex-1">
              <span className={`block text-[13px] font-medium ${lightTheme ? 'text-[#262239]/90' : 'text-white/85'}`}>边想边说</span>
              <span className={`mt-0.5 block text-[10px] leading-4 ${lightTheme ? 'text-[#262239]/55' : 'text-white/38'}`}>写好一句就开始说。需要文字接口支持流式；高质量视频演出会先完成动作排练，再开始说话。</span>
            </span>
            <input type="checkbox" checked={incrementalVoice} onChange={event => onIncrementalChange?.(event.target.checked)} className="h-5 w-5" style={{ accentColor }} />
          </label>}

          <div className="flex min-h-[4.75rem] items-center gap-3 py-3">
            <span
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border"
              style={{ color: preferences.voiceAutoPlay ? accentColor : lightTheme ? 'rgba(38,34,57,.42)' : 'rgba(255,255,255,.38)', borderColor: preferences.voiceAutoPlay ? `${accentColor}66` : lightTheme ? 'rgba(38,34,57,.1)' : 'rgba(255,255,255,.1)', background: preferences.voiceAutoPlay ? `${accentColor}14` : lightTheme ? 'rgba(38,34,57,.025)' : 'rgba(255,255,255,.025)' }}
            >
              <SpeakerHigh size={17} weight="fill" />
            </span>
            <span className="min-w-0 flex-1">
              <span className={`block text-[13px] font-medium ${lightTheme ? 'text-[#262239]/90' : 'text-white/85'}`}>自动播放语音</span>
              <span className={`mt-0.5 block text-[10px] leading-4 ${lightTheme ? 'text-[#262239]/55' : 'text-white/38'}`}>默认开启并沿用你的选择。关掉后，语音和视频通话都只在你点“播放语音”时才生成，避免额外消耗额度。</span>
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={preferences.voiceAutoPlay}
              aria-label="自动播放语音"
              onClick={() => onChange({ ...preferences, voiceAutoPlay: !preferences.voiceAutoPlay })}
              className="relative h-7 w-12 shrink-0 rounded-full border transition-all duration-200 active:scale-95"
              style={preferences.voiceAutoPlay
                ? { background: accentColor, borderColor: accentColor, boxShadow: `0 0 14px ${accentColor}44` }
                : { background: lightTheme ? 'rgba(38,34,57,.07)' : 'rgba(255,255,255,.06)', borderColor: lightTheme ? 'rgba(38,34,57,.14)' : 'rgba(255,255,255,.13)' }}
            >
              <span
                className="absolute top-[3px] h-5 w-5 rounded-full bg-white shadow-sm transition-transform duration-200"
                style={{ left: 3, transform: preferences.voiceAutoPlay ? 'translateX(20px)' : 'translateX(0)' }}
              />
            </button>
          </div>

          <div className="flex min-h-[4.75rem] items-center gap-3 py-3">
            <span
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border"
              style={{ color: preferences.handsFree ? accentColor : lightTheme ? 'rgba(38,34,57,.42)' : 'rgba(255,255,255,.38)', borderColor: preferences.handsFree ? `${accentColor}66` : lightTheme ? 'rgba(38,34,57,.1)' : 'rgba(255,255,255,.1)', background: preferences.handsFree ? `${accentColor}14` : lightTheme ? 'rgba(38,34,57,.025)' : 'rgba(255,255,255,.025)' }}
            >
              <Microphone size={17} weight="fill" />
            </span>
            <span className="min-w-0 flex-1">
              <span className={`block text-[13px] font-medium ${lightTheme ? 'text-[#262239]/90' : 'text-white/85'}`}>免提自动对讲</span>
              <span className={`mt-0.5 block text-[10px] leading-4 ${lightTheme ? 'text-[#262239]/55' : 'text-white/38'}`}>进通话自动开麦，说完停顿一下就自动发送；对方说完自动重新开麦。麦克风只在轮到你说话时开着。</span>
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={preferences.handsFree}
              aria-label="免提自动对讲"
              onClick={() => onChange({ ...preferences, handsFree: !preferences.handsFree })}
              className="relative h-7 w-12 shrink-0 rounded-full border transition-all duration-200 active:scale-95"
              style={preferences.handsFree
                ? { background: accentColor, borderColor: accentColor, boxShadow: `0 0 14px ${accentColor}44` }
                : { background: lightTheme ? 'rgba(38,34,57,.07)' : 'rgba(255,255,255,.06)', borderColor: lightTheme ? 'rgba(38,34,57,.14)' : 'rgba(255,255,255,.13)' }}
            >
              <span
                className="absolute top-[3px] h-5 w-5 rounded-full bg-white shadow-sm transition-transform duration-200"
                style={{ left: 3, transform: preferences.handsFree ? 'translateX(20px)' : 'translateX(0)' }}
              />
            </button>
          </div>

          <div className="flex min-h-[4.75rem] items-center gap-3 py-3">
            <span
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border"
              style={{ color: preferences.idleNudgeEnabled ? accentColor : lightTheme ? 'rgba(38,34,57,.42)' : 'rgba(255,255,255,.38)', borderColor: preferences.idleNudgeEnabled ? `${accentColor}66` : lightTheme ? 'rgba(38,34,57,.1)' : 'rgba(255,255,255,.1)', background: preferences.idleNudgeEnabled ? `${accentColor}14` : lightTheme ? 'rgba(38,34,57,.025)' : 'rgba(255,255,255,.025)' }}
            >
              <ChatCircleDots size={17} weight="fill" />
            </span>
            <span className="min-w-0 flex-1">
              <span className={`block text-[13px] font-medium ${lightTheme ? 'text-[#262239]/90' : 'text-white/85'}`}>沉默后主动接话</span>
              <span className={`mt-0.5 block text-[10px] leading-4 ${lightTheme ? 'text-[#262239]/55' : 'text-white/38'}`}>按需开启。通话安静较久时，对方最多主动接话两次；默认关闭，不会自行发起请求。</span>
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={preferences.idleNudgeEnabled}
              aria-label="沉默后主动接话"
              onClick={() => onChange({ ...preferences, idleNudgeEnabled: !preferences.idleNudgeEnabled })}
              className="relative h-7 w-12 shrink-0 rounded-full border transition-all duration-200 active:scale-95"
              style={preferences.idleNudgeEnabled
                ? { background: accentColor, borderColor: accentColor, boxShadow: `0 0 14px ${accentColor}44` }
                : { background: lightTheme ? 'rgba(38,34,57,.07)' : 'rgba(255,255,255,.06)', borderColor: lightTheme ? 'rgba(38,34,57,.14)' : 'rgba(255,255,255,.13)' }}
            >
              <span
                className="absolute top-[3px] h-5 w-5 rounded-full bg-white shadow-sm transition-transform duration-200"
                style={{ left: 3, transform: preferences.idleNudgeEnabled ? 'translateX(20px)' : 'translateX(0)' }}
              />
            </button>
          </div>

          {onSttProviderChange && (
            <div className="py-3">
              <div className="flex items-center gap-3">
                <span
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border"
                  style={{ color: accentColor, borderColor: `${accentColor}66`, background: `${accentColor}14` }}
                >
                  <Microphone size={17} weight="fill" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className={`block text-[13px] font-medium ${lightTheme ? 'text-[#262239]/90' : 'text-white/85'}`}>语音转文字（麦克风输入）</span>
                  <span className={`mt-0.5 block text-[10px] leading-4 ${lightTheme ? 'text-[#262239]/55' : 'text-white/38'}`}>
                    选择你开口说话时走哪家识别，可与角色发声平台分开选；已填 Key 的平台才能切换。
                  </span>
                </span>
              </div>
              <div className="ml-12 mt-3 grid grid-cols-2 gap-2" role="group" aria-label="语音转文字平台">
                {STT_PROVIDER_OPTIONS.map(option => {
                  const selected = activeSttProvider === option.id;
                  const configured = isSttProviderConfigured(option.id, apiConfig);
                  return (
                    <button
                      key={option.id}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => onSttProviderChange(option.id)}
                      className={`rounded-xl border px-2.5 py-2 text-xs font-medium transition active:scale-[.98] ${
                        lightTheme ? 'text-[#262239]/75' : 'text-white/70'
                      } ${!configured && !selected ? 'opacity-50' : ''}`}
                      style={selected
                        ? { color: accentColor, borderColor: `${accentColor}88`, background: `${accentColor}18`, boxShadow: `inset 0 0 12px ${accentColor}14` }
                        : { borderColor: lightTheme ? 'rgba(38,34,57,.12)' : 'rgba(255,255,255,.1)', background: lightTheme ? 'rgba(38,34,57,.025)' : 'rgba(255,255,255,.025)' }}
                    >
                      <span className="block truncate">{option.shortLabel}</span>
                      {!configured && (
                        <span className={`mt-0.5 block text-[9px] font-normal ${lightTheme ? 'text-[#262239]/45' : 'text-white/35'}`}>
                          未填 Key
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {hasSttDictionary && (
            <div className="py-3">
              <button
                type="button"
                aria-expanded={showSttDictionary}
                onClick={() => setShowSttDictionary(v => !v)}
                className="flex w-full items-center gap-3 text-left"
              >
                <span
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border"
                  style={{ color: accentColor, borderColor: `${accentColor}66`, background: `${accentColor}14` }}
                >
                  <Microphone size={17} weight="fill" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className={`block text-[13px] font-medium ${lightTheme ? 'text-[#262239]/90' : 'text-white/85'}`}>识别热词与纠错词典</span>
                  <span className={`mt-0.5 block text-[10px] leading-4 ${lightTheme ? 'text-[#262239]/55' : 'text-white/38'}`}>
                    {(sttPrompt || '').trim() || (sttCorrections || '').trim() ? '已配置，点开展开修改' : '帮识别认准人名和口头词，自动纠正谐音'}
                  </span>
                </span>
                <CaretDown
                  size={14}
                  className={`shrink-0 transition-transform ${showSttDictionary ? 'rotate-180' : ''} ${lightTheme ? 'text-[#262239]/40' : 'text-white/35'}`}
                />
              </button>
              {showSttDictionary && (
                <div className="ml-12 mt-3 space-y-3">
                  <div>
                    <div className={`mb-1 text-[11px] font-medium ${lightTheme ? 'text-[#262239]/70' : 'text-white/60'}`}>专属识别热词（Prompt）</div>
                    <input
                      type="text"
                      spellCheck={false}
                      value={sttPrompt || ''}
                      onChange={event => onSttPromptChange?.(event.target.value)}
                      placeholder="如：爸爸=抱抱，萧逸，Sully"
                      className={`w-full rounded-xl border px-3 py-2 text-xs focus:outline-none ${lightTheme ? 'border-[#262239]/12 bg-white text-[#262239] placeholder:text-[#262239]/30' : 'border-white/12 bg-white/[0.04] text-white/85 placeholder:text-white/25'}`}
                    />
                    <p className={`mt-1 text-[10px] leading-4 ${lightTheme ? 'text-[#262239]/45' : 'text-white/32'}`}>
                      逗号分隔；随云端识别请求作为 prompt 发出，帮模型认准人名和口头词。留空不发这个参数。SenseVoice 这类模型不读取 prompt，热词对它无效，靠下面的正则规则兜底。
                    </p>
                  </div>
                  <div>
                    <div className={`mb-1 text-[11px] font-medium ${lightTheme ? 'text-[#262239]/70' : 'text-white/60'}`}>谐音自动纠错词典</div>
                    <textarea
                      spellCheck={false}
                      rows={3}
                      value={sttCorrections || ''}
                      onChange={event => onSttCorrectionsChange?.(event.target.value)}
                      placeholder={'宵夜=萧逸\n漂移=萧逸'}
                      className={`w-full resize-y rounded-xl border px-3 py-2 font-mono text-xs leading-5 focus:outline-none ${lightTheme ? 'border-[#262239]/12 bg-white text-[#262239] placeholder:text-[#262239]/30' : 'border-white/12 bg-white/[0.04] text-white/85 placeholder:text-white/25'}`}
                    />
                    <p className={`mt-1 text-[10px] leading-4 ${lightTheme ? 'text-[#262239]/45' : 'text-white/32'}`}>
                      每行一条「错词=正确词」；识别结果回来先全局替换，再落输入框或自动发送。
                    </p>
                  </div>

                  <div>
                    <div className="mb-1 flex items-center justify-between">
                      <div className={`text-[11px] font-medium ${lightTheme ? 'text-[#262239]/70' : 'text-white/60'}`}>热词强替换（正则）</div>
                      <button
                        type="button"
                        onClick={() => setReplaceRules(resetSttReplaceRules())}
                        className={`text-[10px] ${lightTheme ? 'text-[#262239]/45' : 'text-white/35'}`}
                      >
                        恢复默认
                      </button>
                    </div>
                    <div className="space-y-1.5">
                      {replaceRules.map(rule => (
                        <div
                          key={rule.id}
                          className={`flex items-center gap-2 rounded-xl border px-2.5 py-1.5 ${lightTheme ? 'border-[#262239]/10 bg-white' : 'border-white/10 bg-white/[0.03]'}`}
                        >
                          <button
                            type="button"
                            onClick={() => toggleRule(rule.id)}
                            aria-label={rule.enabled === false ? '启用' : '停用'}
                            className={`h-4 w-7 shrink-0 rounded-full transition ${rule.enabled === false ? 'bg-black/15' : ''}`}
                            style={{ background: rule.enabled === false ? undefined : accentColor }}
                          >
                            <span className={`block h-3 w-3 rounded-full bg-white shadow transition ${rule.enabled === false ? 'translate-x-0.5' : 'translate-x-3.5'}`} />
                          </button>
                          <span className={`min-w-0 flex-1 truncate font-mono text-[10px] ${lightTheme ? 'text-[#262239]/75' : 'text-white/70'}`}>
                            {rule.pattern}
                            <span className="px-1 opacity-45">→</span>
                            {rule.replacement}
                          </span>
                          {rule.scope === 'call' && (
                            <span className={`shrink-0 rounded px-1 text-[8px] ${lightTheme ? 'bg-[#262239]/8 text-[#262239]/45' : 'bg-white/8 text-white/35'}`}>呼叫/短句</span>
                          )}
                          {(rule.scope === 'short' || rule.onlyWhenShort) && rule.scope !== 'call' && (
                            <span className={`shrink-0 rounded px-1 text-[8px] ${lightTheme ? 'bg-[#262239]/8 text-[#262239]/45' : 'bg-white/8 text-white/35'}`}>短句</span>
                          )}
                          <button
                            type="button"
                            onClick={() => removeRule(rule.id)}
                            aria-label="删除"
                            className={`shrink-0 ${lightTheme ? 'text-[#262239]/35' : 'text-white/30'}`}
                          >
                            <X size={12} weight="bold" />
                          </button>
                        </div>
                      ))}
                    </div>

                    <div className="mt-2 flex items-center gap-1.5">
                      <input
                        type="text"
                        spellCheck={false}
                        value={newPattern}
                        onChange={event => setNewPattern(event.target.value)}
                        placeholder="正则：小姨|小米"
                        className={`min-w-0 flex-1 rounded-xl border px-2.5 py-1.5 font-mono text-[11px] focus:outline-none ${lightTheme ? 'border-[#262239]/12 bg-white text-[#262239] placeholder:text-[#262239]/30' : 'border-white/12 bg-white/[0.04] text-white/85 placeholder:text-white/25'}`}
                      />
                      <input
                        type="text"
                        spellCheck={false}
                        value={newReplacement}
                        onChange={event => setNewReplacement(event.target.value)}
                        placeholder="替换成"
                        className={`w-[74px] shrink-0 rounded-xl border px-2.5 py-1.5 font-mono text-[11px] focus:outline-none ${lightTheme ? 'border-[#262239]/12 bg-white text-[#262239] placeholder:text-[#262239]/30' : 'border-white/12 bg-white/[0.04] text-white/85 placeholder:text-white/25'}`}
                      />
                      <button
                        type="button"
                        onClick={addRule}
                        className="shrink-0 rounded-xl px-2.5 py-1.5 text-[11px] font-medium text-white"
                        style={{ background: accentColor }}
                      >
                        加一条
                      </button>
                    </div>

                    <div className="mt-2 flex items-center gap-1.5">
                      <input
                        type="text"
                        spellCheck={false}
                        value={testText}
                        onChange={event => setTestText(event.target.value)}
                        placeholder="试一句：小米你听我说"
                        className={`min-w-0 flex-1 rounded-xl border px-2.5 py-1.5 text-[11px] focus:outline-none ${lightTheme ? 'border-[#262239]/12 bg-white text-[#262239] placeholder:text-[#262239]/30' : 'border-white/12 bg-white/[0.04] text-white/85 placeholder:text-white/25'}`}
                      />
                    </div>
                    {!!previewText && (
                      <p className={`mt-1 break-all font-mono text-[10px] ${lightTheme ? 'text-[#262239]/60' : 'text-white/45'}`}>
                        实际生效：{previewText}
                      </p>
                    )}
                    <p className={`mt-1 text-[10px] leading-4 ${lightTheme ? 'text-[#262239]/45' : 'text-white/32'}`}>
                      正则按全局替换，长规则优先；替换词支持 {'{char}'} 占位当前角色名。识别出最终文本后、上屏与发送前执行。
                    </p>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        <button
          type="button"
          onClick={onOpenSystemSettings}
          className={`mt-3 flex w-full items-center justify-center gap-2 py-2 text-[11px] transition active:opacity-60 ${lightTheme ? 'text-[#262239]/55' : 'text-white/42'}`}
        >
          <Gear size={14} weight="fill" /> 更多语音与 API 设置
        </button>
      </section>
    </div>
  );
};

export default CallPreferencesSheet;
