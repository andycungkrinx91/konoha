---
name: agentic-coding-workflow-expert
description: "Expert guide for AI-assisted coding workflows — agentic code generation, multi-agent code swarms, self-healing CI/CD, automated PR review, spec-to-code pipelines, codebase knowledge graphs, and human-in-the-loop approval gates / Panduan ahli untuk workflow pengkodean berbasis AI — generasi kode agentic, code swarm multi-agen, CI/CD self-healing, review PR otomatis, pipeline spec-to-code, knowledge graph codebase, dan gate persetujuan human-in-the-loop."
author: "vibes-plug-swarm"
version: "3.0.0"
---

# Agentic Coding Workflow Expert

[English](#english) | [Bahasa Indonesia](#bahasa-indonesia)

---

<a name="english"></a>
## English

### 1. Agentic Code Generation Patterns
Implement autonomous code generation workflows.

#### Core Patterns
1. **Single-file vs Multi-file Generation:**
   - Single-file: Isolate scope, update specific modules.
   - Multi-file: Coordinate state across files, ensure API contract consistency.
2. **Context-Aware Completion:** Query codebase knowledge graph for semantic context before generating.
3. **Ghost Text / Inline Suggestion:** Provide real-time snippet integration paths.
4. **Plan → Implement → Verify → Refine:** Always loop through planning, writing, testing, and iterating.

```typescript
// workflow-generator.ts
interface GenerationTask {
  plan: string;
  files: string[];
}

class AgenticGenerator {
  async execute(task: GenerationTask) {
    console.log(`[PLAN] Executing: ${task.plan}`);
    const generatedFiles = await this.generateFiles(task.files);
    for (const file of generatedFiles) {
      if (!(await this.verify(file))) {
        await this.refine(file);
      }
    }
  }

  private async generateFiles(files: string[]) {
    return files.map((f) => ({ name: f, content: '// generated code' }));
  }

  private async verify(_file: unknown) {
    return true;
  }

  private async refine(_file: unknown) {}
}
```

### 2. Multi-Agent Code Swarms
Coordinate multiple specialized agents for complex engineering tasks.
- **Fan-out:** Dispatch tasks to Frontend Agent, Backend Agent, Test Agent, and Review Agent.
- **Shared Workspace:** Utilize branched git worktrees for isolated, parallel development.
- **Director Agent:** Resolve conflicts, validate coherence across boundaries, merge branches.

```typescript
// swarm-orchestrator.ts
enum AgentRole { FRONTEND, BACKEND, TEST, REVIEW, DIRECTOR }

class SwarmDirector {
  async orchestrate(featureSpec: string) {
    const feTask = this.dispatch(AgentRole.FRONTEND, featureSpec);
    const beTask = this.dispatch(AgentRole.BACKEND, featureSpec);
    await Promise.all([feTask, beTask]);
    await this.dispatch(AgentRole.TEST, 'Run integration tests');
    const reviewStatus = await this.dispatch(AgentRole.REVIEW, 'Review cross-boundary changes');
    if (reviewStatus.approved) await this.mergeWorktrees();
    else await this.resolveConflicts();
  }

  private async dispatch(_role: AgentRole, _context: string) {
    return { approved: true };
  }

  private async mergeWorktrees() {}
  private async resolveConflicts() {}
}
```

### 3. Spec-to-Code Pipeline
Transform natural language specifications into tested implementation.
1. **PRD to Test Cases (TDD):** Extract acceptance criteria, generate unit/integration tests first.
2. **Implementation:** Write code to satisfy generated tests.
3. **Validation:** Run tests, enforce coverage thresholds.

```python
# spec_pipeline.py
def run_spec_to_code(prd_text: str):
    criteria = extract_acceptance_criteria(prd_text)
    tests = generate_tests_from_criteria(criteria)
    implementation = generate_code_to_pass(tests)
    result = run_tests(implementation, tests)
    if not result.passed:
        implementation = refine_code(implementation, result.errors)
    return implementation

def extract_acceptance_criteria(text): return []
def generate_tests_from_criteria(criteria): return []
def generate_code_to_pass(tests): return ""
def run_tests(code, tests): return type("Result", (), {"passed": True, "errors": []})
def refine_code(code, errors): return code
```

### 4. Self-Healing CI/CD Pipelines
Automate failure recovery in integration pipelines.
- **Detection:** Parse terminal output and stack traces from CI runners.
- **Root-Cause Analysis:** Pattern match common failure modes (missing dependencies, type errors).
- **Auto-Fix Generation:** Propose fixes with confidence scoring.
- **Rollback Safety:** Always create a fix branch; NEVER push directly to `main`.

```bash
#!/bin/bash
# ci-self-heal.sh
LOG_FILE="ci-output.log"
FAIL_PATTERN="ERR!"

if grep -q "$FAIL_PATTERN" "$LOG_FILE"; then
  PATCH_FILE=$(agent-analyze-ci --log "$LOG_FILE")
  if [ -n "$PATCH_FILE" ]; then
    git checkout -b "auto-fix-$(date +%s)"
    git apply "$PATCH_FILE"
    git commit -m "chore(ci): auto-fix CI failure"
    git push origin HEAD
  else
    exit 1
  fi
fi
```

### 5. Agentic Code Review
Perform deep, context-aware automated code reviews across impact, security (`detect_sql_injection`, `audit_package_json`), performance (`max_bundle_size_kb: 500`, `flag_nested_loops: true`), and strict type style (`enforce_strict_types`).

```yaml
# review-rules.yml
rules:
  security: [detect_sql_injection, audit_package_json]
  performance:
    - max_bundle_size_kb: 500
    - flag_nested_loops: true
  style: [enforce_strict_types]
```

### 6. Codebase Knowledge Graph
Build semantic graphs for contextual intelligence:
- **AST Parsing:** Extract nodes and relationships using `tree-sitter`.
- **Graph Topology:** Function call graphs, import trees, type hierarchies.
- **Semantic Search:** Embed codebase snippets for retrieval-augmented generation (RAG).
- **Incremental Updates:** Update graph only on changed files.

```javascript
// graph-builder.js
const Parser = require('tree-sitter');
const JavaScript = require('tree-sitter-javascript');

const parser = new Parser();
parser.setLanguage(JavaScript);

function buildASTGraph(sourceCode) {
  const tree = parser.parse(sourceCode);
  const graph = { nodes: [], edges: [] };
  traverse(tree.rootNode, (node) => {
    if (node.type === 'function_declaration') {
      graph.nodes.push({ id: node.text, type: 'function' });
    }
  });
  return graph;
}

function traverse(node, callback) {
  callback(node);
  for (let i = 0; i < node.childCount; i++) traverse(node.child(i), callback);
}
```

### 7. Code Agent Memory & Learning
Persist context and learn from interactions: per-project conventions, correction logging, `session-memory-manager` persistence, and convention extraction.

### 8. Human-in-the-Loop Code Gates
Ensure safety with human oversight: confidence thresholds, annotated diff previews with risk assessments, mandatory human sign-off for DB migrations or breaking API changes, and escalation when an agent loop oscillates.

### 9. Orchestration & Integration
Combine with: `multi-agent-orchestration`, `autonomous-tdd-debugger`, `coderabbit`, `ci-cd-devops-architect`, `scalability-clean-code`, `session-memory-manager`, `app-analyzer-optimizer`, `brainstorming`, `zero-to-prod-orchestrator`.

---

<a name="bahasa-indonesia"></a>
## Bahasa Indonesia

### 1. Pola Generasi Kode Agentic
Implementasikan workflow pembuatan kode otonom secara terstruktur.

#### Pola Inti
1. **Generasi Single-file vs Multi-file:** Isolasi perubahan modul tunggal atau koordinasikan state dan kontrak API lintas file.
2. **Context-Aware Completion:** Kueri knowledge graph codebase sebelum menghasilkan kode baru.
3. **Ghost Text / Inline Suggestion:** Sediakan integrasi cuplikan kode secara real-time.
4. **Plan → Implement → Verify → Refine:** Selalu jalankan siklus perencanaan, penulisan, pengujian, dan penyempurnaan.

```typescript
// workflow-generator.ts
interface GenerationTask {
  plan: string;
  files: string[];
}

class AgenticGenerator {
  async execute(task: GenerationTask) {
    console.log(`[PLAN] Executing: ${task.plan}`);
    const generatedFiles = await this.generateFiles(task.files);
    for (const file of generatedFiles) {
      if (!(await this.verify(file))) {
        await this.refine(file);
      }
    }
  }

  private async generateFiles(files: string[]) {
    return files.map((f) => ({ name: f, content: '// generated code' }));
  }

  private async verify(_file: unknown) {
    return true;
  }

  private async refine(_file: unknown) {}
}
```

### 2. Swarm Kode Multi-Agen
Koordinasikan beberapa agen khusus untuk tugas rekayasa yang kompleks:
- **Fan-out:** Distribusikan tugas ke Frontend Agent, Backend Agent, Test Agent, dan Review Agent.
- **Shared Workspace:** Gunakan git worktree bercabang untuk pengembangan paralel yang terisolasi.
- **Director Agent:** Selesaikan konflik, validasi konsistensi lintas batas modul, dan gabungkan cabang.

```typescript
// swarm-orchestrator.ts
enum AgentRole { FRONTEND, BACKEND, TEST, REVIEW, DIRECTOR }

class SwarmDirector {
  async orchestrate(featureSpec: string) {
    const feTask = this.dispatch(AgentRole.FRONTEND, featureSpec);
    const beTask = this.dispatch(AgentRole.BACKEND, featureSpec);
    await Promise.all([feTask, beTask]);
    await this.dispatch(AgentRole.TEST, 'Run integration tests');
    const reviewStatus = await this.dispatch(AgentRole.REVIEW, 'Review cross-boundary changes');
    if (reviewStatus.approved) await this.mergeWorktrees();
    else await this.resolveConflicts();
  }

  private async dispatch(_role: AgentRole, _context: string) {
    return { approved: true };
  }

  private async mergeWorktrees() {}
  private async resolveConflicts() {}
}
```

### 3. Pipeline Spec-to-Code
Ubah spesifikasi bahasa alami menjadi implementasi yang teruji:
1. **PRD ke Test Case (TDD):** Ekstrak kriteria penerimaan lalu buat unit/integration test lebih dulu.
2. **Implementasi:** Tulis kode untuk memenuhi test yang dihasilkan.
3. **Validasi:** Jalankan pengujian dan tegakkan ambang batas cakupan.

```python
# spec_pipeline.py
def run_spec_to_code(prd_text: str):
    criteria = extract_acceptance_criteria(prd_text)
    tests = generate_tests_from_criteria(criteria)
    implementation = generate_code_to_pass(tests)
    result = run_tests(implementation, tests)
    if not result.passed:
        implementation = refine_code(implementation, result.errors)
    return implementation

def extract_acceptance_criteria(text): return []
def generate_tests_from_criteria(criteria): return []
def generate_code_to_pass(tests): return ""
def run_tests(code, tests): return type("Result", (), {"passed": True, "errors": []})
def refine_code(code, errors): return code
```

### 4. Pipeline CI/CD Self-Healing
Otomatisasi pemulihan kegagalan dalam pipeline integrasi:
- **Deteksi:** Parse output terminal dan stack trace dari runner CI.
- **Analisis Akar Masalah:** Cocokkan pola kegagalan umum (dependensi hilang, galat tipe).
- **Generasi Perbaikan Otomatis:** Usulkan patch dengan skor keyakinan.
- **Keamanan Rollback:** WAJIB buat cabang perbaikan terpisah; JANGAN PERNAH push langsung ke `main`.

```bash
#!/bin/bash
# ci-self-heal.sh
LOG_FILE="ci-output.log"
FAIL_PATTERN="ERR!"

if grep -q "$FAIL_PATTERN" "$LOG_FILE"; then
  PATCH_FILE=$(agent-analyze-ci --log "$LOG_FILE")
  if [ -n "$PATCH_FILE" ]; then
    git checkout -b "auto-fix-$(date +%s)"
    git apply "$PATCH_FILE"
    git commit -m "chore(ci): auto-fix CI failure"
    git push origin HEAD
  else
    exit 1
  fi
fi
```

### 5. Review Kode Agentic
Lakukan review kode otomatis yang mendalam dan peka konteks di dimensi dampak PR, keamanan (`detect_sql_injection`, `audit_package_json`), performa (`max_bundle_size_kb: 500`, `flag_nested_loops: true`), dan gaya tipe ketat (`enforce_strict_types`).

```yaml
# review-rules.yml
rules:
  security: [detect_sql_injection, audit_package_json]
  performance:
    - max_bundle_size_kb: 500
    - flag_nested_loops: true
  style: [enforce_strict_types]
```

### 6. Knowledge Graph Codebase
Bangun grafik semantik untuk kecerdasan kontekstual:
- **Parsing AST:** Ekstrak node dan relasi menggunakan `tree-sitter`.
- **Topologi Graf:** Call graph fungsi, pohon impor, dan hierarki tipe.
- **Pencarian Semantik:** Embed cuplikan codebase untuk RAG.
- **Pembaruan Inkremental:** Perbarui graf hanya pada file yang berubah.

```javascript
// graph-builder.js
const Parser = require('tree-sitter');
const JavaScript = require('tree-sitter-javascript');

const parser = new Parser();
parser.setLanguage(JavaScript);

function buildASTGraph(sourceCode) {
  const tree = parser.parse(sourceCode);
  const graph = { nodes: [], edges: [] };
  traverse(tree.rootNode, (node) => {
    if (node.type === 'function_declaration') {
      graph.nodes.push({ id: node.text, type: 'function' });
    }
  });
  return graph;
}

function traverse(node, callback) {
  callback(node);
  for (let i = 0; i < node.childCount; i++) traverse(node.child(i), callback);
}
```

### 7. Memori & Pembelajaran Agen Kode
Pertahankan konteks proyek, catat koreksi kesalahan masa lalu, gunakan `session-memory-manager` untuk persistensi lintas sesi, dan ekstrak konvensi gaya tim dari codebase.

### 8. Gate Kode Human-in-the-Loop
Pastikan keamanan dengan pengawasan manusia: gunakan ambang keyakinan, pratinjau diff beranotasi dengan penilaian risiko, persetujuan manusia wajib untuk migrasi DB atau breaking API changes, dan eskalasi saat loop agen berosilasi.

### 9. Orkestrasi & Integrasi
Gabungkan skill ini dengan: `multi-agent-orchestration`, `autonomous-tdd-debugger`, `coderabbit`, `ci-cd-devops-architect`, `scalability-clean-code`, `session-memory-manager`, `app-analyzer-optimizer`, `brainstorming`, `zero-to-prod-orchestrator`.
