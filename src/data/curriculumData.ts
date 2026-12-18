import {
  PassSpec,
  PhaseCapabilityGroup,
  PipelineStageDetail,
  SandboxPreset,
  TargetDeepDiveTopic,
  TargetGuideStep,
} from '../types/llvm';

export const PIPELINE_STAGES: PipelineStageDetail[] = [
  {
    id: 'frontend-irgen',
    phase: 'frontend',
    title: '01. 前端降级与初始 IR 生成',
    llvmSubsystem: 'Clang CodeGen / llvm::IRBuilder',
    summary:
      '前端将源码解析为 AST 后，通过 IRBuilder 逐语句发射结构化、类型安全的 LLVM IR。为避免在前端直接处理复杂控制流合并，所有局部变量均先以 alloca 分配在栈上，形成“带内存槽位的伪 SSA”。',
    keyDataStructures: ['llvm::Module', 'llvm::Function', 'llvm::BasicBlock', 'llvm::IRBuilder<>', 'AllocaInst'],
    cpuSpecifics:
      '按 C/C++ ABI（如 SysV AMD64 或 RISC-V LP64D）将结构体参数拆分为标量或通过指针传递（byval / sret），普通栈变量置于 addrspace(0)。',
    gpuSpecifics:
      '识别 __global__ / __device__ 属性，为内核函数生成 ptx_kernel / amdgpu_kernel 调用约定；将 __shared__ 变量分配至 addrspace(3)，私有寄存器仍先用 addrspace(5) 或 alloca(0) 并配合 InferAddressSpaces 推导。',
    canDoHere: [
      '插入源码级诊断、自定义 pragma 属性与语言扩展',
      '构建领域特定语言 (DSL) 前端并直接对接 IRBuilder',
      '生成 Clang AST 插件执行静态规则检查或插桩',
    ],
    sampleInput: `int sum_if(int n, int flag) {\n  int acc = 0;\n  if (flag > 0) acc = n + 4;\n  else acc = n * 2;\n  return acc;\n}`,
    sampleOutput: `define i32 @sum_if(i32 %n, i32 %flag) {\nentry:\n  %acc.addr = alloca i32, align 4\n  store i32 0, ptr %acc.addr\n  %cmp = icmp sgt i32 %flag, 0\n  br i1 %cmp, label %if.then, label %if.else\n...\n}`,
  },
  {
    id: 'middle-ssa',
    phase: 'middleend',
    title: '02. SSA 构造与标量规范化',
    llvmSubsystem: 'Mem2Reg / InstCombine / SimplifyCFG',
    summary:
      '中端入口首先执行 Mem2Reg（PromoteMemoryToRegister），利用支配树和迭代支配边界（IDF）将无地址逃逸的 alloca 提升为纯 SSA 虚拟寄存器并插入 Phi 节点，随后通过 InstCombine 将 IR 规约为标准规范形式。',
    keyDataStructures: ['DominatorTree', 'DominanceFrontier', 'PHINode', 'InstCombineWorklist'],
    cpuSpecifics:
      'InstCombine 依据 TargetTransformInfo::getInstructionCost 决定是否将多条标量指令折叠为目标支持的位操作（如 bswap、ctpop）或带偏移访存。',
    gpuSpecifics:
      'Eliminate alloca 对 GPU 极其关键：若标量未能提升为 SSA 寄存器，后端可能将其降级至极慢的 Local Memory（私有显存）。同时 InferAddressSpaces 会消除冗余 addrspacecast。',
    canDoHere: [
      '编写基于 New Pass Manager 的 FunctionPass 执行标量分析',
      '利用 PatternMatch.h 快速匹配并替换特定计算子图',
      '在 SSA 形式下零成本构建 Def-Use 链数据流分析',
    ],
    sampleInput: `%acc.addr = alloca i32\nstore i32 0, ptr %acc.addr\n...\n%v = load i32, ptr %acc.addr\nret i32 %v`,
    sampleOutput: `if.end:\n  %acc.0 = phi i32 [ %add, %if.then ], [ %shl, %if.else ]\n  ret i32 %acc.0 ; 已消除所有栈内存读写，mul x,2 被强度削弱为 shl x,1`,
  },
  {
    id: 'middle-arch',
    phase: 'middleend',
    title: '03. 循环优化、向量化与 SIMT 特化',
    llvmSubsystem: 'LICM / LoopVectorize / DivergenceAnalysis',
    summary:
      '此阶段开始产生显著的架构分叉：CPU 路线聚焦于循环不变量外提 (LICM) 与 SIMD 自动向量化 (LoopVectorize)；GPU 路线则运行发散分析 (UniformityAnalysis) 与控制流结构化 (StructurizeCFG) 以适配 SIMT 硬件掩码执行。',
    keyDataStructures: ['LoopInfo', 'ScalarEvolution (SCEV)', 'TargetTransformInfo (TTI)', 'UniformityInfo'],
    cpuSpecifics:
      'LoopVectorize 查询 TTI::getRegisterBitWidth()（如 AVX2 为 256 位，RVV 为可变向量长度）和 getVectorInstrCost()，计算最优 Vectorization Factor (VF) 与 Interleave Count。',
    gpuSpecifics:
      'TTI::hasBranchDivergence() 返回 true。编译器追踪 threadIdx.x 等发散源：Uniform 值可走标量单元 (SGPR)，Divergent 分支经 StructurizeCFG 变为串行化的单入口单出口掩码块。',
    canDoHere: [
      '编写 LoopPass 实现循环分块 (Tiling)、展开或自定义不变量外提',
      '通过覆写 TargetTransformInfo 精准引导向量化成本模型',
      '针对 GPU 内核插入内存合并 (Coalescing) 或 Shared Memory 缓存优化',
    ],
    sampleInput: `for (int i = 0; i < n; i++) {\n  out[i] = a[i] + (k * 4);\n}`,
    sampleOutput: `; CPU 路线: k*4 外提至 preheader，循环体向量化为 <4 x i32>\n%vec.add = add <4 x i32> %vec.load, %splat.k4\n; GPU 路线: 若条件含 tid.x，StructurizeCFG 生成掩码控制流`,
  },
  {
    id: 'backend-isel',
    phase: 'backend',
    title: '04. 指令选择与类型/操作合法化',
    llvmSubsystem: 'SelectionDAGISel / GlobalISel / TargetLowering',
    summary:
      '进入后端后，Target-independent IR 被转换为目标相关的 DAG 节点（SDNode）或通用机器指令（gMIR）。由于硬件仅支持特定位宽与指令，需依次经历 Type Legalization 与 Operation Legalization，最终匹配为 Target Opcode。',
    keyDataStructures: ['SelectionDAG', 'SDNode', 'EVT / MVT', 'TargetLowering', 'TableGen Pattern'],
    cpuSpecifics:
      '例如在 32 位 RISC-V 上将 i64 加法拆分为 add + sltu + add；利用 TargetLowering::isLegalAddressingMode 将 GEP 折叠进基址+偏移寻址模式 lw rd, imm(rs1)。',
    gpuSpecifics:
      'AMDGPU 需在指令选择前区分 Uniform（选择 S_ADD_I32 标量指令）与 Divergent（选择 V_ADD_U32 向量指令）；将 addrspace(3) 映射为专用 Shared/LDS 指令。',
    canDoHere: [
      '在 .td 文件中编写 TableGen DAG Pattern 匹配新硬件指令',
      '覆写 TargetLowering::LowerOperation() 自定义扩展指令/Intrinsic 展开',
      '实现自定义调用约定 (CallingConv.td) 与参数寄存器分配规则',
    ],
    sampleInput: `%idx = add i32 %base, 16\n%ptr = inttoptr i32 %idx to ptr\n%val = load i32, ptr %ptr`,
    sampleOutput: `; SelectionDAG 匹配后生成目标机器指令 (MachineInstr)\n%1:gpr = LW %0:gpr, 16  ; 寻址折叠完成`,
  },
  {
    id: 'backend-ra',
    phase: 'backend',
    title: '05. 指令调度、寄存器分配与栈帧消解',
    llvmSubsystem: 'MachineScheduler / RegAllocGreedy / TargetFrameLowering',
    summary:
      '虚拟寄存器（数量无限）必须映射到数量有限的物理寄存器。在分配前先执行 Pre-RA 调度隐藏访存延迟，随后 RegAllocGreedy 基于活跃区间 (LiveIntervals) 和溢出代价完成染色或栈溢写，最后由 PrologueEpilogueInserter 消解栈帧索引。',
    keyDataStructures: ['MachineFunction', 'LiveIntervals', 'VirtRegMap', 'TargetRegisterInfo', 'TargetFrameLowering'],
    cpuSpecifics:
      '优先最大化指令级并行度 (ILP)，尽量将热变量保留在 Caller-saved / Callee-saved 寄存器中；溢出代价过高时插入 Spill/Reload 栈指令。',
    gpuSpecifics:
      'GPU 物理寄存器池庞大但需在所有活跃 Wavefront/Warp 间共享！RegAlloc 必须以 Occupancy（并发驻留线程束数量）为约束上限，过多使用 VGPR 会导致算力骤降。',
    canDoHere: [
      '覆写 TargetInstrInfo::copyPhysReg() 处理特殊物理寄存器拷贝',
      '覆写 TargetFrameLowering::emitPrologue/Epilogue 控制函数栈帧布局',
      '自定义 MachineSchedStrategy 针对特定微架构流水线重排指令',
    ],
    sampleInput: `%vreg0 = ADD %vreg1, %vreg2\n%vreg3 = MUL %vreg0, 3\nRET %vreg3`,
    sampleOutput: `addi sp, sp, -16\nsw   ra, 12(sp)\nadd  t0, a0, a1\nmul  a0, t0, t1\nlw   ra, 12(sp)\naddi sp, sp, 16\nret`,
  },
  {
    id: 'backend-mc',
    phase: 'backend',
    title: '06. MC 层降级与机器码发射',
    llvmSubsystem: 'MCInstLower / AsmPrinter / MCCodeEmitter / ELFObjectWriter',
    summary:
      'MachineInstr 脱离编译优化上下文，降级为纯描述机器指令编码与汇编语法的 MCInst。通过 AsmPrinter 输出人类可读汇编，或经 MCCodeEmitter 编码为二进制字节流并生成重定位信息，最终写入 ELF/Mach-O/PTX 目标文件。',
    keyDataStructures: ['MCInst', 'MCStreamer', 'MCCodeEmitter', 'MCAsmBackend', 'MCObjectWriter'],
    cpuSpecifics:
      '根据指令格式（如 RISC-V R-type/I-type/B-type）编码 opcode、funct3、rd、rs1、imm 字段，并为跨文件符号调用生成 Fixup 与 ELF Relocation。',
    gpuSpecifics:
      'NVPTX 主要通过 AsmPrinter 直接输出文本态 PTX 汇编交由驱动 JIT 编译；AMDGPU 则由 MCCodeEmitter 直接发射遵循 HSA ABI 的 ELF 二进制机器码（包含 Kernel Descriptor 元数据）。',
    canDoHere: [
      '在 MCCodeEmitter 中实现自定义二进制指令位域编码函数',
      '实现 MCAsmParser 支持自定义汇编助记符与伪指令扩展',
      '对接 ORC JIT 实现运行时动态生成并执行本地机器码',
    ],
    sampleInput: `ADDI a0, a0, 4`,
    sampleOutput: `00450513  ; RISC-V 32-bit 小端编码: imm=4, rs1=x10(a0), funct3=0, rd=x10(a0), op=0x13`,
  },
];

export const PASS_CATALOG: PassSpec[] = [
  {
    id: 'mem2reg',
    name: 'PromoteMemoryToRegister (Mem2Reg)',
    cliFlag: '-passes=mem2reg',
    category: 'ir-ssa',
    phaseLabel: '中端入口 · SSA 构造',
    summary: '将仅在函数内进行标量读写的栈槽（alloca）提升为纯 SSA 虚拟寄存器，并在控制流汇合点按需插入 Phi 节点。',
    coreIdea:
      '基于 Cytron 等人的支配边界（Dominance Frontier）经典算法：首先判断 alloca 地址是否逃逸（即是否用于非 load/store 指令），然后仅在被定值块（Def Blocks）的迭代支配边界（IDF）上放置 Phi 节点，最后沿支配树做一次 DFS 遍历完成栈式版本重命名。',
    algorithmSteps: [
      '扫描入口基本块中的 AllocaInst，过滤掉存在地址逃逸（作为参数传递、GEP 偏移或 volatile 访问）的槽位。',
      '构建当前函数的支配树 (DominatorTree) 并计算每个基本块的支配边界 (Dominance Frontier)。',
      '收集所有向该 alloca 写入 (StoreInst) 的基本块集合 Defs，迭代计算其支配边界闭包 IDF(Defs)，在这些汇合块头部插入空 PHINode。',
      '沿支配树执行先序 DFS 重命名：维护每个变量的“当前活跃 SSA 值栈”，遇到 Store 压入新值，遇到 Load 直接将其所有使用替换为栈顶值，离开子树时弹栈恢复。',
    ],
    complexity: '近似线性时间 O(E + V · α(V))，其中构建精确 IDF 在实际 CFG 中接近 O(N)',
    preserves: ['DominatorTree', 'LoopInfo', 'CFGStructure'],
    invalidates: ['AliasAnalysis (栈槽消除后需更新)'],
    targetHooks: [
      {
        className: 'TargetMachine / DataLayout',
        methodSignature: 'bool isAllocaPromotable(const AllocaInst *AI)',
        purpose: 'Mem2Reg 本身几乎完全目标无关，仅依赖 DataLayout 对指针和类型的大小/对齐检查，以及指令是否带 volatile 属性。',
        cpuOverride: '默认全部标量 alloca(addrspace(0)) 均可提升；若变量通过地址传给内联汇编则保留在栈上。',
        gpuOverride: '对 GPU 至关重要：AMDGPU/NVPTX 的 alloca 默认位于私有局部空间，SROA/Mem2Reg 成功提升后可避免极昂贵的 Local Memory 访问。',
      },
    ],
    beforeIR: `entry:\n  %x = alloca i32, align 4\n  br i1 %cond, label %then, label %else\nthen:\n  store i32 10, ptr %x\n  br label %merge\nelse:\n  store i32 20, ptr %x\n  br label %merge\nmerge:\n  %v = load i32, ptr %x\n  ret i32 %v`,
    afterIR: `entry:\n  br i1 %cond, label %then, label %else\nthen:\n  br label %merge\nelse:\n  br label %merge\nmerge:\n  %x.0 = phi i32 [ 10, %then ], [ 20, %else ]\n  ret i32 %x.0`,
    cppSkeleton: `// llvm/lib/Transforms/Utils/PromoteMemoryToRegister.cpp\nPreservedAnalyses PromotePass::run(Function &F, FunctionAnalysisManager &AM) {\n  auto &DT = AM.getResult<DominatorTreeAnalysis>(F);\n  auto &AC = AM.getResult<AssumptionAnalysis>(F);\n  if (!promoteMemoryToRegister(Allocas, DT, &AC))\n    return PreservedAnalyses::all();\n  PreservedAnalyses PA;\n  PA.preserveSet<CFGAnalyses>();\n  return PA;\n}`,
  },
  {
    id: 'instcombine',
    name: 'InstCombine (指令合并与规范化)',
    cliFlag: '-passes=instcombine',
    category: 'scalar-opt',
    phaseLabel: '中端核心 · 窥孔优化',
    summary: '采用工作表驱动的窥孔重写引擎，合并冗余指令、折叠常量表达式、执行强度削弱，并将 IR 统一为规范形式供后续 Pass 识别。',
    coreIdea:
      '利用 SSA 的 Def-Use 链，将函数中的所有指令压入 Worklist。每次弹出一条指令，通过 PatternMatch 匹配上百种代数恒等式、位域简化和类型转换消除规则；一旦某条指令被改写，立即把它的使用者和前驱操作数重新入队直到不动点。',
    algorithmSteps: [
      '初始化 InstCombineWorklist，按逆后序 (RPO) 将所有指令加入工作表。',
      '通过 InstVisitor 分派至具体指令处理函数（如 visitAdd、visitMul、visitICmp）。',
      '应用代数规则：x + 0 -> x，x * 2^k -> shl x, k，(x & C1) & C2 -> x & (C1 & C2)。',
      '利用 KnownBits 分析推导操作数必定为 0 或 1 的比特位，消除不可能改变结果的掩码或分支比较。',
    ],
    complexity: '受最大迭代深度限制的近线性复杂度 O(N)',
    preserves: ['CFGAnalyses'],
    invalidates: ['ScalarEvolution', 'LoopInfo (部分情况)'],
    targetHooks: [
      {
        className: 'TargetTransformInfo (TTI)',
        methodSignature: 'InstructionCost getInstructionCost(const User *U, ArrayRef<const Value *> Operands, TargetCostKind CostKind)',
        purpose: '判断某些高成本重写（如把多个标量位运算合并为单一 Intrinsic，或展开复杂指令）在目标硬件上是否划算。',
        cpuOverride: 'x86/ARM 可返回较低成本允许将移位掩码折叠为 BEXTR/PEXT 或 LEA 组合指令。',
        gpuOverride: '在 AMDGPU 上查询 isSourceOfDivergence 或避免将 32 位运算提升为 64 位（GPU 上 64 位整数吞吐量显著低于 32 位）。',
      },
      {
        className: 'TargetTransformInfo (TTI)',
        methodSignature: 'bool hasDivRemOp(Type *DataType, bool IsSigned)',
        purpose: '查询硬件是否原生支持单条指令同时返回商和余数（如 x86 IDIV），决定是否将相邻 sdiv 与 srem 合并。',
        cpuOverride: 'x86 返回 true（合并为单次 idiv）；基础 RISC-V 若无相关融合指令则返回 false。',
        gpuOverride: 'GPU 通常无硬件整数除法指令（需展开为数十条浮点倒数牛顿迭代序列），返回 false 以拆分为高精度近似序列。',
      },
    ],
    beforeIR: `define i32 @calc(i32 %x) {\n  %a = add i32 %x, 0\n  %b = mul i32 %a, 8\n  %c = sub i32 %b, %b\n  %d = add i32 %b, %c\n  ret i32 %d\n}`,
    afterIR: `define i32 @calc(i32 %x) {\n  %b = shl i32 %x, 3 ; mul * 8 强度削弱为左移 3 位\n  ret i32 %b\n}`,
    cppSkeleton: `// 使用 PatternMatch.h 快速重写模式\nValue *X;\nif (match(&I, m_Mul(m_Value(X), m_Power2(C)))) {\n  unsigned Shift = C->getValue().exactLogBase2();\n  return BinaryOperator::CreateShl(X, ConstantInt::get(Ty, Shift));\n}`,
  },
  {
    id: 'sccp',
    name: 'SCCP (稀疏条件常量传播)',
    cliFlag: '-passes=ipsccp',
    category: 'scalar-opt',
    phaseLabel: '中端核心 · 数据流格求解',
    summary: '在单一稀疏格（Lattice）框架中同时完成常量传播与不可达分支裁剪，精确度远超单纯的常量折叠。',
    coreIdea:
      '为每个 SSA 值赋予格状态：{Top(未定义) < Constant(确定常量) < Overdefined(非常量)}，同时维护基本块边的可达性标记。只有被标记为可达的入边才会参与 Phi 节点的格交汇（Meet）运算，从而打破循环中假想分支带来的保守估计。',
    algorithmSteps: [
      '初始化入口块为可执行（Executable），所有指令值状态为 Top（即尚未发现定值）。',
      '维护两个工作表：CFGWorklist（新可达的基本块边）和 SSAWorklist（状态降级的指令）。',
      '访问 Phi 节点时，仅对来自 Executable 边的值做 Meet：Constant(c) ⊓ Constant(c) = Constant(c)；若出现不同常量则降为 Overdefined。',
      '遇到条件分支 br i1 %cond：若 %cond 为 Constant(1)，仅将 True 边加入 CFGWorklist；遍历完成后直接删除未标记为可达的死基本块。',
    ],
    complexity: 'O(E + V)，每个 SSA 值在格上最多下降 2 次',
    preserves: ['无（修改 CFG 需重算支配树）'],
    invalidates: ['DominatorTree', 'LoopInfo', 'CFGAnalyses'],
    targetHooks: [
      {
        className: 'TargetLibraryInfo (TLI)',
        methodSignature: 'bool has(LibFunc F) const',
        purpose: '在常量折叠数学库函数调用（如 sqrt(4.0)、sin(0.0)）前，检查目标平台标准库是否提供该语义一致的内置函数。',
        cpuOverride: 'glibc / musl 目标启用完整 LibFunc 常量折叠与幂次化简。',
        gpuOverride: 'GPU 内核无宿主 C 标准库概念，TLI 禁用宿主 malloc/printf 等 LibFunc，仅允许内建数学 Intrinsic 常量折叠。',
      },
    ],
    beforeIR: `entry:\n  %x = add i32 2, 3\n  %cmp = icmp eq i32 %x, 5\n  br i1 %cmp, label %hot, label %dead\nhot:\n  br label %exit\ndead:\n  %bad = mul i32 %n, 99\n  br label %exit\nexit:\n  %res = phi i32 [ 100, %hot ], [ %bad, %dead ]\n  ret i32 %res`,
    afterIR: `entry:\n  br label %hot\nhot:\n  br label %exit\nexit:\n  ret i32 100 ; dead 块被彻底剪除，Phi 退化为常量`,
    cppSkeleton: `// 格状态定义 (ValueLatticeElement)\n// Unknown -> Constant -> ConstantRange -> Overdefined\nvoid SCCPSolver::visitPHINode(PHINode &PN) {\n  for (unsigned i = 0; i < PN.getNumIncomingValues(); ++i) {\n    if (!isEdgeFeasible(PN.getIncomingBlock(i), PN.getParent()))\n      continue; // 关键：忽略不可达边！\n    mergeInValue(PNState, getValueState(PN.getIncomingValue(i)));\n  }\n}`,
  },
  {
    id: 'gvn',
    name: 'GVN (全局值编号与冗余消除)',
    cliFlag: '-passes=gvn',
    category: 'scalar-opt',
    phaseLabel: '中端核心 · 等价类消除',
    summary: '跨基本块为相同计算赋以统一的 Value Number，消除支配路径上的冗余计算与冗余内存 Load。',
    coreIdea:
      '不仅比较指令字面操作数，还对可交换运算（add/mul）规范化编号顺序，并结合 MemoryDependenceAnalysis (MemDep) 判断两次 Load 之间是否存在可能修改内存的 Store 或 Call（Clobber），从而实现安全的 Load Elimination。',
    algorithmSteps: [
      '按逆后序 (RPO) 遍历基本块以保证支配节点先于被支配节点访问。',
      '对每条纯算术/比较指令，将其操作码与操作数的 ValueNumber 组成 Expression Key，在哈希表中查找是否已存在等价编号。',
      '若支配块中已存在相同 ValueNumber 的指令，则将当前指令的所有使用直接替换为先前的 SSA 领导者 (Leader)。',
      '对于 LoadInst，调用 MemDep 查询最近依赖指令：若发现前序同地址的 Store 或 Load 且无别名冲突写入，则直接转发寄存器值（Store-to-Load Forwarding）。',
    ],
    complexity: '计算编号 O(N)，含 MemDep 查询最坏情况为 O(N · M)（受查询阈值限制）',
    preserves: ['DominatorTree', 'CFGAnalyses'],
    invalidates: ['MemorySSA (若未显式更新)'],
    targetHooks: [
      {
        className: 'TargetTransformInfo (TTI)',
        methodSignature: 'unsigned getMaxNumArgs() / bool isLSRCostLess(...)',
        purpose: '虽以平台无关为主，但 GVN 会考虑跨基本块延长值生命周期带来的寄存器压力，部分场景下避免跨大循环冗余合并。',
        cpuOverride: 'CPU 缓存与物理寄存器相对固定，默认激进消除重复内存 Load。',
        gpuOverride: '在 GPU 上盲目扩大跨越长区域的 Leader 生命周期会显著增加 VGPR 占用并降低 Occupancy，常需配合 Sink Pass 或 NewGVN 控制压力。',
      },
    ],
    beforeIR: `entry:\n  %a = add i32 %x, %y\n  %b = mul i32 %a, 4\n  br i1 %cond, label %L1, label %L2\nL1:\n  %c = add i32 %y, %x ; 交换律等价\n  %d = mul i32 %c, 4\n  ret i32 %d`,
    afterIR: `entry:\n  %a = add i32 %x, %y\n  %b = mul i32 %a, 4\n  br i1 %cond, label %L1, label %L2\nL1:\n  ret i32 %b ; 直接复用支配块中的 %b，消除冗余加法与乘法`,
    cppSkeleton: `// GVN::processInstruction\nuint32_t ValNo = VN.lookupOrAdd(&I);\nValue *Leader = findLeader(CurrentBlock, ValNo);\nif (Leader && DT.dominates(Leader, &I)) {\n  I.replaceAllUsesWith(Leader);\n  markInstructionForDeletion(&I);\n}`,
  },
  {
    id: 'licm',
    name: 'LICM (循环不变量外提与标量提升)',
    cliFlag: '-passes=licm',
    category: 'loop-vec',
    phaseLabel: '循环优化 · 频率降维',
    summary: '将循环体内每次迭代结果完全相同的纯计算或无冲突访存外提至 Loop Preheader，将执行频率从 O(N) 降为 O(1)。',
    coreIdea:
      '依靠 LoopInfo 识别自然循环及其唯一前置块 (Preheader)，同时借助 AliasAnalysis / MemorySSA 判断循环内是否存在写别名冲突；同时还需验证安全投机性 (isSafeToSpeculativelyExecute)，防止把可能除以零或空指针解引用的指令外提到未执行的循环之前。',
    algorithmSteps: [
      '由内向外遍历循环嵌套树（LoopNest Bottom-Up），确保内层循环的不变量能逐级外提至最外层。',
      '判断指令 I 的所有操作数是否均为常量或定义在当前循环体之外（LoopInvariant）。',
      '验证安全性：指令必须保证支配所有循环出口（GuaranteedToExecute），或者本身绝无异常副作用（如普通整数 add/mul）。',
      '对于循环内的固定地址 Load/Store，若循环中无其它别名修改，LICM 甚至可将其提升为循环外的单次 Load + 循环内纯寄存器操作 + 出口 Store（Scalar Promotion）。',
    ],
    complexity: 'O(I · D)，其中 I 为循环内指令数，D 为内存别名依赖检查成本',
    preserves: ['DominatorTree', 'LoopInfo', 'ScalarEvolution'],
    invalidates: ['无（若已保持 LCSSA 与 Preheader 形式）'],
    targetHooks: [
      {
        className: 'TargetTransformInfo (TTI)',
        methodSignature: 'unsigned getNumberOfRegisters(unsigned ClassID) const',
        purpose: '控制寄存器压力上限：外提过多不变量会拉长其活跃区间，导致循环体内出现 Register Spill。',
        cpuOverride: 'RISC-V / x86-64 有 16~32 个 GPR，适度外提常量与基址偏移计算通常正收益极大。',
        gpuOverride: 'GPU 若将过多循环外计算的常量基址外提并长期驻留 VGPR，会导致线程块 Occupancy 下降；Uniform 不变量应引导至 SGPR（仅占 1 份标量寄存器）。',
      },
    ],
    beforeIR: `loop:\n  %i = phi i32 [ 0, %preheader ], [ %inc, %loop ]\n  %inv = mul i32 %scale, 10 ; 不依赖 %i\n  %val = add i32 %i, %inv\n  ...\n  br i1 %cond, label %loop, label %exit`,
    afterIR: `preheader:\n  %inv = mul i32 %scale, 10 ; 外提至循环外部，仅执行一次\n  br label %loop\nloop:\n  %i = phi i32 [ 0, %preheader ], [ %inc, %loop ]\n  %val = add i32 %i, %inv`,
    cppSkeleton: `// llvm/lib/Transforms/Scalar/LICM.cpp\nbool llvm::hoistRegion(DomTreeNode *N, AliasAnalysis *AA, LoopInfo *LI, ...) {\n  if (L->hasLoopInvariantOperands(&I) && canSinkOrHoistInst(I, AA, ...) &&\n      isSafeToExecuteUnconditionally(I, DT, L, SafetyInfo))\n    hoist(I, Preheader);\n}`,
  },
  {
    id: 'loop-vectorize',
    name: 'LoopVectorize (自动向量化引擎)',
    cliFlag: '-passes=loop-vectorize',
    category: 'loop-vec',
    phaseLabel: '循环优化 · SIMD 并行',
    summary: '将标量循环转换为定长或可伸缩向量指令（<4 x float> / <vscale x 4 x i32>），充分发挥 CPU SIMD 单元吞吐力。',
    coreIdea:
      '分为三步走：(1) 合法性检查（LoopVectorizationLegality）：利用 SCEV 与 LoopAccessAnalysis 检查跨迭代依赖与访存步长；(2) VPlan 成本建模：询问 TargetTransformInfo 计算不同 Vectorization Factor (VF) 的吞吐收益；(3) 代码生成：生成向量化主循环 + 运行时指针别名检查 + 标量收尾循环 (Epilogue)。',
    algorithmSteps: [
      '利用 ScalarEvolution 验证循环边界可计算且诱导变量 (Induction Variable) 步长为常量。',
      '通过 LoopAccessAnalysis 检查数组指针是否可能发生写后读 (RAW) 依赖；若编译期不确定，生成运行时边界重叠检查分支。',
      '构造 VPlan 候选计划，遍历 VF ∈ {2, 4, 8, 16} 调用 TTI 计算每条指令的向量代价与归约 (Reduction) 代价，选取吞吐性价比最高的 VF。',
      '将标量算子拓宽为 VectorType，连续访存转为宽 Load/Store，非连续跨步访存则转为 Gather/Scatter 或标量化序列。',
    ],
    complexity: '依赖 SCEV 复杂度及候选 VF 数量，通常 O(N · log(MaxVF))',
    preserves: ['DominatorTree', 'LoopInfo'],
    invalidates: ['ScalarEvolution (循环结构已重构)'],
    targetHooks: [
      {
        className: 'TargetTransformInfo (TTI)',
        methodSignature: 'TypeSize getRegisterBitWidth(TargetTransformInfo::RegisterKind K) const',
        purpose: '告知向量化器硬件向量寄存器的物理宽度，直接决定最大合法 VF。',
        cpuOverride: 'SSE 返回 128 位，AVX2 返回 256 位，AVX-512 返回 512 位，RISC-V V 扩展返回可伸缩向量宽度 (vscale)。',
        gpuOverride: 'GPU 采用跨线程的 SIMT 并行而非单线程超宽 SIMD，通常仅针对 half2/float4 等紧凑访存做小宽度向量化（如 128-bit Load Coalescing）。',
      },
      {
        className: 'TargetTransformInfo (TTI)',
        methodSignature: 'InstructionCost getVectorInstrCost(...) / getGatherScatterOpCost(...)',
        purpose: '精确建模 shuffle、向量插入/提取及非连续 Gather/Scatter 的硬件代价。',
        cpuOverride: '若 CPU 支持硬件 Gather（如 AVX2 vpgatherdd）则给较低代价；否则给高惩罚代价劝退盲目向量化。',
        gpuOverride: 'AMDGPU/NVPTX 通常不开启传统单线程宽向量化（hasBranchDivergence + 向量寄存器膨胀会严重破坏 Occupancy）。',
      },
    ],
    beforeIR: `vector.body:\n  %idx = phi i64 [ 0, %entry ], [ %next, %vector.body ]\n  %p = getelementptr float, ptr %A, i64 %idx\n  %v = load float, ptr %p\n  %add = fadd float %v, 1.0`,
    afterIR: `vector.body:\n  %idx = phi i64 [ 0, %entry ], [ %next, %vector.body ]\n  %p = getelementptr float, ptr %A, i64 %idx\n  %vec.v = load <4 x float>, ptr %p\n  %vec.add = fadd <4 x float> %vec.v, <float 1.0, float 1.0, float 1.0, float 1.0>`,
    cppSkeleton: `// LoopVectorizationCostModel::selectVectorizationFactor\nfor (ElementCount VF = ElementCount::getFixed(2); VF <= MaxVF; VF *= 2) {\n  InstructionCost Cost = expectedCost(VF);\n  if (Cost < BestCost) { BestCost = Cost; ChosenVF = VF; }\n}`,
  },
  {
    id: 'slp-vectorizer',
    name: 'SLPVectorizer (超字级并行向量化)',
    cliFlag: '-passes=slp-vectorizer',
    category: 'loop-vec',
    phaseLabel: '基本块级 SIMD 打包 · 水平归约',
    summary: '在无循环的直线代码 (Straight-line Code) 中自底向上发现同构标量操作或连续字节访存归约树，将其合并为定长 SIMD 向量指令。',
    coreIdea:
      '不同于 LoopVectorize 跨循环迭代并行，SLP (Superword-Level Parallelism) 在单个基本块内以连续内存 Store 或水平归约树 (Horizontal Reduction) 为种子，构建同构操作树 (BoUpSLP)，向 TTI 询问向量化净收益 (ScalarCost - VectorCost - Extract/InsertOverhead > 0) 后，用 <N x T> 向量指令替换整棵标量依赖树。',
    algorithmSteps: [
      '种子收集：扫描基本块内相邻偏移的连续 Store 序列（如 out[0..3]）或可结合归约树（add / or / xor 等）。',
      '构建同构树 (BoUpSLP::buildTree)：沿着 Def-Use 链向上追踪操作码与类型一致的同构节点，检查各路操作数是否满足连续内存加载、常量拼装或可广播标量。',
      '基于 TargetTransformInfo (TTI) 计算 VectorCost vs ScalarCost，若净收益大于阈值则触发向量化替换。',
      '生成连续宽 load <N x T>、向量扩展/移位、或 @llvm.vector.reduce.<op> 水平归约内在函数，并清理死标量指令。',
    ],
    complexity: '受最大树深度 (MaxRecursionDepth) 与单束宽度限制，通常近似 O(N)',
    preserves: ['DominatorTree', 'LoopInfo'],
    invalidates: ['ScalarEvolution (局部指令重写)'],
    targetHooks: [
      {
        className: 'TargetTransformInfo (TTI)',
        methodSignature: 'unsigned getMinVectorRegisterBitWidth() / getMaximumVF(...)',
        purpose: '控制 SLP 允许打包的最小和最大向量位宽（如 32-bit 4x8b 到 256-bit AVX2）。',
        cpuOverride: 'x86 SSE/AVX2 与 ARM NEON / RISC-V V 支持 <4 x i8>、<4 x i32> 等原生 SIMD 打包与水平归约。',
        gpuOverride: 'NVPTX/AMDGPU 侧重向量内存合并（如 ld.global.v4），对于小位宽归约通常拆回标量或交由字节合并优化处理。',
      },
      {
        className: 'TargetTransformInfo (TTI)',
        methodSignature: 'InstructionCost getArithmeticReductionCost(unsigned Opcode, VectorType *ValTy, ...)',
        purpose: '评估 @llvm.vector.reduce.or / add 等水平归约操作在目标硬件上的 Shuffle + 归约树开销。',
        cpuOverride: 'RISC-V V 支持 vredor.vs 单指令归约，x86 需多步 pshufd + por；代价差异直接影响是否打包。',
        gpuOverride: '单线程内部水平归约无独立硬件向量单元时，代价偏高或仅用于合并连续 Load。',
      },
    ],
    beforeIR: `%b0 = load i8, ptr %p0\n%z0 = zext i8 %b0 to i32\n%b1 = load i8, ptr %p1\n%z1 = zext i8 %b1 to i32\n%s1 = shl i32 %z1, 8\n%r1 = or i32 %z0, %s1`,
    afterIR: `%v.ld = load <4 x i8>, ptr %p0, align 1\n%v.ext = zext <4 x i8> %v.ld to <4 x i32>\n%v.shl = shl <4 x i32> %v.ext, <i32 0, i32 8, i32 16, i32 24>\n%res = call i32 @llvm.vector.reduce.or.v4i32(<4 x i32> %v.shl)`,
    cppSkeleton: `// llvm/lib/Transforms/Vectorize/SLPVectorizer.cpp\nBoUpSLP R(&F, ...);\nif (R.isTreeTinyAndNotBeneficial()) return false;\nInstructionCost Cost = R.getTreeCost();\nif (Cost < 0) R.vectorizeTree();`,
  },
  {
    id: 'inliner',
    name: 'Inliner (函数内联与成本模型)',
    cliFlag: '-passes=inliner',
    category: 'scalar-opt',
    phaseLabel: '过程间优化 · CGSCC',
    summary: '沿着调用图强连通分量 (CGSCC) 自底向上将小函数或热调用点直接展开到调用者体内，消除调用开销并释放跨函数优化空间。',
    coreIdea:
      '作为中端最重要的“使能优化 (Enabler Pass)”，内联本身不仅消除参数压栈、跳转开销，更重要的是让常量实参直接暴露给被调函数，从而级联触发 SCCP、InstCombine 和 SROA。通过 InlineCostAnalyzer 结合静态代码膨胀预算与 Profile 热点权重做出决策。',
    algorithmSteps: [
      '构建 LazyCallGraph，按强连通分量 (SCC) 逆拓扑序（先被调用者后调用者）遍历函数。',
      '遍历 CallBase 指令，模拟参数常量绑定后的简化结果（InlineCost::analyzeCall），估算节省的指令数与增加的 Code Size。',
      '对比估算 Cost 与 Threshold（受 -O2/-O3/-Os 以及 TTI 架构倍率影响）。',
      '若决定内联，则调用 CloneAndPruneIntoFromInst 将被调函数基本块与 SSA 值克隆至调用点，并将被调函数的 alloca 移至调用者 entry 块。',
    ],
    complexity: '基于函数体规模限制（MaxCostThreshold），每次调用点分析复杂度受控为 O(1) 常数阈值',
    preserves: ['LazyCallGraph (按需更新)'],
    invalidates: ['CallSite 相关局部块结构'],
    targetHooks: [
      {
        className: 'TargetTransformInfo (TTI)',
        methodSignature: 'unsigned getInliningThresholdMultiplier() const / unsigned adjustInliningThreshold(const CallBase *CB)',
        purpose: '根据硬件指令缓存 (I-Cache) 容量或函数调用代价调整内联激进程度。',
        cpuOverride: '现代桌面 CPU 调用开销低且 I-Cache 充足，通常使用标准阈值（~225~275）；嵌入式 MCU（-Os/-Oz）极度限制内联以防止 Flash 溢出。',
        gpuOverride: 'GPU 往往缺乏高效硬件栈或函数调用代价极其高昂，因此 AMDGPU/NVPTX 的 getInliningThresholdMultiplier() 极高，倾向于把所有 __device__ 函数强制内联成单一扁平 Kernel！',
      },
    ],
    beforeIR: `define i32 @square(i32 %x) { %r = mul i32 %x, %x ret i32 %r }\ndefine i32 @main() { %v = call i32 @square(i32 5) ret i32 %v }`,
    afterIR: `define i32 @main() {\n  ret i32 25 ; 内联后被 InstCombine 直接折叠为常量 25\n}`,
    cppSkeleton: `// llvm/lib/Analysis/InlineCost.cpp\nInlineCost llvm::getInlineCost(CallBase &Call, const InlineParams &Params, TargetTransformInfo &CalleeTTI, ...) {\n  int Threshold = Params.DefaultThreshold * CalleeTTI.getInliningThresholdMultiplier();\n  ...\n}`,
  },
  {
    id: 'divergence-structurize',
    name: 'DivergenceAnalysis & StructurizeCFG (GPU SIMT)',
    cliFlag: '-passes=uniformity,structurizecfg',
    category: 'gpu-simt',
    phaseLabel: 'GPU 核心 · SIMT 控制流',
    summary: '识别跨线程发散的数据流与分支，并将非结构化任意跳转 CFG 改写为适合 GPU 硬件执行掩码 (EXEC Mask) 调度的单入单出结构化控制流。',
    coreIdea:
      'GPU 一个 Warp/Wavefront 中的 32 或 64 个线程共享同一个程序计数器 (PC)。若条件分支依赖 threadIdx.x，不同线程走向不同路径时硬件必须串行化执行两条路径并屏蔽非活跃线程。编译器必须识别哪些值全线程一致（Uniform -> 走 SGPR），哪些值因线程而异（Divergent -> 走 VGPR），并消除无法用单一汇合栈表达的交叉跳转。',
    algorithmSteps: [
      '查询 TargetTransformInfo::isSourceOfDivergence() 标记种子源（如 @llvm.nvvm.read.ptx.sreg.tid.x、原子操作返回值等）。',
      '沿 Def-Use 链执行数据发散传播，同时执行控制发散传播：若一个发散分支控制着后续 Phi 节点的分支来源，即便 Phi 的输入操作数是常量，该 Phi 结果也变为 Divergent（Sync Dependence）。',
      '运行 StructurizeCFG：对每个区域进行拓扑排序，改写多出口或交叉回边，确保每个发散条件分支具有唯一的重汇点（Post-Dominator），便于后端插入硬件掩码恢复指令（如 S_OR_B64 exec）。',
    ],
    complexity: 'UniformityAnalysis 为 O(V + E · AvgDefUse)，StructurizeCFG 局部重排控制流边',
    preserves: ['无（修改 CFG 形状）'],
    invalidates: ['DominatorTree', 'LoopInfo'],
    targetHooks: [
      {
        className: 'TargetTransformInfo (TTI)',
        methodSignature: 'bool hasBranchDivergence(const Function *F = nullptr) const',
        purpose: '总开关：告诉中端和后端优化（如 SimplifyCFG、Sink、StructurizeCFG）该目标是否为 SIMT 架构。',
        cpuOverride: '所有 CPU Target 固定返回 false，禁用发散分析，允许自由合并/复制分支跳转。',
        gpuOverride: 'AMDGPU 与 NVPTX 返回 true；同时影响 SimplifyCFG 避免破坏已结构化的控制流。',
      },
      {
        className: 'TargetTransformInfo (TTI)',
        methodSignature: 'bool isSourceOfDivergence(const Value *V) const',
        purpose: '向 UniformityAnalysis 报告哪些目标 Intrinsic、寄存器或内存空间加载结果天然具有线程差异性。',
        cpuOverride: 'CPU 不适用（不启动发散追踪）。',
        gpuOverride: '对 tid.x/y/z、workitem.id 以及非一致原子操作返回 true；而对 Kernel 标量入参 (inreg) 返回 false（Uniform）。',
      },
    ],
    beforeIR: `entry:\n  %tid = call i32 @llvm.nvvm.read.ptx.sreg.tid.x()\n  %cmp = icmp slt i32 %tid, 16\n  br i1 %cmp, label %pathA, label %pathB\npathA:\n  ... ; 前半 Warp 执行\npathB:\n  ... ; 后半 Warp 执行`,
    afterIR: `; UniformityAnalysis 标记 %tid, %cmp 为 Divergent\n; StructurizeCFG 保证 pathA -> flow -> pathB -> merge 严格线性掩码执行\nflow:\n  %active_mask = ... ; EXEC 掩码切换至 pathB 线程`,
    cppSkeleton: `// 查询目标发散源接口\nbool AMDGPUTTIImpl::isSourceOfDivergence(const Value *V) const {\n  if (const auto *II = dyn_cast<IntrinsicInst>(V))\n    return isWorkitemIDIntrinsic(II->getIntrinsicID());\n  return false;\n}`,
  },
  {
    id: 'selection-dag',
    name: 'SelectionDAGISel & TargetLowering',
    cliFlag: 'llc -O2 -debug-only=isel',
    category: 'backend-codegen',
    phaseLabel: '后端核心 · 指令选择与合法化',
    summary: '将目标无关的 LLVM IR 逐基本块转换为 SelectionDAG 依赖图，历经合法化、DAGCombine 与 TableGen 模式匹配生成 MachineInstr。',
    coreIdea:
      'IR 中的类型（如 i128、i1 或非2幂向量 <3 x float>）与操作可能不被硬件直接支持。SelectionDAG 通过“合法化”把非法类型拆分/提升为合法类型，把非法操作展开（Expand）或委托给 TargetLowering::LowerOperation() 定制降级，最后由自底向上最大覆盖匹配算法选取最优指令序列。',
    algorithmSteps: [
      'DAGBuilder：将当前 BasicBlock 的 IR 指令翻译为 SDNode（包含数据依赖边与控制链 Chain 边以维持访存序）。',
      'Type Legalization：若硬件只有 32 位寄存器，将 i64 拆为两个 i32（Split/Expand），或将 i8/i16 提升（Promote）为 i32。',
      'Operation Legalization & Custom Lowering：对标记为 Custom 的 ISD 节点回调 TargetLowering::LowerOperation()，例如将向量 shuffle 或函数调用展开为目标汇编原语。',
      'Instruction Selection：运行自动生成的 SelectCode()（由 TableGen 编译 .td 文件中的 Pat 规则生成），将抽象 ISD::ADD 转化为真实机器指令节点（如 RISCV::ADD 或 AMDGPU::V_ADD_U32）。',
    ],
    complexity: '基于单个基本块大小，O(Nodes · Patterns)，由有限状态机表快速匹配',
    preserves: ['MachineFunction 结构'],
    invalidates: ['IR 映射（进入 MachineIR 阶段）'],
    targetHooks: [
      {
        className: 'TargetLowering',
        methodSignature: 'SDValue LowerOperation(SDValue Op, SelectionDAG &DAG) const override',
        purpose: '后端最核心的定制入口：拦截无法由通用规则处理的 SDNode（如全局变量地址加载、原子操作、特殊 Intrinsic），手工构建目标 SDNode 子图。',
        cpuOverride: '如 RISCVTargetLowering 处理 GlobalAddress（拆分为 lui %hi + addi %lo PIC 序列）与 CallLowering。',
        gpuOverride: 'AMDGPUTargetLowering / NVPTXTargetLowering 将 tid/ctaidx 降级为特殊硬件寄存器读取节点，并处理跨地址空间指针大小差异（32-bit shared ptr vs 64-bit global ptr）。',
      },
      {
        className: 'TargetLowering',
        methodSignature: 'bool isLegalAddressingMode(const DataLayout &DL, const AddrMode &AM, Type *Ty, unsigned AS) const override',
        purpose: '告诉前端/中端优化（LSR 等）及 DAGCombine 硬件支持哪些基址+偏移+比例因子寻址格式。',
        cpuOverride: 'x86 支持 [Base + Index*Scale + Disp]；RISC-V 仅支持 [Base + 12bit Imm]，Index*Scale 返回 false。',
        gpuOverride: 'GPU 不同地址空间 (Global vs Shared) 的立即数偏移位宽完全不同，按 AS 参数分别返回合法范围。',
      },
    ],
    beforeIR: `; LLVM IR\n%p = getelementptr i32, ptr %base, i32 4\n%v = load i32, ptr %p`,
    afterIR: `; SelectionDAG 匹配后生成 MachineInstr\n%1:gpr = LW %0:gpr, 16 ; Offset = 4 * sizeof(i32) = 16`,
    cppSkeleton: `// TargetLowering 构造函数中声明合法化策略\nsetOperationAction(ISD::GlobalAddress, MVT::i64, Custom);\nsetOperationAction(ISD::SDIV, MVT::i32, Expand); // 无硬件除法时展开\n\nSDValue MyTargetLowering::LowerOperation(SDValue Op, SelectionDAG &DAG) const {\n  switch (Op.getOpcode()) {\n    case ISD::GlobalAddress: return lowerGlobalAddress(Op, DAG);\n    default: return SDValue();\n  }\n}`,
  },
  {
    id: 'regalloc-sched',
    name: 'RegAllocGreedy & MachineScheduler',
    cliFlag: 'llc -regalloc=greedy',
    category: 'backend-codegen',
    phaseLabel: '后端核心 · 调度与物理寄存器分配',
    summary: '在指令级并行调度与有限物理寄存器资源之间寻找最优平衡，将无限虚拟寄存器映射到硬件寄存器组并处理溢出。',
    coreIdea:
      'RegAllocGreedy 并非简单图着色，而是基于优先队列的“局部启发式贪婪分配 + 活跃区间分裂 (LiveRange Splitting)”。它优先为高频长跨度活跃区间分配最佳寄存器；若发生冲突，则评估溢出代价（Spill Weight），要么驱逐（Evict）代价更低的已分配区间，要么在冷路径上将其 Split 为多段。',
    algorithmSteps: [
      'PhiElimination & TwoAddressInstructionPass：消除 MachineSSA 中的 PHI 指令，并将三地址虚拟指令转为硬件所需的二地址形式（如 x86 add eax, ebx）。',
      'LiveIntervals 计算：精确记录每个虚拟寄存器在程序点（SlotIndex）上的生存周期及使用频次权重。',
      'MachineScheduler (Pre-RA)：基于硬件流水线模型 (MCSchedModel) 在不爆寄存器压力的前提下重排指令以隐藏 Load 延迟。',
      'RegAllocGreedy：按队列顺序分配物理寄存器；分配失败时触发 Split/Spill 插入栈帧槽位 (FrameIndex)，随后由 PEI (PrologueEpilogueInserter) 替换为真实 sp+offset 访存。',
    ],
    complexity: '基于优先队列与干扰检查，近似 O(V · log V + InterferenceChecks)',
    preserves: ['MachineCFG'],
    invalidates: ['VirtualRegister 映射（转为物理寄存器）'],
    targetHooks: [
      {
        className: 'TargetRegisterInfo (TRI)',
        methodSignature: 'const TargetRegisterClass *getLargestLegalSuperClass(const TargetRegisterClass *RC, const MachineFunction &MF) const',
        purpose: '允许寄存器分配器在宽松的寄存器超类中选择可用物理寄存器，减少不必要的约束冲突。',
        cpuOverride: '区分 GPR32/GPR64 与 Float/Vector 寄存器类，并定义 Callee-saved 保留寄存器列表 (getCalleeSavedRegs)。',
        gpuOverride: 'AMDGPU 需严格隔离 SGPR (标量) 与 VGPR (向量) 两套正交物理池，并通过 getRegAllocationHints 根据 Occupancy 目标动态限制最大可用 VGPR 数！',
      },
      {
        className: 'TargetInstrInfo (TII)',
        methodSignature: 'void copyPhysReg(MachineBasicBlock &MBB, MachineBasicBlock::iterator MI, ..., MCRegister DestReg, MCRegister SrcReg, bool KillSrc) const',
        purpose: '在寄存器重命名、调用约定传参或消除 Phi 时，生成真实物理寄存器之间的拷贝指令。',
        cpuOverride: 'RISC-V 生成 ADDI rd, rs1, 0；Float 到 Int 跨类拷贝生成 FMV.X.W。',
        gpuOverride: 'GPU 允许 SGPR -> VGPR 拷贝（广播 V_MOV_B32），但绝对禁止 VGPR 直接拷入 SGPR（除非执行 ReadFirstLane 归约指令）！',
      },
    ],
    beforeIR: `; Pre-RA MachineIR (虚拟寄存器)\n%0:gpr = LW %stack.0, 0\n%1:gpr = ADD %0:gpr, %2:gpr\nRET implicit %1:gpr`,
    afterIR: `; Post-RA + PEI (物理寄存器与真实栈偏移)\nlw   t0, 0(sp)\nadd  a0, t0, a1\nret`,
    cppSkeleton: `// TargetInstrInfo::copyPhysReg 示例\nvoid ToyArchInstrInfo::copyPhysReg(MachineBasicBlock &MBB, MachineBasicBlock::iterator MBBI,\n                                   const DebugLoc &DL, MCRegister DestReg,\n                                   MCRegister SrcReg, bool KillSrc) const {\n  BuildMI(MBB, MBBI, DL, get(ToyArch::ADDI), DestReg)\n      .addReg(SrcReg, getKillRegState(KillSrc))\n      .addImm(0);\n}`,
  },
];

export const NEW_TARGET_STEPS: TargetGuideStep[] = [
  {
    id: 'step-triple-cmake',
    stepNumber: 1,
    title: '注册 Triple 架构标识与 CMake 构建系统',
    subtitle: '让 LLVM 顶层工具链（clang / llc / llvm-mc）识别新架构名称',
    directoryScope: 'llvm/include/llvm/TargetParser/ & llvm/lib/Target/ToyArch/',
    goal: '向 llvm::Triple 添加枚举值，并在顶层 CMakeLists.txt 与 TargetInfo 中注册目标初始化入口，使 llc -march=toyarch 可以被识别。',
    keyConcepts: ['llvm::Triple::ArchType', 'LLVM_ALL_TARGETS', 'TargetRegistry::RegisterTarget'],
    files: [
      {
        path: 'llvm/include/llvm/TargetParser/Triple.h',
        language: 'cpp',
        description: '在 ArchType 枚举中添加 toyarch，并更新 getArchTypeName() 与 parseArch()',
        code: `enum ArchType {\n  UnknownArch,\n  arm,\n  aarch64,\n  riscv64,\n  toyarch, // <--- 新增自定义目标架构\n  LastArchType = toyarch\n};`,
      },
      {
        path: 'llvm/lib/Target/ToyArch/TargetInfo/ToyArchTargetInfo.cpp',
        language: 'cpp',
        description: '向全局 TargetRegistry 注册目标描述符',
        code: `#include "llvm/MC/TargetRegistry.h"\nusing namespace llvm;\n\nTarget &llvm::getTheToyArchTarget() {\n  static Target TheToyArchTarget;\n  return TheToyArchTarget;\n}\n\nextern "C" LLVM_EXTERNAL_VISIBILITY void LLVMInitializeToyArchTargetInfo() {\n  RegisterTarget<Triple::toyarch> X(getTheToyArchTarget(), "toyarch", "ToyArch 32-bit RISC", "ToyArch");\n}`,
      },
      {
        path: 'llvm/lib/Target/ToyArch/CMakeLists.txt',
        language: 'cmake',
        description: '配置 TableGen 自动生成代码规则与目录链接库',
        code: `add_llvm_component_group(ToyArch)\nset(LLVM_TARGET_DEFINITIONS ToyArch.td)\n\ntablegen(LLVM ToyArchGenRegisterInfo.inc -gen-register-info)\ntablegen(LLVM ToyArchGenInstrInfo.inc -gen-instr-info)\ntablegen(LLVM ToyArchGenDAGISel.inc -gen-dag-isel)\ntablegen(LLVM ToyArchGenCallingConv.inc -gen-callingconv)\ntablegen(LLVM ToyArchGenMCCodeEmitter.inc -gen-emitter)\nadd_public_tablegen_target(ToyArchCommonTableGen)\n\nadd_llvm_target(ToyArchCodeGen\n  ToyArchTargetMachine.cpp\n  ToyArchSubtarget.cpp\n  ToyArchISelLowering.cpp\n  ToyArchISelDAGToDAG.cpp\n  ToyArchFrameLowering.cpp\n  ToyArchAsmPrinter.cpp\n)`,
      },
    ],
    verifyCommand: 'cmake -DLLVM_EXPERIMENTAL_TARGETS_TO_BUILD=ToyArch -G Ninja ../llvm && ninja llc && ./bin/llc --version',
    commonPitfall: '忘记在 llvm/CMakeLists.txt 的 LLVM_ALL_TARGETS 列表或 Triple.cpp 的 getArchPointerBitWidth() 中添加分支，会导致编译或断言失败。',
  },
  {
    id: 'step-td-reg-cc',
    stepNumber: 2,
    title: '编写 TableGen 寄存器描述与调用约定',
    subtitle: '定义物理寄存器编号、寄存器类 (RegisterClass) 及 ABI 传参规则',
    directoryScope: 'llvm/lib/Target/ToyArch/ToyArchRegisterInfo.td & ToyArchCallingConv.td',
    goal: '利用 TableGen 声明性描述硬件寄存器文件、汇编名、Dwarf 调试编号以及参数/返回值寄存器绑定规则。',
    keyConcepts: ['Register<n>', 'RegisterClass', 'CallingConv', 'CalleeSavedRegs'],
    files: [
      {
        path: 'llvm/lib/Target/ToyArch/ToyArchRegisterInfo.td',
        language: 'tablegen',
        description: '定义通用寄存器组 X0-X31 与 GPR 寄存器类',
        code: `class ToyReg<bits<5> Enc, string n> : Register<n> {\n  let HWEncoding{4-0} = Enc;\n  let Namespace = "ToyArch";\n}\n\ndef X0  : ToyReg<0,  "zero">, DwarfRegNum<[0]>;\ndef X1  : ToyReg<1,  "ra">,   DwarfRegNum<[1]>; // 返回地址\ndef X2  : ToyReg<2,  "sp">,   DwarfRegNum<[2]>; // 栈指针\ndef X10 : ToyReg<10, "a0">,   DwarfRegNum<[10]>;\ndef X11 : ToyReg<11, "a1">,   DwarfRegNum<[11]>;\n\n// 注册给寄存器分配器使用的合法寄存器集合\ndef GPR : RegisterClass<"ToyArch", [i32], 32, (add\n  X10, X11, X12, X13, X14, X15,\n  X5, X6, X7,\n  X8, X9, X1, X2, X0\n)>;`,
      },
      {
        path: 'llvm/lib/Target/ToyArch/ToyArchCallingConv.td',
        language: 'tablegen',
        description: '定义函数传参与返回值约定（ABI）',
        code: `def RetCC_ToyArch : CallingConv<[\n  CCIfType<[i32], CCAssignToReg<[X10, X11]>>,\n  CCIfType<[i32], CCAssignToStack<4, 4>>\n]>;\n\ndef CC_ToyArch : CallingConv<[\n  CCIfType<[i32], CCAssignToReg<[X10, X11, X12, X13]>>,\n  CCIfType<[i32], CCAssignToStack<4, 4>>\n]>;\n\ndef CSR_ToyArch : CalleeSavedRegs<(add X1, X8, X9)>;`,
      },
    ],
    verifyCommand: 'llvm-tblgen -gen-register-info ToyArch.td -I ../../../include',
    commonPitfall: 'X0 (zero) 与 X2 (sp) 等特殊寄存器若放进 GPR，必须在 ToyArchRegisterInfo::getReservedRegs() 中显式标为保留，否则 RegAlloc 会误用栈指针存放普通变量！',
  },
  {
    id: 'step-td-instr',
    stepNumber: 3,
    title: '定义指令格式、语义与 SelectionDAG Pattern',
    subtitle: '将硬件二进制位域编码与 LLVM DAG 匹配模式绑定',
    directoryScope: 'llvm/lib/Target/ToyArch/ToyArchInstrFormats.td & ToyArchInstrInfo.td',
    goal: '描述每条机器指令的操作数 (InOperandList / OutOperandList)、汇编打印格式、二进制位域布局以及用于 ISel 自动匹配的 Pattern。',
    keyConcepts: ['Instruction', 'R-Type / I-Type Format', 'SelectionDAG Pattern (set $rd, (add $rs1, $rs2))'],
    files: [
      {
        path: 'llvm/lib/Target/ToyArch/ToyArchInstrFormats.td',
        language: 'tablegen',
        description: '抽象 32 位定长指令位域模板',
        code: `class InstToy<dag outs, dag ins, string asmstr, list<dag> pattern>\n  : Instruction {\n  field bits<32> Inst;\n  let Namespace = "ToyArch";\n  let Size = 4;\n  dag OutOperandList = outs;\n  dag InOperandList = ins;\n  let AsmString = asmstr;\n  let Pattern = pattern;\n}\n\nclass FormatR<bits<7> opcode, bits<3> funct3, dag outs, dag ins, string asm, list<dag> pat>\n  : InstToy<outs, ins, asm, pat> {\n  bits<5> rd; bits<5> rs1; bits<5> rs2;\n  let Inst{31-25} = 0;\n  let Inst{24-20} = rs2;\n  let Inst{19-15} = rs1;\n  let Inst{14-12} = funct3;\n  let Inst{11-7}  = rd;\n  let Inst{6-0}   = opcode;\n}`,
      },
      {
        path: 'llvm/lib/Target/ToyArch/ToyArchInstrInfo.td',
        language: 'tablegen',
        description: '定义真实 ADD/ADDI/RET 指令并关联 ISD::ADD Pattern',
        code: `def ADD : FormatR<0b0110011, 0b000,\n  (outs GPR:$rd), (ins GPR:$rs1, GPR:$rs2),\n  "add\\t$rd, $rs1, $rs2",\n  [(set GPR:$rd, (add GPR:$rs1, GPR:$rs2))]>;\n\ndef ADDI : FormatI<0b0010011, 0b000,\n  (outs GPR:$rd), (ins GPR:$rs1, simm12:$imm),\n  "addi\\t$rd, $rs1, $imm",\n  [(set GPR:$rd, (add GPR:$rs1, simm12:$imm))]>;\n\nlet isReturn = 1, isTerminator = 1, isBarrier = 1 in\ndef RET : InstToy<(outs), (ins), "ret", [(ToyArchRet)]>;`,
      },
    ],
    verifyCommand: 'llvm-tblgen -gen-dag-isel ToyArch.td -I ../../../include',
    commonPitfall: 'Pattern 中缺少 (set GPR:$rd, ...) 或立即数位数谓词未正确编写 PatLeaf（如 simm12），会导致 SelectionDAG 报 "Cannot select: t5: i32 = add ..." 错误。',
  },
  {
    id: 'step-tm-subtarget',
    stepNumber: 4,
    title: '构建 TargetMachine 与 Subtarget 实例',
    subtitle: '连接 Pass 流水线配置、DataLayout 与具体微架构特性',
    directoryScope: 'llvm/lib/Target/ToyArch/ToyArchTargetMachine.cpp & ToyArchSubtarget.cpp',
    goal: '继承 CodeGenTargetMachineImpl 定义 DataLayout 字符串，创建 PassConfig 挂载 ISel Pass，并通过 Subtarget 聚合 TLI/TII/TRI/FrameLowering。',
    keyConcepts: ['DataLayout', 'TargetPassConfig::addInstSelector', 'SubtargetInfo'],
    files: [
      {
        path: 'llvm/lib/Target/ToyArch/ToyArchTargetMachine.cpp',
        language: 'cpp',
        description: '配置 DataLayout 与后端 Pass 流水线',
        code: `ToyArchTargetMachine::ToyArchTargetMachine(const Target &T, const Triple &TT,\n                                           StringRef CPU, StringRef FS,\n                                           const TargetOptions &Options,\n                                           std::optional<Reloc::Model> RM,\n                                           std::optional<CodeModel::Model> CM,\n                                           CodeGenOptLevel OL, bool JIT)\n    : CodeGenTargetMachineImpl(T, "e-m:e-p:32:32-i64:64-n32-S128",\n                               TT, CPU, FS, Options, RM.value_or(Reloc::Static),\n                               CM.value_or(CodeModel::Small), OL),\n      TLOF(std::make_unique<TargetLoweringObjectFileELF>()),\n      Subtarget(TT, CPU, FS, *this) {\n  initAsmInfo();\n}\n\nbool ToyArchPassConfig::addInstSelector() {\n  addPass(createToyArchISelDag(getToyArchTargetMachine(), getOptLevel()));\n  return false;\n}`,
      },
    ],
    verifyCommand: '编译后执行 llc -march=toyarch -debug-pass=Structure 验证后端 Pass 链路构建成功',
    commonPitfall: 'DataLayout 字符串（如指针位宽 p:32:32、大小端 e/E、栈对齐 S128）必须与 Clang 前端和 CallingConv 严格一致，否则 GEP 偏移计算全部错乱。',
  },
  {
    id: 'step-isel-lowering',
    stepNumber: 5,
    title: '实现 ISelLowering 与 DAGToDAG 指令选择',
    subtitle: '打通函数入参接收 (LowerFormalArguments)、返回值与自定义节点降级',
    directoryScope: 'llvm/lib/Target/ToyArch/ToyArchISelLowering.cpp & ToyArchISelDAGToDAG.cpp',
    goal: '实现 SelectionDAG 中最关键的三个接口：LowerFormalArguments、LowerReturn、LowerCall，并编写 DAGToDAG::Select() 完成手动节点选取。',
    keyConcepts: ['LowerFormalArguments', 'LowerReturn', 'CCState', 'CopyFromReg / CopyToReg'],
    files: [
      {
        path: 'llvm/lib/Target/ToyArch/ToyArchISelLowering.cpp',
        language: 'cpp',
        description: '将函数 IR 参数与返回值映射到物理寄存器（X10/X11）与栈槽',
        code: `SDValue ToyArchTargetLowering::LowerReturn(\n    SDValue Chain, CallingConv::ID CallConv, bool IsVarArg,\n    const SmallVectorImpl<ISD::OutputArg> &Outs,\n    const SmallVectorImpl<SDValue> &OutVals, const SDLoc &DL,\n    SelectionDAG &DAG) const {\n  SmallVector<CCValAssign, 16> RVLocs;\n  CCState CCInfo(CallConv, IsVarArg, DAG.getMachineFunction(), RVLocs, *DAG.getContext());\n  CCInfo.AnalyzeReturn(Outs, RetCC_ToyArch);\n\n  SDValue Glue;\n  SmallVector<SDValue, 4> RetOps(1, Chain);\n  for (unsigned i = 0; i < RVLocs.size(); ++i) {\n    CCValAssign &VA = RVLocs[i];\n    Chain = DAG.getCopyToReg(Chain, DL, VA.getLocReg(), OutVals[i], Glue);\n    Glue = Chain.getValue(1);\n    RetOps.push_back(DAG.getRegister(VA.getLocReg(), VA.getLocVT()));\n  }\n  RetOps[0] = Chain;\n  if (Glue.getNode()) RetOps.push_back(Glue);\n  return DAG.getNode(ToyArchISD::RET, DL, MVT::Other, RetOps);\n}`,
      },
    ],
    verifyCommand: 'llc -march=toyarch -view-isel-dags test.ll 检查生成的 DAG 拓扑',
    commonPitfall: '忽略 Glue（粘合边）传递会导致 CopyToReg(a0) 被调度器重排到 RET 指令之后，返回值寄存器在返回时是未定义的垃圾值！',
  },
  {
    id: 'step-frame-lowering',
    stepNumber: 6,
    title: '实现 FrameLowering 与栈帧索引消解',
    subtitle: '生成函数序言/尾声 (Prologue/Epilogue) 并将 FrameIndex 替换为 sp+offset',
    directoryScope: 'llvm/lib/Target/ToyArch/ToyArchFrameLowering.cpp & ToyArchRegisterInfo.cpp',
    goal: '计算局部变量与 Callee-saved 寄存器所需栈空间并对齐，插入 sp 加减指令，同时在 eliminateFrameIndex() 中计算每个虚拟栈槽的真实偏移量。',
    keyConcepts: ['emitPrologue', 'emitEpilogue', 'eliminateFrameIndex', 'MachineFrameInfo'],
    files: [
      {
        path: 'llvm/lib/Target/ToyArch/ToyArchFrameLowering.cpp',
        language: 'cpp',
        description: '发射函数栈帧开辟与恢复指令',
        code: `void ToyArchFrameLowering::emitPrologue(MachineFunction &MF, MachineBasicBlock &MBB) const {\n  MachineFrameInfo &MFI = MF.getFrameInfo();\n  uint64_t StackSize = alignTo(MFI.getStackSize(), getStackAlign());\n  if (StackSize == 0) return;\n  MachineBasicBlock::iterator MBBI = MBB.begin();\n  DebugLoc DL = MBBI != MBB.end() ? MBBI->getDebugLoc() : DebugLoc();\n  const ToyArchInstrInfo &TII = *STI.getInstrInfo();\n  BuildMI(MBB, MBBI, DL, TII.get(ToyArch::ADDI), ToyArch::X2)\n      .addReg(ToyArch::X2)\n      .addImm(-static_cast<int64_t>(StackSize));\n}`,
      },
      {
        path: 'llvm/lib/Target/ToyArch/ToyArchRegisterInfo.cpp',
        language: 'cpp',
        description: '将抽象 FrameIndex 操作数重写为 SP 基址与偏移量',
        code: `bool ToyArchRegisterInfo::eliminateFrameIndex(MachineBasicBlock::iterator II, int SPAdj,\n                                              unsigned FIOperandNum, RegScavenger *RS) const {\n  MachineInstr &MI = *II;\n  MachineFunction &MF = *MI.getParent()->getParent();\n  int FrameIndex = MI.getOperand(FIOperandNum).getIndex();\n  int64_t Offset = MF.getFrameInfo().getObjectOffset(FrameIndex) + MF.getFrameInfo().getStackSize();\n  MI.getOperand(FIOperandNum).ChangeToRegister(ToyArch::X2, false);\n  MI.getOperand(FIOperandNum + 1).ChangeToImmediate(Offset);\n  return false;\n}`,
      },
    ],
    verifyCommand: 'llc -march=toyarch -print-after=prologepilog alloca_test.ll',
    commonPitfall: '如果立即数 Offset 超过 12 位有符号数范围（-2048~2047），必须借助 RegScavenger 借用临时寄存器先生成 LUI+ADDI，否则指令编码阶段直接崩溃。',
  },
  {
    id: 'step-mc-asmprinter',
    stepNumber: 7,
    title: '编写 MCInstLowering 与 AsmPrinter 汇编输出',
    subtitle: '将后端 MachineInstr 降级为目标无关 MC 层指令并输出文本汇编',
    directoryScope: 'llvm/lib/Target/ToyArch/ToyArchMCInstLower.cpp & ToyArchAsmPrinter.cpp',
    goal: '遍历 MachineBasicBlock 将每条 MachineInstr 映射为 MCInst（转换寄存器操作数、立即数、全局符号 MCSymbol），交由 MCStreamer 打印出标准汇编文本。',
    keyConcepts: ['AsmPrinter::emitInstruction', 'MCInst', 'MCOperand', 'MCAsmInfo'],
    files: [
      {
        path: 'llvm/lib/Target/ToyArch/ToyArchAsmPrinter.cpp',
        language: 'cpp',
        description: '实现机器指令发射桥接',
        code: `void ToyArchAsmPrinter::emitInstruction(const MachineInstr *MI) {\n  MCInst TmpInst;\n  ToyArchMCInstLower MCInstLowering(OutContext, *this);\n  MCInstLowering.Lower(MI, TmpInst);\n  EmitToStreamer(*OutStreamer, TmpInst);\n}\n\nextern "C" LLVM_EXTERNAL_VISIBILITY void LLVMInitializeToyArchAsmPrinter() {\n  RegisterAsmPrinter<ToyArchAsmPrinter> X(getTheToyArchTarget());\n}`,
      },
    ],
    verifyCommand: 'llc -march=toyarch -filetype=asm add.ll -o -',
    commonPitfall: '忘记调用 LLVMInitializeToyArchAsmPrinter() 或在 InstPrinter 中漏写 printOperand() 方法，会在生成汇编时触发 Target does not support AsmPrinter 错误。',
  },
  {
    id: 'step-mc-emitter',
    stepNumber: 8,
    title: '实现 MCCodeEmitter 二进制发射与 LIT 测试闭环',
    subtitle: '输出真实 ELF 目标文件并用 llvm-mc / FileCheck 建立回归测试套件',
    directoryScope: 'llvm/lib/Target/ToyArch/MCTargetDesc/ & llvm/test/CodeGen/ToyArch/',
    goal: '实现 MCAsmBackend 与 MCCodeEmitter（利用 TableGen 生成的 getBinaryCodeForInstr 自动编码大多数指令），最终产出可直接链接运行的 ELF Object 文件。',
    keyConcepts: ['MCCodeEmitter::encodeInstruction', 'MCELFObjectTargetWriter', 'llvm-lit + FileCheck'],
    files: [
      {
        path: 'llvm/lib/Target/ToyArch/MCTargetDesc/ToyArchMCCodeEmitter.cpp',
        language: 'cpp',
        description: '编码 MCInst 为 32 位小端字节流并记录 Fixup',
        code: `void ToyArchMCCodeEmitter::encodeInstruction(const MCInst &MI, SmallVectorImpl<char> &CB,\n                                           SmallVectorImpl<MCFixup> &Fixups,\n                                           const MCSubtargetInfo &STI) const {\n  uint32_t Bits = getBinaryCodeForInstr(MI, Fixups, STI);\n  support::endian::write(CB, Bits, llvm::endianness::little);\n}`,
      },
      {
        path: 'llvm/test/CodeGen/ToyArch/basic-add.ll',
        language: 'tablegen',
        description: '编写标准化 LLVM LIT 测试验证代码生成与编码正确性',
        code: `; RUN: llc -mtriple=toyarch -verify-machineinstrs < %s | FileCheck %s\n\ndefine i32 @add_two(i32 %a, i32 %b) {\n; CHECK-LABEL: add_two:\n; CHECK:       add a0, a0, a1\n; CHECK-NEXT:  ret\n  %res = add i32 %a, %b\n  ret i32 %res\n}`,
      },
    ],
    verifyCommand: 'llc -march=toyarch -filetype=obj add.ll -o add.o && llvm-objdump -d add.o',
    commonPitfall: '未打开 -verify-machineinstrs 进行测试，往往会掩盖未定义物理寄存器使用、Kill 标志错误或 CFG 后继基本块不一致等隐蔽 Bug。',
  },
];

export const PHASE_CAPABILITIES: PhaseCapabilityGroup[] = [
  {
    id: 'cap-frontend',
    phase: '前端阶段 (Frontend & IRGen)',
    stageRange: '源代码 -> AST -> 初始 LLVM IR',
    irForm: 'Token / Clang AST / 非 SSA 初始 IR',
    summary: '贴近源语言语义与类型系统，适合做语法扩展、源码诊断、自动插桩及从自定义语言生成 IR。',
    capabilities: [
      {
        title: '自定义语言编译器前端',
        description: '利用 llvm::IRBuilder<> 直接将 Kaleidoscope、DSL、Tensor 表达式或脚本语言降级为 LLVM IR，瞬间复用整套中后端优化。',
        llvmEntryPoint: 'llvm::IRBuilder<>, llvm::LLVMContext, llvm::Module',
        useCase: 'MLIR 向下降低到 LLVM Dialect、WebAssembly / SQL JIT 编译器前端。',
      },
      {
        title: '静态分析与源码级重构',
        description: '编写 Clang ASTConsumer 或 RecursiveASTVisitor，在丢失高级类型信息前精准检查空指针、线程安全或代码规范。',
        llvmEntryPoint: 'clang::FrontendAction, clang::ast_matchers',
        useCase: 'Clang-Tidy 自定义规则检查、企业级 C/C++ 代码安全审计工具。',
      },
      {
        title: 'ABI 降级与地址空间标注',
        description: '把源语言复合结构体参数按硬件 ABI 规则拆分为标量寄存器或隐式指针，并为 GPU 核函数打上 addrspace 与调用约定属性。',
        llvmEntryPoint: 'clang::CodeGen::ABIInfo, CallingConv',
        useCase: 'CUDA/HIP/OpenCL 内核函数 __shared__ 与 __constant__ 属性降级。',
      },
    ],
  },
  {
    id: 'cap-middleend',
    phase: '中端阶段 (Middle-End IR Passes)',
    stageRange: '初始 IR -> 规范化 SSA -> 目标感知 IR',
    irForm: '强类型 SSA IR (Module / Function / Loop)',
    summary: 'LLVM 生态最丰富的改造舞台！拥有完整 CFG、DominatorTree、AliasAnalysis 与 SCEV，适合绝大多数优化与安全插桩。',
    capabilities: [
      {
        title: '自定义优化与代码混淆 Pass',
        description: '通过 New Pass Manager 注册 FunctionPass 或 LoopPass，执行定制化的常量折叠、不变量外提、循环分块，或控制流平坦化等代码保护。',
        llvmEntryPoint: 'llvm::PassInfoMixin<T>, PassBuilder::registerPipelineParsingCallback',
        useCase: 'OLLVM 控制流混淆、领域专属算子融合、自定义数学库常量折叠。',
      },
      {
        title: '运行时安全监测与覆盖率插桩',
        description: '在 IR 访存指令前插入影子内存 (Shadow Memory) 检查逻辑或基本块边缘计数探针，跨前端语言（C/Rust/Swift）统一生效。',
        llvmEntryPoint: 'AddressSanitizerPass, SanitizerCoveragePass',
        useCase: 'ASan 越界检测、TSan 数据竞争检测、LibFuzzer 覆盖率引导模糊测试。',
      },
      {
        title: '基于 TTI 的架构感知转换',
        description: '中端 Pass 不直接硬编码硬件细节，而是通过 TargetTransformInfo (TTI) 询问寄存器位宽、向量指令代价与分支发散性。',
        llvmEntryPoint: 'llvm::TargetTransformInfo, LoopVectorize, StructurizeCFG',
        useCase: '同一套循环优化框架自动适配 CPU AVX-512 向量化与 GPU SIMT 分支结构化。',
      },
    ],
  },
  {
    id: 'cap-isel',
    phase: '后端指令选择 (SelectionDAG / GlobalISel)',
    stageRange: '目标感知 IR -> MachineInstr (Virtual Regs)',
    irForm: 'SDNode DAG / gMIR -> MachineInstr',
    summary: '跨越平台无关与硬件相关的边界，将抽象 IR 精确映射为芯片指令集，是支持新指令集扩展（如自定义矩阵指令）的核心战场。',
    capabilities: [
      {
        title: '支持新型硬件指令与 Intrinsic',
        description: '在 .td 文件中添加指令编码与 Pattern，或在 TargetLowering 中将 @llvm.my_matmul(...) 映射为专用硬件加速器指令。',
        llvmEntryPoint: 'TargetLowering::LowerOperation, TableGen Pat<...>',
        useCase: 'RISC-V 自定义扩展指令、AI 加速器矩阵乘加 (Tensor Core / AMX) 映射。',
      },
      {
        title: '定制非法类型与操作合法化',
        description: '当源语言使用了硬件原生不支持的数据类型（如 i128、f16 或非 2 幂次向量）时，控制其拆分 (Split)、提升 (Promote) 或软件展开 (Expand)。',
        llvmEntryPoint: 'TargetLowering::setOperationAction / addRegisterClass',
        useCase: '嵌入式 16 位 MCU 或缺乏浮点硬件的微控制器上的软浮点展开。',
      },
    ],
  },
  {
    id: 'cap-ra-sched',
    phase: '寄存器分配与指令调度 (Pre/Post-RA)',
    stageRange: 'MachineInstr (Virt) -> MachineInstr (Phys + Stack)',
    irForm: 'MachineFunction / MachineBasicBlock',
    summary: '贴近硬件微架构流水线与物理资源约束，决定最终机器码的寄存器溢出率、指令延迟隐藏能力与 GPU Occupancy。',
    capabilities: [
      {
        title: '微架构流水线调度模型',
        description: '编写 MCSchedModel 描述硬件发射端口数、功能单元延迟与旁路转发，指导 MachineScheduler 重排指令消除流水线气泡。',
        llvmEntryPoint: 'TargetSchedModel, MachineSchedStrategy',
        useCase: '乱序超标量 CPU 延迟隐藏、VLIW/DSP 静态指令打包 (Packetizer)。',
      },
      {
        title: '寄存器压力与 GPU Occupancy 调控',
        description: '通过 TargetRegisterInfo 约束寄存器分配提示，或在 MachineLICM 中防止过度外提导致寄存器溢写 (Spill)。',
        llvmEntryPoint: 'TargetRegisterInfo::getRegAllocationHints, RegAllocGreedy',
        useCase: 'AMDGPU 平衡 VGPR 用量与 Wavefront 并发驻留数，避免性能断崖下跌。',
      },
      {
        title: '栈帧保护与调用约定定制',
        description: '在 Prologue/Epilogue 中插入栈金丝雀校验 (Stack Protector)、Shadow Call Stack 或自定义中断服务函数现场保护。',
        llvmEntryPoint: 'TargetFrameLowering::emitPrologue / emitEpilogue',
        useCase: 'RTOS 零开销中断上下文切换、安全固件栈溢出防护。',
      },
    ],
  },
  {
    id: 'cap-mc-jit',
    phase: 'MC 层与即时编译 (MC Layer & ORC JIT)',
    stageRange: 'MachineInstr -> MCInst -> ELF / 内存机器码',
    irForm: 'MCInst / 二进制字节流',
    summary: '完全脱离优化器的轻量级机器码工具基础设施，同时支撑编译器后端发射、汇编器/反汇编器与高性能运行时 JIT。',
    capabilities: [
      {
        title: '构建汇编器、反汇编器与链接重定位',
        description: '同一份 TableGen 指令定义自动生成 AsmParser、InstPrinter、MCCodeEmitter 与 Disassembler，保证编解码绝对一致。',
        llvmEntryPoint: 'MCCodeEmitter, MCAsmParser, MCDisassembler',
        useCase: '自研芯片的完整二进制工具链（llvm-mc, llvm-objdump, lld）。',
      },
      {
        title: 'ORC JIT 动态代码生成',
        description: '在数据库查询引擎或动态语言虚拟机中，将热路径 IR 直接编译到内存可执行页并立即调用，消除解释器开销。',
        llvmEntryPoint: 'llvm::orc::LLJIT, ExecutionSession',
        useCase: 'PostgreSQL/DuckDB 表达式 JIT 编译、Julia/Numba 科学计算运行时。',
      },
    ],
  },
];

export const SANDBOX_PRESETS: SandboxPreset[] = [
  {
    id: 'licm-mem2reg',
    title: '01. 循环不变量外提与 SSA 构造',
    subtitle: '观察 Mem2Reg 消除栈内存后，LICM 如何将 k * 4 外提至循环前置块',
    mode: 'c-like',
    track: 'cpu',
    recommendedPasses: ['mem2reg', 'instcombine', 'licm', 'dce'],
    defaultArgs: { n: 5, k: 3 },
    code: `int loop_sum(int n, int k) {\n  int sum = 0;\n  for (int i = 0; i < n; i = i + 1) {\n    int inv = k * 4;\n    sum = sum + i + inv;\n  }\n  return sum;\n}`,
    explanation:
      '未开启优化时，前端为 sum、i、inv 生成了 alloca 栈槽且每次循环重复计算 k * 4。依次运行 Mem2Reg -> InstCombine (将 k*4 变为 k<<2) -> LICM，可观察到不变量自动迁移出循环体并生成 Phi 节点。',
  },
  {
    id: 'sccp-dce',
    title: '02. 稀疏条件常量传播与死分支消除',
    subtitle: '观察 SCCP 折叠常量比较并彻底剪除不可达基本块',
    mode: 'c-like',
    track: 'cpu',
    recommendedPasses: ['mem2reg', 'instcombine', 'sccp', 'dce'],
    defaultArgs: { x: 7 },
    code: `int dead_branch(int x) {\n  int mode = 2 + 3;\n  int res = 0;\n  if (mode == 5) {\n    int tmp = x * 1;\n    res = tmp + 0;\n  } else {\n    res = x * 999;\n  }\n  return res;\n}`,
    explanation:
      'mode 在编译期恒为 5，因此 else 分支完全不可达。运行 Mem2Reg + InstCombine + SCCP 后，条件跳转被替换为直接跳转，dead 分支和 Phi 节点会同时消亡。',
  },
  {
    id: 'gvn-fib',
    title: '03. 公共子表达式消除 (GVN) 与迭代控制流',
    subtitle: '观察冗余表达式合并及循环体内 Phi 寄存器演化过程',
    mode: 'c-like',
    track: 'cpu',
    recommendedPasses: ['mem2reg', 'gvn', 'instcombine', 'dce'],
    defaultArgs: { a: 4, b: 6 },
    code: `int compute_gvn(int a, int b) {\n  int p = a + b;\n  int q = b + a;\n  int out = 0;\n  if (p > 5) {\n    out = p * 2 + q * 2;\n  } else {\n    out = p + q;\n  }\n  return out;\n}`,
    explanation:
      'p = a + b 与 q = b + a 因加法交换律在值编号空间完全等价。开启 GVN 后，q 的计算被彻底消除并复用 p；同时可在调试台单步跟踪寄存器与分支切换。',
  },
  {
    id: 'gpu-divergence',
    title: '04. GPU SIMT 线程发散与 StructurizeCFG',
    subtitle: '观察 threadIdx.x 如何污染下游指令并将寄存器拆分为 VGPR 与 SGPR',
    mode: 'llvm-ir',
    track: 'gpu',
    recommendedPasses: ['instcombine', 'sccp', 'structurize-cfg'],
    defaultArgs: { tid: 12, uniform_k: 8 },
    code: `define ptx_kernel i32 @simt_kernel(i32 %uniform_k) {\nentry:\n  %tid = call i32 @llvm.nvvm.read.ptx.sreg.tid.x()\n  %scale = mul i32 %uniform_k, 4\n  %cmp = icmp slt i32 %tid, 16\n  br i1 %cmp, label %fast_lane, label %slow_lane\n\nfast_lane:\n  %v1 = add i32 %tid, %scale\n  br label %merge\n\nslow_lane:\n  %v2 = add i32 %tid, 100\n  br label %merge\n\nmerge:\n  %res = phi i32 [ %v1, %fast_lane ], [ %v2, %slow_lane ]\n  ret i32 %res\n}`,
    explanation:
      '本预设展示 GPU 后端特有行为：%uniform_k 与 %scale 在 Warp 内所有线程完全一致（可分配 SGPR），而 %tid 源于 threadIdx.x 具有发散性（分配 VGPR）。开启 StructurizeCFG Pass 可观察发散标记与汇编级 PTX 掩码分支注释。',
  },
  {
    id: 'raw-ssa',
    title: '05. 原始 Alloca 到手写 Phi 的对照实验',
    subtitle: '直接编辑 LLVM IR，验证手写栈变量与 SSA 提升全过程',
    mode: 'llvm-ir',
    track: 'cpu',
    recommendedPasses: ['mem2reg', 'instcombine', 'dce'],
    defaultArgs: { x: 10 },
    code: `define i32 @manual_ir(i32 %x) {\nentry:\n  %acc.addr = alloca i32, align 4\n  store i32 1, ptr %acc.addr\n  %cmp = icmp sgt i32 %x, 5\n  br i1 %cmp, label %then, label %else\n\nthen:\n  %t1 = add i32 %x, 0\n  %t2 = mul i32 %t1, 2\n  store i32 %t2, ptr %acc.addr\n  br label %merge\n\nelse:\n  %e1 = sub i32 %x, 1\n  store i32 %e1, ptr %acc.addr\n  br label %merge\n\nmerge:\n  %final = load i32, ptr %acc.addr\n  ret i32 %final\n}`,
    explanation:
      '你可以直接在左侧编辑任意合法 LLVM IR（包括 add/sub/mul/shl/icmp/br/phi/alloca/load/store），点击单步调试实时查看每个基本块的执行与 Phi 来源解析！',
  },
  {
    id: 'slp-byte-pack',
    title: '06. SLP 向量化：小端字节聚合',
    subtitle: '连续 4 路 i8 访存与移位归约树打包为 <4 x i32> SIMD',
    mode: 'c-like',
    track: 'cpu',
    recommendedPasses: ['mem2reg', 'slp-vectorizer', 'dce'],
    defaultArgs: { 'p[0]': 0x78, 'p[1]': 0x56, 'p[2]': 0x34, 'p[3]': 0x12 },
    code: `#include <stdint.h>\n\nuint32_t load_u32_le(const uint8_t *p) {\n    return (uint32_t)p[0]\n         | ((uint32_t)p[1] << 8)\n         | ((uint32_t)p[2] << 16)\n         | ((uint32_t)p[3] << 24);\n}`,
    explanation:
      '开启 slp-vectorizer 后，4 路连续的 load i8 + zext + shl + or 归约树会被识别为同构向量树，直接打包为 load <4 x i8>、zext <4 x i32>、向量 shl 与 @llvm.vector.reduce.or.v4i32，并在 RISC-V RVV 预览中生成 vle8.v / vredor.vs 指令。',
  },
];

export const TARGET_DEEP_DIVE_TOPICS: TargetDeepDiveTopic[] = [
  {
    id: 'builtin-intrinsic',
    indexLabel: '01',
    title: '添加 Builtin 与 Intrinsic 全链路贯通',
    subtitle: '打通 Clang C 源码内建函数 → LLVM IR Intrinsic → 后端指令生成',
    phaseTag: '前端 Clang → IR → 后端 ISel',
    overview:
      '硬件专用指令（如点积、硬件 CRC、GPU Warp Shuffle 或矩阵乘加）无法直接用标准 C 算术表达。标准工程路径是：在 Clang 注册 Builtin 函数供用户源码调用，在 LLVM 声明 Target Intrinsic 保留高层语义穿过中端优化，最后在 SelectionDAG/GlobalISel 中映射为单条目标机器指令。',
    architectureFlow: [
      {
        step: '1. Clang Builtin 声明',
        component: 'clang/include/clang/Basic/BuiltinsToyArch.def',
        detail: '通过 BUILTIN(__builtin_toy_mac, "iiii", "nc") 注册函数名、参数签名与纯函数(const/nothrow)属性。',
      },
      {
        step: '2. Clang CodeGen 降级',
        component: 'clang/lib/CodeGen/CGBuiltin.cpp',
        detail: '在 EmitTargetBuiltinExpr() 中拦截 Builtin ID，调用 CGM.getIntrinsic(Intrinsic::toy_mac) 发射 IR Call。',
      },
      {
        step: '3. LLVM Intrinsic 定义',
        component: 'llvm/include/llvm/IR/IntrinsicsToyArch.td',
        detail: '使用 DefaultAttrsIntrinsic 定义参数类型与内存副作用属性（IntrNoMem 表示纯计算，IntrReadMem/IntrWriteMem 控制是否带 Chain 边）。',
      },
      {
        step: '4. 后端指令匹配或展开',
        component: 'ToyArchInstrInfo.td / ToyArchISelLowering.cpp',
        detail: '纯计算型 Intrinsic（ISD::INTRINSIC_WO_CHAIN）可直接在 .td 用 Pat 匹配；带内存/状态副作用的（INTRINSIC_W_CHAIN / VOID）在 LowerOperation 手工处理 Chain 依赖。',
      },
    ],
    keyRulesAndPitfalls: [
      {
        title: '区分 INTRINSIC_WO_CHAIN 与 INTRINSIC_W_CHAIN',
        description:
          '如果在 Intrinsics*.td 中声明了 IntrNoMem，SelectionDAG 会生成 INTRINSIC_WO_CHAIN（无 Chain 控制流输入）；一旦未标 IntrNoMem，就会生成带 Chain 的节点，若在 .td 中按无 Chain 的方式写 Pat 会静默匹配失败！',
        severity: 'critical',
      },
      {
        title: '利用 Intrinsics*.td 的 Commutative / Speculatable 属性',
        description:
          '给纯计算 Intrinsic 加上 [IntrNoMem, IntrSpeculatable]，中端 LICM 与 GVN 才能安全把它外提出循环或消除重复调用，否则中端会把它当作未知外部函数调用保守跳过优化。',
        severity: 'tip',
      },
    ],
    codeTabs: [
      {
        label: 'IntrinsicsToyArch.td',
        filePath: 'llvm/include/llvm/IR/IntrinsicsToyArch.td',
        code: `let TargetPrefix = "toyarch" in {\n  // 1. 纯计算 Intrinsic：乘累加 (a * b + c)，无内存副作用 (INTRINSIC_WO_CHAIN)\n  def int_toyarch_mac : DefaultAttrsIntrinsic<\n      [llvm_i32_ty], [llvm_i32_ty, llvm_i32_ty, llvm_i32_ty],\n      [IntrNoMem, IntrSpeculatable]>,\n      ClangBuiltin<"__builtin_toy_mac">; // 若签名简单可直接由 Clang 自动映射\n\n  // 2. 带副作用硬件屏障/DMA Intrinsic (INTRINSIC_VOID)\n  def int_toyarch_barrier : Intrinsic<[], [llvm_i32_ty], [IntrConvergent, IntrNoSync]>;\n}`,
      },
      {
        label: 'Clang CGBuiltin.cpp',
        filePath: 'clang/lib/CodeGen/TargetBuiltins/ToyArch.cpp',
        code: `Value *CodeGenFunction::EmitToyArchBuiltinExpr(unsigned BuiltinID, const CallExpr *E) {\n  switch (BuiltinID) {\n  case ToyArch::BI__builtin_toy_mac: {\n    Value *A = EmitScalarExpr(E->getArg(0));\n    Value *B = EmitScalarExpr(E->getArg(1));\n    Value *C = EmitScalarExpr(E->getArg(2));\n    Function *F = CGM.getIntrinsic(Intrinsic::toyarch_mac);\n    return Builder.CreateCall(F, {A, B, C});\n  }\n  default: return nullptr;\n  }\n}`,
      },
      {
        label: 'InstrInfo.td 后端匹配',
        filePath: 'llvm/lib/Target/ToyArch/ToyArchInstrInfo.td',
        code: `// 直接用 TableGen Pattern 匹配纯计算 Intrinsic\ndef MAC : FormatR4<0b1111011, (outs GPR:$rd), (ins GPR:$rs1, GPR:$rs2, GPR:$rs3),\n  "mac\\t$rd, $rs1, $rs2, $rs3",\n  [(set GPR:$rd, (int_toyarch_mac GPR:$rs1, GPR:$rs2, GPR:$rs3))]>;\n\n// 若是带 Chain 的 Intrinsic，在 ToyArchISelLowering.cpp 中处理：\n// case ISD::INTRINSIC_VOID: return lowerToyBarrier(Op, DAG);`,
      },
    ],
  },
  {
    id: 'custom-type-datalayout',
    indexLabel: '02',
    title: '自定义数据类型与 DataLayout 深度设计',
    subtitle: '扩展 TargetExtType / MVT / EVT，以及 DataLayout 每一位字段的精确契约',
    phaseTag: 'IR 类型系统 → SelectionDAG 合法化',
    overview:
      '当目标硬件拥有非传统类型（例如 Matrix Tile 寄存器、不透明硬件句柄、bfloat16 或非 8 幂次整数 i24/i48）时，需决定是在 IR 层引入 TargetExtType，还是在后端扩展 MVT（MachineValueType）枚举，并确保 DataLayout 与硬件内存布局严丝合缝。',
    architectureFlow: [
      {
        step: '1. IR 层不透明扩展类型',
        component: 'llvm::TargetExtType (如 target("spirv.Image") / target("riscv.vector"))',
        detail: '现代 LLVM 推荐用 TargetExtType 表达无法被通用优化器拆解的硬件状态/矩阵块，可配置 HasZeroInit、CanBeGlobal 等属性。',
      },
      {
        step: '2. 后端 MVT 与 ValueTypes.td',
        component: 'llvm/include/llvm/CodeGenTypes/MachineValueType.h & ValueTypes.td',
        detail: 'MVT 是枚举（如 MVT::i32、MVT::nxv4i32 可伸缩向量、MVT::bf16）。若需真正进入寄存器和指令选择，必须在两处同步新增 MVT 枚举值及位宽定义。',
      },
      {
        step: '3. EVT 扩展类型桥接',
        component: 'llvm::EVT (Extended Value Type)',
        detail: 'IR 中可能出现 MVT 未收录的任意位宽（如 i24、i128），EVT 可封装任意 LLVM Type，并在 Type Legalization 阶段被拆分/提升为合法 MVT。',
      },
      {
        step: '4. DataLayout 内存契约',
        component: 'TargetMachine::createDataLayout()',
        detail: '告知 Clang、GEP、SROA、Vectorize 与后端堆栈：大小端、指针位宽、多地址空间大小以及各类型 ABI 对齐规则。',
      },
    ],
    keyRulesAndPitfalls: [
      {
        title: 'DataLayout 字符串必须前后端完全一致',
        description:
          '例如 "e-m:e-p:64:64-p3:32:32-i64:64-n32:64-S128"：e 表示小端；m:e 为 ELF 符号修饰；p:64:64 表示默认 AS(0) 指针 64 位且 64 位对齐；p3:32:32 表示 GPU Shared Mem AS(3) 指针仅 32 位；n32:64 表示原生整数寄存器支持 32/64 位（决定 InstCombine 是否合并运算）；S128 表示栈 16 字节对齐。',
        severity: 'critical',
      },
      {
        title: '慎改 MachineValueType.h，优先评估组合向量或 TargetExtType',
        description:
          '修改 MVT 会触发全局 CodeGen 大量 switch 补全及 TableGen 类型推理；如果是矩阵块/专用寄存器状态，使用 TargetExtType + Intrinsic 并在 TargetLowering::getRegisterTypeForCallingConv() 映射最稳妥。',
        severity: 'tip',
      },
    ],
    codeTabs: [
      {
        label: 'DataLayout 完整拆解',
        filePath: 'llvm/lib/Target/ToyArch/ToyArchTargetMachine.cpp',
        code: `// 典型异构/GPU/CPU DataLayout 规范解读：\nstatic std::string computeDataLayout(const Triple &TT) {\n  // e        : 小端序 (Little-Endian, 大端为 E)\n  // m:e      : ELF 符号修饰规则 (Mach-O 为 m:o)\n  // p:64:64  : addrspace(0) 指针占 64bit, ABI对齐 64bit\n  // p3:32:32 : GPU Shared Memory addrspace(3) 指针占 32bit\n  // i64:64   : 64位整数按 64bit 对齐\n  // v128:128 : 128位向量按 128bit 对齐\n  // n32:64   : 原生标量整数宽度为 32bit 与 64bit (影响 LSR 与 InstCombine)\n  // S128     : 栈帧必须保持 128bit (16字节) 对齐\n  return "e-m:e-p:64:64-p3:32:32-i64:64-v128:128-n32:64-S128";\n}`,
      },
      {
        label: 'ValueTypes.td 新增类型',
        filePath: 'llvm/include/llvm/CodeGen/ValueTypes.td',
        code: `// 若需添加自定义 256-bit 矩阵瓦片类型 (配合 MachineValueType.h 修改):\ndef tile256 : ValueType<256, 255>; // 仅示例：Size=256 bits, EnumVal=255\n\n// 更现代的方案：在 IR 层使用 TargetExtType，无需改全局 MVT：\n// %mat = call target("toy.tile", 16, 16) @llvm.toy.zero_tile()`,
      },
    ],
  },
  {
    id: 'regclass-type-mapping',
    indexLabel: '03',
    title: '寄存器类 (RegisterClass) 与类型 (MVT) 映射机制',
    subtitle: '深入 addRegisterClass、computeRegisterProperties 与子寄存器拆分原理',
    phaseTag: '后端初始化 · Type Legalizer',
    overview:
      'LLVM 后端如何知道 i32 放进 GPR、f32 放进 FPR、i64 在 32 位机器上需要拆成两条 i32 指令？核心就在于 TargetLowering 构造时注册的 addRegisterClass(MVT, RegClass) 映射表以及随之调用的 computeRegisterProperties()。',
    architectureFlow: [
      {
        step: '1. RegisterClass 绑定 MVT 列表',
        component: 'ToyArchRegisterInfo.td',
        detail: 'def GPR : RegisterClass<"ToyArch", [i32], 32, ...> 中的 [i32] 声明了该物理寄存器组原生可容纳的机器类型与 Spill 栈槽大小(32bit)。',
      },
      {
        step: '2. SubRegIndex 建模高低半部分',
        component: 'RegisterWithSubRegs / SubRegIndex',
        detail: '如 64 位寄存器 D0 由两个 32 位浮点寄存器 S0/S1 组成，或 x86 EAX/AX/AL 重叠。通过 SubRegIndices + CoveredBySubRegs 告诉 RegAlloc 它们的物理冲突关系！',
      },
      {
        step: '3. 注册合法类与计算类型动作',
        component: 'TargetLoweringBase::addRegisterClass + computeRegisterProperties',
        detail: 'addRegisterClass(MVT::i32, &ToyArch::GPRRegClass) 将 i32 标为 TypeLegal；未注册的类型由 computeRegisterProperties 自动推导为 TypePromoteInteger (如 i8->i32) 或 TypeExpandInteger (如 i64->2xi32)。',
      },
      {
        step: '4. 寄存器约束交叉与超类选择',
        component: 'getLargestLegalSuperClass / getMinimalPhysRegClass',
        detail: 'RegAllocGreedy 分配物理寄存器时允许把窄类（如 GPRNoX0）放宽到合法超类（GPR）以减少 Spill，而指令编码约束则保留在 MachineOperand 的 RegClass 中。',
      },
    ],
    keyRulesAndPitfalls: [
      {
        title: '漏掉 computeRegisterProperties() 会导致 ISel 崩溃',
        description:
          '在 TargetLowering 构造函数末尾必须调用 computeRegisterProperties(TRI)。否则所有未显式调用 addRegisterClass 的类型（如 i1、i8、i16）的 TransformType 映射表为空，SelectionDAG 直接断言失败。',
        severity: 'critical',
      },
      {
        title: '对齐位宽与溢出槽大小 (RegClass Alignment)',
        description:
          'RegisterClass 第三个参数（如 32 或 64）决定了 Spill 到栈上时 MachineFrameInfo 分配的对齐和大小；若 GPU VGPR 按 32-bit 存但误写成 64，会导致大量无效栈空间浪费。',
        severity: 'tip',
      },
    ],
    codeTabs: [
      {
        label: 'SubReg 与 RegisterClass',
        filePath: 'llvm/lib/Target/ToyArch/ToyArchRegisterInfo.td',
        code: `// 子寄存器索引：用于 64-bit 寄存器拆分为两个 32-bit 子寄存器\ndef sub_lo : SubRegIndex<32>;\ndef sub_hi : SubRegIndex<32, 32>;\n\nlet SubRegIndices = [sub_lo, sub_hi], CoveredBySubRegs = 1 in {\n  def D0 : RegisterWithSubRegs<"d0", [F0, F1]>;\n}\n\n// 声明寄存器类及其支持的 MVT 类型集合与 Spill 对齐\ndef GPR32 : RegisterClass<"ToyArch", [i32], 32, (add (sequence "X%u", 10, 17), X5, X6, X7)>;\ndef FPR64 : RegisterClass<"ToyArch", [f64, i64], 64, (add D0)>;`,
      },
      {
        label: 'TargetLowering 类型映射',
        filePath: 'llvm/lib/Target/ToyArch/ToyArchISelLowering.cpp',
        code: `ToyArchTargetLowering::ToyArchTargetLowering(const TargetMachine &TM, const ToyArchSubtarget &STI)\n    : TargetLowering(TM), Subtarget(STI) {\n  // 1. 告知后端 i32 合法，物理载体是 GPR32\n  addRegisterClass(MVT::i32, &ToyArch::GPR32RegClass);\n  if (STI.hasFPU())\n    addRegisterClass(MVT::f64, &ToyArch::FPR64RegClass);\n\n  // 2. 自动推导其余所有类型的合法化策略：\n  //    i1/i8/i16 -> Promote 为 i32; i64 -> Expand 为一对 i32\n  computeRegisterProperties(STI.getRegisterInfo());\n\n  // 3. 配置布尔值扩展规则 (ZeroOrOneBooleanContent vs UndefinedBooleanContent)\n  setBooleanContents(ZeroOrOneBooleanContent);\n}`,
      },
    ],
  },
  {
    id: 'isel-callingconv',
    indexLabel: '04',
    title: '指令 ISel 实现与完整函数调用 (CallingConv)',
    subtitle: 'ComplexPattern 寻址匹配、参数传递 (LowerCall) 与堆栈平衡全流程',
    phaseTag: '后端核心 · SelectionDAGISel',
    overview:
      '后端不仅要把加减法选成机器指令，还要处理复杂的基址+偏移访存模式（ComplexPattern）以及跨函数 ABI 调用契约：Caller 如何在 Call 前把参数放入寄存器/栈帧、保护 Caller-saved 寄存器，以及 Callee 如何从约定位置接住参数。',
    architectureFlow: [
      {
        step: '1. ComplexPattern 与寻址折叠',
        component: 'SelectAddr(SDValue Addr, SDValue &Base, SDValue &Offset)',
        detail: '在 ISelDAGToDAG 中识别 (add ptr, simm12) 或 FrameIndex，把两条指令（地址加法 + 访存）直接折叠为单条 LW rd, imm(rs1)。',
      },
      {
        step: '2. LowerFormalArguments (Callee 收参)',
        component: 'CCState::AnalyzeFormalArguments + LiveIn',
        detail: '按 CallingConv.td 分配参数位置：若在寄存器中（如 a0），通过 MF.addLiveIn + DAG.getCopyFromReg 取值；若在栈上，则创建 FixedStack FrameIndex 并发射 Load。',
      },
      {
        step: '3. LowerCall (Caller 传参)',
        component: 'CALLSEQ_START -> CopyToReg -> CALL -> CALLSEQ_END',
        detail: '用 CALLSEQ_START 声明栈参数区大小，依次生成 Store（栈参数）与 CopyToReg（寄存器参数 + Glue 串行链），发射目标 CALL 后用 CALLSEQ_END 回收栈区并读取返回值 CopyFromReg。',
      },
      {
        step: '4. 可变参数 (VarArgs) 与大结构体 (ByVal/SRet)',
        component: 'ISD::VASTART / CCValAssign',
        detail: '通过 Flags.isByVal() 触发 memcpy 栈拷贝，Flags.isSRet() 将返回值隐藏指针作为第一个隐式寄存器参数传递。',
      },
    ],
    keyRulesAndPitfalls: [
      {
        title: 'CALLSEQ_START 与 CALLSEQ_END 必须严格配对且传递 Chain/Glue',
        description:
          'FrameLowering 依靠成对的 ADJCALLSTACKDOWN / ADJCALLSTACKUP 伪指令计算调用前后动态栈调整量；若未正确链接 Glue 链，寄存器分配前指令调度可能把传参 CopyToReg 移到栈帧调整之外。',
        severity: 'critical',
      },
      {
        title: 'RegMask 决定 Caller-saved 寄存器生死',
        description:
          '发射 CALL 节点时必须附带 RegisterMask（由 TRI::getCallPreservedMask 返回），告诉寄存器分配器：除 Callee-saved 之外的所有寄存器在函数调用后都会被破坏，必须提前溢出或移至 s0-s11！',
        severity: 'tip',
      },
    ],
    codeTabs: [
      {
        label: 'ComplexPattern 寻址',
        filePath: 'llvm/lib/Target/ToyArch/ToyArchISelDAGToDAG.cpp',
        code: `bool ToyArchDAGToDAGISel::SelectAddr(SDValue Addr, SDValue &Base, SDValue &Offset) {\n  // 1. 如果是栈槽 FrameIndex，直接折叠为 Base=FI, Offset=0\n  if (auto *FIN = dyn_cast<FrameIndexSDNode>(Addr)) {\n    Base = CurDAG->getTargetFrameIndex(FIN->getIndex(), MVT::i32);\n    Offset = CurDAG->getTargetConstant(0, SDLoc(Addr), MVT::i32);\n    return true;\n  }\n  // 2. 如果是 (add Ptr, Const12)，折叠为 Offset=Const12\n  if (Addr.getOpcode() == ISD::ADD) {\n    if (auto *CN = dyn_cast<ConstantSDNode>(Addr.getOperand(1))) {\n      if (isInt<12>(CN->getSExtValue())) {\n        Base = Addr.getOperand(0);\n        Offset = CurDAG->getTargetConstant(CN->getSExtValue(), SDLoc(Addr), MVT::i32);\n        return true;\n      }\n    }\n  }\n  Base = Addr;\n  Offset = CurDAG->getTargetConstant(0, SDLoc(Addr), MVT::i32);\n  return true;\n}`,
      },
      {
        label: 'LowerCall 核心实现',
        filePath: 'llvm/lib/Target/ToyArch/ToyArchISelLowering.cpp',
        code: `SDValue ToyArchTargetLowering::LowerCall(CallLoweringInfo &CLI, SmallVectorImpl<SDValue> &InVals) const {\n  SelectionDAG &DAG = CLI.DAG;\n  SDLoc &DL = CLI.DL;\n  CCState CCInfo(CLI.CallConv, CLI.IsVarArg, DAG.getMachineFunction(), ArgLocs, *DAG.getContext());\n  CCInfo.AnalyzeCallOperands(CLI.Outs, CC_ToyArch);\n\n  unsigned NumBytes = CCInfo.getStackSize();\n  SDValue Chain = DAG.getCALLSEQ_START(CLI.Chain, NumBytes, 0, DL);\n  SDValue InGlue;\n  SmallVector<std::pair<unsigned, SDValue>, 8> RegsToPass;\n  for (unsigned i = 0; i < ArgLocs.size(); ++i) {\n    if (ArgLocs[i].isRegLoc())\n      RegsToPass.push_back({ArgLocs[i].getLocReg(), CLI.OutVals[i]});\n    else /* 生成 StackPtr + Offset 的 Store */;\n  }\n  for (auto &[Reg, Val] : RegsToPass) {\n    Chain = DAG.getCopyToReg(Chain, DL, Reg, Val, InGlue);\n    InGlue = Chain.getValue(1);\n  }\n  // 附带 RegMask 通知 RegAlloc 哪些寄存器会在调用中被踩掉\n  const uint32_t *Mask = STI.getRegisterInfo()->getCallPreservedMask(DAG.getMachineFunction(), CLI.CallConv);\n  SDValue Ops[] = {Chain, Callee, DAG.getRegisterMask(Mask), InGlue};\n  Chain = DAG.getNode(ToyArchISD::CALL, DL, DAG.getVTList(MVT::Other, MVT::Glue), Ops);\n  Chain = DAG.getCALLSEQ_END(Chain, NumBytes, 0, Chain.getValue(1), DL);\n  return LowerCallResult(Chain, Chain.getValue(1), CLI, InVals);\n}`,
      },
    ],
  },
  {
    id: 'sched-model-hazards',
    indexLabel: '05',
    title: '调度模型 (MCSchedModel)、调度 Pass 与流水线冒险',
    subtitle: '微架构资源建模、自定义 MachineSchedStrategy 与硬件冒险 (Hazard) 消解',
    phaseTag: 'Pre-RA & Post-RA 调度 · 微架构流水线',
    overview:
      '现代编译器调度分为两个阶段：寄存器分配前的 MachineScheduler（兼顾隐藏延迟与抑制寄存器压力）与分配后的 PostRAScheduler（处理真实物理寄存器冲突与硬件冒险）。一个合格的 Target 需要用 TableGen 构建准确的 MCSchedModel，并在缺乏硬件互锁（Interlock）时实现 HazardRecognizer 插入气泡或重排指令。',
    architectureFlow: [
      {
        step: '1. MCSchedModel 微架构描述',
        component: 'ToyArchSchedule.td (ProcResource / SchedWriteRes)',
        detail: '声明 IssueWidth（单周期发射数）、MicroOpBufferSize（0=按序发射 In-Order，>0=乱序发射 ROB 大小）、功能单元资源 (ALU/LSU/FPU) 与各指令读写延迟及旁路前递 (ReadAdvance)。',
      },
      {
        step: '2. 构建调度 DAG (SUnit & SDep)',
        component: 'ScheduleDAGInstrs::buildSchedGraph',
        detail: '将基本块内每条 MachineInstr 包装为 SUnit，建立四类依赖边：Data (RAW)、Anti (WAR)、Output (WAW) 以及 Order (内存/控制屏障)，并标注边延迟 Latency。',
      },
      {
        step: '3. 编写自定义调度策略 (MachineSchedStrategy)',
        component: 'TargetPassConfig::createMachineScheduler',
        detail: '继承 GenericScheduler 或 MachineSchedStrategy，覆写 tryCandidate() 实现自定义打分（如：GPU 优先控制 VGPR 压力高于 ILP；VLIW 打包器优先填满长指令字槽位）。',
      },
      {
        step: '4. 流水线冒险识别与 NOP 插入',
        component: 'ScoreboardHazardRecognizer / PostRAScheduler',
        detail: '在 TargetInstrInfo::CreateTargetPostRAHazardRecognizer 中构建冒险识别器：检测结构冒险（端口拥挤）与数据冒险（Load-Use 延迟）。若硬件无自动 Stall 互锁，返回 NoopHazard 强制插入 NOP！',
      },
    ],
    keyRulesAndPitfalls: [
      {
        title: 'In-Order CPU 必须将 MicroOpBufferSize 设为 0',
        description:
          'MicroOpBufferSize = 0 时，GenericScheduler 会严格把发射端口占用当作硬约束进行周期精确模拟；若误设为 > 0（乱序 CPU 模式），调度器会假设硬件重排序缓冲能吸收结构冒险而不再避开功能单元冲突！',
        severity: 'critical',
      },
      {
        title: '无硬件互锁芯片的 Post-RA 强制插 NOP',
        description:
          '对于早期 RISC、DSP 或部分定制 AI 协处理器，如果 Load 需要 3 个周期才写回且硬件不会自动停顿，必须开启 PostRAScheduler 并在 HazardRecognizer::getHazardType() 中对未满足 Scoreboard 的指令返回 NoopHazard，由 PostRAInsertNOOPs 自动补足空指令。',
        severity: 'tip',
      },
    ],
    codeTabs: [
      {
        label: 'MCSchedModel (.td)',
        filePath: 'llvm/lib/Target/ToyArch/ToyArchSchedule.td',
        code: `def ToyArchModel : SchedMachineModel {\n  let IssueWidth = 2;          // 双发射超标量\n  let MicroOpBufferSize = 0;   // 0 表示按序 (In-Order) 流水线\n  let LoadLatency = 3;         // Load 到 Use 默认 3 周期延迟\n  let CompleteModel = 0;       // 未显式绑定的指令使用默认调度类\n}\n\nlet SchedModel = ToyArchModel in {\n  def UnitALU : ProcResource<2>; // 2 个整数 ALU\n  def UnitLSU : ProcResource<1>; // 1 个访存单元 (结构资源约束)\n\n  def WriteALU : SchedWriteRes<[UnitALU]> { let Latency = 1; }\n  def WriteLoad : SchedWriteRes<[UnitLSU]> { let Latency = 3; }\n  // 旁路前递：第二周期即可从 ALU 旁路拿到结果，延迟减 1\n  def ReadALU : SchedReadAdvance<1, [WriteALU]>;\n\n  def : InstRW<[WriteALU], (instregex "^(ADD|SUB|ADDI)$")>;\n  def : InstRW<[WriteLoad], (instrs LW)>;\n}`,
      },
      {
        label: '自定义调度 Pass 适配',
        filePath: 'llvm/lib/Target/ToyArch/ToyArchMachineScheduler.cpp',
        code: `class ToyArchSchedStrategy : public GenericScheduler {\npublic:\n  ToyArchSchedStrategy(const MachineSchedContext *C) : GenericScheduler(C) {}\nprotected:\n  bool tryCandidate(SchedCandidate &Cand, SchedCandidate &TryCand, SchedBoundary *Zone) const override {\n    // 自定义启发式：在寄存器压力超过阈值时，优先调度能释放虚拟寄存器的指令\n    if (DAG->getRegPressure().Excess.size() > 0) {\n      if (TryCand.RPDelta.Excess.getUnitInc() < Cand.RPDelta.Excess.getUnitInc())\n        return true;\n    }\n    return GenericScheduler::tryCandidate(Cand, TryCand, Zone);\n  }\n};\n\n// 在 ToyArchTargetMachine.cpp PassConfig 中注册：\nScheduleDAGInstrs *ToyArchPassConfig::createMachineScheduler(MachineSchedContext *C) const {\n  return new ScheduleDAGMILive(C, std::make_unique<ToyArchSchedStrategy>(C));\n}`,
      },
      {
        label: '流水线冒险识别器',
        filePath: 'llvm/lib/Target/ToyArch/ToyArchHazardRecognizer.cpp',
        code: `class ToyArchHazardRecognizer : public ScoreboardHazardRecognizer {\n  unsigned LoadCooldown = 0;\npublic:\n  HazardType getHazardType(SUnit *SU, int Stalls) override {\n    const MachineInstr *MI = SU->getInstr();\n    // 数据冒险：上一条为 Load 且当前指令读取其目的寄存器而冷却未满\n    if (LoadCooldown > 0 && usesLastLoadedReg(MI))\n      return NoopHazard; // 触发硬件无互锁下的 NOP 插入或换指令重排\n    return ScoreboardHazardRecognizer::getHazardType(SU, Stalls);\n  }\n  void EmitInstruction(SUnit *SU) override {\n    LoadCooldown = SU->getInstr()->mayLoad() ? 2 : (LoadCooldown ? LoadCooldown - 1 : 0);\n    ScoreboardHazardRecognizer::EmitInstruction(SU);\n  }\n};`,
      },
    ],
  },
  {
    id: 'pseudo-instructions',
    indexLabel: '06',
    title: '伪指令 (Pseudo Instruction) 定义、映射与展开时机',
    subtitle: '区分 Pre-RA 自定义插入器 (Multi-BB) 与 Post-RA 单块展开的正确选型',
    phaseTag: 'TableGen Pseudo → Pre-RA / Post-RA 展开',
    overview:
      '许多逻辑操作在指令选择阶段无法直接写成单条硬件指令（例如：32 位大立即数拆分为 LUI+ADDI、函数调用栈帧预留 ADJCALLSTACK、或带分支循环的原子 CAS）。LLVM 使用 Pseudo 指令作为过渡桥梁，并在恰当阶段展开为真实机器指令序列。',
    architectureFlow: [
      {
        step: '1. TableGen 声明 Pseudo 属性',
        component: 'ToyArchInstrInfo.td (isPseudo = 1, isCodeGenOnly = 1)',
        detail: '不生成二进制编码与汇编文本格式，仅参与指令选择、寄存器分配或栈帧管理。',
      },
      {
        step: '2. 路线 A：Pre-RA 展开 (EmitInstrWithCustomInserter)',
        component: 'usesCustomInserter = 1 -> TargetLowering::EmitInstrWithCustomInserter',
        detail: '适用场景：展开后需要新增基本块与条件跳转分支（例如原子比较交换 Loop、条件 Select 转为分支）。因为 RegAlloc 尚未运行，可自由使用虚拟寄存器与构建 Phi！',
      },
      {
        step: '3. 路线 B：Post-RA 展开 (expandPostRAPseudo)',
        component: 'TargetInstrInfo::expandPostRAPseudo(MachineInstr &MI)',
        detail: '适用场景：只需在同一基本块内拆成多条固定物理寄存器指令（如 LI32 rd, imm -> LUI rd, %hi + ADDI rd, rd, %lo；或 PseudoRET -> JALR zero, ra, 0）。此时物理寄存器已分配完毕。',
      },
      {
        step: '4. 维护 Kill 标志与调试位置 DebugLoc',
        component: 'BuildMI(..., DL, ...).addReg(Reg, getKillRegState(...))',
        detail: '展开后必须继承原 Pseudo 的 DebugLoc 与 MemOperands，并调用 MI.eraseFromParent() 删掉原伪指令节点，否则触发 -verify-machineinstrs 报错。',
      },
    ],
    keyRulesAndPitfalls: [
      {
        title: '绝对不要在 expandPostRAPseudo 中创建新的 BasicBlock',
        description:
          'Post-RA 阶段 LiveIntervals 与 CFG 分析基本固化，若需要插入循环或条件分支块（比如展开原子 Compare-And-Swap 或软除法循环），必须设置 usesCustomInserter = 1 并在 ISel 之后的 EmitInstrWithCustomInserter 中展开！',
        severity: 'critical',
      },
      {
        title: '别忘了在 Post-RA 展开时保留隐式定义/使用 (Implicit Ops)',
        description:
          '例如展开 PseudoRET 时，返回值寄存器（a0）往往作为隐式操作数挂在 PseudoRET 上防止死代码消除把返回值算子删掉，展开为真实 RET/JALR 时需确保活性不丢失。',
        severity: 'tip',
      },
    ],
    codeTabs: [
      {
        label: 'TableGen 伪指令定义',
        filePath: 'llvm/lib/Target/ToyArch/ToyArchInstrInfo.td',
        code: `// 1. 同一块内 Post-RA 展开：大立即数加载 LI32\nlet isPseudo = 1, isCodeGenOnly = 1, isAsCheapAsAMove = 1 in\ndef PseudoLI32 : InstToy<(outs GPR:$rd), (ins i32imm:$imm), "",\n  [(set GPR:$rd, imm:$imm)]>;\n\n// 2. 需要新建控制流块的 Pre-RA 展开：条件 Select\nlet usesCustomInserter = 1, isPseudo = 1 in\ndef PseudoSelect : InstToy<(outs GPR:$dst), (ins GPR:$cond, GPR:$t, GPR:$f), "",\n  [(set GPR:$dst, (select GPR:$cond, GPR:$t, GPR:$f))]>;`,
      },
      {
        label: 'Post-RA 与 Pre-RA 展开实现',
        filePath: 'llvm/lib/Target/ToyArch/ToyArchInstrInfo.cpp',
        code: `// 路线 B：Post-RA 在当前块展开 PseudoLI32 -> LUI + ADDI\nbool ToyArchInstrInfo::expandPostRAPseudo(MachineInstr &MI) const {\n  if (MI.getOpcode() != ToyArch::PseudoLI32) return false;\n  MachineBasicBlock &MBB = *MI.getParent();\n  DebugLoc DL = MI.getDebugLoc();\n  Register Dst = MI.getOperand(0).getReg();\n  int64_t Imm = MI.getOperand(1).getImm();\n  int64_t Hi20 = (Imm + 0x800) >> 12;\n  int64_t Lo12 = SignExtend64<12>(Imm);\n\n  BuildMI(MBB, MI, DL, get(ToyArch::LUI), Dst).addImm(Hi20);\n  BuildMI(MBB, MI, DL, get(ToyArch::ADDI), Dst).addReg(Dst).addImm(Lo12);\n  MI.eraseFromParent();\n  return true;\n}\n\n// 路线 A：在 ToyArchTargetLowering::EmitInstrWithCustomInserter 展开 PseudoSelect\n// 可安全创建 SinkBB / FalseBB 并插入 PHI 指令！`,
      },
    ],
  },
  {
    id: 'dag-combine-pitfalls',
    indexLabel: '07',
    title: '指令 Combine 机制、自定义融合与死循环陷阱',
    subtitle: '深入 PerformDAGCombine、全局阶段门控 (Before/After Legalize) 与工作表防震荡',
    phaseTag: 'SelectionDAGCombiner · InstCombine',
    overview:
      'DAGCombiner 会在 SelectionDAG 生命周期的不同阶段运行多轮（Initial -> AfterLegalizeTypes -> AfterLegalizeVectorOps -> AfterLegalizeDAG），负责将多条节点融合为硬件专用指令（如 FMA 乘加融合、位域提取 BEXTR、Load 合并）。编写自定义 Combine 极易踩中阶段错配与死循环陷阱。',
    architectureFlow: [
      {
        step: '1. 声明需要拦截的 ISD Opcode',
        component: 'TargetLowering::setTargetDAGCombine(ISD::ADD / ISD::SHL / ...)',
        detail: '只有在此显式注册的节点类型（包括 TargetISD 自定义节点），DAGCombiner 才会回调你的 PerformDAGCombine()。',
      },
      {
        step: '2. 检查 Combiner 当前所处阶段',
        component: 'DAGCombinerInfo::isBeforeLegalize() / isCalledByLegalizer()',
        detail: '非常关键！若在类型合法化前把 i64 合成特定节点，可能干扰 TypeLegalizer；若在 AfterLegalizeDAG 阶段生成了非法类型的节点，会直接触发 "Do not know how to legalize" 崩溃！',
      },
      {
        step: '3. 构造新节点并正确通知 Worklist',
        component: 'DCI.CombineTo(N, NewVal) vs 直接 return NewVal',
        detail: '返回非空 SDValue 时，DAGCombiner 自动用其替换 N 并把 N 的使用者重新入队；若替换多返回值节点（如带 Chain 的 Load），必须用 DCI.CombineTo(N, {Val, Chain})。',
      },
      {
        step: '4. 避免 Combine 震荡死循环',
        component: '单调规范化 (Canonicalization) 不变量',
        detail: '如果通用 DAGCombiner 把 (sub x, (shl y, 1)) 改写，而你的 TargetCombine 又改回原状，工作表将无限循环直到超时或内存耗尽。',
      },
    ],
    keyRulesAndPitfalls: [
      {
        title: '陷阱一：两条规则相互转换导致 Combine 死循环',
        description:
          '例如通用 Combiner 倾向把 mul x, 3 改为 (add (shl x, 1), x)，而你的 TargetCombine 又把 (add (shl x, 1), x) 改回目标节点或另一形式；务必检查 !DCI.isBeforeLegalize()（在通用合法化之后再做目标专属融合），并保证改写方向单调不可逆（如只向 TargetISD::SHLADD 专用节点收敛）。',
        severity: 'critical',
      },
      {
        title: '陷阱二：合并 Load/Store 时破坏 Memory Chain 或遗漏别名依赖',
        description:
          '将两个相邻 i32 Load 合并为一个 i64 Load 时，必须通过 Chain 依赖确保中间没有其它可能写该地址的 Store，合并后要用 DCI.CombineTo 更新所有旧节点的 Chain 输出，并用 DAG.makeEquivalentMemoryOrdering 维持内存序！',
        severity: 'critical',
      },
      {
        title: '陷阱三：多用 hasOneUse() 防止指令总数反而膨胀',
        description:
          '在把 (add (mul a, b), c) 融合成 FMA/MAC 前，如果 (mul a, b) 还有其它使用者（!MulNode.hasOneUse()），强行融合会保留原 mul 并额外多出一条 mac，反而增加指令与寄存器压力。',
        severity: 'tip',
      },
    ],
    codeTabs: [
      {
        label: 'PerformDAGCombine 模板',
        filePath: 'llvm/lib/Target/ToyArch/ToyArchISelLowering.cpp',
        code: `// 构造函数注册需要拦截的节点：\nsetTargetDAGCombine(ISD::ADD);\n\nSDValue ToyArchTargetLowering::PerformDAGCombine(SDNode *N, DAGCombinerInfo &DCI) const {\n  SelectionDAG &DAG = DCI.DAG;\n  switch (N->getOpcode()) {\n  case ISD::ADD: {\n    // 门控 1：等通用合法化完成后再融合成目标专用节点，防止被后续通用规则逆转导致死循环\n    if (DCI.isBeforeLegalize() || DCI.isCalledByLegalizer())\n      return SDValue();\n\n    SDValue LHS = N->getOperand(0), RHS = N->getOperand(1);\n    // 门控 2：检查 hasOneUse()，避免原乘法仍被保留造成指令膨胀\n    if (LHS.getOpcode() == ISD::MUL && LHS.hasOneUse()) {\n      EVT VT = N->getValueType(0);\n      if (VT == MVT::i32) {\n        return DAG.getNode(ToyArchISD::MAC, SDLoc(N), VT,\n                           LHS.getOperand(0), LHS.getOperand(1), RHS);\n      }\n    }\n    break;\n  }\n  }\n  return SDValue();\n}`,
      },
      {
        label: '带 Chain 节点合并 (CombineTo)',
        filePath: 'llvm/lib/Target/ToyArch/ToyArchISelLowering.cpp',
        code: `// 合并带 Chain 的节点（例如 Load 合并）必须用 DCI.CombineTo 同步替换数据与 Chain！\nSDValue NewLoad = DAG.getLoad(MVT::i64, DL, Chain, BasePtr, MachinePointerInfo());\nDCI.CombineTo(LoadLo, NewLoVal, NewLoad.getValue(1));\nDCI.CombineTo(LoadHi, NewHiVal, NewLoad.getValue(1));\nreturn SDValue(N, 0); // 标记已由 CombineTo 处理`,
      },
    ],
  },
];

