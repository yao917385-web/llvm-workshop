import React, { useEffect, useMemo, useState } from 'react';
import {
  Play,
  RotateCcw,
  StepForward,
  AlertTriangle,
  CheckCircle2,
  GitBranch,
  Cpu,
  Layers,
  Terminal,
  Copy,
  Check,
} from 'lucide-react';
import { SANDBOX_PRESETS } from '../data/curriculumData';
import {
  compileMiniCToIR,
  createDebugger,
  findUnknownPasses,
  formatLLVMIR,
  formatOptPrintDump,
  lowerToTargetAssembly,
  OPT_LEVEL_PIPELINES,
  parseLLVMIR,
  parsePassesCliFlag,
  PASS_LABELS,
  runPassPipeline,
  stepDebugger,
} from '../engine/llvmSimulator';
import {
  DebuggerState,
  IRBasicBlock,
  IRFunction,
  OptPresetFlag,
  PassId,
  PrintDumpOption,
  TargetTrack,
} from '../types/llvm';

interface OnlineDebuggerProps {
  track: TargetTrack;
  onTrackChange: (track: TargetTrack) => void;
  highlightedPassId?: string | null;
}

const ALL_PASSES: PassId[] = [
  'mem2reg',
  'instcombine',
  'simplifycfg',
  'sccp',
  'gvn',
  'licm',
  'slp-vectorizer',
  'dce',
  'structurize-cfg',
];

type InspectorTab = 'explorer' | 'debugger' | 'cfg' | 'asm';

export const OnlineDebugger: React.FC<OnlineDebuggerProps> = ({
  track,
  onTrackChange,
  highlightedPassId,
}) => {
  const [presetId, setPresetId] = useState<string>(SANDBOX_PRESETS[0].id);
  const currentPreset = useMemo(
    () => SANDBOX_PRESETS.find((p) => p.id === presetId) ?? SANDBOX_PRESETS[0],
    [presetId]
  );

  const [mode, setMode] = useState<'c-like' | 'llvm-ir'>(currentPreset.mode);
  const [sourceCode, setSourceCode] = useState<string>(currentPreset.code);
  const [enabledPasses, setEnabledPasses] = useState<PassId[]>(
    currentPreset.recommendedPasses
  );
  const [optFlag, setOptFlag] = useState<OptPresetFlag>('custom');
  const [customPassesText, setCustomPassesText] = useState<string>(
    currentPreset.recommendedPasses.join(',')
  );
  const [printMode, setPrintMode] = useState<PrintDumpOption>('print-after-all');
  const [filterPrintPass, setFilterPrintPass] = useState<PassId | 'all'>('all');
  const [explorerView, setExplorerView] = useState<'diff' | 'dump'>('diff');
  const [selectedDiffIdx, setSelectedDiffIdx] = useState<number>(0);
  const [copiedDump, setCopiedDump] = useState<boolean>(false);

  const [argValues, setArgValues] = useState<Record<string, number>>(
    currentPreset.defaultArgs
  );
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('explorer');
  const [breakpoints, setBreakpoints] = useState<Set<string>>(new Set());
  const [selectedSnapshotIdx, setSelectedSnapshotIdx] = useState<number | 'final'>('final');

  // Respond if user clicked "在调试台中运行此 Pass" from Passes page
  useEffect(() => {
    if (!highlightedPassId) return;
    if (highlightedPassId === 'divergence-structurize') {
      const gpuPreset = SANDBOX_PRESETS.find((p) => p.id === 'gpu-divergence');
      if (gpuPreset) {
        setPresetId(gpuPreset.id);
        setMode(gpuPreset.mode);
        setSourceCode(gpuPreset.code);
        setEnabledPasses(gpuPreset.recommendedPasses);
        setCustomPassesText(gpuPreset.recommendedPasses.join(','));
        setArgValues(gpuPreset.defaultArgs);
        onTrackChange('gpu');
        setInspectorTab('explorer');
      }
    } else if (ALL_PASSES.includes(highlightedPassId as PassId)) {
      const pid = highlightedPassId as PassId;
      setEnabledPasses((prev) => {
        const next = prev.includes(pid) ? prev : [...prev, pid];
        setCustomPassesText(next.join(','));
        return next;
      });
      setPrintMode('print-after-pass');
      setFilterPrintPass(pid);
      setInspectorTab('explorer');
    }
  }, [highlightedPassId, onTrackChange]);

  const handleSelectPreset = (id: string) => {
    const p = SANDBOX_PRESETS.find((x) => x.id === id);
    if (!p) return;
    setPresetId(p.id);
    setMode(p.mode);
    setSourceCode(p.code);
    setEnabledPasses(p.recommendedPasses);
    setCustomPassesText(p.recommendedPasses.join(','));
    setOptFlag('custom');
    setArgValues(p.defaultArgs);
    setBreakpoints(new Set());
    setSelectedSnapshotIdx('final');
    setSelectedDiffIdx(0);
    onTrackChange(p.track);
  };

  const handleSelectOptLevel = (lvl: Exclude<OptPresetFlag, 'custom'>) => {
    setOptFlag(lvl);
    const base = [...OPT_LEVEL_PIPELINES[lvl]];
    if (track === 'gpu' && lvl !== '-O0' && !base.includes('structurize-cfg')) {
      base.push('structurize-cfg');
    }
    setEnabledPasses(base);
    setCustomPassesText(base.join(','));
    setSelectedSnapshotIdx('final');
    setSelectedDiffIdx(0);
  };

  const handleCustomPassesChange = (text: string) => {
    setOptFlag('custom');
    setCustomPassesText(text);
    const parsed = parsePassesCliFlag(text, track);
    setEnabledPasses(parsed);
    setSelectedSnapshotIdx('final');
    setSelectedDiffIdx(0);
  };

  const togglePass = (pid: PassId) => {
    setOptFlag('custom');
    setSelectedSnapshotIdx('final');
    setSelectedDiffIdx(0);
    setEnabledPasses((prev) => {
      const next = prev.includes(pid) ? prev.filter((x) => x !== pid) : [...prev, pid];
      setCustomPassesText(next.join(','));
      return next;
    });
  };

  // Compile & Run Pass Pipeline
  const compileResult = useMemo(() => {
    try {
      const initialIRText = mode === 'c-like' ? compileMiniCToIR(sourceCode) : sourceCode;
      const initialFn = parseLLVMIR(initialIRText);
      const { finalFn, logs } = runPassPipeline(initialFn, enabledPasses);

      let displayFn = finalFn;
      if (selectedSnapshotIdx !== 'final' && logs[selectedSnapshotIdx]) {
        displayFn = parseLLVMIR(logs[selectedSnapshotIdx].irSnapshot);
      }

      const targetAsm = lowerToTargetAssembly(displayFn, track);
      const optDumpText = formatOptPrintDump(
        formatLLVMIR(initialFn),
        logs,
        printMode,
        filterPrintPass,
        initialFn.name
      );

      return {
        ok: true as const,
        initialIRText: formatLLVMIR(initialFn),
        initialFn,
        finalFn,
        displayFn,
        displayIRText: formatLLVMIR(displayFn),
        logs,
        targetAsm,
        optDumpText,
      };
    } catch (err) {
      return {
        ok: false as const,
        error: err instanceof Error ? err.message : '编译或 IR 解析失败',
      };
    }
  }, [mode, sourceCode, enabledPasses, selectedSnapshotIdx, track, printMode, filterPrintPass]);

  // Debugger state
  const [dbgState, setDbgState] = useState<DebuggerState>(() =>
    compileResult.ok
      ? createDebugger(compileResult.displayFn, argValues)
      : {
          status: 'error',
          currentBlock: 'entry',
          prevBlock: null,
          instIndex: 0,
          stepCount: 0,
          registers: {},
          memory: {},
          sharedMemory: {},
          returnValue: null,
          trace: [],
          errorMessage: compileResult.error,
        }
  );

  // Reset debugger whenever compiled IR or arguments change
  useEffect(() => {
    if (compileResult.ok) {
      setDbgState(createDebugger(compileResult.displayFn, argValues));
    }
  }, [compileResult, argValues]);

  const handleResetDebugger = () => {
    if (compileResult.ok) {
      setDbgState(createDebugger(compileResult.displayFn, argValues));
    }
  };

  const handleStep = () => {
    if (!compileResult.ok) return;
    setDbgState((prev) => stepDebugger(compileResult.displayFn, prev, argValues));
  };

  const handleRunUntilBreak = () => {
    if (!compileResult.ok) return;
    let cur = dbgState;
    if (cur.status === 'finished' || cur.status === 'error') {
      cur = createDebugger(compileResult.displayFn, argValues);
    }
    let guard = 0;
    while (cur.status === 'paused' && guard < 400) {
      cur = stepDebugger(compileResult.displayFn, cur, argValues);
      guard++;
      const nextKey = `${cur.currentBlock}:${cur.instIndex}`;
      if (breakpoints.has(nextKey) && cur.status === 'paused') {
        break;
      }
    }
    setDbgState(cur);
  };

  const toggleBreakpoint = (blockLabel: string, instIdx: number) => {
    const key = `${blockLabel}:${instIdx}`;
    setBreakpoints((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const paramDefs = useMemo(() => {
    if (!compileResult.ok) return [];
    const defs = compileResult.displayFn.params.map((p) => ({
      key: p.name.startsWith('%') ? p.name.slice(1) : p.name,
      type: p.type,
    }));
    if (compileResult.displayFn.isGpuKernel && !defs.some((d) => d.key === 'tid')) {
      defs.push({ key: 'tid', type: 'i32' });
    }
    return defs;
  }, [compileResult]);

  const activeDiffLog =
    compileResult.ok && compileResult.logs.length > 0
      ? compileResult.logs[Math.min(selectedDiffIdx, compileResult.logs.length - 1)]
      : null;

  const simulatedOptCmd = useMemo(() => {
    const passStr = enabledPasses.length > 0 ? `-passes="${enabledPasses.join(',')}"` : '-O0';
    const printFlag =
      printMode === 'print-after-pass'
        ? filterPrintPass === 'all'
          ? '-print-after-all'
          : `-print-after=${filterPrintPass}`
        : `-${printMode}`;
    return `opt ${passStr} ${printFlag} input.ll -S`;
  }, [enabledPasses, printMode, filterPrintPass]);

  const handleCopyDump = () => {
    if (!compileResult.ok) return;
    navigator.clipboard?.writeText(compileResult.optDumpText).catch(() => {});
    setCopiedDump(true);
    setTimeout(() => setCopiedDump(false), 1500);
  };

  return (
    <div className="mx-auto max-w-7xl px-6 py-8 space-y-6">
      {/* Top Workspace Header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-slate-200 pb-5">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Compiler Explorer (opt -print-after) 与单步调试台
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            输入 C 或 LLVM IR，通过 -O0/-O2/-O3 或自定义 -passes= 流水线实时查看 -print-after-all 与 Before/After Diff，同时支持 CFG 可视化与 SSA 单步调试
          </p>
        </div>

        {/* Target Track Toggle */}
        <div className="flex items-center gap-1 rounded-lg border border-slate-200 bg-white p-1 self-start">
          <button
            type="button"
            onClick={() => onTrackChange('cpu')}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
              track === 'cpu' ? 'bg-sky-600 text-white' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Cpu className="h-3.5 w-3.5" aria-hidden="true" />
            <span>CPU (RISC-V 64)</span>
          </button>
          <button
            type="button"
            onClick={() => onTrackChange('gpu')}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
              track === 'gpu' ? 'bg-emerald-700 text-white' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Layers className="h-3.5 w-3.5" aria-hidden="true" />
            <span>GPU (NVPTX SIMT)</span>
          </button>
        </div>
      </div>

      {/* Preset Selector & Opt CLI Pipeline Control */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-semibold text-slate-500 mr-1">教学预设:</span>
            {SANDBOX_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                onClick={() => handleSelectPreset(preset.id)}
                className={`rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  presetId === preset.id
                    ? 'bg-slate-900 text-white'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                }`}
              >
                {preset.title}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 p-0.5 self-start shrink-0">
            <button
              type="button"
              onClick={() => setMode('c-like')}
              className={`rounded px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                mode === 'c-like' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
              }`}
            >
              Mini-C 源码输入
            </button>
            <button
              type="button"
              onClick={() => {
                if (mode === 'c-like' && compileResult.ok) {
                  setSourceCode(compileResult.initialIRText);
                }
                setMode('llvm-ir');
              }}
              className={`rounded px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                mode === 'llvm-ir' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
              }`}
            >
              直接编辑 LLVM IR
            </button>
          </div>
        </div>

        <p className="text-xs text-slate-600">{currentPreset.explanation}</p>

        {/* Opt Level + -passes CLI Input */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 border-t border-slate-100 pt-3 items-center">
          <div className="lg:col-span-5 flex flex-wrap items-center gap-1.5">
            <span className="text-xs font-semibold text-slate-700 mr-1">优化选项:</span>
            {(['-O0', '-O1', '-O2', '-O3'] as const).map((lvl) => (
              <button
                key={lvl}
                type="button"
                onClick={() => handleSelectOptLevel(lvl)}
                className={`rounded-md px-2.5 py-1 font-mono text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                  optFlag === lvl
                    ? 'bg-sky-600 text-white'
                    : 'border border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                }`}
              >
                {lvl}
              </button>
            ))}
          </div>

          <div className="lg:col-span-7 space-y-1.5">
            <label className="flex-1 flex items-center gap-2 rounded-lg border border-slate-300 bg-slate-50 px-3 py-1.5">
              <Terminal className="h-3.5 w-3.5 text-slate-500 shrink-0" aria-hidden="true" />
              <span className="font-mono text-xs text-slate-500 shrink-0">-passes=</span>
              <input
                type="text"
                value={customPassesText}
                onChange={(e) => handleCustomPassesChange(e.target.value)}
                placeholder="mem2reg,instcombine,simplifycfg,sccp,gvn,licm,slp-vectorizer,dce"
                className="w-full bg-transparent font-mono text-xs text-slate-900 focus:outline-none"
              />
            </label>
            {findUnknownPasses(customPassesText).length > 0 && (
              <div className="text-[11px] text-amber-700 font-mono px-1">
                未识别或当前沙箱未模拟的 Pass: {findUnknownPasses(customPassesText).join(', ')}（支持: mem2reg, instcombine, simplifycfg, sccp, gvn, licm, slp-vectorizer, dce, structurize-cfg）
              </div>
            )}
          </div>
        </div>

        {/* Individual Pass Toggles */}
        <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3">
          <span className="text-xs font-semibold text-slate-700 mr-1">
            快捷增删 Pass:
          </span>
          {ALL_PASSES.map((pid) => {
            const active = enabledPasses.includes(pid);
            return (
              <button
                key={pid}
                type="button"
                onClick={() => togglePass(pid)}
                className={`rounded-md border px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  active
                    ? pid === 'structurize-cfg'
                      ? 'border-emerald-700 bg-emerald-50 text-emerald-900'
                      : 'border-sky-600 bg-sky-50 text-sky-900'
                    : 'border-slate-200 bg-white text-slate-500 hover:text-slate-800'
                }`}
              >
                {active ? '✓ ' : '+ '}
                {PASS_LABELS[pid]}
              </button>
            );
          })}
        </div>
      </div>

      {/* Main Two-Zone Split Workbench */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left Zone: Input Editor + Final Compiled IR with Breakpoints (5 cols) */}
        <div className="lg:col-span-5 space-y-4">
          <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
            <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-4 py-2.5">
              <span className="text-xs font-semibold text-slate-700">
                {mode === 'c-like' ? '1. 输入源代码 (Mini-C 前端)' : '1. 原始 LLVM IR 输入'}
              </span>
              <span className="font-mono text-[11px] text-slate-500">
                可自由编辑测试
              </span>
            </div>
            <textarea
              value={sourceCode}
              onChange={(e) => setSourceCode(e.target.value)}
              spellCheck={false}
              rows={9}
              aria-label="源代码或 LLVM IR 编辑器"
              className="code-editor w-full resize-y bg-slate-900 p-4 text-xs leading-relaxed text-slate-100 focus:outline-none code-scroll"
            />
          </div>

          {!compileResult.ok && (
            <div
              role="alert"
              className="flex items-start gap-3 rounded-xl border border-red-200 bg-red-50 p-4 text-xs text-red-800"
            >
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-red-600" aria-hidden="true" />
              <div>
                <div className="font-semibold">前端编译或 IR 解析错误</div>
                <div className="mt-1 font-mono">{compileResult.error}</div>
              </div>
            </div>
          )}

          {compileResult.ok && (
            <div className="rounded-xl border border-slate-800 bg-slate-950 text-slate-100 overflow-hidden">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-slate-900 px-4 py-2.5">
                <div className="text-xs font-semibold text-slate-200">
                  2. 最终 IR / 单步断点视图
                </div>
                <div className="text-[11px] text-slate-400">
                  {selectedSnapshotIdx === 'final'
                    ? '当前: 最终输出'
                    : `快照: ${compileResult.logs[selectedSnapshotIdx]?.passName}`}
                </div>
              </div>

              <div className="max-h-[430px] overflow-y-auto p-3 text-xs font-mono leading-6 code-scroll">
                <div className="text-sky-300 px-2">
                  {compileResult.displayFn.isGpuKernel ? 'define ptx_kernel ' : 'define '}
                  {compileResult.displayFn.returnType} @{compileResult.displayFn.name}(
                  {compileResult.displayFn.params.map((p) => `${p.type} ${p.name}`).join(', ')}) {'{'}
                </div>

                {compileResult.displayFn.blocks.map((block) => {
                  const isCurrentBlock =
                    dbgState.currentBlock === block.label && dbgState.status !== 'finished';
                  return (
                    <div key={block.label} className="mt-2">
                      <div
                        className={`px-2 font-semibold ${
                          isCurrentBlock ? 'text-amber-300' : 'text-emerald-400'
                        }`}
                      >
                        {block.label}:
                        {block.isDivergentBranch ? (
                          <span className="ml-2 text-[11px] text-amber-400 font-normal">
                            ; SIMT 发散分支
                          </span>
                        ) : null}
                      </div>

                      {block.instructions.map((inst, idx) => {
                        const bpKey = `${block.label}:${idx}`;
                        const hasBp = breakpoints.has(bpKey);
                        const isPC =
                          dbgState.status === 'paused' &&
                          dbgState.currentBlock === block.label &&
                          dbgState.instIndex === idx;

                        return (
                          <div
                            key={inst.id}
                            className={`group flex items-start gap-2 rounded px-2 transition-colors ${
                              isPC ? 'bg-amber-500/20 text-amber-100' : 'hover:bg-slate-900'
                            }`}
                          >
                            <button
                              type="button"
                              onClick={() => toggleBreakpoint(block.label, idx)}
                              title="点击切换断点"
                              className={`w-6 shrink-0 text-right select-none text-[11px] tabular-nums ${
                                hasBp
                                  ? 'text-red-400 font-bold'
                                  : isPC
                                    ? 'text-amber-300 font-bold'
                                    : 'text-slate-600 group-hover:text-slate-400'
                              }`}
                            >
                              {hasBp ? '●' : isPC ? '▶' : idx + 1}
                            </button>
                            <span className="flex-1 whitespace-pre-wrap break-all">
                              {inst.raw}
                              {inst.comment && (
                                <span className="text-slate-500"> ; {inst.comment}</span>
                              )}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  );
                })}

                <div className="text-sky-300 px-2 mt-1">{'}'}</div>
              </div>
            </div>
          )}
        </div>

        {/* Right Zone: Compiler Explorer (opt -print-after + Diff) + Step Debugger + CFG + Asm (7 cols) */}
        <div className="lg:col-span-7 space-y-4">
          {/* Interactive Debugger Control Bar */}
          <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setInspectorTab('debugger');
                    handleRunUntilBreak();
                  }}
                  disabled={!compileResult.ok}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-sky-700 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
                >
                  <Play className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{dbgState.status === 'finished' ? '重新运行' : '运行 / 继续'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setInspectorTab('debugger');
                    handleStep();
                  }}
                  disabled={!compileResult.ok || dbgState.status === 'finished'}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
                >
                  <StepForward className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>单步执行</span>
                </button>
                <button
                  type="button"
                  onClick={handleResetDebugger}
                  disabled={!compileResult.ok}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 transition-colors whitespace-nowrap shrink-0"
                >
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>重置</span>
                </button>
              </div>

              <div className="flex items-center gap-3 text-xs tabular-nums">
                <span className="text-slate-500">
                  已执行 <strong className="text-slate-900">{dbgState.stepCount}</strong> 步
                </span>
                <span aria-hidden="true" className="text-slate-300">|</span>
                {dbgState.status === 'finished' ? (
                  <span className="inline-flex items-center gap-1 font-semibold text-emerald-700">
                    <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                    返回值: {dbgState.returnValue}
                    {typeof dbgState.returnValue === 'number' && Math.abs(dbgState.returnValue) >= 16 && (
                      <span className="font-mono text-slate-500">
                        (0x{(dbgState.returnValue >>> 0).toString(16)})
                      </span>
                    )}
                  </span>
                ) : (
                  <span className="font-mono text-slate-700">
                    PC: %{dbgState.currentBlock}[{dbgState.instIndex}]
                  </span>
                )}
              </div>
            </div>

            {paramDefs.length > 0 && (
              <div className="flex flex-wrap items-center gap-3 border-t border-slate-100 pt-3">
                <span className="text-xs font-semibold text-slate-600">运行入参:</span>
                {paramDefs.map((p) =>
                  p.type === 'ptr' ? (
                    <div key={p.key} className="inline-flex flex-wrap items-center gap-1.5 text-xs">
                      <span className="font-mono text-slate-700">{p.key}[0..3] =</span>
                      {[0, 1, 2, 3].map((idx) => {
                        const slotKey = `${p.key}[${idx}]`;
                        const defaultByte = [0x78, 0x56, 0x34, 0x12][idx];
                        return (
                          <input
                            key={slotKey}
                            type="number"
                            aria-label={`${p.key}[${idx}]`}
                            value={argValues[slotKey] ?? defaultByte}
                            onChange={(e) => {
                              const val = parseInt(e.target.value || '0', 10);
                              setArgValues((prev) => ({ ...prev, [slotKey]: val }));
                            }}
                            className="w-14 rounded border border-slate-300 px-1.5 py-1 font-mono text-xs text-slate-900 focus:border-sky-600 focus:outline-none tabular-nums"
                          />
                        );
                      })}
                    </div>
                  ) : (
                    <label key={p.key} className="inline-flex items-center gap-1.5 text-xs">
                      <span className="font-mono text-slate-700">{p.key} =</span>
                      <input
                        type="number"
                        value={argValues[p.key] ?? 4}
                        onChange={(e) => {
                          const val = parseInt(e.target.value || '0', 10);
                          setArgValues((prev) => ({ ...prev, [p.key]: val }));
                        }}
                        className="w-16 rounded border border-slate-300 px-2 py-1 font-mono text-xs text-slate-900 focus:border-sky-600 focus:outline-none tabular-nums"
                      />
                    </label>
                  )
                )}
              </div>
            )}
          </div>

          {/* Inspector Tabs */}
          <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
            <div className="flex items-center gap-1 overflow-x-auto border-b border-slate-200 bg-slate-50 px-3 pt-2">
              {(
                [
                  { id: 'explorer', label: `opt -print-after 与 Diff (${compileResult.ok ? compileResult.logs.length : 0})` },
                  { id: 'debugger', label: 'SSA 寄存器与单步轨迹' },
                  { id: 'cfg', label: '控制流图 (CFG)' },
                  { id: 'asm', label: track === 'cpu' ? 'CPU RISC-V 降级' : 'GPU PTX 降级' },
                ] as { id: InspectorTab; label: string }[]
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setInspectorTab(tab.id)}
                  className={`rounded-t-md px-3 py-2 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                    inspectorTab === tab.id
                      ? 'border border-b-0 border-slate-200 bg-white text-slate-900'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <div className="p-4">
              {/* TAB 1: Compiler Explorer (opt -print-after & Before/After Diff) */}
              {inspectorTab === 'explorer' && compileResult.ok && (
                <div className="space-y-4">
                  {/* Simulated opt command + view mode */}
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
                    <div className="font-mono text-[11px] text-slate-700 truncate">
                      $ {simulatedOptCmd}
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => setExplorerView('diff')}
                        className={`rounded px-2.5 py-1 text-xs font-medium ${
                          explorerView === 'diff'
                            ? 'bg-slate-900 text-white'
                            : 'text-slate-600 hover:bg-slate-200'
                        }`}
                      >
                        Pass Diff 对比
                      </button>
                      <button
                        type="button"
                        onClick={() => setExplorerView('dump')}
                        className={`rounded px-2.5 py-1 text-xs font-medium ${
                          explorerView === 'dump'
                            ? 'bg-slate-900 text-white'
                            : 'text-slate-600 hover:bg-slate-200'
                        }`}
                      >
                        opt -print-after 终端流
                      </button>
                    </div>
                  </div>

                  {/* Print Option Controls */}
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="font-semibold text-slate-600">打印选项:</span>
                    {(
                      [
                        { id: 'print-after-all', label: '-print-after-all' },
                        { id: 'print-after-pass', label: '-print-after=<pass>' },
                        { id: 'print-changed', label: '-print-changed' },
                        { id: 'print-before-all', label: '-print-before-all' },
                      ] as { id: PrintDumpOption; label: string }[]
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => {
                          setPrintMode(opt.id);
                          setExplorerView('dump');
                        }}
                        className={`rounded border px-2 py-1 font-mono text-[11px] transition-colors whitespace-nowrap shrink-0 ${
                          printMode === opt.id
                            ? 'border-sky-600 bg-sky-50 text-sky-900 font-semibold'
                            : 'border-slate-200 bg-white text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}

                    {printMode === 'print-after-pass' && (
                      <select
                        value={filterPrintPass}
                        onChange={(e) => setFilterPrintPass(e.target.value as PassId | 'all')}
                        aria-label="选择要打印的 Pass"
                        className="rounded border border-slate-300 bg-white px-2 py-1 font-mono text-[11px] text-slate-800 focus:border-sky-600 focus:outline-none"
                      >
                        <option value="all">all passes</option>
                        {ALL_PASSES.map((pid) => (
                          <option key={pid} value={pid}>
                            {pid}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>

                  {compileResult.logs.length === 0 ? (
                    <div className="rounded-lg border border-slate-200 p-4 text-xs text-slate-500">
                      当前为 -O0（未启用任何 Pass），请点击上方优化选项（如 -O2）或勾选具体 Pass 查看优化后的 IR 变换。
                    </div>
                  ) : explorerView === 'diff' ? (
                    <div className="space-y-3">
                      {/* Pass Step Picker */}
                      <div className="flex flex-wrap items-center gap-1.5">
                        {compileResult.logs.map((log, i) => {
                          const isSelected = i === Math.min(selectedDiffIdx, compileResult.logs.length - 1);
                          return (
                            <button
                              key={`${log.passId}-${i}`}
                              type="button"
                              onClick={() => {
                                setSelectedDiffIdx(i);
                                setSelectedSnapshotIdx(i);
                              }}
                              className={`rounded-md border px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                                isSelected
                                  ? 'border-sky-600 bg-sky-600 text-white'
                                  : log.changed
                                    ? 'border-emerald-200 bg-emerald-50 text-emerald-900 hover:bg-emerald-100'
                                    : 'border-slate-200 bg-slate-50 text-slate-500 hover:text-slate-800'
                              }`}
                            >
                              {i + 1}. {log.passId} {log.changed ? '(已变更)' : '(无变化)'}
                            </button>
                          );
                        })}
                        <button
                          type="button"
                          onClick={() => setSelectedSnapshotIdx('final')}
                          className="ml-auto text-xs font-medium text-sky-700 hover:underline whitespace-nowrap shrink-0"
                        >
                          还原左侧为最终 IR
                        </button>
                      </div>

                      {activeDiffLog && (
                        <>
                          {/* Transformation Actions Summary */}
                          <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3 space-y-1">
                            <div className="flex items-center justify-between text-xs">
                              <span className="font-semibold text-slate-900">
                                {activeDiffLog.llvmPassClass} — {activeDiffLog.passName}
                              </span>
                              <span
                                className={
                                  activeDiffLog.changed
                                    ? 'font-semibold text-emerald-700'
                                    : 'text-slate-500'
                                }
                              >
                                {activeDiffLog.summary}
                              </span>
                            </div>
                            <ul className="space-y-0.5 text-[11px] font-mono text-slate-600">
                              {activeDiffLog.actions.map((a, idx) => (
                                <li key={idx}>• {a}</li>
                              ))}
                            </ul>
                          </div>

                          {/* Line-by-line Unified Diff Viewer */}
                          <div className="rounded-xl border border-slate-800 bg-slate-950 overflow-hidden">
                            <div className="flex items-center justify-between border-b border-slate-800 bg-slate-900 px-4 py-2 text-[11px] text-slate-400">
                              <span>
                                IR Diff: Before {activeDiffLog.llvmPassClass} vs After {activeDiffLog.llvmPassClass}
                              </span>
                              <span>绿色 + 新增指令 · 红色 - 消除指令</span>
                            </div>
                            <div className="max-h-80 overflow-y-auto p-2 font-mono text-xs leading-5 code-scroll">
                              {activeDiffLog.diffLines.map((line, lIdx) => (
                                <div
                                  key={lIdx}
                                  className={`flex items-start px-2 ${
                                    line.kind === 'added'
                                      ? 'bg-emerald-950/70 text-emerald-300'
                                      : line.kind === 'removed'
                                        ? 'bg-red-950/70 text-red-300'
                                        : 'text-slate-300'
                                  }`}
                                >
                                  <span className="w-6 shrink-0 select-none text-slate-500">
                                    {line.kind === 'added' ? '+' : line.kind === 'removed' ? '-' : ' '}
                                  </span>
                                  <span className="whitespace-pre-wrap break-all">{line.text}</span>
                                </div>
                              ))}
                            </div>
                          </div>
                        </>
                      )}
                    </div>
                  ) : (
                    <div className="rounded-xl border border-slate-800 bg-slate-950 overflow-hidden">
                      <div className="flex items-center justify-between border-b border-slate-800 bg-slate-900 px-4 py-2 text-xs text-slate-300">
                        <span className="font-mono">
                          opt 输出流 ({printMode})
                        </span>
                        <button
                          type="button"
                          onClick={handleCopyDump}
                          className="inline-flex items-center gap-1 rounded border border-slate-700 px-2 py-1 text-[11px] text-slate-200 hover:bg-slate-800"
                        >
                          {copiedDump ? (
                            <>
                              <Check className="h-3 w-3 text-emerald-400" aria-hidden="true" />
                              <span>已复制</span>
                            </>
                          ) : (
                            <>
                              <Copy className="h-3 w-3" aria-hidden="true" />
                              <span>复制全部输出</span>
                            </>
                          )}
                        </button>
                      </div>
                      <pre className="max-h-[420px] overflow-auto p-4 font-mono text-xs leading-relaxed text-slate-200 code-scroll">
                        <code>{compileResult.optDumpText}</code>
                      </pre>
                    </div>
                  )}
                </div>
              )}

              {/* TAB 2: Step Debugger Registers & Trace */}
              {inspectorTab === 'debugger' && (
                <div className="space-y-5">
                  {dbgState.errorMessage && (
                    <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-700">
                      {dbgState.errorMessage}
                    </div>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div className="rounded-lg border border-slate-200 overflow-hidden">
                      <div className="bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-700 border-b border-slate-200">
                        活跃 SSA 虚拟寄存器
                      </div>
                      <div className="max-h-48 overflow-y-auto divide-y divide-slate-100 text-xs font-mono">
                        {Object.keys(dbgState.registers).length === 0 ? (
                          <div className="p-3 text-slate-400">暂无活跃寄存器</div>
                        ) : (
                          Object.entries(dbgState.registers).map(([reg, val]) => (
                            <div
                              key={reg}
                              className="flex items-center justify-between px-3 py-1.5"
                            >
                              <span className="text-sky-700 font-medium">{reg}</span>
                              <span className="text-slate-900 tabular-nums">{String(val)}</span>
                            </div>
                          ))
                        )}
                      </div>
                    </div>

                    <div className="rounded-lg border border-slate-200 overflow-hidden">
                      <div className="bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-700 border-b border-slate-200">
                        Alloca 栈内存槽位
                      </div>
                      <div className="max-h-48 overflow-y-auto divide-y divide-slate-100 text-xs font-mono">
                        {Object.keys(dbgState.memory).length === 0 ? (
                          <div className="p-3 text-slate-500">
                            无栈内存分配（或已被 Mem2Reg 全部提升为 SSA）
                          </div>
                        ) : (
                          Object.entries(dbgState.memory).map(([slot, vals]) => (
                            <div
                              key={slot}
                              className="flex items-center justify-between px-3 py-1.5"
                            >
                              <span className="text-amber-700 font-medium">{slot}</span>
                              <span className="text-slate-900 tabular-nums">[{vals.join(', ')}]</span>
                            </div>
                          ))
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="rounded-lg border border-slate-200 overflow-hidden">
                    <div className="bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-700 border-b border-slate-200">
                      执行轨迹与 Phi 节点解析记录
                    </div>
                    <div className="max-h-52 overflow-y-auto divide-y divide-slate-100 text-xs">
                      {dbgState.trace.length === 0 ? (
                        <div className="p-3 text-slate-500">
                          点击上方「单步执行」或「运行 / 继续」开始逐条追踪 IR 执行过程。
                        </div>
                      ) : (
                        [...dbgState.trace].reverse().map((ev) => (
                          <div key={ev.stepIndex} className="px-3 py-2 space-y-0.5">
                            <div className="flex items-center justify-between text-[11px] text-slate-500 tabular-nums">
                              <span>
                                第 {ev.stepIndex} 步 · 基本块 %{ev.blockLabel}
                              </span>
                              <span className="font-mono text-slate-700">{ev.note}</span>
                            </div>
                            <div className="font-mono text-[11px] text-slate-900 truncate">
                              {ev.instructionText}
                            </div>
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                </div>
              )}

              {/* TAB 3: CFG Visualizer */}
              {inspectorTab === 'cfg' && compileResult.ok && (
                <CFGVisualizer
                  fn={compileResult.displayFn}
                  activeBlock={dbgState.status === 'paused' ? dbgState.currentBlock : null}
                />
              )}

              {/* TAB 4: Target Lowering Assembly */}
              {inspectorTab === 'asm' && compileResult.ok && (
                <div className="space-y-4">
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                    <div className="rounded-lg border border-slate-200 p-3">
                      <div className="text-slate-500">IR 指令数</div>
                      <div className="mt-1 font-mono text-base font-bold text-slate-900 tabular-nums">
                        {compileResult.targetAsm.metrics.irInstCount}
                      </div>
                    </div>
                    <div className="rounded-lg border border-slate-200 p-3">
                      <div className="text-slate-500">Alloca 栈槽</div>
                      <div className="mt-1 font-mono text-base font-bold text-slate-900 tabular-nums">
                        {compileResult.targetAsm.metrics.allocaCount}
                      </div>
                    </div>
                    <div className="rounded-lg border border-slate-200 p-3">
                      <div className="text-slate-500">Phi 节点数</div>
                      <div className="mt-1 font-mono text-base font-bold text-slate-900 tabular-nums">
                        {compileResult.targetAsm.metrics.phiCount}
                      </div>
                    </div>
                    <div className="rounded-lg border border-slate-200 p-3">
                      <div className="text-slate-500">目标汇编指令</div>
                      <div className="mt-1 font-mono text-base font-bold text-slate-900 tabular-nums">
                        {compileResult.targetAsm.metrics.targetInstCount}
                      </div>
                    </div>
                  </div>

                  <div className="text-xs text-slate-600">
                    目标架构：<strong className="text-slate-900">{compileResult.targetAsm.targetName}</strong>
                    <span aria-hidden="true"> · </span>
                    寄存器分配概览：<span className="font-mono text-slate-800">{compileResult.targetAsm.metrics.regSummary}</span>
                  </div>

                  <pre className="max-h-80 overflow-auto rounded-lg bg-slate-900 p-4 text-xs leading-relaxed text-emerald-300 code-scroll">
                    <code>{compileResult.targetAsm.lines.join('\n')}</code>
                  </pre>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

// =========================================================
// Interactive SVG Control Flow Graph (CFG) Visualizer
// =========================================================

const CFGVisualizer: React.FC<{ fn: IRFunction; activeBlock: string | null }> = ({
  fn,
  activeBlock,
}) => {
  const layout = useMemo(() => {
    const blocks = fn.blocks;
    const layers = new Map<string, number>();
    if (blocks.length > 0) {
      const queue: { label: string; depth: number }[] = [{ label: blocks[0].label, depth: 0 }];
      const visited = new Set<string>();
      while (queue.length > 0) {
        const { label, depth } = queue.shift()!;
        if (visited.has(label)) continue;
        visited.add(label);
        layers.set(label, depth);
        const blk = blocks.find((b) => b.label === label);
        if (blk) {
          for (const succ of blk.successors) {
            if (!visited.has(succ)) queue.push({ label: succ, depth: depth + 1 });
          }
        }
      }
      blocks.forEach((b, i) => {
        if (!layers.has(b.label)) layers.set(b.label, i);
      });
    }

    const byLayer = new Map<number, IRBasicBlock[]>();
    for (const b of blocks) {
      const d = layers.get(b.label) ?? 0;
      if (!byLayer.has(d)) byLayer.set(d, []);
      byLayer.get(d)!.push(b);
    }

    const nodeWidth = 176;
    const nodeHeight = 64;
    const hGap = 32;
    const vGap = 46;
    const maxCols = Math.max(1, ...[...byLayer.values()].map((arr) => arr.length));
    const totalWidth = Math.max(520, maxCols * (nodeWidth + hGap) + 40);

    const positions = new Map<string, { x: number; y: number }>();
    const maxLayer = Math.max(0, ...byLayer.keys());

    for (let d = 0; d <= maxLayer; d++) {
      const row = byLayer.get(d) ?? [];
      const rowWidth = row.length * nodeWidth + Math.max(0, row.length - 1) * hGap;
      const startX = (totalWidth - rowWidth) / 2;
      row.forEach((blk, idx) => {
        positions.set(blk.label, {
          x: startX + idx * (nodeWidth + hGap),
          y: 24 + d * (nodeHeight + vGap),
        });
      });
    }

    const totalHeight = Math.max(220, (maxLayer + 1) * (nodeHeight + vGap) + 32);

    return { positions, nodeWidth, nodeHeight, totalWidth, totalHeight, layers };
  }, [fn]);

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between text-xs text-slate-500">
        <span className="inline-flex items-center gap-1.5">
          <GitBranch className="h-3.5 w-3.5" aria-hidden="true" />
          <span>共 {fn.blocks.length} 个基本块 · 蓝色为 True/顺序边 · 琥珀色虚线为回边/False 边</span>
        </span>
      </div>
      <div className="overflow-auto rounded-lg border border-slate-200 bg-slate-50 p-2">
        <svg
          width={layout.totalWidth}
          height={layout.totalHeight}
          viewBox={`0 0 ${layout.totalWidth} ${layout.totalHeight}`}
          className="mx-auto"
          role="img"
          aria-label="LLVM IR 控制流图"
        >
          <defs>
            <marker
              id="arrow-default"
              markerWidth="8"
              markerHeight="8"
              refX="6"
              refY="3"
              orient="auto"
            >
              <path d="M0,0 L0,6 L6,3 z" fill="#0284c7" />
            </marker>
            <marker
              id="arrow-back"
              markerWidth="8"
              markerHeight="8"
              refX="6"
              refY="3"
              orient="auto"
            >
              <path d="M0,0 L0,6 L6,3 z" fill="#d97706" />
            </marker>
          </defs>

          {fn.blocks.map((b) => {
            const fromPos = layout.positions.get(b.label);
            if (!fromPos) return null;
            const x1 = fromPos.x + layout.nodeWidth / 2;
            const y1 = fromPos.y + layout.nodeHeight;
            return b.successors.map((succLabel, sIdx) => {
              const toPos = layout.positions.get(succLabel);
              if (!toPos) return null;
              const x2 = toPos.x + layout.nodeWidth / 2;
              const y2 = toPos.y;
              const isBackEdge =
                (layout.layers.get(succLabel) ?? 0) <= (layout.layers.get(b.label) ?? 0);

              if (isBackEdge) {
                const loopOffset = 42 + sIdx * 12;
                const d = `M ${fromPos.x + layout.nodeWidth} ${fromPos.y + layout.nodeHeight / 2} C ${
                  fromPos.x + layout.nodeWidth + loopOffset
                } ${fromPos.y + layout.nodeHeight / 2}, ${
                  toPos.x + layout.nodeWidth + loopOffset
                } ${toPos.y + layout.nodeHeight / 2}, ${toPos.x + layout.nodeWidth} ${
                  toPos.y + layout.nodeHeight / 2
                }`;
                return (
                  <path
                    key={`${b.label}->${succLabel}`}
                    d={d}
                    fill="none"
                    stroke="#d97706"
                    strokeWidth={1.75}
                    strokeDasharray="4 3"
                    markerEnd="url(#arrow-back)"
                  />
                );
              }

              const midY = (y1 + y2) / 2;
              const d = `M ${x1} ${y1} C ${x1} ${midY}, ${x2} ${midY}, ${x2} ${y2 - 2}`;
              return (
                <path
                  key={`${b.label}->${succLabel}`}
                  d={d}
                  fill="none"
                  stroke={sIdx === 1 ? '#d97706' : '#0284c7'}
                  strokeWidth={1.75}
                  markerEnd={sIdx === 1 ? 'url(#arrow-back)' : 'url(#arrow-default)'}
                />
              );
            });
          })}

          {fn.blocks.map((b) => {
            const pos = layout.positions.get(b.label);
            if (!pos) return null;
            const isActive = activeBlock === b.label;
            const phiCount = b.instructions.filter((i) => i.opcode === 'phi').length;

            return (
              <g key={b.label} transform={`translate(${pos.x}, ${pos.y})`}>
                <rect
                  width={layout.nodeWidth}
                  height={layout.nodeHeight}
                  rx={8}
                  fill={isActive ? '#eff6ff' : '#ffffff'}
                  stroke={
                    isActive
                      ? '#0284c7'
                      : b.isDivergentBranch
                        ? '#d97706'
                        : '#cbd5e1'
                  }
                  strokeWidth={isActive ? 2.2 : 1.2}
                />
                <text
                  x={12}
                  y={24}
                  fontSize={12}
                  fontWeight={700}
                  fontFamily="JetBrains Mono, monospace"
                  fill="#0f172a"
                >
                  %{b.label}
                </text>
                <text
                  x={12}
                  y={44}
                  fontSize={11}
                  fontFamily="JetBrains Mono, monospace"
                  fill="#64748b"
                >
                  {b.instructions.length} 条指令{phiCount > 0 ? ` · ${phiCount} Phi` : ''}
                </text>
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
};
