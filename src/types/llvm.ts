export type NavSection = 'pipeline' | 'passes' | 'debugger' | 'target-guide' | 'capabilities';

export type TargetTrack = 'cpu' | 'gpu';

export interface PipelineStageDetail {
  id: string;
  phase: 'frontend' | 'middleend' | 'backend';
  title: string;
  llvmSubsystem: string;
  summary: string;
  keyDataStructures: string[];
  cpuSpecifics: string;
  gpuSpecifics: string;
  canDoHere: string[];
  sampleInput: string;
  sampleOutput: string;
}

export interface TargetHookSpec {
  className: string;
  methodSignature: string;
  purpose: string;
  cpuOverride: string;
  gpuOverride: string;
}

export type PassCategory = 'ir-ssa' | 'scalar-opt' | 'loop-vec' | 'gpu-simt' | 'backend-codegen';

export interface PassSpec {
  id: string;
  name: string;
  cliFlag: string;
  category: PassCategory;
  phaseLabel: string;
  summary: string;
  coreIdea: string;
  algorithmSteps: string[];
  complexity: string;
  preserves: string[];
  invalidates: string[];
  targetHooks: TargetHookSpec[];
  beforeIR: string;
  afterIR: string;
  cppSkeleton: string;
}

export interface TargetGuideStep {
  id: string;
  stepNumber: number;
  title: string;
  subtitle: string;
  directoryScope: string;
  goal: string;
  keyConcepts: string[];
  files: {
    path: string;
    language: 'cpp' | 'tablegen' | 'cmake';
    description: string;
    code: string;
  }[];
  verifyCommand: string;
  commonPitfall: string;
}

export interface PhaseCapabilityGroup {
  id: string;
  phase: string;
  stageRange: string;
  irForm: string;
  summary: string;
  capabilities: {
    title: string;
    description: string;
    llvmEntryPoint: string;
    useCase: string;
  }[];
}

// ==========================================
// Real In-Browser LLVM IR & Debugger Types
// ==========================================

export type PassId =
  | 'mem2reg'
  | 'instcombine'
  | 'sccp'
  | 'gvn'
  | 'licm'
  | 'dce'
  | 'structurize-cfg';

export interface IRInstruction {
  id: string;
  raw: string;
  dest?: string; // e.g. "%0" or "%sum.1"
  opcode: string; // alloca, store, load, add, sub, mul, sdiv, srem, shl, icmp, br, ret, phi, call, getelementptr
  type?: string; // i32, i1, ptr, void
  args: string[]; // parsed operands / metadata tokens
  pred?: string; // for icmp: eq, ne, slt, sle, sgt, sge
  phiPairs?: { val: string; label: string }[];
  brCond?: string;
  brTrue?: string;
  brFalse?: string;
  brTarget?: string;
  comment?: string;
  isUniform?: boolean; // GPU UniformityAnalysis flag
}

export interface IRBasicBlock {
  label: string;
  instructions: IRInstruction[];
  predecessors: string[];
  successors: string[];
  loopDepth?: number;
  isDivergentBranch?: boolean;
}

export interface IRFunction {
  name: string;
  returnType: string;
  params: { type: string; name: string }[];
  blocks: IRBasicBlock[];
  isGpuKernel?: boolean;
}

export interface PassExecutionLog {
  passId: PassId;
  passName: string;
  changed: boolean;
  summary: string;
  actions: string[];
  irSnapshot: string;
}

export interface SandboxPreset {
  id: string;
  title: string;
  subtitle: string;
  mode: 'c-like' | 'llvm-ir';
  track: TargetTrack;
  recommendedPasses: PassId[];
  defaultArgs: Record<string, number>;
  code: string;
  explanation: string;
}

export interface DebuggerStepEvent {
  stepIndex: number;
  blockLabel: string;
  instIndex: number;
  instructionText: string;
  note: string;
}

export interface DebuggerState {
  status: 'idle' | 'running' | 'paused' | 'finished' | 'error';
  currentBlock: string;
  prevBlock: string | null;
  instIndex: number;
  stepCount: number;
  registers: Record<string, number | string>;
  memory: Record<string, number[]>; // alloca slot -> array/scalar values
  sharedMemory: Record<string, number[]>; // GPU addrspace(3)
  returnValue: number | string | null;
  trace: DebuggerStepEvent[];
  errorMessage?: string;
}
