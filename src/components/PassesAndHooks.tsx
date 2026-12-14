import React, { useMemo, useState } from 'react';
import { PASS_CATALOG } from '../data/curriculumData';
import { PassCategory, TargetTrack } from '../types/llvm';

interface PassesAndHooksProps {
  track: TargetTrack;
  onTrackChange: (track: TargetTrack) => void;
  onTryInDebugger: (passId: string) => void;
}

const CATEGORIES: { id: 'all' | PassCategory; label: string }[] = [
  { id: 'all', label: '全部 Pass' },
  { id: 'ir-ssa', label: 'SSA 构造' },
  { id: 'scalar-opt', label: '标量与过程间优化' },
  { id: 'loop-vec', label: '循环与向量化' },
  { id: 'gpu-simt', label: 'GPU SIMT 特化' },
  { id: 'backend-codegen', label: '后端指令与寄存器' },
];

export const PassesAndHooks: React.FC<PassesAndHooksProps> = ({
  track,
  onTrackChange,
  onTryInDebugger,
}) => {
  const [category, setCategory] = useState<'all' | PassCategory>('all');
  const [selectedPassId, setSelectedPassId] = useState<string>(PASS_CATALOG[0].id);

  const filteredPasses = useMemo(() => {
    if (category === 'all') return PASS_CATALOG;
    return PASS_CATALOG.filter((p) => p.category === category);
  }, [category]);

  const activePass =
    filteredPasses.find((p) => p.id === selectedPassId) ??
    filteredPasses[0] ??
    PASS_CATALOG[0];

  return (
    <div className="mx-auto max-w-7xl px-6 py-10 space-y-8">
      {/* Header & Controls */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-6 border-b border-slate-200 pb-6">
        <div className="space-y-2 max-w-2xl">
          <div className="text-xs font-medium text-slate-500">
            优化算法与硬件接口解耦机制
          </div>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900">
            核心 Pass 算法解析与 Target 可覆写接口详单
          </h1>
          <p className="text-sm text-slate-600 leading-relaxed">
            LLVM 的中端优化保持目标无关，却通过 TargetTransformInfo (TTI) 与 TargetLibraryInfo (TLI) 查询硬件特性；后端则通过 TargetLowering、TargetInstrInfo 与 TargetRegisterInfo 实现完全定制。
          </p>
        </div>

        {/* CPU / GPU Focus Toggle */}
        <div className="flex items-center gap-1 rounded-lg border border-slate-200 bg-white p-1 self-start">
          <button
            type="button"
            onClick={() => onTrackChange('cpu')}
            className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
              track === 'cpu' ? 'bg-sky-600 text-white' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            高亮 CPU 覆写实现
          </button>
          <button
            type="button"
            onClick={() => onTrackChange('gpu')}
            className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
              track === 'gpu' ? 'bg-emerald-700 text-white' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            高亮 GPU 覆写实现
          </button>
        </div>
      </div>

      {/* Category Filter Tabs */}
      <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-slate-200 bg-white p-1.5 w-fit">
        {CATEGORIES.map((c) => {
          const active = category === c.id;
          return (
            <button
              key={c.id}
              type="button"
              onClick={() => {
                setCategory(c.id);
                const first =
                  c.id === 'all'
                    ? PASS_CATALOG[0]
                    : PASS_CATALOG.find((p) => p.category === c.id);
                if (first) setSelectedPassId(first.id);
              }}
              className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                active
                  ? 'bg-slate-900 text-white'
                  : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
              }`}
            >
              {c.label}
            </button>
          );
        })}
      </div>

      {/* Master-Detail Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left List */}
        <aside className="lg:col-span-4 rounded-xl border border-slate-200 bg-white divide-y divide-slate-100 overflow-hidden">
          {filteredPasses.map((p) => {
            const selected = p.id === activePass.id;
            return (
              <button
                key={p.id}
                type="button"
                onClick={() => setSelectedPassId(p.id)}
                className={`w-full text-left p-4 transition-colors focus-visible:outline-2 focus-visible:outline-sky-600 ${
                  selected ? 'bg-sky-50/70' : 'hover:bg-slate-50'
                }`}
              >
                <div className="flex items-center justify-between gap-2 text-xs text-slate-500">
                  <span>{p.phaseLabel}</span>
                  <span className="font-mono text-[11px]">{p.cliFlag}</span>
                </div>
                <div
                  className={`mt-1 text-sm font-semibold ${
                    selected ? 'text-sky-900' : 'text-slate-900'
                  }`}
                >
                  {p.name}
                </div>
                <p className="mt-1 text-xs text-slate-600 line-clamp-2 leading-relaxed">
                  {p.summary}
                </p>
              </button>
            );
          })}
        </aside>

        {/* Right Deep Specification */}
        <div className="lg:col-span-8 space-y-6">
          <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4 border-b border-slate-100 pb-4">
              <div>
                <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                  <span>{activePass.phaseLabel}</span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono text-slate-700">{activePass.cliFlag}</span>
                  <span aria-hidden="true">·</span>
                  <span>复杂度: {activePass.complexity}</span>
                </div>
                <h2 className="mt-1.5 text-xl font-bold text-slate-900">
                  {activePass.name}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => onTryInDebugger(activePass.id)}
                className="rounded-lg bg-sky-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-sky-700 transition-colors whitespace-nowrap shrink-0"
              >
                在调试台中运行此 Pass
              </button>
            </div>

            {/* Core Intuition & Algorithm Steps */}
            <div className="space-y-4">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">核心算法思想</h3>
                <p className="mt-1.5 text-sm text-slate-600 leading-relaxed">
                  {activePass.coreIdea}
                </p>
              </div>

              <div>
                <h3 className="text-sm font-semibold text-slate-900">算法执行步骤</h3>
                <ol className="mt-2 space-y-2 text-sm text-slate-700">
                  {activePass.algorithmSteps.map((step, index) => (
                    <li key={index} className="flex items-start gap-3">
                      <span className="font-mono text-xs font-semibold text-sky-700 pt-0.5 tabular-nums">
                        0{index + 1}.
                      </span>
                      <span className="leading-relaxed">{step}</span>
                    </li>
                  ))}
                </ol>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 border-t border-slate-100 pt-4 text-xs">
                <div>
                  <span className="font-semibold text-slate-700">保留的分析结果 (Preserves): </span>
                  <span className="font-mono text-slate-600">
                    {activePass.preserves.join(', ')}
                  </span>
                </div>
                <div>
                  <span className="font-semibold text-slate-700">失效的分析结果 (Invalidates): </span>
                  <span className="font-mono text-slate-600">
                    {activePass.invalidates.join(', ')}
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* Target Hooks Section */}
          <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
            <div>
              <h3 className="text-base font-bold text-slate-900">
                Target 可覆写接口与架构适配详解
              </h3>
              <p className="mt-1 text-xs text-slate-600">
                新芯片或后端可通过覆写以下虚函数接口，控制该 Pass 的代价估算与降级行为
              </p>
            </div>

            <div className="space-y-4">
              {activePass.targetHooks.map((hook, idx) => (
                <div
                  key={idx}
                  className="rounded-lg border border-slate-200 bg-slate-50/70 p-4 space-y-3"
                >
                  <div className="space-y-1">
                    <div className="text-xs font-semibold text-slate-500">
                      {hook.className}
                    </div>
                    <div className="font-mono text-xs sm:text-sm font-semibold text-slate-900 break-all">
                      {hook.methodSignature}
                    </div>
                  </div>
                  <p className="text-xs text-slate-700 leading-relaxed">{hook.purpose}</p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                    <div
                      className={`rounded-md border p-3 ${
                        track === 'cpu'
                          ? 'border-sky-300 bg-white'
                          : 'border-slate-200 bg-white/70'
                      }`}
                    >
                      <div className="text-[11px] font-semibold text-sky-800">
                        CPU 典型实现策略
                      </div>
                      <p className="mt-1 text-xs text-slate-600 leading-relaxed">
                        {hook.cpuOverride}
                      </p>
                    </div>
                    <div
                      className={`rounded-md border p-3 ${
                        track === 'gpu'
                          ? 'border-emerald-300 bg-white'
                          : 'border-slate-200 bg-white/70'
                      }`}
                    >
                      <div className="text-[11px] font-semibold text-emerald-800">
                        GPU 典型实现策略
                      </div>
                      <p className="mt-1 text-xs text-slate-600 leading-relaxed">
                        {hook.gpuOverride}
                      </p>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Before / After IR + C++ Pass Skeleton */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="rounded-xl border border-slate-800 bg-slate-900 p-4 text-slate-100">
              <div className="border-b border-slate-800 pb-2 text-xs text-slate-400">
                变换前 IR (Before Pass)
              </div>
              <pre className="mt-3 overflow-x-auto text-xs leading-relaxed text-slate-300 code-scroll">
                <code>{activePass.beforeIR}</code>
              </pre>
            </div>
            <div className="rounded-xl border border-slate-800 bg-slate-950 p-4 text-slate-100">
              <div className="border-b border-slate-800 pb-2 text-xs text-emerald-400">
                变换后 IR (After Pass)
              </div>
              <pre className="mt-3 overflow-x-auto text-xs leading-relaxed text-emerald-300 code-scroll">
                <code>{activePass.afterIR}</code>
              </pre>
            </div>
          </div>

          <div className="rounded-xl border border-slate-800 bg-slate-900 p-4 text-slate-100">
            <div className="border-b border-slate-800 pb-2 text-xs text-slate-400">
              LLVM New Pass Manager 核心 C++ 源码骨架
            </div>
            <pre className="mt-3 overflow-x-auto text-xs leading-relaxed text-sky-200 code-scroll">
              <code>{activePass.cppSkeleton}</code>
            </pre>
          </div>
        </div>
      </div>
    </div>
  );
};
