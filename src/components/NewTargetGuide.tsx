import React, { useEffect, useState } from 'react';
import { Check, FolderTree, Terminal } from 'lucide-react';
import { NEW_TARGET_STEPS } from '../data/curriculumData';

const STORAGE_KEY = 'llvm_workshop_target_steps_done';

export const NewTargetGuide: React.FC = () => {
  const [selectedStep, setSelectedStep] = useState<number>(1);
  const [selectedFileIdx, setSelectedFileIdx] = useState<number>(0);
  const [completedSteps, setCompletedSteps] = useState<string[]>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      return saved ? (JSON.parse(saved) as string[]) : [];
    } catch {
      return [];
    }
  });

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(completedSteps));
    } catch {
      // Ignore storage quota errors
    }
  }, [completedSteps]);

  const activeStep =
    NEW_TARGET_STEPS.find((s) => s.stepNumber === selectedStep) ?? NEW_TARGET_STEPS[0];

  const activeFile = activeStep.files[selectedFileIdx] ?? activeStep.files[0];

  const toggleCompleted = (stepId: string) => {
    setCompletedSteps((prev) =>
      prev.includes(stepId) ? prev.filter((id) => id !== stepId) : [...prev, stepId]
    );
  };

  return (
    <div className="mx-auto max-w-7xl px-6 py-10 space-y-8">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-6 border-b border-slate-200 pb-6">
        <div className="space-y-2 max-w-3xl">
          <div className="text-xs font-medium text-slate-500">
            从零构建全新后端 · ToyArch 移植工程手册
          </div>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900">
            从零开始为 LLVM 添加一个新 Target 的完整正确步骤
          </h1>
          <p className="text-sm text-slate-600 leading-relaxed">
            以实现一个完整可用的 32 位 RISC 架构后端 <code className="font-mono text-slate-800">ToyArch</code> 为例，严格按照 LLVM 上游推荐顺序逐步打通 Triple 注册、TableGen 描述、SelectionDAG 降级、栈帧消解与 ELF 二进制发射。
          </p>
        </div>

        <div className="text-xs text-slate-600 tabular-nums shrink-0">
          已完成进度：
          <strong className="font-mono text-slate-900">
            {completedSteps.length} / {NEW_TARGET_STEPS.length}
          </strong>{' '}
          阶段
        </div>
      </div>

      {/* Main Layout */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left Stepper & Directory Tree */}
        <aside className="lg:col-span-4 space-y-4">
          <div className="rounded-xl border border-slate-200 bg-white divide-y divide-slate-100 overflow-hidden">
            {NEW_TARGET_STEPS.map((step) => {
              const isSelected = step.stepNumber === selectedStep;
              const isDone = completedSteps.includes(step.id);
              return (
                <button
                  key={step.id}
                  type="button"
                  onClick={() => {
                    setSelectedStep(step.stepNumber);
                    setSelectedFileIdx(0);
                  }}
                  className={`w-full text-left p-4 transition-colors flex items-start gap-3 ${
                    isSelected ? 'bg-sky-50/70' : 'hover:bg-slate-50'
                  }`}
                >
                  <span
                    className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-md font-mono text-xs font-semibold tabular-nums ${
                      isDone
                        ? 'bg-emerald-700 text-white'
                        : isSelected
                          ? 'bg-sky-600 text-white'
                          : 'bg-slate-100 text-slate-600'
                    }`}
                  >
                    {isDone ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : step.stepNumber}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div
                      className={`text-sm font-semibold leading-snug ${
                        isSelected ? 'text-sky-900' : 'text-slate-900'
                      }`}
                    >
                      {step.title}
                    </div>
                    <div className="mt-1 font-mono text-[11px] text-slate-500 truncate">
                      {step.directoryScope}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>

          {/* Standard LLVM Target Directory Blueprint */}
          <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-2.5">
            <div className="flex items-center gap-2 text-xs font-semibold text-slate-800">
              <FolderTree className="h-4 w-4 text-slate-500" aria-hidden="true" />
              <span>标准后端目录结构</span>
            </div>
            <pre className="text-[11px] font-mono leading-relaxed text-slate-600 overflow-x-auto">
{`llvm/lib/Target/ToyArch/
├── CMakeLists.txt
├── ToyArch.td
├── ToyArchRegisterInfo.td / .cpp
├── ToyArchCallingConv.td
├── ToyArchInstrFormats.td
├── ToyArchInstrInfo.td / .cpp
├── ToyArchTargetMachine.cpp
├── ToyArchSubtarget.cpp
├── ToyArchISelLowering.cpp
├── ToyArchISelDAGToDAG.cpp
├── ToyArchFrameLowering.cpp
├── ToyArchMCInstLower.cpp
├── ToyArchAsmPrinter.cpp
├── TargetInfo/ToyArchTargetInfo.cpp
└── MCTargetDesc/ToyArchMCCodeEmitter.cpp`}
            </pre>
          </div>
        </aside>

        {/* Right Step Detail + Code Templates */}
        <div className="lg:col-span-8 space-y-6">
          <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4 border-b border-slate-100 pb-4">
              <div>
                <div className="text-xs font-medium text-slate-500 tabular-nums">
                  第 {activeStep.stepNumber} 步 · {activeStep.directoryScope}
                </div>
                <h2 className="mt-1 text-xl font-bold text-slate-900">
                  {activeStep.title}
                </h2>
                <p className="mt-1 text-sm text-slate-600">{activeStep.subtitle}</p>
              </div>

              <button
                type="button"
                onClick={() => toggleCompleted(activeStep.id)}
                className={`rounded-lg px-3.5 py-2 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                  completedSteps.includes(activeStep.id)
                    ? 'bg-emerald-700 text-white hover:bg-emerald-800'
                    : 'border border-slate-300 bg-white text-slate-800 hover:bg-slate-50'
                }`}
              >
                {completedSteps.includes(activeStep.id) ? '✓ 已标记掌握' : '标记此步已完成'}
              </button>
            </div>

            <div className="space-y-2">
              <h3 className="text-sm font-semibold text-slate-900">阶段工程目标</h3>
              <p className="text-sm text-slate-600 leading-relaxed">{activeStep.goal}</p>
            </div>

            <div className="text-xs text-slate-600">
              <span className="font-semibold text-slate-800">核心类与符号：</span>
              <span className="font-mono">{activeStep.keyConcepts.join(' · ')}</span>
            </div>

            {/* File Tabs for Current Step */}
            <div className="space-y-3 pt-2">
              <div className="flex flex-wrap items-center gap-1.5">
                {activeStep.files.map((f, idx) => (
                  <button
                    key={f.path}
                    type="button"
                    onClick={() => setSelectedFileIdx(idx)}
                    className={`rounded-md px-3 py-1.5 font-mono text-xs transition-colors whitespace-nowrap shrink-0 ${
                      selectedFileIdx === idx
                        ? 'bg-slate-900 text-white'
                        : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                    }`}
                  >
                    {f.path.split('/').pop()}
                  </button>
                ))}
              </div>

              {activeFile && (
                <div className="rounded-xl border border-slate-800 bg-slate-950 text-slate-100 overflow-hidden">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1 border-b border-slate-800 bg-slate-900 px-4 py-2.5 text-xs">
                    <span className="font-mono text-sky-300">{activeFile.path}</span>
                    <span className="text-slate-400">{activeFile.description}</span>
                  </div>
                  <pre className="p-4 overflow-x-auto text-xs leading-relaxed text-slate-200 code-scroll">
                    <code>{activeFile.code}</code>
                  </pre>
                </div>
              )}
            </div>

            {/* Verify Command & Common Pitfall */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2">
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 space-y-1.5">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-800">
                  <Terminal className="h-3.5 w-3.5 text-sky-700" aria-hidden="true" />
                  <span>本步验证命令</span>
                </div>
                <pre className="font-mono text-xs text-slate-800 whitespace-pre-wrap break-all">
                  {activeStep.verifyCommand}
                </pre>
              </div>

              <div className="rounded-lg border border-amber-200 bg-amber-50/70 p-4 space-y-1.5">
                <div className="text-xs font-semibold text-amber-900">常见排坑指南</div>
                <p className="text-xs text-amber-900/90 leading-relaxed">
                  {activeStep.commonPitfall}
                </p>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
