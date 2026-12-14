import React, { useState } from 'react';
import { PHASE_CAPABILITIES } from '../data/curriculumData';

export const PhaseCapabilities: React.FC = () => {
  const [selectedId, setSelectedId] = useState<string>(PHASE_CAPABILITIES[0].id);
  const current =
    PHASE_CAPABILITIES.find((g) => g.id === selectedId) ?? PHASE_CAPABILITIES[0];

  return (
    <div className="mx-auto max-w-7xl px-6 py-10 space-y-8">
      <div className="space-y-2 border-b border-slate-200 pb-6 max-w-3xl">
        <div className="text-xs font-medium text-slate-500">
          编译器工程能力地图 · 分层扩展边界
        </div>
        <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900">
          LLVM 每个编译阶段分别能做哪些事情？
        </h1>
        <p className="text-sm text-slate-600 leading-relaxed">
          在实际编译器开发中，选对“介入层”比盲目写代码更重要。前端保留完整源语言类型，中端具备最强跨平台数据流能力，而硬件特性、指令编码与物理寄存器约束则必须留在后端或 MC 层解决。
        </p>
      </div>

      {/* Stage Selector */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
        {PHASE_CAPABILITIES.map((group) => {
          const active = group.id === current.id;
          return (
            <button
              key={group.id}
              type="button"
              onClick={() => setSelectedId(group.id)}
              className={`text-left rounded-xl border p-4 transition-colors ${
                active
                  ? 'border-sky-600 bg-white ring-1 ring-sky-600'
                  : 'border-slate-200 bg-white hover:border-slate-300'
              }`}
            >
              <div className="text-[11px] font-mono text-slate-500 truncate">
                {group.stageRange}
              </div>
              <div className="mt-1 text-sm font-bold text-slate-900 leading-snug">
                {group.phase}
              </div>
              <div className="mt-2 text-xs text-slate-500 truncate">{group.irForm}</div>
            </button>
          );
        })}
      </div>

      {/* Detail Panel */}
      <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-6">
        <div className="border-b border-slate-100 pb-4 space-y-1.5">
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
            <span>{current.stageRange}</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono text-slate-700">核心载体: {current.irForm}</span>
          </div>
          <h2 className="text-xl font-bold text-slate-900">{current.phase}</h2>
          <p className="text-sm text-slate-600 leading-relaxed max-w-3xl">
            {current.summary}
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
          {current.capabilities.map((cap, idx) => (
            <div
              key={idx}
              className="rounded-lg border border-slate-200 bg-slate-50/50 p-5 flex flex-col justify-between space-y-4"
            >
              <div className="space-y-2">
                <div className="text-xs font-mono text-slate-400 tabular-nums">
                  0{idx + 1}
                </div>
                <h3 className="text-base font-bold text-slate-900">{cap.title}</h3>
                <p className="text-xs text-slate-600 leading-relaxed">{cap.description}</p>
              </div>

              <div className="space-y-2 border-t border-slate-200 pt-3 text-xs">
                <div>
                  <div className="font-semibold text-slate-700">核心 LLVM 入口类</div>
                  <div className="mt-0.5 font-mono text-[11px] text-sky-800 break-words">
                    {cap.llvmEntryPoint}
                  </div>
                </div>
                <div>
                  <div className="font-semibold text-slate-700">典型工业落地场景</div>
                  <div className="mt-0.5 text-slate-600">{cap.useCase}</div>
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
