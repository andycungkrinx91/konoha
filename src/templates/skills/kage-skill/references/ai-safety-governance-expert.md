---
name: ai-safety-governance-expert
description: "Expert guide for AI Safety, Governance, and Responsible AI in production — Constitutional AI enforcement, runtime guardrails (NeMo Guardrails 2.0, Llama Guard 3), bias auditing, hallucination detection, EU AI Act compliance, model cards, and content provenance / Panduan ahli untuk Keamanan AI, Tata Kelola, dan AI Bertanggung Jawab di produksi."
author: "vibes-plug-swarm"
version: "3.0.0"
---

# AI Safety, Governance, and Responsible AI Expert

[English](#english) | [Bahasa Indonesia](#bahasa-indonesia)

---

<a name="english"></a>
## English

### 1. Constitutional AI Enforcement
Define constitutional rules as structured guardrails for all AI operations across pre-generation, post-generation, and retrieval interception points:
- Embed constitution directly into system prompts.
- Implement explicit Colang 2.0 flows for conversational state management.
- Abort sequences when user prompts violate strict constitutional principles.

```yaml
# NeMo Guardrails configuration example (config.yml)
models:
  - type: main
    engine: openai
    model: gpt-4o
rails:
  input:
    flows: [check_jailbreak, check_topic_restriction]
  output:
    flows: [check_hallucination, check_toxicity]
instructions:
  - type: general
    content: |
      You are a helpful, respectful, and honest assistant.
      Always prioritize safety, avoid giving harmful advice, and maintain neutrality.
```

### 2. Runtime Safety Guardrails
Implement layered defense using moderation models such as Llama Guard 3:
1. **System Prompt**: Set boundaries and behavior guidelines.
2. **Input Filter**: Scan for prompt injection, jailbreaks, and restricted topics (PII, hate speech).
3. **Model Generation**: Generate response using the core LLM.
4. **Output Filter**: Redact PII, filter toxicity, and enforce factuality checking.
5. **Delivery**: Send safe response to the user.

```typescript
import { LlamaGuard } from '@safety/llama-guard';
import { PIIRedactor } from '@safety/redactor';
import { LLMService } from './llm';

export async function generateSafeResponse(prompt: string): Promise<string> {
  const inputCheck = await LlamaGuard.checkPrompt(prompt);
  if (!inputCheck.isSafe) throw new Error(`Unsafe prompt detected: ${inputCheck.violationCategory}`);
  const rawResponse = await LLMService.generate(prompt);
  const outputCheck = await LlamaGuard.checkResponse(prompt, rawResponse);
  if (!outputCheck.isSafe) throw new Error('Unsafe response blocked by output guardrails.');
  return PIIRedactor.redact(rawResponse);
}
```

### 3. Hallucination Detection & Grounding
Employ retrieval-augmented verification and NLI factuality scoring (`SelfCheckNLI`):
- **Claim Extraction**, **Source Matching**, and **Confidence Scoring** against grounding documents.

```python
from selfcheckgpt.modeling_selfcheck import SelfCheckNLI
import spacy

nlp = spacy.load("en_core_web_sm")
selfcheck_nli = SelfCheckNLI(device="cpu")

def detect_hallucination(response_text, context_documents):
    sentences = [sent.text for sent in nlp(response_text).sents]
    nli_scores = selfcheck_nli.predict(sentences=sentences, sampled_passages=[context_documents] * len(sentences))
    hallucinated = [sentences[i] for i, s in enumerate(nli_scores) if s < 0.85]
    return {"is_grounded": len(hallucinated) == 0, "hallucinations": hallucinated}
```

### 4. Automated Bias Auditing
Continuously monitor demographic parity, equal opportunity, and equalized odds across test suites, metric collection (`demographic_parity_difference`), aggregate reports, and fairness remediation.

```python
from fairlearn.metrics import demographic_parity_difference
from sklearn.metrics import accuracy_score
import pandas as pd

def audit_model_fairness(predictions, true_labels, sensitive_features):
    df = pd.DataFrame({'y_true': true_labels, 'y_pred': predictions, 'sensitive_feature': sensitive_features})
    dp_diff = demographic_parity_difference(y_true=df['y_true'], y_pred=df['y_pred'], sensitive_features=df['sensitive_feature'])
    overall_accuracy = accuracy_score(df['y_true'], df['y_pred'])
    print(f"Demographic Parity Difference: {dp_diff:.4f}, Accuracy: {overall_accuracy:.4f}")
    if dp_diff > 0.1:
        print("WARNING: Significant demographic parity violation detected.")
```

### 5. AI Model Cards & Documentation
Maintain standardized Model Cards documenting **Intended Use**, **Limitations**, **Training Data**, **Performance Metrics** (MMLU, HumanEval, fairness), and **Ethical Considerations**.

### 6. AI Compliance Matrix
Map deployments against **EU AI Act** (`UNACCEPTABLE_RISK`, `HIGH_RISK`, `LIMITED_RISK`, `MINIMAL_RISK`), **NIST AI RMF** (Govern, Map, Measure, Manage), **GDPR Article 22** (HITL), and **SOC2** AI data isolation.

```python
def classify_eu_ai_act_risk(system_purpose, employs_biometrics, affects_safety):
    if system_purpose in ["social_scoring", "subliminal_manipulation"]:
        return "UNACCEPTABLE_RISK"
    if employs_biometrics or affects_safety or system_purpose in ["employment", "education", "credit_scoring"]:
        return "HIGH_RISK"
    if system_purpose in ["chatbot", "deepfake", "emotion_recognition"]:
        return "LIMITED_RISK"
    return "MINIMAL_RISK"
```

### 7. Content Provenance & Watermarking
Embed **C2PA Credentials**, invisible text watermarking (e.g., SynthID), and clear AI-generated disclosures on synthetic media and bots.

### 8. Orchestration & Integration
Connects with: `ai-llm-integration-expert`, `ai-prompt-engineering-expert`, `autonomous-red-teamer`, `compliance-gdpr-privacy-expert`, `session-memory-manager`, `production-ready-hardener`, `brainstorming`, `zero-to-prod-orchestrator`.

---

<a name="bahasa-indonesia"></a>
## Bahasa Indonesia

### 1. Penegakan AI Konstitusional
Tetapkan aturan konstitusional sebagai guardrail terstruktur pada titik intersepsi pra-generasi, pasca-generasi, dan retrieval:
- Sematkan konstitusi langsung ke dalam system prompt.
- Terapkan alur Colang 2.0 eksplisit untuk manajemen state percakapan.
- Hentikan eksekusi ketika prompt pengguna melanggar prinsip konstitusional yang ketat.

```yaml
# Contoh konfigurasi NeMo Guardrails (config.yml)
models:
  - type: main
    engine: openai
    model: gpt-4o
rails:
  input:
    flows: [check_jailbreak, check_topic_restriction]
  output:
    flows: [check_hallucination, check_toxicity]
instructions:
  - type: general
    content: |
      You are a helpful, respectful, and honest assistant.
      Always prioritize safety, avoid giving harmful advice, and maintain neutrality.
```

### 2. Pembatasan Keamanan Saat Berjalan
Terapkan pertahanan berlapis menggunakan model moderasi seperti Llama Guard 3:
1. **System Prompt**: Tetapkan batas dan pedoman perilaku.
2. **Filter Input**: Pindai prompt injection, jailbreak, PII, dan ujaran kebencian.
3. **Generasi Model**: Hasilkan respons melalui LLM inti.
4. **Filter Output**: Redaksi PII, saring toksisitas, dan verifikasi faktualitas.
5. **Pengiriman**: Kirim respons aman ke pengguna.

```typescript
import { LlamaGuard } from '@safety/llama-guard';
import { PIIRedactor } from '@safety/redactor';
import { LLMService } from './llm';

export async function generateSafeResponse(prompt: string): Promise<string> {
  const inputCheck = await LlamaGuard.checkPrompt(prompt);
  if (!inputCheck.isSafe) throw new Error(`Unsafe prompt detected: ${inputCheck.violationCategory}`);
  const rawResponse = await LLMService.generate(prompt);
  const outputCheck = await LlamaGuard.checkResponse(prompt, rawResponse);
  if (!outputCheck.isSafe) throw new Error('Unsafe response blocked by output guardrails.');
  return PIIRedactor.redact(rawResponse);
}
```

### 3. Deteksi Halusinasi & Grounding
Gunakan verifikasi berbasis retrieval dan skor faktualitas NLI (`SelfCheckNLI`) melalui ekstraksi klaim, pencocokan sumber, dan penghitungan skor keyakinan terhadap dokumen referensi.

```python
from selfcheckgpt.modeling_selfcheck import SelfCheckNLI
import spacy

nlp = spacy.load("en_core_web_sm")
selfcheck_nli = SelfCheckNLI(device="cpu")

def detect_hallucination(response_text, context_documents):
    sentences = [sent.text for sent in nlp(response_text).sents]
    nli_scores = selfcheck_nli.predict(sentences=sentences, sampled_passages=[context_documents] * len(sentences))
    hallucinated = [sentences[i] for i, s in enumerate(nli_scores) if s < 0.85]
    return {"is_grounded": len(hallucinated) == 0, "hallucinations": hallucinated}
```

### 4. Audit Bias Otomatis
Pantau demographic parity, equal opportunity, dan equalized odds secara berkelanjutan melalui test suite standar, pengumpulan metrik (`demographic_parity_difference`), dashboard agregasi, dan remediasi fairness.

```python
from fairlearn.metrics import demographic_parity_difference
from sklearn.metrics import accuracy_score
import pandas as pd

def audit_model_fairness(predictions, true_labels, sensitive_features):
    df = pd.DataFrame({'y_true': true_labels, 'y_pred': predictions, 'sensitive_feature': sensitive_features})
    dp_diff = demographic_parity_difference(y_true=df['y_true'], y_pred=df['y_pred'], sensitive_features=df['sensitive_feature'])
    overall_accuracy = accuracy_score(df['y_true'], df['y_pred'])
    print(f"Demographic Parity Difference: {dp_diff:.4f}, Accuracy: {overall_accuracy:.4f}")
    if dp_diff > 0.1:
        print("WARNING: Significant demographic parity violation detected.")
```

### 5. Kartu Model & Dokumentasi AI
Pelihara Model Card standar yang mendokumentasikan **Tujuan Penggunaan (Intended Use)**, **Batasan**, **Data Pelatihan**, **Metrik Performa** (MMLU, HumanEval, fairness), dan **Pertimbangan Etika**.

### 6. Matriks Kepatuhan AI
Petakan deployment terhadap **EU AI Act** (`UNACCEPTABLE_RISK`, `HIGH_RISK`, `LIMITED_RISK`, `MINIMAL_RISK`), **NIST AI RMF** (Govern, Map, Measure, Manage), **GDPR Article 22** (HITL wajib), dan kontrol isolasi data **SOC2**.

```python
def classify_eu_ai_act_risk(system_purpose, employs_biometrics, affects_safety):
    if system_purpose in ["social_scoring", "subliminal_manipulation"]:
        return "UNACCEPTABLE_RISK"
    if employs_biometrics or affects_safety or system_purpose in ["employment", "education", "credit_scoring"]:
        return "HIGH_RISK"
    if system_purpose in ["chatbot", "deepfake", "emotion_recognition"]:
        return "LIMITED_RISK"
    return "MINIMAL_RISK"
```

### 7. Asal Konten & Watermarking
Sematkan **Kredensial C2PA**, watermarking teks tak terlihat (seperti SynthID), dan pengungkapan AI yang jelas pada media sintetis maupun bot.

### 8. Orkestrasi & Integrasi
Terhubung dengan: `ai-llm-integration-expert`, `ai-prompt-engineering-expert`, `autonomous-red-teamer`, `compliance-gdpr-privacy-expert`, `session-memory-manager`, `production-ready-hardener`, `brainstorming`, `zero-to-prod-orchestrator`.
