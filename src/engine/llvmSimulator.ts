import {
  DebuggerState,
  IRBasicBlock,
  IRDiffLine,
  IRFunction,
  IRInstruction,
  OptPresetFlag,
  PassExecutionLog,
  PassId,
  PrintDumpOption,
  TargetTrack,
} from '../types/llvm';

// =========================================================
// 1. Mini-C Lexer, Parser & Unoptimized LLVM IRBuilder
// =========================================================

type TokenType =
  | 'kw'
  | 'id'
  | 'num'
  | 'op'
  | 'punct'
  | 'eof';

interface Token {
  type: TokenType;
  value: string;
}

const KEYWORDS = new Set(['int', 'if', 'else', 'while', 'for', 'return', 'void']);

function tokenizeMiniC(src: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === '/' && src[i + 1] === '/') {
      while (i < src.length && src[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && src[i + 1] === '*') {
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i++;
      i += 2;
      continue;
    }
    if (/[0-9]/.test(ch)) {
      let num = '';
      while (i < src.length && /[0-9]/.test(src[i])) num += src[i++];
      tokens.push({ type: 'num', value: num });
      continue;
    }
    if (/[a-zA-Z_]/.test(ch)) {
      let id = '';
      while (i < src.length && /[a-zA-Z0-9_]/.test(src[i])) id += src[i++];
      tokens.push({ type: KEYWORDS.has(id) ? 'kw' : 'id', value: id });
      continue;
    }
    const two = src.slice(i, i + 2);
    if (['<=', '>=', '==', '!=', '<<', '>>', '&&', '||'].includes(two)) {
      tokens.push({ type: 'op', value: two });
      i += 2;
      continue;
    }
    if ('+-*/%<>=!&|^'.includes(ch)) {
      tokens.push({ type: 'op', value: ch });
      i++;
      continue;
    }
    if ('(){}[],;'.includes(ch)) {
      tokens.push({ type: 'punct', value: ch });
      i++;
      continue;
    }
    throw new Error(`词法错误：无法识别的字符 '${ch}'`);
  }
  tokens.push({ type: 'eof', value: '' });
  return tokens;
}

type ExprNode =
  | { kind: 'num'; value: number }
  | { kind: 'var'; name: string }
  | { kind: 'call'; name: string; args: ExprNode[] }
  | { kind: 'unary'; op: string; expr: ExprNode }
  | { kind: 'bin'; op: string; left: ExprNode; right: ExprNode };

type StmtNode =
  | { kind: 'decl'; name: string; init?: ExprNode }
  | { kind: 'assign'; name: string; expr: ExprNode }
  | { kind: 'if'; cond: ExprNode; thenBranch: StmtNode[]; elseBranch?: StmtNode[] }
  | { kind: 'while'; cond: ExprNode; body: StmtNode[] }
  | { kind: 'for'; init?: StmtNode; cond?: ExprNode; step?: StmtNode; body: StmtNode[] }
  | { kind: 'return'; expr?: ExprNode }
  | { kind: 'block'; stmts: StmtNode[] };

class MiniCParser {
  private pos = 0;
  private tokens: Token[];
  constructor(tokens: Token[]) {
    this.tokens = tokens;
  }

  private peek(): Token {
    return this.tokens[this.pos] ?? { type: 'eof', value: '' };
  }

  private next(): Token {
    const t = this.peek();
    this.pos++;
    return t;
  }

  private expect(val: string): Token {
    const t = this.next();
    if (t.value !== val) {
      throw new Error(`语法错误：期望 '${val}'，实际遇到 '${t.value || 'EOF'}'`);
    }
    return t;
  }

  parseFunction(): {
    returnType: string;
    name: string;
    params: { type: string; name: string }[];
    body: StmtNode[];
  } {
    const retTok = this.next();
    if (retTok.value !== 'int' && retTok.value !== 'void') {
      throw new Error(`语法错误：函数返回类型应为 int 或 void，实际为 '${retTok.value}'`);
    }
    const nameTok = this.next();
    if (nameTok.type !== 'id') {
      throw new Error(`语法错误：期望函数名，实际为 '${nameTok.value}'`);
    }
    this.expect('(');
    const params: { type: string; name: string }[] = [];
    while (this.peek().value !== ')' && this.peek().type !== 'eof') {
      this.expect('int');
      const pName = this.next();
      if (pName.type !== 'id') throw new Error('语法错误：期望参数名称');
      params.push({ type: 'i32', name: pName.value });
      if (this.peek().value === ',') this.next();
    }
    this.expect(')');
    const body = this.parseBlock();
    return {
      returnType: retTok.value === 'void' ? 'void' : 'i32',
      name: nameTok.value,
      params,
      body,
    };
  }

  private parseBlock(): StmtNode[] {
    this.expect('{');
    const stmts: StmtNode[] = [];
    while (this.peek().value !== '}' && this.peek().type !== 'eof') {
      stmts.push(this.parseStmt());
    }
    this.expect('}');
    return stmts;
  }

  private parseStmt(): StmtNode {
    const t = this.peek();
    if (t.value === '{') {
      return { kind: 'block', stmts: this.parseBlock() };
    }
    if (t.value === 'int') {
      this.next();
      const id = this.next();
      if (id.type !== 'id') throw new Error('语法错误：期望变量名');
      let init: ExprNode | undefined;
      if (this.peek().value === '=') {
        this.next();
        init = this.parseExpr();
      }
      this.expect(';');
      return { kind: 'decl', name: id.value, init };
    }
    if (t.value === 'if') {
      this.next();
      this.expect('(');
      const cond = this.parseExpr();
      this.expect(')');
      const thenBranch = this.peek().value === '{' ? this.parseBlock() : [this.parseStmt()];
      let elseBranch: StmtNode[] | undefined;
      if (this.peek().value === 'else') {
        this.next();
        elseBranch = this.peek().value === '{' ? this.parseBlock() : [this.parseStmt()];
      }
      return { kind: 'if', cond, thenBranch, elseBranch };
    }
    if (t.value === 'while') {
      this.next();
      this.expect('(');
      const cond = this.parseExpr();
      this.expect(')');
      const body = this.peek().value === '{' ? this.parseBlock() : [this.parseStmt()];
      return { kind: 'while', cond, body };
    }
    if (t.value === 'for') {
      this.next();
      this.expect('(');
      let init: StmtNode | undefined;
      if (this.peek().value !== ';') {
        if (this.peek().value === 'int') {
          this.next();
          const id = this.next().value;
          this.expect('=');
          init = { kind: 'decl', name: id, init: this.parseExpr() };
        } else {
          const id = this.next().value;
          this.expect('=');
          init = { kind: 'assign', name: id, expr: this.parseExpr() };
        }
      }
      this.expect(';');
      const cond = this.peek().value !== ';' ? this.parseExpr() : undefined;
      this.expect(';');
      let step: StmtNode | undefined;
      if (this.peek().value !== ')') {
        const id = this.next().value;
        this.expect('=');
        step = { kind: 'assign', name: id, expr: this.parseExpr() };
      }
      this.expect(')');
      const body = this.peek().value === '{' ? this.parseBlock() : [this.parseStmt()];
      return { kind: 'for', init, cond, step, body };
    }
    if (t.value === 'return') {
      this.next();
      const expr = this.peek().value !== ';' ? this.parseExpr() : undefined;
      this.expect(';');
      return { kind: 'return', expr };
    }
    if (t.type === 'id') {
      const id = this.next().value;
      this.expect('=');
      const expr = this.parseExpr();
      this.expect(';');
      return { kind: 'assign', name: id, expr };
    }
    throw new Error(`语法错误：意外的语句起始 '${t.value}'`);
  }

  private parseExpr(): ExprNode {
    return this.parseEquality();
  }

  private parseEquality(): ExprNode {
    let left = this.parseRelational();
    while (['==', '!='].includes(this.peek().value)) {
      const op = this.next().value;
      left = { kind: 'bin', op, left, right: this.parseRelational() };
    }
    return left;
  }

  private parseRelational(): ExprNode {
    let left = this.parseShift();
    while (['<', '<=', '>', '>='].includes(this.peek().value)) {
      const op = this.next().value;
      left = { kind: 'bin', op, left, right: this.parseShift() };
    }
    return left;
  }

  private parseShift(): ExprNode {
    let left = this.parseAdd();
    while (['<<', '>>', '&', '|', '^'].includes(this.peek().value)) {
      const op = this.next().value;
      left = { kind: 'bin', op, left, right: this.parseAdd() };
    }
    return left;
  }

  private parseAdd(): ExprNode {
    let left = this.parseMul();
    while (['+', '-'].includes(this.peek().value)) {
      const op = this.next().value;
      left = { kind: 'bin', op, left, right: this.parseMul() };
    }
    return left;
  }

  private parseMul(): ExprNode {
    let left = this.parsePrimary();
    while (['*', '/', '%'].includes(this.peek().value)) {
      const op = this.next().value;
      left = { kind: 'bin', op, left, right: this.parsePrimary() };
    }
    return left;
  }

  private parsePrimary(): ExprNode {
    const t = this.next();
    if (t.type === 'num') return { kind: 'num', value: parseInt(t.value, 10) };
    if (t.value === '-') {
      return { kind: 'unary', op: '-', expr: this.parsePrimary() };
    }
    if (t.value === '(') {
      const e = this.parseExpr();
      this.expect(')');
      return e;
    }
    if (t.type === 'id') {
      if (this.peek().value === '(') {
        this.next();
        const args: ExprNode[] = [];
        while (this.peek().value !== ')' && this.peek().type !== 'eof') {
          args.push(this.parseExpr());
          if (this.peek().value === ',') this.next();
        }
        this.expect(')');
        return { kind: 'call', name: t.value, args };
      }
      return { kind: 'var', name: t.value };
    }
    throw new Error(`语法错误：表达式中意外的记号 '${t.value}'`);
  }
}

export function compileMiniCToIR(src: string): string {
  const tokens = tokenizeMiniC(src);
  const fn = new MiniCParser(tokens).parseFunction();

  let tempCounter = 0;
  let labelCounter = 0;
  const freshTemp = (hint = '') => (hint ? `%${hint}${tempCounter++}` : `%t${tempCounter++}`);
  const freshLabel = (prefix: string) => `${prefix}.${labelCounter++}`;

  const blocks: { label: string; lines: string[]; terminated: boolean }[] = [];
  const entryBlock = { label: 'entry', lines: [] as string[], terminated: false };
  blocks.push(entryBlock);
  let curBlock = entryBlock;

  const allocas: string[] = [];
  const varSlots: Record<string, string> = {};

  const ensureVarSlot = (name: string): string => {
    if (!varSlots[name]) {
      const slot = `%${name}.addr`;
      varSlots[name] = slot;
      allocas.push(`  ${slot} = alloca i32, align 4`);
    }
    return varSlots[name];
  };

  for (const p of fn.params) {
    const slot = ensureVarSlot(p.name);
    curBlock.lines.push(`  store i32 %${p.name}, ptr ${slot}, align 4`);
  }

  const emit = (line: string) => {
    if (!curBlock.terminated) curBlock.lines.push(`  ${line}`);
  };

  const switchBlock = (label: string) => {
    const existing = blocks.find((b) => b.label === label);
    if (existing) {
      curBlock = existing;
    } else {
      const b = { label, lines: [], terminated: false };
      blocks.push(b);
      curBlock = b;
    }
  };

  const lowerExpr = (e: ExprNode): { val: string; isBool: boolean } => {
    if (e.kind === 'num') return { val: String(e.value), isBool: false };
    if (e.kind === 'var') {
      const slot = varSlots[e.name];
      if (!slot) throw new Error(`语义错误：未声明的变量 '${e.name}'`);
      const reg = freshTemp(e.name + '.');
      emit(`${reg} = load i32, ptr ${slot}, align 4`);
      return { val: reg, isBool: false };
    }
    if (e.kind === 'unary') {
      const inner = lowerExpr(e.expr);
      const reg = freshTemp('neg.');
      emit(`${reg} = sub i32 0, ${inner.val}`);
      return { val: reg, isBool: false };
    }
    if (e.kind === 'call') {
      if (e.name === 'tid') {
        const reg = freshTemp('tid.');
        emit(`${reg} = call i32 @llvm.nvvm.read.ptx.sreg.tid.x()`);
        return { val: reg, isBool: false };
      }
      const loweredArgs = e.args.map((a) => `i32 ${lowerExpr(a).val}`).join(', ');
      const reg = freshTemp('call.');
      emit(`${reg} = call i32 @${e.name}(${loweredArgs})`);
      return { val: reg, isBool: false };
    }
    const l = lowerExpr(e.left);
    const r = lowerExpr(e.right);
    const opMap: Record<string, string> = {
      '+': 'add',
      '-': 'sub',
      '*': 'mul',
      '/': 'sdiv',
      '%': 'srem',
      '<<': 'shl',
      '>>': 'ashr',
      '&': 'and',
      '|': 'or',
      '^': 'xor',
    };
    if (opMap[e.op]) {
      const reg = freshTemp();
      emit(`${reg} = ${opMap[e.op]} i32 ${l.val}, ${r.val}`);
      return { val: reg, isBool: false };
    }
    const cmpMap: Record<string, string> = {
      '<': 'slt',
      '<=': 'sle',
      '>': 'sgt',
      '>=': 'sge',
      '==': 'eq',
      '!=': 'ne',
    };
    if (cmpMap[e.op]) {
      const reg = freshTemp('cmp.');
      emit(`${reg} = icmp ${cmpMap[e.op]} i32 ${l.val}, ${r.val}`);
      return { val: reg, isBool: true };
    }
    throw new Error(`暂不支持的操作符 '${e.op}'`);
  };

  const toCondI1 = (e: ExprNode): string => {
    const res = lowerExpr(e);
    if (res.isBool) return res.val;
    const reg = freshTemp('tobool.');
    emit(`${reg} = icmp ne i32 ${res.val}, 0`);
    return reg;
  };

  const lowerStmts = (stmts: StmtNode[]) => {
    for (const s of stmts) {
      if (curBlock.terminated) break;
      if (s.kind === 'block') {
        lowerStmts(s.stmts);
      } else if (s.kind === 'decl') {
        const slot = ensureVarSlot(s.name);
        if (s.init) {
          const val = lowerExpr(s.init);
          emit(`store i32 ${val.val}, ptr ${slot}, align 4`);
        }
      } else if (s.kind === 'assign') {
        const slot = ensureVarSlot(s.name);
        const val = lowerExpr(s.expr);
        emit(`store i32 ${val.val}, ptr ${slot}, align 4`);
      } else if (s.kind === 'return') {
        if (s.expr) {
          const val = lowerExpr(s.expr);
          emit(`ret i32 ${val.val}`);
        } else {
          emit(`ret void`);
        }
        curBlock.terminated = true;
      } else if (s.kind === 'if') {
        const cond = toCondI1(s.cond);
        const thenLbl = freshLabel('if.then');
        const elseLbl = s.elseBranch ? freshLabel('if.else') : freshLabel('if.end');
        const endLbl = s.elseBranch ? freshLabel('if.end') : elseLbl;

        emit(`br i1 ${cond}, label %${thenLbl}, label %${elseLbl}`);
        curBlock.terminated = true;

        switchBlock(thenLbl);
        lowerStmts(s.thenBranch);
        if (!curBlock.terminated) {
          emit(`br label %${endLbl}`);
          curBlock.terminated = true;
        }

        if (s.elseBranch) {
          switchBlock(elseLbl);
          lowerStmts(s.elseBranch);
          if (!curBlock.terminated) {
            emit(`br label %${endLbl}`);
            curBlock.terminated = true;
          }
        }
        switchBlock(endLbl);
      } else if (s.kind === 'while') {
        const condLbl = freshLabel('while.cond');
        const bodyLbl = freshLabel('while.body');
        const endLbl = freshLabel('while.end');

        emit(`br label %${condLbl}`);
        curBlock.terminated = true;

        switchBlock(condLbl);
        const cond = toCondI1(s.cond);
        emit(`br i1 ${cond}, label %${bodyLbl}, label %${endLbl}`);
        curBlock.terminated = true;

        switchBlock(bodyLbl);
        lowerStmts(s.body);
        if (!curBlock.terminated) {
          emit(`br label %${condLbl}`);
          curBlock.terminated = true;
        }

        switchBlock(endLbl);
      } else if (s.kind === 'for') {
        if (s.init) lowerStmts([s.init]);
        const condLbl = freshLabel('for.cond');
        const bodyLbl = freshLabel('for.body');
        const incLbl = freshLabel('for.inc');
        const endLbl = freshLabel('for.end');

        emit(`br label %${condLbl}`);
        curBlock.terminated = true;

        switchBlock(condLbl);
        if (s.cond) {
          const cond = toCondI1(s.cond);
          emit(`br i1 ${cond}, label %${bodyLbl}, label %${endLbl}`);
        } else {
          emit(`br label %${bodyLbl}`);
        }
        curBlock.terminated = true;

        switchBlock(bodyLbl);
        lowerStmts(s.body);
        if (!curBlock.terminated) {
          emit(`br label %${incLbl}`);
          curBlock.terminated = true;
        }

        switchBlock(incLbl);
        if (s.step) lowerStmts([s.step]);
        if (!curBlock.terminated) {
          emit(`br label %${condLbl}`);
          curBlock.terminated = true;
        }

        switchBlock(endLbl);
      }
    }
  };

  lowerStmts(fn.body);

  if (!curBlock.terminated) {
    emit(fn.returnType === 'void' ? 'ret void' : 'ret i32 0');
    curBlock.terminated = true;
  }

  // Prepend allocas to entry block
  entryBlock.lines = [...allocas, ...entryBlock.lines];

  const paramSig = fn.params.map((p) => `${p.type} %${p.name}`).join(', ');
  const out: string[] = [`define ${fn.returnType} @${fn.name}(${paramSig}) {`];
  for (const b of blocks) {
    out.push(`${b.label}:`);
    out.push(...b.lines);
    if (b !== blocks[blocks.length - 1]) out.push('');
  }
  out.push('}');
  return out.join('\n');
}

// =========================================================
// 2. LLVM IR Parser, CFG Builder & Formatter
// =========================================================

let instUid = 0;
function nextInstId() {
  return `inst_${++instUid}`;
}

export function parseLLVMIR(irText: string): IRFunction {
  const lines = irText.split('\n');
  let fnName = 'main';
  let returnType = 'i32';
  const params: { type: string; name: string }[] = [];
  let isGpuKernel = false;

  const blocks: IRBasicBlock[] = [];
  let curBlock: IRBasicBlock | null = null;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith(';') || trimmed.startsWith('declare ') || trimmed.startsWith('target ')) {
      if (trimmed.includes('nvvm') || trimmed.includes('amdgpu') || trimmed.includes('addrspace(3)')) {
        isGpuKernel = true;
      }
      continue;
    }

    if (trimmed.startsWith('define ')) {
      if (trimmed.includes('ptx_kernel') || trimmed.includes('amdgpu_kernel')) isGpuKernel = true;
      const m = trimmed.match(/^define\s+(?:[a-z_]+\s+)*(\S+)\s+@([^(]+)\(([^)]*)\)/);
      if (m) {
        returnType = m[1];
        fnName = m[2];
        const pStr = m[3].trim();
        if (pStr) {
          for (const part of pStr.split(',')) {
            const tokens = part.trim().split(/\s+/);
            if (tokens.length >= 2) {
              params.push({ type: tokens[0], name: tokens[tokens.length - 1] });
            }
          }
        }
      }
      continue;
    }

    if (trimmed === '}') continue;

    // Basic block label
    const labelMatch = trimmed.match(/^([a-zA-Z0-9_.-]+):(?:\s*;.*)?$/);
    if (labelMatch) {
      curBlock = {
        label: labelMatch[1],
        instructions: [],
        predecessors: [],
        successors: [],
      };
      blocks.push(curBlock);
      continue;
    }

    if (!curBlock) {
      curBlock = { label: 'entry', instructions: [], predecessors: [], successors: [] };
      blocks.push(curBlock);
    }

    // Separate inline comment
    const commentIdx = trimmed.indexOf(';');
    const codePart = (commentIdx >= 0 ? trimmed.slice(0, commentIdx) : trimmed).trim();
    const comment = commentIdx >= 0 ? trimmed.slice(commentIdx + 1).trim() : undefined;
    if (!codePart) continue;

    const inst = parseIRInstruction(codePart, comment);
    if (inst.raw.includes('tid.x') || inst.raw.includes('addrspace(3)')) isGpuKernel = true;
    curBlock.instructions.push(inst);
  }

  if (blocks.length === 0) {
    throw new Error('IR 解析错误：未找到任何基本块 (BasicBlock)');
  }

  rebuildCFG(blocks);

  return {
    name: fnName,
    returnType,
    params,
    blocks,
    isGpuKernel,
  };
}

function parseIRInstruction(code: string, comment?: string): IRInstruction {
  let dest: string | undefined;
  let rhs = code;
  const eqIdx = code.indexOf('=');
  if (eqIdx > 0 && code.trim().startsWith('%')) {
    dest = code.slice(0, eqIdx).trim();
    rhs = code.slice(eqIdx + 1).trim();
  }

  const inst: IRInstruction = {
    id: nextInstId(),
    raw: code,
    dest,
    opcode: 'unknown',
    args: [],
    comment,
  };

  if (rhs.startsWith('alloca ')) {
    inst.opcode = 'alloca';
    const m = rhs.match(/^alloca\s+([^,]+)/);
    inst.type = m ? m[1].trim() : 'i32';
    inst.args = [inst.type];
    return inst;
  }

  if (rhs.startsWith('store ')) {
    inst.opcode = 'store';
    const m = rhs.match(/^store\s+(\S+)\s+(\S+),\s*\S+\s+([^,\s]+)/);
    if (m) {
      inst.type = m[1];
      inst.args = [m[2], m[3]];
    }
    return inst;
  }

  if (rhs.startsWith('load ')) {
    inst.opcode = 'load';
    const m = rhs.match(/^load\s+([^,]+),\s*\S+\s+([^,\s]+)/);
    if (m) {
      inst.type = m[1].trim();
      inst.args = [m[2].trim()];
    }
    return inst;
  }

  if (rhs.startsWith('phi ')) {
    inst.opcode = 'phi';
    const typeMatch = rhs.match(/^phi\s+(\S+)\s+(.*)$/);
    if (typeMatch) {
      inst.type = typeMatch[1];
      const pairMatches = [...typeMatch[2].matchAll(/\[\s*([^,\]]+)\s*,\s*%([a-zA-Z0-9_.-]+)\s*\]/g)];
      inst.phiPairs = pairMatches.map((pm) => ({ val: pm[1].trim(), label: pm[2].trim() }));
      inst.args = inst.phiPairs.map((p) => p.val);
    }
    return inst;
  }

  if (rhs.startsWith('icmp ')) {
    inst.opcode = 'icmp';
    const m = rhs.match(/^icmp\s+(\S+)\s+(\S+)\s+([^,]+),\s*(.+)$/);
    if (m) {
      inst.pred = m[1];
      inst.type = m[2];
      inst.args = [m[3].trim(), m[4].trim()];
    }
    return inst;
  }

  if (rhs.startsWith('br ')) {
    inst.opcode = 'br';
    const condMatch = rhs.match(/^br\s+i1\s+([^,]+),\s*label\s+%([^,]+),\s*label\s+%(\S+)/);
    if (condMatch) {
      inst.brCond = condMatch[1].trim();
      inst.brTrue = condMatch[2].trim();
      inst.brFalse = condMatch[3].trim();
      inst.args = [inst.brCond, inst.brTrue, inst.brFalse];
    } else {
      const uncondMatch = rhs.match(/^br\s+label\s+%(\S+)/);
      if (uncondMatch) {
        inst.brTarget = uncondMatch[1].trim();
        inst.args = [inst.brTarget];
      }
    }
    return inst;
  }

  if (rhs.startsWith('ret ')) {
    inst.opcode = 'ret';
    if (rhs === 'ret void') {
      inst.type = 'void';
      inst.args = [];
    } else {
      const m = rhs.match(/^ret\s+(\S+)\s+(.+)$/);
      if (m) {
        inst.type = m[1];
        inst.args = [m[2].trim()];
      }
    }
    return inst;
  }

  if (rhs.startsWith('call ')) {
    inst.opcode = 'call';
    const m = rhs.match(/^call\s+(\S+)\s+@([^(]+)\(([^)]*)\)/);
    if (m) {
      inst.type = m[1];
      inst.args = [m[2], m[3].trim()];
    }
    return inst;
  }

  const binMatch = rhs.match(/^(add|sub|mul|sdiv|srem|shl|ashr|and|or|xor)\s+(?:nsw\s+|nuw\s+)?(\S+)\s+([^,]+),\s*(.+)$/);
  if (binMatch) {
    inst.opcode = binMatch[1];
    inst.type = binMatch[2];
    inst.args = [binMatch[3].trim(), binMatch[4].trim()];
    return inst;
  }

  if (rhs.startsWith('getelementptr ')) {
    inst.opcode = 'getelementptr';
    inst.args = [rhs];
    return inst;
  }

  inst.opcode = rhs.split(/\s+/)[0];
  return inst;
}

export function rebuildCFG(blocks: IRBasicBlock[]) {
  for (const b of blocks) {
    b.predecessors = [];
    b.successors = [];
  }
  const map = new Map(blocks.map((b) => [b.label, b]));
  for (const b of blocks) {
    const last = b.instructions[b.instructions.length - 1];
    if (!last || last.opcode !== 'br') continue;
    const targets: string[] = [];
    if (last.brTarget) targets.push(last.brTarget);
    if (last.brTrue) targets.push(last.brTrue);
    if (last.brFalse && last.brFalse !== last.brTrue) targets.push(last.brFalse);
    for (const t of targets) {
      const succ = map.get(t);
      if (succ) {
        b.successors.push(t);
        if (!succ.predecessors.includes(b.label)) succ.predecessors.push(b.label);
      }
    }
  }
}

function formatInst(inst: IRInstruction): string {
  const cmt = inst.comment ? ` ; ${inst.comment}` : '';
  return `  ${inst.raw}${cmt}`;
}

export function formatLLVMIR(fn: IRFunction): string {
  const params = fn.params.map((p) => `${p.type} ${p.name}`).join(', ');
  const prefix = fn.isGpuKernel ? 'define ptx_kernel ' : 'define ';
  const lines: string[] = [`${prefix}${fn.returnType} @${fn.name}(${params}) {`];
  fn.blocks.forEach((b, idx) => {
    lines.push(`${b.label}:`);
    for (const inst of b.instructions) {
      lines.push(formatInst(inst));
    }
    if (idx < fn.blocks.length - 1) lines.push('');
  });
  lines.push('}');
  return lines.join('\n');
}

function cloneFunction(fn: IRFunction): IRFunction {
  return JSON.parse(JSON.stringify(fn)) as IRFunction;
}

// Dominator tree helper
function computeDominators(blocks: IRBasicBlock[]): Map<string, Set<string>> {
  const labels = blocks.map((b) => b.label);
  const dom = new Map<string, Set<string>>();
  if (labels.length === 0) return dom;

  const entry = labels[0];
  dom.set(entry, new Set([entry]));
  for (let i = 1; i < labels.length; i++) {
    dom.set(labels[i], new Set(labels));
  }

  let changed = true;
  while (changed) {
    changed = false;
    for (let i = 1; i < blocks.length; i++) {
      const b = blocks[i];
      if (b.predecessors.length === 0) continue;
      let newSet: Set<string> | null = null;
      for (const p of b.predecessors) {
        const pDom = dom.get(p);
        if (!pDom) continue;
        if (!newSet) {
          newSet = new Set(pDom);
        } else {
          for (const d of [...newSet]) {
            if (!pDom.has(d)) newSet.delete(d);
          }
        }
      }
      if (!newSet) newSet = new Set();
      newSet.add(b.label);
      const oldSet = dom.get(b.label)!;
      if (newSet.size !== oldSet.size || [...newSet].some((x) => !oldSet.has(x))) {
        dom.set(b.label, newSet);
        changed = true;
      }
    }
  }
  return dom;
}

function computeIDom(blocks: IRBasicBlock[], dom: Map<string, Set<string>>): Map<string, string | null> {
  const idom = new Map<string, string | null>();
  if (blocks.length === 0) return idom;
  idom.set(blocks[0].label, null);
  for (let i = 1; i < blocks.length; i++) {
    const b = blocks[i].label;
    const bDom = [...(dom.get(b) ?? [])].filter((d) => d !== b);
    // immediate dominator is the one dominated by all other strict dominators
    let found: string | null = null;
    for (const candidate of bDom) {
      const candDom = dom.get(candidate) ?? new Set();
      if (bDom.every((other) => other === candidate || candDom.has(other))) {
        found = candidate;
        break;
      }
    }
    idom.set(b, found);
  }
  return idom;
}

// =========================================================
// 3. Real Optimization Pass Implementations
// =========================================================

function replaceUses(fn: IRFunction, oldVal: string, newVal: string) {
  if (oldVal === newVal) return;
  const esc = oldVal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(?<![a-zA-Z0-9_.])${esc}(?![a-zA-Z0-9_.])`, 'g');

  for (const b of fn.blocks) {
    for (const inst of b.instructions) {
      const eqIdx = inst.raw.indexOf('=');
      if (eqIdx >= 0 && inst.dest) {
        const lhs = inst.raw.slice(0, eqIdx + 1);
        const rhs = inst.raw.slice(eqIdx + 1).replace(re, newVal);
        inst.raw = lhs + rhs;
      } else {
        inst.raw = inst.raw.replace(re, newVal);
      }
      const parsed = parseIRInstruction(inst.raw, inst.comment);
      inst.args = parsed.args;
      inst.phiPairs = parsed.phiPairs;
      inst.brCond = parsed.brCond;
      inst.brTrue = parsed.brTrue;
      inst.brFalse = parsed.brFalse;
      inst.brTarget = parsed.brTarget;
    }
  }
}

function runMem2Reg(input: IRFunction): { fn: IRFunction; changed: boolean; actions: string[] } {
  const fn = cloneFunction(input);
  const actions: string[] = [];

  // Find promotable scalar allocas in entry block
  const entry = fn.blocks[0];
  const allocas = entry.instructions
    .filter((inst) => inst.opcode === 'alloca' && inst.dest && (inst.type === 'i32' || inst.type === 'i1'))
    .map((inst) => inst.dest!);

  if (allocas.length === 0) {
    return { fn, changed: false, actions: ['未发现可提升的标量 alloca 槽位（可能已处于 SSA 形式）'] };
  }

  // Check if any alloca address escapes (used in call or gep)
  const promotable = allocas.filter((slot) => {
    for (const b of fn.blocks) {
      for (const inst of b.instructions) {
        if (inst.opcode !== 'alloca' && inst.opcode !== 'load' && inst.opcode !== 'store') {
          if (inst.raw.includes(slot)) return false;
        }
        if (inst.opcode === 'store' && inst.args[0] === slot) return false;
      }
    }
    return true;
  });

  if (promotable.length === 0) {
    return { fn, changed: false, actions: ['所有 alloca 均存在地址逃逸，无法安全提升'] };
  }

  rebuildCFG(fn.blocks);
  const dom = computeDominators(fn.blocks);
  const idom = computeIDom(fn.blocks, dom);

  // Compute Dominance Frontier
  const df = new Map<string, Set<string>>();
  for (const b of fn.blocks) df.set(b.label, new Set());
  for (const b of fn.blocks) {
    if (b.predecessors.length >= 2) {
      for (const p of b.predecessors) {
        let runner: string | null = p;
        while (runner && runner !== idom.get(b.label)) {
          df.get(runner)?.add(b.label);
          runner = idom.get(runner) ?? null;
        }
      }
    }
  }

  const blockMap = new Map(fn.blocks.map((b) => [b.label, b]));

  for (const slot of promotable) {
    const baseName = slot.replace(/^%/, '').replace(/\.addr$/, '');
    // Find def blocks (stores to slot)
    const defBlocks = new Set<string>();
    for (const b of fn.blocks) {
      if (b.instructions.some((i) => i.opcode === 'store' && i.args[1] === slot)) {
        defBlocks.add(b.label);
      }
    }

    // Iterated Dominance Frontier -> phi placement
    const phiBlocks = new Set<string>();
    const worklist = [...defBlocks];
    while (worklist.length > 0) {
      const x = worklist.pop()!;
      for (const y of df.get(x) ?? []) {
        if (!phiBlocks.has(y)) {
          phiBlocks.add(y);
          if (!defBlocks.has(y)) worklist.push(y);
        }
      }
    }

    // Insert placeholder phis at phiBlocks
    const phiNodeMap = new Map<string, { dest: string; pairs: Map<string, string> }>();
    let versionCounter = 0;
    for (const pbLabel of phiBlocks) {
      const phiDest = `%${baseName}.phi.${versionCounter++}`;
      phiNodeMap.set(pbLabel, { dest: phiDest, pairs: new Map() });
    }

    // Rename traversal via dominator tree DFS
    const domChildren = new Map<string, string[]>();
    for (const b of fn.blocks) domChildren.set(b.label, []);
    for (const [child, parent] of idom.entries()) {
      if (parent) domChildren.get(parent)?.push(child);
    }

    const valueStack: string[] = ['0']; // undef fallback -> 0 for safe evaluation

    const rename = (bLabel: string) => {
      const block = blockMap.get(bLabel)!;
      const savedLen = valueStack.length;

      const phiInfo = phiNodeMap.get(bLabel);
      if (phiInfo) {
        valueStack.push(phiInfo.dest);
      }

      const newInsts: IRInstruction[] = [];
      for (const inst of block.instructions) {
        if (inst.opcode === 'alloca' && inst.dest === slot) {
          continue; // remove alloca
        }
        if (inst.opcode === 'store' && inst.args[1] === slot) {
          valueStack.push(inst.args[0]);
          continue; // remove store
        }
        if (inst.opcode === 'load' && inst.args[0] === slot && inst.dest) {
          const currentVal = valueStack[valueStack.length - 1];
          replaceUses(fn, inst.dest, currentVal);
          continue; // remove load
        }
        newInsts.push(inst);
      }
      block.instructions = newInsts;

      // Fill phi incoming values in successors
      for (const succLabel of block.successors) {
        const succPhi = phiNodeMap.get(succLabel);
        if (succPhi) {
          succPhi.pairs.set(bLabel, valueStack[valueStack.length - 1]);
        }
      }

      for (const child of domChildren.get(bLabel) ?? []) {
        rename(child);
      }

      valueStack.length = savedLen;
    };

    rename(fn.blocks[0].label);

    // Materialize phi instructions at the front of phiBlocks
    for (const [pbLabel, info] of phiNodeMap.entries()) {
      const b = blockMap.get(pbLabel)!;
      const incoming = b.predecessors
        .map((pred) => `[ ${info.pairs.get(pred) ?? '0'}, %${pred} ]`)
        .join(', ');
      const raw = `${info.dest} = phi i32 ${incoming}`;
      const phiInst = parseIRInstruction(raw, '由 Mem2Reg 插入的 Phi 节点');
      b.instructions.unshift(phiInst);
    }

    actions.push(
      `将 ${slot} 提升为 SSA 寄存器${phiBlocks.size > 0 ? `，并在 ${[...phiBlocks].map((l) => `%${l}`).join(', ')} 插入 Phi 节点` : '（无需 Phi 节点）'}`
    );
  }

  return { fn, changed: actions.length > 0, actions };
}

function evalConstBinary(opcode: string, a: number, b: number): number | null {
  switch (opcode) {
    case 'add':
      return (a + b) | 0;
    case 'sub':
      return (a - b) | 0;
    case 'mul':
      return Math.imul(a, b);
    case 'sdiv':
      return b !== 0 ? (a / b) | 0 : null;
    case 'srem':
      return b !== 0 ? (a % b) | 0 : null;
    case 'shl':
      return a << b;
    case 'ashr':
      return a >> b;
    case 'and':
      return a & b;
    case 'or':
      return a | b;
    case 'xor':
      return a ^ b;
    default:
      return null;
  }
}

function evalConstIcmp(pred: string, a: number, b: number): number | null {
  switch (pred) {
    case 'eq':
      return a === b ? 1 : 0;
    case 'ne':
      return a !== b ? 1 : 0;
    case 'slt':
      return a < b ? 1 : 0;
    case 'sle':
      return a <= b ? 1 : 0;
    case 'sgt':
      return a > b ? 1 : 0;
    case 'sge':
      return a >= b ? 1 : 0;
    default:
      return null;
  }
}

function isIntLit(s: string): boolean {
  return /^-?\d+$/.test(s);
}

function runInstCombine(input: IRFunction): { fn: IRFunction; changed: boolean; actions: string[] } {
  const fn = cloneFunction(input);
  const actions: string[] = [];
  let changed = false;

  for (const b of fn.blocks) {
    const kept: IRInstruction[] = [];
    for (const inst of b.instructions) {
      if (!inst.dest) {
        kept.push(inst);
        continue;
      }

      if (inst.opcode === 'add' && inst.args.length === 2) {
        const [a, c] = inst.args;
        if (isIntLit(a) && isIntLit(c)) {
          const val = evalConstBinary('add', Number(a), Number(c))!;
          replaceUses(fn, inst.dest, String(val));
          actions.push(`常量折叠：${inst.raw} => ${val}`);
          changed = true;
          continue;
        }
        if (c === '0') {
          replaceUses(fn, inst.dest, a);
          actions.push(`代数化简：${inst.dest} = add ${a}, 0 => 直接复用 ${a}`);
          changed = true;
          continue;
        }
        if (a === '0') {
          replaceUses(fn, inst.dest, c);
          actions.push(`代数化简：${inst.dest} = add 0, ${c} => 直接复用 ${c}`);
          changed = true;
          continue;
        }
      }

      if (inst.opcode === 'sub' && inst.args.length === 2) {
        const [a, c] = inst.args;
        if (isIntLit(a) && isIntLit(c)) {
          const val = evalConstBinary('sub', Number(a), Number(c))!;
          replaceUses(fn, inst.dest, String(val));
          actions.push(`常量折叠：${inst.raw} => ${val}`);
          changed = true;
          continue;
        }
        if (c === '0') {
          replaceUses(fn, inst.dest, a);
          actions.push(`代数化简：${inst.dest} = sub ${a}, 0 => ${a}`);
          changed = true;
          continue;
        }
        if (a === c) {
          replaceUses(fn, inst.dest, '0');
          actions.push(`代数消去：${inst.dest} = sub ${a}, ${a} => 0`);
          changed = true;
          continue;
        }
      }

      if (inst.opcode === 'mul' && inst.args.length === 2) {
        const [a, c] = inst.args;
        if (isIntLit(a) && isIntLit(c)) {
          const val = evalConstBinary('mul', Number(a), Number(c))!;
          replaceUses(fn, inst.dest, String(val));
          actions.push(`常量折叠：${inst.raw} => ${val}`);
          changed = true;
          continue;
        }
        if (c === '1' || a === '1') {
          const keepVal = c === '1' ? a : c;
          replaceUses(fn, inst.dest, keepVal);
          actions.push(`代数化简：乘 1 恒等消去 => ${keepVal}`);
          changed = true;
          continue;
        }
        if (c === '0' || a === '0') {
          replaceUses(fn, inst.dest, '0');
          actions.push(`代数化简：乘 0 归零 => 0`);
          changed = true;
          continue;
        }
        // Strength reduction: mul x, 2^k -> shl x, k
        if (isIntLit(c)) {
          const n = Number(c);
          if (n > 1 && (n & (n - 1)) === 0) {
            const shift = Math.log2(n);
            const newRaw = `${inst.dest} = shl i32 ${a}, ${shift}`;
            const updated = parseIRInstruction(newRaw, `强度削弱：* ${n} -> << ${shift}`);
            updated.id = inst.id;
            kept.push(updated);
            actions.push(`强度削弱：${inst.raw} => shl i32 ${a}, ${shift}`);
            changed = true;
            continue;
          }
        }
      }

      if (inst.opcode === 'icmp' && inst.pred && inst.args.length === 2) {
        const [a, c] = inst.args;
        if (isIntLit(a) && isIntLit(c)) {
          const res = evalConstIcmp(inst.pred, Number(a), Number(c));
          if (res !== null) {
            replaceUses(fn, inst.dest, String(res));
            actions.push(`常量比较折叠：${inst.raw} => ${res}`);
            changed = true;
            continue;
          }
        }
      }

      kept.push(inst);
    }
    b.instructions = kept;
  }

  return { fn, changed, actions: changed ? actions : ['未发现可合并的代数恒等式或强度削弱模式'] };
}

function runSCCP(input: IRFunction): { fn: IRFunction; changed: boolean; actions: string[] } {
  const fn = cloneFunction(input);
  const actions: string[] = [];
  let changed = false;

  // Propagate constants iteratively across instructions and constant branches
  const constMap = new Map<string, number>();

  let iter = true;
  while (iter) {
    iter = false;
    for (const b of fn.blocks) {
      for (const inst of b.instructions) {
        if (inst.dest && ['add', 'sub', 'mul', 'sdiv', 'srem', 'shl', 'ashr', 'and', 'or', 'xor'].includes(inst.opcode)) {
          const a = isIntLit(inst.args[0]) ? Number(inst.args[0]) : constMap.get(inst.args[0]);
          const c = isIntLit(inst.args[1]) ? Number(inst.args[1]) : constMap.get(inst.args[1]);
          if (a !== undefined && c !== undefined) {
            const val = evalConstBinary(inst.opcode, a, c);
            if (val !== null && constMap.get(inst.dest) !== val) {
              constMap.set(inst.dest, val);
              replaceUses(fn, inst.dest, String(val));
              actions.push(`SCCP 常量传播：${inst.dest} = ${val}`);
              changed = true;
              iter = true;
            }
          }
        } else if (inst.dest && inst.opcode === 'icmp' && inst.pred) {
          const a = isIntLit(inst.args[0]) ? Number(inst.args[0]) : constMap.get(inst.args[0]);
          const c = isIntLit(inst.args[1]) ? Number(inst.args[1]) : constMap.get(inst.args[1]);
          if (a !== undefined && c !== undefined) {
            const val = evalConstIcmp(inst.pred, a, c);
            if (val !== null && constMap.get(inst.dest) !== val) {
              constMap.set(inst.dest, val);
              replaceUses(fn, inst.dest, String(val));
              actions.push(`SCCP 条件求值：${inst.dest} = ${val}`);
              changed = true;
              iter = true;
            }
          }
        } else if (inst.dest && inst.opcode === 'phi' && inst.phiPairs && inst.phiPairs.length > 0) {
          const vals = inst.phiPairs.map((p) => (isIntLit(p.val) ? Number(p.val) : constMap.get(p.val)));
          if (vals.every((v) => v !== undefined && v === vals[0])) {
            const val = vals[0]!;
            if (constMap.get(inst.dest) !== val) {
              constMap.set(inst.dest, val);
              replaceUses(fn, inst.dest, String(val));
              actions.push(`SCCP Phi 格值汇合：${inst.dest} 恒为 ${val}`);
              changed = true;
              iter = true;
            }
          }
        }
      }
    }
  }

  // Fold constant branches
  for (const b of fn.blocks) {
    const last = b.instructions[b.instructions.length - 1];
    if (last && last.opcode === 'br' && last.brCond && last.brTrue && last.brFalse) {
      if (last.brCond === '1' || last.brCond === 'true') {
        const updated = parseIRInstruction(`br label %${last.brTrue}`, 'SCCP 裁剪假分支');
        b.instructions[b.instructions.length - 1] = updated;
        actions.push(`CFG 分支裁剪：在 %${b.label} 处条件恒为真，转为直接跳转 %${last.brTrue}`);
        changed = true;
      } else if (last.brCond === '0' || last.brCond === 'false') {
        const updated = parseIRInstruction(`br label %${last.brFalse}`, 'SCCP 裁剪真分支');
        b.instructions[b.instructions.length - 1] = updated;
        actions.push(`CFG 分支裁剪：在 %${b.label} 处条件恒为假，转为直接跳转 %${last.brFalse}`);
        changed = true;
      }
    }
  }

  // Remove unreachable blocks
  rebuildCFG(fn.blocks);
  const reachable = new Set<string>();
  const queue = [fn.blocks[0].label];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (reachable.has(cur)) continue;
    reachable.add(cur);
    const blk = fn.blocks.find((b) => b.label === cur);
    if (blk) queue.push(...blk.successors);
  }

  const removedBlocks = fn.blocks.filter((b) => !reachable.has(b.label)).map((b) => b.label);
  if (removedBlocks.length > 0) {
    fn.blocks = fn.blocks.filter((b) => reachable.has(b.label));
    rebuildCFG(fn.blocks);
    // Clean phi incoming edges from dead blocks
    for (const b of fn.blocks) {
      for (const inst of b.instructions) {
        if (inst.opcode === 'phi' && inst.phiPairs) {
          const validPairs = inst.phiPairs.filter((p) => reachable.has(p.label));
          if (validPairs.length === 1 && inst.dest) {
            replaceUses(fn, inst.dest, validPairs[0].val);
          } else if (validPairs.length !== inst.phiPairs.length) {
            const incoming = validPairs.map((p) => `[ ${p.val}, %${p.label} ]`).join(', ');
            inst.raw = `${inst.dest} = phi ${inst.type || 'i32'} ${incoming}`;
            inst.phiPairs = validPairs;
          }
        }
      }
    }
    actions.push(`删除不可达基本块：${removedBlocks.map((l) => `%${l}`).join(', ')}`);
    changed = true;
  }

  return { fn, changed, actions: changed ? actions : ['未发现可折叠的常量值或不可达分支'] };
}

function runGVN(input: IRFunction): { fn: IRFunction; changed: boolean; actions: string[] } {
  const fn = cloneFunction(input);
  const actions: string[] = [];
  let changed = false;

  rebuildCFG(fn.blocks);
  const dom = computeDominators(fn.blocks);
  const pureOps = new Set(['add', 'sub', 'mul', 'sdiv', 'srem', 'shl', 'ashr', 'and', 'or', 'xor', 'icmp']);
  const commOps = new Set(['add', 'mul', 'and', 'or', 'xor']);

  // Track expr key -> { dest, blockLabel }
  const exprTable = new Map<string, { dest: string; blockLabel: string }>();

  for (const b of fn.blocks) {
    const kept: IRInstruction[] = [];
    for (const inst of b.instructions) {
      if (inst.dest && pureOps.has(inst.opcode) && inst.args.length === 2) {
        let [a, c] = inst.args;
        if (commOps.has(inst.opcode) && a > c) {
          [a, c] = [c, a];
        }
        const key = `${inst.opcode}:${inst.pred || ''}:${a}:${c}`;
        const existing = exprTable.get(key);
        if (existing && dom.get(b.label)?.has(existing.blockLabel)) {
          replaceUses(fn, inst.dest, existing.dest);
          actions.push(`GVN 冗余消除：${inst.raw} 与支配块 %${existing.blockLabel} 中的 ${existing.dest} 同值，已复用`);
          changed = true;
          continue;
        }
        exprTable.set(key, { dest: inst.dest, blockLabel: b.label });
      }
      kept.push(inst);
    }
    b.instructions = kept;
  }

  return { fn, changed, actions: changed ? actions : ['未检测到支配作用域内的冗余公共子表达式'] };
}

function runLICM(input: IRFunction): { fn: IRFunction; changed: boolean; actions: string[] } {
  const fn = cloneFunction(input);
  const actions: string[] = [];
  let changed = false;

  rebuildCFG(fn.blocks);
  const dom = computeDominators(fn.blocks);
  const blockMap = new Map(fn.blocks.map((b) => [b.label, b]));

  // Find back-edges B -> H where H dominates B
  const loops: { header: string; body: Set<string> }[] = [];
  for (const b of fn.blocks) {
    for (const succ of b.successors) {
      if (dom.get(b.label)?.has(succ)) {
        // Natural loop reconstruction via reverse DFS from b to succ
        const body = new Set<string>([succ, b.label]);
        const stack = [b.label];
        while (stack.length > 0) {
          const cur = stack.pop()!;
          if (cur === succ) continue;
          const curBlk = blockMap.get(cur);
          if (!curBlk) continue;
          for (const pred of curBlk.predecessors) {
            if (!body.has(pred)) {
              body.add(pred);
              stack.push(pred);
            }
          }
        }
        loops.push({ header: succ, body });
      }
    }
  }

  const pureHoistable = new Set(['add', 'sub', 'mul', 'shl', 'ashr', 'and', 'or', 'xor', 'icmp']);

  for (const loop of loops) {
    const headerBlk = blockMap.get(loop.header);
    if (!headerBlk) continue;

    // Outside predecessors of loop header
    const outsidePreds = headerBlk.predecessors.filter((p) => !loop.body.has(p));
    if (outsidePreds.length !== 1) continue;
    const preheader = blockMap.get(outsidePreds[0]);
    if (!preheader) continue;

    // Collect all defs inside loop
    const loopDefs = new Set<string>();
    for (const bLbl of loop.body) {
      const b = blockMap.get(bLbl);
      if (!b) continue;
      for (const inst of b.instructions) {
        if (inst.dest) loopDefs.add(inst.dest);
      }
    }

    let loopChanged = true;
    while (loopChanged) {
      loopChanged = false;
      for (const bLbl of loop.body) {
        const b = blockMap.get(bLbl);
        if (!b) continue;
        const kept: IRInstruction[] = [];
        for (const inst of b.instructions) {
          if (
            inst.dest &&
            pureHoistable.has(inst.opcode) &&
            inst.args.every((arg) => !loopDefs.has(arg))
          ) {
            // Hoist to preheader right before terminator
            const hoisted = parseIRInstruction(inst.raw, `LICM 外提自循环 %${loop.header}`);
            hoisted.id = inst.id;
            const insertIdx = Math.max(0, preheader.instructions.length - 1);
            preheader.instructions.splice(insertIdx, 0, hoisted);
            loopDefs.delete(inst.dest);
            actions.push(`循环不变量外提：将 ${inst.raw} 从 %${bLbl} 外提至前置块 %${preheader.label}`);
            changed = true;
            loopChanged = true;
            continue;
          }
          kept.push(inst);
        }
        b.instructions = kept;
      }
    }
  }

  return { fn, changed, actions: changed ? actions : ['未发现可安全外提至 Preheader 的循环不变量'] };
}

function runDCE(input: IRFunction): { fn: IRFunction; changed: boolean; actions: string[] } {
  const fn = cloneFunction(input);
  const actions: string[] = [];
  let changed = false;

  const sideEffectFree = new Set([
    'alloca',
    'load',
    'add',
    'sub',
    'mul',
    'sdiv',
    'srem',
    'shl',
    'ashr',
    'and',
    'or',
    'xor',
    'icmp',
    'phi',
    'getelementptr',
  ]);

  let iter = true;
  while (iter) {
    iter = false;
    // Count uses across RHS of all instructions
    const usedVars = new Set<string>();
    for (const b of fn.blocks) {
      for (const inst of b.instructions) {
        const eqIdx = inst.raw.indexOf('=');
        const rhs = eqIdx >= 0 ? inst.raw.slice(eqIdx + 1) : inst.raw;
        const matches = rhs.match(/%[a-zA-Z0-9_.]+/g) ?? [];
        for (const m of matches) usedVars.add(m);
      }
    }

    for (const b of fn.blocks) {
      const kept: IRInstruction[] = [];
      for (const inst of b.instructions) {
        if (inst.dest && sideEffectFree.has(inst.opcode) && !usedVars.has(inst.dest)) {
          actions.push(`死代码消除：移除无用指令 ${inst.raw}`);
          changed = true;
          iter = true;
          continue;
        }
        kept.push(inst);
      }
      b.instructions = kept;
    }
  }

  return { fn, changed, actions: changed ? actions : ['所有无副作用指令的结果均被后续使用'] };
}

function runStructurizeCFG(input: IRFunction): { fn: IRFunction; changed: boolean; actions: string[] } {
  const fn = cloneFunction(input);
  const actions: string[] = [];
  let changed = false;

  // Taint-based Divergence / Uniformity Analysis
  const divergentVars = new Set<string>();
  for (const b of fn.blocks) {
    for (const inst of b.instructions) {
      if (inst.opcode === 'call' && inst.raw.includes('tid.x') && inst.dest) {
        divergentVars.add(inst.dest);
        inst.isUniform = false;
        inst.comment = 'DivergenceSource (VGPR: threadIdx.x)';
        actions.push(`发散源标记：${inst.dest} 源于线程 ID，分配至向量寄存器 (VGPR)`);
        changed = true;
      }
    }
  }

  let prop = true;
  while (prop) {
    prop = false;
    for (const b of fn.blocks) {
      for (const inst of b.instructions) {
        if (inst.dest && !divergentVars.has(inst.dest)) {
          if (inst.args.some((a) => divergentVars.has(a))) {
            divergentVars.add(inst.dest);
            inst.isUniform = false;
            inst.comment = 'Divergent (SIMT 每线程独立值)';
            prop = true;
            changed = true;
          } else {
            inst.isUniform = true;
          }
        }
      }
    }
  }

  for (const b of fn.blocks) {
    const last = b.instructions[b.instructions.length - 1];
    if (last && last.opcode === 'br' && last.brCond) {
      if (divergentVars.has(last.brCond)) {
        b.isDivergentBranch = true;
        last.isUniform = false;
        last.comment = `SIMT 发散分支 -> StructurizeCFG 插入 exec_mask 掩码汇合`;
        actions.push(
          `StructurizeCFG：块 %${b.label} 的条件 ${last.brCond} 为发散分支，需串行化执行并由硬件掩码 (EXEC/ActiveMask) 汇合至后支配节点`
        );
        changed = true;
      } else {
        last.isUniform = true;
        last.comment = `Uniform 分支 -> 可由标量单元 (SGPR/S_CBRANCH) 统一跳转`;
      }
    }
  }

  return {
    fn,
    changed,
    actions: changed ? actions : ['当前函数不含 tid.x 线程发散源，所有分支均为 Uniform 标量控制流'],
  };
}

function runSimplifyCFG(input: IRFunction): { fn: IRFunction; changed: boolean; actions: string[] } {
  const fn = cloneFunction(input);
  const actions: string[] = [];
  let changed = false;

  // Fold trivial single-entry phi nodes first
  for (const b of fn.blocks) {
    const kept: IRInstruction[] = [];
    for (const inst of b.instructions) {
      if (inst.opcode === 'phi' && inst.dest && inst.phiPairs && inst.phiPairs.length === 1) {
        replaceUses(fn, inst.dest, inst.phiPairs[0].val);
        actions.push(`简化单一入口 Phi：${inst.dest} 直接替换为 ${inst.phiPairs[0].val}`);
        changed = true;
        continue;
      }
      kept.push(inst);
    }
    b.instructions = kept;
  }

  // Merge block A -> B when A ends with unconditional br %B and B has only A as predecessor
  let merged = true;
  while (merged) {
    merged = false;
    rebuildCFG(fn.blocks);
    for (let i = 0; i < fn.blocks.length; i++) {
      const a = fn.blocks[i];
      const last = a.instructions[a.instructions.length - 1];
      if (!last || last.opcode !== 'br' || !last.brTarget) continue;
      const targetLabel = last.brTarget;
      if (targetLabel === a.label) continue;
      const bIdx = fn.blocks.findIndex((blk) => blk.label === targetLabel);
      if (bIdx <= 0) continue; // never merge into entry
      const b = fn.blocks[bIdx];
      if (b.predecessors.length === 1 && b.predecessors[0] === a.label) {
        a.instructions.pop(); // remove unconditional branch
        a.instructions.push(...b.instructions);
        fn.blocks.splice(bIdx, 1);
        // Update any phi labels referencing b.label -> a.label
        for (const blk of fn.blocks) {
          for (const inst of blk.instructions) {
            if (inst.opcode === 'phi' && inst.phiPairs) {
              let phiUpdated = false;
              for (const p of inst.phiPairs) {
                if (p.label === b.label) {
                  p.label = a.label;
                  phiUpdated = true;
                }
              }
              if (phiUpdated && inst.dest) {
                const incoming = inst.phiPairs.map((p) => `[ ${p.val}, %${p.label} ]`).join(', ');
                inst.raw = `${inst.dest} = phi ${inst.type || 'i32'} ${incoming}`;
              }
            }
          }
        }
        actions.push(`SimplifyCFG 合并基本块：将仅单前驱的 %${b.label} 合并入 %${a.label}`);
        changed = true;
        merged = true;
        break;
      }
    }
  }

  rebuildCFG(fn.blocks);
  return { fn, changed, actions: changed ? actions : ['当前控制流图已为最简基本块形态'] };
}

export function computeIRDiff(beforeText: string, afterText: string): IRDiffLine[] {
  const a = beforeText.split('\n');
  const b = afterText.split('\n');
  const m = a.length;
  const n = b.length;

  const dp: number[][] = Array.from({ length: m + 1 }, () => Array(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (a[i] === b[j]) dp[i][j] = 1 + dp[i + 1][j + 1];
      else dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }

  const result: IRDiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      result.push({ kind: 'same', text: a[i], oldLine: i + 1, newLine: j + 1 });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      result.push({ kind: 'removed', text: a[i], oldLine: i + 1 });
      i++;
    } else {
      result.push({ kind: 'added', text: b[j], newLine: j + 1 });
      j++;
    }
  }
  while (i < m) {
    result.push({ kind: 'removed', text: a[i], oldLine: i + 1 });
    i++;
  }
  while (j < n) {
    result.push({ kind: 'added', text: b[j], newLine: j + 1 });
    j++;
  }
  return result;
}

export const PASS_LABELS: Record<PassId, string> = {
  mem2reg: 'Mem2Reg (SSA 构造)',
  instcombine: 'InstCombine (代数化简)',
  sccp: 'SCCP (稀疏条件常量传播)',
  gvn: 'GVN (全局值编号)',
  licm: 'LICM (循环不变量外提)',
  simplifycfg: 'SimplifyCFG (控制流合并)',
  dce: 'DCE (死代码消除)',
  'structurize-cfg': 'Divergence + StructurizeCFG (GPU)',
};

export const PASS_LLVM_CLASS: Record<PassId, string> = {
  mem2reg: 'PromotePass',
  instcombine: 'InstCombinePass',
  sccp: 'SCCPPass',
  gvn: 'GVNPass',
  licm: 'LICMPass',
  simplifycfg: 'SimplifyCFGPass',
  dce: 'DCEPass',
  'structurize-cfg': 'StructurizeCFGPass',
};

export const OPT_LEVEL_PIPELINES: Record<Exclude<OptPresetFlag, 'custom'>, PassId[]> = {
  '-O0': [],
  '-O1': ['mem2reg', 'instcombine', 'simplifycfg', 'dce'],
  '-O2': ['mem2reg', 'instcombine', 'simplifycfg', 'sccp', 'gvn', 'licm', 'simplifycfg', 'dce'],
  '-O3': ['mem2reg', 'instcombine', 'sccp', 'gvn', 'licm', 'instcombine', 'simplifycfg', 'dce'],
};

export function parsePassesCliFlag(cliInput: string, track: TargetTrack): PassId[] {
  const cleaned = cliInput.replace(/^-passes=/, '').trim();
  if (!cleaned) return [];
  const validSet = new Set<string>(Object.keys(PASS_LABELS));
  const out: PassId[] = [];
  for (const rawPart of cleaned.split(',')) {
    const p = rawPart.trim().toLowerCase();
    if (validSet.has(p)) out.push(p as PassId);
    else if (p === 'uniformity' || p === 'structurizecfg') out.push('structurize-cfg');
  }
  if (track === 'gpu' && out.length > 0 && !out.includes('structurize-cfg')) {
    out.push('structurize-cfg');
  }
  return out;
}

export function formatOptPrintDump(
  initialIR: string,
  logs: PassExecutionLog[],
  printMode: PrintDumpOption,
  filterPassId: PassId | 'all',
  fnName: string
): string {
  const chunks: string[] = [];

  if (printMode === 'print-before-all') {
    chunks.push(`; *** IR Dump Before Pipeline on @${fnName} ***\n${initialIR}`);
  }

  for (const log of logs) {
    if (printMode === 'print-after-pass' && filterPassId !== 'all' && log.passId !== filterPassId) {
      continue;
    }
    if (printMode === 'print-changed' && !log.changed) {
      chunks.push(`; *** IR Dump After ${log.llvmPassClass} on @${fnName} *** (omitted: unchanged)`);
      continue;
    }

    if (printMode === 'print-before-all') {
      chunks.push(`; *** IR Dump Before ${log.llvmPassClass} (${log.passId}) on @${fnName} ***\n${log.beforeIR}`);
    } else {
      const statusTag = log.changed ? 'changed' : 'unchanged';
      chunks.push(
        `; *** IR Dump After ${log.llvmPassClass} (-passes=${log.passId}, ${statusTag}) on @${fnName} ***\n${log.irSnapshot}`
      );
    }
  }

  if (chunks.length === 0) {
    return `; 当前筛选条件下无 Pass IR 输出（请确保启用了对应 Pass 或取消仅显示变更过滤）`;
  }
  return chunks.join('\n\n; ' + '-'.repeat(64) + '\n\n');
}

export function runPassPipeline(
  initialFn: IRFunction,
  selectedPasses: PassId[]
): { finalFn: IRFunction; logs: PassExecutionLog[] } {
  let current = cloneFunction(initialFn);
  const logs: PassExecutionLog[] = [];

  for (const passId of selectedPasses) {
    const beforeIR = formatLLVMIR(current);
    let result: { fn: IRFunction; changed: boolean; actions: string[] };
    switch (passId) {
      case 'mem2reg':
        result = runMem2Reg(current);
        break;
      case 'instcombine':
        result = runInstCombine(current);
        break;
      case 'sccp':
        result = runSCCP(current);
        break;
      case 'gvn':
        result = runGVN(current);
        break;
      case 'licm':
        result = runLICM(current);
        break;
      case 'simplifycfg':
        result = runSimplifyCFG(current);
        break;
      case 'dce':
        result = runDCE(current);
        break;
      case 'structurize-cfg':
        result = runStructurizeCFG(current);
        break;
    }
    current = result.fn;
    rebuildCFG(current.blocks);
    const afterIR = formatLLVMIR(current);
    logs.push({
      passId,
      llvmPassClass: PASS_LLVM_CLASS[passId],
      passName: PASS_LABELS[passId],
      changed: result.changed,
      summary: result.changed ? `已修改 IR（${result.actions.length} 项变换）` : 'IR 无变化 (No-Op)',
      actions: result.actions,
      beforeIR,
      irSnapshot: afterIR,
      diffLines: computeIRDiff(beforeIR, afterIR),
    });
  }

  return { finalFn: current, logs };
}

// =========================================================
// 4. Step-by-Step SSA & Stack Interpreter / Debugger
// =========================================================

export function createDebugger(fn: IRFunction, argValues: Record<string, number>): DebuggerState {
  const registers: Record<string, number | string> = {};
  for (const p of fn.params) {
    const cleanName = p.name.startsWith('%') ? p.name : `%${p.name}`;
    const rawKey = cleanName.slice(1);
    registers[cleanName] = argValues[rawKey] ?? argValues[p.name] ?? 4;
  }
  return {
    status: 'paused',
    currentBlock: fn.blocks[0]?.label ?? 'entry',
    prevBlock: null,
    instIndex: 0,
    stepCount: 0,
    registers,
    memory: {},
    sharedMemory: { '@shared_buf': [0, 0, 0, 0] },
    returnValue: null,
    trace: [],
  };
}

function resolveVal(valStr: string, registers: Record<string, number | string>): number {
  const s = valStr.trim();
  if (s === 'true') return 1;
  if (s === 'false') return 0;
  if (s === 'undef' || s === 'poison') return 0;
  if (/^-?\d+$/.test(s)) return parseInt(s, 10);
  const v = registers[s];
  if (typeof v === 'number') return v;
  return 0;
}

export function stepDebugger(
  fn: IRFunction,
  state: DebuggerState,
  argValues: Record<string, number>
): DebuggerState {
  if (state.status === 'finished' || state.status === 'error') return state;
  if (state.stepCount >= 500) {
    return {
      ...state,
      status: 'error',
      errorMessage: '已达到单次调试最大步数限制 (500 步)，请检查循环终止条件。',
    };
  }

  const block = fn.blocks.find((b) => b.label === state.currentBlock);
  if (!block) {
    return { ...state, status: 'error', errorMessage: `找不到基本块 %${state.currentBlock}` };
  }

  const inst = block.instructions[state.instIndex];
  if (!inst) {
    return { ...state, status: 'finished', returnValue: state.returnValue ?? 0 };
  }

  const nextRegisters = { ...state.registers };
  const nextMemory = { ...state.memory };
  let nextBlock = state.currentBlock;
  let nextPrevBlock = state.prevBlock;
  let nextInstIndex = state.instIndex + 1;
  let nextStatus: DebuggerState['status'] = 'paused';
  let returnValue = state.returnValue;
  let note = '';

  if (inst.opcode === 'alloca' && inst.dest) {
    nextMemory[inst.dest] = [0];
    nextRegisters[inst.dest] = `ptr(${inst.dest})`;
    note = `在栈帧分配槽位 ${inst.dest}`;
  } else if (inst.opcode === 'store') {
    const val = resolveVal(inst.args[0], nextRegisters);
    const ptr = inst.args[1];
    nextMemory[ptr] = [val];
    note = `写入内存 ${ptr} <- ${val}`;
  } else if (inst.opcode === 'load' && inst.dest) {
    const ptr = inst.args[0];
    const loaded = nextMemory[ptr]?.[0] ?? 0;
    nextRegisters[inst.dest] = loaded;
    note = `读取内存 ${ptr} -> ${inst.dest} = ${loaded}`;
  } else if (inst.opcode === 'phi' && inst.dest && inst.phiPairs) {
    const match = inst.phiPairs.find((p) => p.label === state.prevBlock) ?? inst.phiPairs[0];
    const resolved = match ? resolveVal(match.val, nextRegisters) : 0;
    nextRegisters[inst.dest] = resolved;
    note = `Phi 依据前驱 %${state.prevBlock ?? '?'} 取值 ${match?.val ?? '0'} -> ${inst.dest} = ${resolved}`;
  } else if (
    inst.dest &&
    ['add', 'sub', 'mul', 'sdiv', 'srem', 'shl', 'ashr', 'and', 'or', 'xor'].includes(inst.opcode)
  ) {
    const a = resolveVal(inst.args[0], nextRegisters);
    const b = resolveVal(inst.args[1], nextRegisters);
    const res = evalConstBinary(inst.opcode, a, b) ?? 0;
    nextRegisters[inst.dest] = res;
    note = `${inst.opcode}(${a}, ${b}) -> ${inst.dest} = ${res}`;
  } else if (inst.dest && inst.opcode === 'icmp' && inst.pred) {
    const a = resolveVal(inst.args[0], nextRegisters);
    const b = resolveVal(inst.args[1], nextRegisters);
    const res = evalConstIcmp(inst.pred, a, b) ?? 0;
    nextRegisters[inst.dest] = res;
    note = `icmp ${inst.pred}(${a}, ${b}) -> ${inst.dest} = ${res ? 'true(1)' : 'false(0)'}`;
  } else if (inst.opcode === 'call' && inst.dest) {
    if (inst.raw.includes('tid.x')) {
      const tidVal = argValues.tid ?? 3;
      nextRegisters[inst.dest] = tidVal;
      note = `读取 GPU 线程内置寄存器 threadIdx.x = ${tidVal}`;
    } else {
      nextRegisters[inst.dest] = 0;
      note = `调用 @${inst.args[0] ?? 'fn'}`;
    }
  } else if (inst.opcode === 'br') {
    nextPrevBlock = state.currentBlock;
    nextInstIndex = 0;
    if (inst.brTarget) {
      nextBlock = inst.brTarget;
      note = `无条件跳转 -> %${nextBlock}`;
    } else if (inst.brCond && inst.brTrue && inst.brFalse) {
      const condVal = resolveVal(inst.brCond, nextRegisters);
      nextBlock = condVal !== 0 ? inst.brTrue : inst.brFalse;
      note = `条件 ${inst.brCond}=${condVal} -> 跳转至 %${nextBlock}`;
    }
  } else if (inst.opcode === 'ret') {
    returnValue = inst.type === 'void' ? 'void' : resolveVal(inst.args[0] ?? '0', nextRegisters);
    nextStatus = 'finished';
    note = `函数返回 ${returnValue}`;
  } else {
    note = `执行 ${inst.opcode}`;
  }

  const event = {
    stepIndex: state.stepCount + 1,
    blockLabel: state.currentBlock,
    instIndex: state.instIndex,
    instructionText: inst.raw,
    note,
  };

  return {
    ...state,
    status: nextStatus,
    currentBlock: nextBlock,
    prevBlock: nextPrevBlock,
    instIndex: nextInstIndex,
    stepCount: state.stepCount + 1,
    registers: nextRegisters,
    memory: nextMemory,
    returnValue,
    trace: [...state.trace.slice(-24), event],
  };
}

// =========================================================
// 5. Target Assembly Lowering Preview (CPU vs GPU)
// =========================================================

export function lowerToTargetAssembly(fn: IRFunction, track: TargetTrack): {
  targetName: string;
  lines: string[];
  metrics: {
    irInstCount: number;
    allocaCount: number;
    phiCount: number;
    targetInstCount: number;
    regSummary: string;
  };
} {
  let irInstCount = 0;
  let allocaCount = 0;
  let phiCount = 0;
  for (const b of fn.blocks) {
    for (const i of b.instructions) {
      irInstCount++;
      if (i.opcode === 'alloca') allocaCount++;
      if (i.opcode === 'phi') phiCount++;
    }
  }

  const lines: string[] = [];
  const regMap = new Map<string, string>();
  let regIdx = 0;

  if (track === 'cpu') {
    const allocCpuReg = (irName: string) => {
      if (regMap.has(irName)) return regMap.get(irName)!;
      const regs = ['t0', 't1', 't2', 't3', 't4', 't5', 's1', 's2', 's3', 's4'];
      const chosen = regs[regIdx % regs.length];
      regIdx++;
      regMap.set(irName, chosen);
      return chosen;
    };
    fn.params.forEach((p, idx) => {
      const name = p.name.startsWith('%') ? p.name : `%${p.name}`;
      regMap.set(name, `a${idx}`);
    });

    lines.push(`.text`);
    lines.push(`.globl ${fn.name}`);
    lines.push(`${fn.name}:`);
    if (allocaCount > 0) {
      lines.push(`  addi  sp, sp, -${allocaCount * 16}   # TargetFrameLowering::emitPrologue`);
    }

    let stackOffset = 0;
    const slotOffsets = new Map<string, number>();

    for (const b of fn.blocks) {
      lines.push(`.${b.label}:`);
      for (const inst of b.instructions) {
        if (inst.opcode === 'alloca' && inst.dest) {
          slotOffsets.set(inst.dest, stackOffset);
          stackOffset += 4;
          lines.push(`  # FrameIndex <fi#${slotOffsets.get(inst.dest)! / 4}> 分配至 sp+${slotOffsets.get(inst.dest)}`);
        } else if (inst.opcode === 'store') {
          const val = isIntLit(inst.args[0]) ? inst.args[0] : allocCpuReg(inst.args[0]);
          const off = slotOffsets.get(inst.args[1]) ?? 0;
          if (isIntLit(inst.args[0])) {
            lines.push(`  li    t6, ${val}`);
            lines.push(`  sw    t6, ${off}(sp)`);
          } else {
            lines.push(`  sw    ${val}, ${off}(sp)`);
          }
        } else if (inst.opcode === 'load' && inst.dest) {
          const rd = allocCpuReg(inst.dest);
          const off = slotOffsets.get(inst.args[0]) ?? 0;
          lines.push(`  lw    ${rd}, ${off}(sp)`);
        } else if (inst.dest && ['add', 'sub', 'mul', 'shl'].includes(inst.opcode)) {
          const rd = allocCpuReg(inst.dest);
          const r1 = isIntLit(inst.args[0]) ? inst.args[0] : allocCpuReg(inst.args[0]);
          const r2 = isIntLit(inst.args[1]) ? inst.args[1] : allocCpuReg(inst.args[1]);
          const riscvOp =
            inst.opcode === 'add'
              ? isIntLit(inst.args[1])
                ? 'addi'
                : 'add'
              : inst.opcode === 'shl'
                ? isIntLit(inst.args[1])
                  ? 'slli'
                  : 'sll'
                : inst.opcode;
          lines.push(`  ${riscvOp.padEnd(5)} ${rd}, ${r1}, ${r2}`);
        } else if (inst.opcode === 'icmp' && inst.dest) {
          const rd = allocCpuReg(inst.dest);
          const r1 = isIntLit(inst.args[0]) ? inst.args[0] : allocCpuReg(inst.args[0]);
          const r2 = isIntLit(inst.args[1]) ? inst.args[1] : allocCpuReg(inst.args[1]);
          lines.push(`  # ICMP(${inst.pred}) -> SetCC`);
          lines.push(`  slt   ${rd}, ${r1}, ${r2}`);
        } else if (inst.opcode === 'phi' && inst.dest) {
          const rd = allocCpuReg(inst.dest);
          lines.push(`  # PhiElimination: ${inst.dest} 分配至物理寄存器 ${rd}`);
        } else if (inst.opcode === 'br') {
          if (inst.brTarget) {
            lines.push(`  j     .${inst.brTarget}`);
          } else if (inst.brCond) {
            const rc = allocCpuReg(inst.brCond);
            lines.push(`  bnez  ${rc}, .${inst.brTrue}`);
            lines.push(`  j     .${inst.brFalse}`);
          }
        } else if (inst.opcode === 'ret') {
          if (inst.args[0]) {
            const rv = isIntLit(inst.args[0]) ? null : allocCpuReg(inst.args[0]);
            if (rv) lines.push(`  mv    a0, ${rv}`);
            else lines.push(`  li    a0, ${inst.args[0]}`);
          }
          if (allocaCount > 0) {
            lines.push(`  addi  sp, sp, ${allocaCount * 16}   # TargetFrameLowering::emitEpilogue`);
          }
          lines.push(`  ret`);
        }
      }
    }

    const targetInstCount = lines.filter((l) => l.startsWith('  ') && !l.trim().startsWith('#')).length;
    return {
      targetName: 'RISC-V 64 (RV64IM) CPU',
      lines,
      metrics: {
        irInstCount,
        allocaCount,
        phiCount,
        targetInstCount,
        regSummary: `${Math.max(1, regMap.size)} 个通用标量寄存器 (GPR)`,
      },
    };
  } else {
    // GPU NVPTX Lowering
    let vgprCount = 0;
    let sgprCount = 0;
    const allocGpuReg = (irName: string, isUniform?: boolean) => {
      if (regMap.has(irName)) return regMap.get(irName)!;
      if (isUniform) {
        const name = `%s${sgprCount++}`;
        regMap.set(irName, name);
        return name;
      }
      const name = `%r${vgprCount++}`;
      regMap.set(irName, name);
      return name;
    };
    fn.params.forEach((p) => {
      const name = p.name.startsWith('%') ? p.name : `%${p.name}`;
      regMap.set(name, `%s${sgprCount++}`);
    });

    lines.push(`.visible .entry ${fn.name}(`);
    lines.push(`  .param .u32 param_0`);
    lines.push(`) {`);
    lines.push(`  .reg .pred %p<4>;`);

    for (const b of fn.blocks) {
      lines.push(`$L__BB_${b.label}:`);
      for (const inst of b.instructions) {
        if (inst.opcode === 'call' && inst.raw.includes('tid.x') && inst.dest) {
          const rd = allocGpuReg(inst.dest, false);
          lines.push(`  mov.u32     ${rd}, %tid.x;           // VGPR: SIMT 线程私有通道`);
        } else if (inst.opcode === 'alloca' && inst.dest) {
          lines.push(`  .local .align 4 .b8 ${inst.dest}[4]; // 警告: Local Mem 溢写极慢！建议 Mem2Reg`);
        } else if (inst.opcode === 'store') {
          const val = isIntLit(inst.args[0]) ? inst.args[0] : allocGpuReg(inst.args[0], inst.isUniform);
          lines.push(`  st.local.u32 [${inst.args[1]}], ${val};`);
        } else if (inst.opcode === 'load' && inst.dest) {
          const rd = allocGpuReg(inst.dest, inst.isUniform);
          lines.push(`  ld.local.u32 ${rd}, [${inst.args[0]}];`);
        } else if (inst.dest && ['add', 'sub', 'mul', 'shl'].includes(inst.opcode)) {
          const rd = allocGpuReg(inst.dest, inst.isUniform);
          const r1 = isIntLit(inst.args[0]) ? inst.args[0] : allocGpuReg(inst.args[0], inst.isUniform);
          const r2 = isIntLit(inst.args[1]) ? inst.args[1] : allocGpuReg(inst.args[1], inst.isUniform);
          const ptxOp = inst.opcode === 'mul' ? 'mul.lo.s32' : `${inst.opcode}.s32`;
          lines.push(`  ${ptxOp.padEnd(11)} ${rd}, ${r1}, ${r2};`);
        } else if (inst.opcode === 'icmp' && inst.dest) {
          const r1 = isIntLit(inst.args[0]) ? inst.args[0] : allocGpuReg(inst.args[0], inst.isUniform);
          const r2 = isIntLit(inst.args[1]) ? inst.args[1] : allocGpuReg(inst.args[1], inst.isUniform);
          regMap.set(inst.dest, '%p1');
          lines.push(`  setp.${inst.pred || 'lt'}.s32 %p1, ${r1}, ${r2};`);
        } else if (inst.opcode === 'br') {
          if (inst.brTarget) {
            lines.push(`  bra.uni     $L__BB_${inst.brTarget};`);
          } else if (inst.brCond) {
            const uni = inst.isUniform ? 'bra.uni' : 'bra    ';
            lines.push(`  @%p1 ${uni} $L__BB_${inst.brTrue};   // ${inst.isUniform ? 'Uniform 标量跳转' : 'Divergent: 触发 ActiveMask 分裂'}`);
            lines.push(`  bra         $L__BB_${inst.brFalse};`);
          }
        } else if (inst.opcode === 'ret') {
          lines.push(`  ret;`);
        }
      }
    }
    lines.push(`}`);

    const targetInstCount = lines.filter((l) => l.startsWith('  ') && !l.trim().startsWith('.')).length;
    return {
      targetName: 'GPU NVPTX / AMDGPU SIMT',
      lines,
      metrics: {
        irInstCount,
        allocaCount,
        phiCount,
        targetInstCount,
        regSummary: `${Math.max(1, vgprCount)} VGPR · ${Math.max(1, sgprCount)} SGPR`,
      },
    };
  }
}
