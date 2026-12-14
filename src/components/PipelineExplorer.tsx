import React, { useState } from 'react';
import { AlertTriangle, ArrowRight, CheckCircle2, Cpu, Layers, Terminal } from 'lucide-react';
import { PIPELINE_STAGES, TARGET_DEEP_DIVE_TOPICS } from '../data/curriculumData';
import { NavSection, TargetTrack } from '../types/llvm';

interface PipelineExplorerProps {
  track: TargetTrack;
  onTrackChange: (track: TargetTrack) => void;
  onNavigate: (section: NavSection) => void;
}

const PHASE_NAMES: Record<'frontend' | 'middleend' | 'backend', string> = {
  frontend: '前端 (Frontend)',
  middleend: '中端 (Middle-End)',
  backend: '后端 (Backend)',
};

export const PipelineExplorer: React.FC<PipelineExplorerProps> = ({
  track,
  onTrackChange,
  onNavigate,
}) => {
  const [selectedStageId, setSelectedStageId] = useState<string>(PIPELINE_STAGES[0].id);
  const [selectedTopicId, setSelectedTopicId] = useState<string>(TARGET_DEEP_DIVE_TOPICS[0].id);
  const [selectedCodeTabIdx, setSelectedCodeTabIdx] = useState<number>(0);

  const selectedStage =
    PIPELINE_STAGES.find((s) => s.id === selectedStageId) ?? PIPELINE_STAGES[0];
  const activeTopic =
    TARGET_DEEP_DIVE_TOPICS.find((t) => t.id === selectedTopicId) ?? TARGET_DEEP_DIVE_TOPICS[0];
  const activeCodeTab = activeTopic.codeTabs[selectedCodeTabIdx] ?? activeTopic.codeTabs[0];

  return (
    <div className="mx-auto max-w-7xl px-6 py-10 space-y-12">
      {/* Hero & Dual-Track Architecture Switcher */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-stretch">
        <div className="lg:col-span-7 flex flex-col justify-between space-y-6">
          <div className="space-y-4">
            <div className="flex items-center gap-2 text-xs font-medium text-slate-500">
              <span>LLVM 编译器架构全解</span>
              <span aria-hidden="true">·</span>
              <span>从零构造 IR 到 Target 机器码发射</span>
            </div>
            <h1
              className="text-3xl sm:text-4xl font-bold tracking-tight text-slate-900 leading-tight"
              style={{ textWrap: 'balance' }}
            >
              深入理解 LLVM 前中后端演化，掌握 CPU 与 GPU 异构优化路线
            </h1>
            <p className="text-base text-slate-600 leading-relaxed max-w-2xl">
              通过交互式阶段图谱与真实 IR 沙盒，逐层拆解从 AST 到非 SSA 栈内存、Mem2Reg 支配边界提升、Pass 调度与 Target 接口覆写，直至添加全新硬件架构后端的完整工程闭环。
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-4 pt-2">
            <div
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white p-1"
              role="group"
              aria-label="选择目标架构路线"
            >
              <button
                type="button"
                onClick={() => onTrackChange('cpu')}
                className={`inline-flex items-center gap-2 rounded-md px-3.5 py-2 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                  track === 'cpu'
                    ? 'bg-sky-600 text-white'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Cpu className="h-3.5 w-3.5" aria-hidden="true" />
                <span>CPU 路线 (RISC-V / x86-64)</span>
              </button>
              <button
                type="button"
                onClick={() => onTrackChange('gpu')}
                className={`inline-flex items-center gap-2 rounded-md px-3.5 py-2 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                  track === 'gpu'
                    ? 'bg-emerald-700 text-white'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Layers className="h-3.5 w-3.5" aria-hidden="true" />
                <span>GPU 路线 (NVPTX / AMDGPU)</span>
              </button>
            </div>

            <button
              type="button"
              onClick={() => onNavigate('debugger')}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-800 transition-colors hover:bg-slate-100 whitespace-nowrap shrink-0"
            >
              <Terminal className="h-3.5 w-3.5" aria-hidden="true" />
              <span>前往在线 IR 调试台</span>
              <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Right Summary Panel: Key CPU vs GPU Divergence */}
        <div className="lg:col-span-5 rounded-xl border border-slate-200 bg-white p-6 flex flex-col justify-between space-y-5">
          <div className="space-y-1">
            <div className="text-xs font-semibold text-slate-500">
              {track === 'cpu' ? '当前视角 · CPU 标量与 SIMD 路线' : '当前视角 · GPU SIMT 异构计算路线'}
            </div>
            <h2 className="text-lg font-semibold text-slate-900">
              {track === 'cpu'
                ? '指令级并行 (ILP) + 向量化吞吐优先'
                : '线程束聚合执行 + Occupancy 寄存器约束'}
            </h2>
          </div>

          <dl className="grid grid-cols-2 gap-4 border-t border-slate-100 pt-4 text-sm">
            <div>
              <dt className="text-xs text-slate-500">执行模型</dt>
              <dd className="mt-1 font-medium text-slate-900">
                {track === 'cpu' ? '单线程乱序 / SIMD 宽向量' : '32/64 线程 SIMT 锁步'}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">寄存器文件</dt>
              <dd className="mt-1 font-medium text-slate-900">
                {track === 'cpu' ? '通用 GPR + 向量 FPR/VPR' : '标量 SGPR + 向量 VGPR'}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">分支处理核心</dt>
              <dd className="mt-1 font-medium text-slate-900">
                {track === 'cpu' ? '硬件分支预测与投机执行' : 'Divergence + StructurizeCFG'}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">地址空间与内存</dt>
              <dd className="mt-1 font-medium text-slate-900">
                {track === 'cpu' ? '统一平坦虚拟地址 (AS 0)' : 'Global / Shared(AS 3) / Local'}
              </dd>
            </div>
          </dl>

          <div className="border-t border-slate-100 pt-3 flex items-center justify-between text-xs text-slate-500">
            <span>关键 Target 接口</span>
            <span className="font-mono text-slate-800">
              {track === 'cpu'
                ? 'TTI::getRegisterBitWidth · TLI::LowerOperation'
                : 'TTI::hasBranchDivergence · TRI::OccupancyHints'}
            </span>
          </div>
        </div>
      </section>

      {/* Interactive 6-Stage Pipeline Selector + Detail Inspector */}
      <section className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-slate-200 pb-4">
          <div>
            <h2 className="text-xl font-bold text-slate-900">
              LLVM 六阶段编译流水线交互拆解
            </h2>
            <p className="mt-1 text-sm text-slate-600">
              点击下方任意阶段，查看对应 IR 形态演变、核心数据结构及 CPU / GPU 路由差异
            </p>
          </div>
          <div className="flex items-center gap-3 text-xs text-slate-500 tabular-nums">
            <span>前端 1 阶段</span>
            <span aria-hidden="true">/</span>
            <span>中端 2 阶段</span>
            <span aria-hidden="true">/</span>
            <span>后端 3 阶段</span>
          </div>
        </div>

        {/* Horizontal Interactive Pipeline Flow */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3">
          {PIPELINE_STAGES.map((stage) => {
            const active = stage.id === selectedStage.id;
            return (
              <button
                key={stage.id}
                type="button"
                onClick={() => setSelectedStageId(stage.id)}
                className={`text-left rounded-xl border p-4 transition-all focus-visible:outline-2 focus-visible:outline-sky-600 ${
                  active
                    ? track === 'cpu'
                      ? 'border-sky-600 bg-white ring-1 ring-sky-600'
                      : 'border-emerald-700 bg-white ring-1 ring-emerald-700'
                    : 'border-slate-200 bg-white hover:border-slate-300'
                }`}
              >
                <div className="text-xs font-medium text-slate-500">
                  {PHASE_NAMES[stage.phase]}
                </div>
                <div className="mt-1.5 text-sm font-semibold text-slate-900 leading-snug">
                  {stage.title}
                </div>
                <div className="mt-2 font-mono text-[11px] text-slate-500 truncate">
                  {stage.llvmSubsystem}
                </div>
              </button>
            );
          })}
        </div>

        {/* Selected Stage Deep Inspector */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 rounded-xl border border-slate-200 bg-white p-6">
          <div className="lg:col-span-6 space-y-5">
            <div>
              <div className="flex items-center gap-2 text-xs font-medium text-slate-500">
                <span>{PHASE_NAMES[selectedStage.phase]}</span>
                <span aria-hidden="true">·</span>
                <span className="font-mono">{selectedStage.llvmSubsystem}</span>
              </div>
              <h3 className="mt-1 text-xl font-bold text-slate-900">
                {selectedStage.title}
              </h3>
              <p className="mt-2 text-sm text-slate-600 leading-relaxed">
                {selectedStage.summary}
              </p>
            </div>

            <div className="space-y-2">
              <div className="text-xs font-semibold text-slate-700">核心数据结构与类</div>
              <div className="text-xs font-mono text-slate-700 leading-relaxed">
                {selectedStage.keyDataStructures.join(' · ')}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 border-t border-slate-100 pt-4">
              <div
                className={`rounded-lg border p-4 ${
                  track === 'cpu'
                    ? 'border-sky-200 bg-sky-50/50'
                    : 'border-slate-200 bg-slate-50/60'
                }`}
              >
                <div className="text-xs font-semibold text-sky-800">
                  CPU 路线机制
                </div>
                <p className="mt-1.5 text-xs text-slate-700 leading-relaxed">
                  {selectedStage.cpuSpecifics}
                </p>
              </div>
              <div
                className={`rounded-lg border p-4 ${
                  track === 'gpu'
                    ? 'border-emerald-200 bg-emerald-50/50'
                    : 'border-slate-200 bg-slate-50/60'
                }`}
              >
                <div className="text-xs font-semibold text-emerald-800">
                  GPU 路线机制
                </div>
                <p className="mt-1.5 text-xs text-slate-700 leading-relaxed">
                  {selectedStage.gpuSpecifics}
                </p>
              </div>
            </div>

            <div className="border-t border-slate-100 pt-4">
              <div className="text-xs font-semibold text-slate-700">此阶段可做的工程开发</div>
              <ul className="mt-2 space-y-1.5 text-xs text-slate-600">
                {selectedStage.canDoHere.map((item, idx) => (
                  <li key={idx} className="flex items-start gap-2">
                    <span className="font-mono text-slate-400 tabular-nums">
                      0{idx + 1}.
                    </span>
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>

          {/* Right Pane: Before / After Representation at this Stage */}
          <div className="lg:col-span-6 flex flex-col gap-4">
            <div className="flex-1 rounded-lg border border-slate-800 bg-slate-900 p-4 text-slate-100 flex flex-col">
              <div className="flex items-center justify-between border-b border-slate-800 pb-2 text-xs text-slate-400">
                <span>输入表示 (Stage Input)</span>
                <span className="font-mono">IR / Source</span>
              </div>
              <pre className="mt-3 flex-1 overflow-x-auto text-xs leading-relaxed text-slate-200 code-scroll">
                <code>{selectedStage.sampleInput}</code>
              </pre>
            </div>

            <div className="flex-1 rounded-lg border border-slate-800 bg-slate-950 p-4 text-slate-100 flex flex-col">
              <div className="flex items-center justify-between border-b border-slate-800 pb-2 text-xs text-slate-400">
                <span>降级 / 转换输出 (Stage Output)</span>
                <span className="font-mono text-sky-400">Lowered Form</span>
              </div>
              <pre className="mt-3 flex-1 overflow-x-auto text-xs leading-relaxed text-emerald-300 code-scroll">
                <code>{selectedStage.sampleOutput}</code>
              </pre>
            </div>
          </div>
        </div>
      </section>

      {/* From-Scratch IR Construction Walkthrough */}
      <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-100 pb-4">
          <div>
            <h2 className="text-lg font-bold text-slate-900">
              从零构建 LLVM IR 的三步工程范式
            </h2>
            <p className="mt-1 text-sm text-slate-600">
              手写编译前端时如何用 C++ IRBuilder 生成合法模块，并交由 Mem2Reg 自动构建 SSA 形式
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('passes')}
            className="text-xs font-semibold text-sky-700 hover:underline whitespace-nowrap shrink-0"
          >
            查看 Pass 算法与 Target 接口详单 →
          </button>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="space-y-2">
            <div className="text-xs font-semibold text-slate-500">01. 初始化上下文与模块</div>
            <h3 className="text-sm font-semibold text-slate-900">
              LLVMContext + Module + IRBuilder
            </h3>
            <p className="text-xs text-slate-600 leading-relaxed">
              LLVMContext 持有类型与常量池（非线程共享），Module 代表单个翻译单元，IRBuilder 充当插入游标（SetInsertPoint）。
            </p>
            <pre className="mt-2 rounded-lg bg-slate-900 p-3 text-[11px] text-slate-200 overflow-x-auto code-scroll">
              <code>{`LLVMContext Ctx;\nauto M = std::make_unique<Module>("toy", Ctx);\nIRBuilder<> Builder(Ctx);\nauto *FT = FunctionType::get(\n  Builder.getInt32Ty(), {Builder.getInt32Ty()}, false);\nFunction *F = Function::Create(\n  FT, Function::ExternalLinkage, "foo", *M);`}</code>
            </pre>
          </div>

          <div className="space-y-2">
            <div className="text-xs font-semibold text-slate-500">02. 入口块 Alloca 策略</div>
            <h3 className="text-sm font-semibold text-slate-900">
              规避前端直接计算 Phi 节点
            </h3>
            <p className="text-xs text-slate-600 leading-relaxed">
              Clang 与 Kaleidoscope 均把所有可变局部变量放在 entry 块的 alloca 上，遇到赋值发射 CreateStore，读取发射 CreateLoad。
            </p>
            <pre className="mt-2 rounded-lg bg-slate-900 p-3 text-[11px] text-slate-200 overflow-x-auto code-scroll">
              <code>{`BasicBlock *Entry = BasicBlock::Create(Ctx, "entry", F);\nBuilder.SetInsertPoint(Entry);\nAllocaInst *Alloca = Builder.CreateAlloca(\n  Builder.getInt32Ty(), nullptr, "acc.addr");\nBuilder.CreateStore(Builder.getInt32(0), Alloca);\n// 后续基本块中直接 Load/Store，无需关心前驱版本`}</code>
            </pre>
          </div>

          <div className="space-y-2">
            <div className="text-xs font-semibold text-slate-500">03. 挂载 New Pass Manager 校验与提升</div>
            <h3 className="text-sm font-semibold text-slate-900">
              verifyFunction + PromotePass
            </h3>
            <p className="text-xs text-slate-600 leading-relaxed">
              构建完成后先调用 verifyFunction 检查类型与终结指令合法性，再通过 FunctionPassManager 运行 Mem2Reg 生成真正 SSA。
            </p>
            <pre className="mt-2 rounded-lg bg-slate-900 p-3 text-[11px] text-slate-200 overflow-x-auto code-scroll">
              <code>{`verifyFunction(*F, &errs());\nFunctionPassManager FPM;\nFPM.addPass(PromotePass());     // Mem2Reg\nFPM.addPass(InstCombinePass()); // 代数化简\nFPM.addPass(GVNPass());         // 冗余消除\nFPM.run(*F, FAM);`}</code>
            </pre>
          </div>
        </div>
      </section>

      {/* Deep-Dive Target Customization Topics */}
      <section className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-slate-200 pb-4">
          <div className="space-y-1">
            <div className="text-xs font-medium text-slate-500">
              后端底层核心机制 · Target 自定义扩展详解
            </div>
            <h2 className="text-xl font-bold text-slate-900">
              Builtin / Intrinsic、数据类型与 Layout、调度冒险、伪指令及 Combine 全拆解
            </h2>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('target-guide')}
            className="text-xs font-semibold text-sky-700 hover:underline whitespace-nowrap shrink-0"
          >
            前往从零搭建 Target 八步目录树 →
          </button>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Topic Selector List */}
          <aside className="lg:col-span-4 rounded-xl border border-slate-200 bg-white divide-y divide-slate-100 overflow-hidden">
            {TARGET_DEEP_DIVE_TOPICS.map((topic) => {
              const isSelected = topic.id === activeTopic.id;
              return (
                <button
                  key={topic.id}
                  type="button"
                  onClick={() => {
                    setSelectedTopicId(topic.id);
                    setSelectedCodeTabIdx(0);
                  }}
                  className={`w-full text-left p-4 transition-colors ${
                    isSelected ? 'bg-sky-50/70' : 'hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500">
                    <span className="font-mono font-semibold text-sky-700">
                      专题 {topic.indexLabel}
                    </span>
                    <span className="truncate">{topic.phaseTag}</span>
                  </div>
                  <div
                    className={`mt-1 text-sm font-semibold leading-snug ${
                      isSelected ? 'text-sky-900' : 'text-slate-900'
                    }`}
                  >
                    {topic.title}
                  </div>
                  <p className="mt-1 text-xs text-slate-600 line-clamp-2 leading-relaxed">
                    {topic.subtitle}
                  </p>
                </button>
              );
            })}
          </aside>

          {/* Topic Deep Specification */}
          <div className="lg:col-span-8 rounded-xl border border-slate-200 bg-white p-6 space-y-6">
            <div className="border-b border-slate-100 pb-4 space-y-2">
              <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                <span className="font-mono font-semibold text-sky-700">
                  专题 {activeTopic.indexLabel}
                </span>
                <span aria-hidden="true">·</span>
                <span>{activeTopic.phaseTag}</span>
              </div>
              <h3 className="text-xl font-bold text-slate-900">{activeTopic.title}</h3>
              <p className="text-sm text-slate-600 leading-relaxed">{activeTopic.overview}</p>
            </div>

            {/* Step-by-step Architecture Flow */}
            <div className="space-y-3">
              <h4 className="text-sm font-semibold text-slate-900">工程链路与关键模块交互</h4>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {activeTopic.architectureFlow.map((item, idx) => (
                  <div
                    key={idx}
                    className="rounded-lg border border-slate-200 bg-slate-50/60 p-3.5 space-y-1.5"
                  >
                    <div className="text-xs font-semibold text-slate-900">{item.step}</div>
                    <div className="font-mono text-[11px] text-sky-800 break-all">
                      {item.component}
                    </div>
                    <p className="text-xs text-slate-600 leading-relaxed">{item.detail}</p>
                  </div>
                ))}
              </div>
            </div>

            {/* Key Rules & Pitfalls */}
            <div className="space-y-3">
              <h4 className="text-sm font-semibold text-slate-900">核心规则与高频踩坑警告</h4>
              <div className="space-y-2.5">
                {activeTopic.keyRulesAndPitfalls.map((rule, idx) => (
                  <div
                    key={idx}
                    className={`rounded-lg border p-3.5 flex items-start gap-3 ${
                      rule.severity === 'critical'
                        ? 'border-amber-200 bg-amber-50/70'
                        : 'border-slate-200 bg-slate-50/60'
                    }`}
                  >
                    {rule.severity === 'critical' ? (
                      <AlertTriangle
                        className="h-4 w-4 text-amber-700 shrink-0 mt-0.5"
                        aria-hidden="true"
                      />
                    ) : (
                      <CheckCircle2
                        className="h-4 w-4 text-sky-700 shrink-0 mt-0.5"
                        aria-hidden="true"
                      />
                    )}
                    <div className="space-y-1">
                      <div className="text-xs font-semibold text-slate-900">
                        {rule.severity === 'critical' ? '关键约束：' : '工程建议：'}
                        {rule.title}
                      </div>
                      <p className="text-xs text-slate-700 leading-relaxed">
                        {rule.description}
                      </p>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Code Implementation Tabs */}
            <div className="space-y-3 pt-1">
              <div className="flex flex-wrap items-center gap-1.5">
                {activeTopic.codeTabs.map((tab, idx) => (
                  <button
                    key={tab.label}
                    type="button"
                    onClick={() => setSelectedCodeTabIdx(idx)}
                    className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                      selectedCodeTabIdx === idx
                        ? 'bg-slate-900 text-white'
                        : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              {activeCodeTab && (
                <div className="rounded-xl border border-slate-800 bg-slate-950 text-slate-100 overflow-hidden">
                  <div className="flex items-center justify-between border-b border-slate-800 bg-slate-900 px-4 py-2 text-xs">
                    <span className="font-mono text-sky-300">{activeCodeTab.filePath}</span>
                    <span className="text-slate-400">TableGen / C++ 源码模板</span>
                  </div>
                  <pre className="p-4 overflow-x-auto text-xs leading-relaxed text-slate-200 code-scroll">
                    <code>{activeCodeTab.code}</code>
                  </pre>
                </div>
              )}
            </div>
          </div>
        </div>
      </section>
    </div>
  );
};
