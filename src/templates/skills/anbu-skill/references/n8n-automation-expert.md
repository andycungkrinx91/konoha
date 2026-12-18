---
name: n8n-automation-expert
description: "Expert guide for workflow automation (n8n, Zapier, Make), custom nodes, webhook triggers, and AI-powered automation chains / Panduan ahli otomasi workflow (n8n, Zapier, Make), custom nodes, webhook triggers, dan rantai otomasi berbasis AI."
author: "Roedy Rustam"
version: "3.0.0"
---

# Workflow Automation Expert (2026 Edition)

[English](#english) | [Bahasa Indonesia](#bahasa-indonesia)

---

<a name="english"></a>
## English

### Orchestration & Integration
- **`cron-scheduler-expert`**: Scheduled triggers for automation workflows.
- **`ai-llm-integration-expert`**: AI-powered automation steps and LLM chains.
- **`email-notification-expert`**: Email triggers and notification actions.
- **`webhook-receiver`**: Webhook endpoints as automation triggers.

### Description
Expert guide for building automation workflows with n8n (self-hosted, open-source), Zapier, and Make (Integromat). Covers workflow design, custom n8n nodes, webhook triggers, AI chains within workflows, error handling, credential management, and integration patterns with databases, APIs, and messaging platforms.

### Trigger Conditions
- Building automated workflows connecting multiple services.
- Setting up n8n for self-hosted automation.
- Creating AI-powered automation pipelines.
- Integrating no-code/low-code automation with custom applications.

---

### Platform Selection

| Platform | Hosting | Custom Code | AI Support | Pricing | Best For |
|----------|---------|-------------|------------|---------|----------|
| n8n | Self-hosted/Cloud | ✅ Full | ✅ AI nodes | Free (self) | Developers, privacy |
| Zapier | Cloud only | Limited | ✅ AI actions | $29+/mo | Non-technical teams |
| Make | Cloud only | ✅ Modules | ✅ AI modules | $10+/mo | Visual workflows |

**Recommendation:** Use **n8n** for developer teams needing full control and self-hosting. Use **Zapier** for simple integrations by non-technical users.

### n8n Core Patterns

```typescript
// Custom n8n node — AI Content Processor
import { IExecuteFunctions, INodeExecutionData, INodeType, INodeTypeDescription } from 'n8n-workflow';

export class AiContentProcessor implements INodeType {
  description: INodeTypeDescription = {
    displayName: 'AI Content Processor',
    name: 'aiContentProcessor',
    group: ['transform'],
    version: 1,
    inputs: ['main'],
    outputs: ['main'],
    properties: [
      { displayName: 'Prompt Template', name: 'prompt', type: 'string', default: '' },
      { displayName: 'Model', name: 'model', type: 'options', options: [
        { name: 'GPT-4o', value: 'gpt-4o' },
        { name: 'Claude 4 Sonnet', value: 'claude-4-sonnet' },
      ], default: 'gpt-4o' },
    ],
  };

  async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
    const items = this.getInputData();
    const prompt = this.getNodeParameter('prompt', 0) as string;
    // Process each item with AI...
    return [items];
  }
}
```

---

<a name="bahasa-indonesia"></a>
## Bahasa Indonesia

### Integrasi Orkestrasi
- **`cron-scheduler-expert`**: Pemicu terjadwal untuk alur kerja otomasi.
- **`ai-llm-integration-expert`**: Langkah otomasi bertenaga AI dan rantai LLM.
- **`email-notification-expert`**: Pemicu email dan aksi notifikasi.
- **`webhook-receiver`**: Endpoint webhook sebagai pemicu otomasi.

### Deskripsi
Panduan ahli untuk membangun alur kerja otomatis dengan n8n (self-hosted, open-source), Zapier, dan Make (Integromat). Mencakup desain workflow, custom nodes n8n, webhook triggers, rantai AI di dalam workflow, penanganan error, manajemen kredensial, serta pola integrasi dengan database, API, dan platform pesan.

### Kondisi Pemicu
- Membangun alur kerja otomatis yang menghubungkan beberapa layanan.
- Menyiapkan n8n untuk otomasi self-hosted.
- Membuat pipeline otomasi berbasis AI.
- Mengintegrasikan otomasi no-code/low-code dengan aplikasi kustom.

---

### Pemilihan Platform

| Platform | Hosting | Kode Kustom | Dukungan AI | Harga | Terbaik Untuk |
|----------|---------|-------------|-------------|-------|---------------|
| n8n | Self-hosted/Cloud | ✅ Penuh | ✅ Node AI | Gratis (self-hosted) | Developer, privasi data |
| Zapier | Cloud saja | Terbatas | ✅ Aksi AI | $29+/bln | Tim non-teknis |
| Make | Cloud saja | ✅ Modul | ✅ Modul AI | $10+/bln | Alur kerja visual |

**Rekomendasi:** Gunakan **n8n** bagi tim developer yang membutuhkan kendali penuh dan self-hosting. Gunakan **Zapier** untuk integrasi sederhana oleh pengguna non-teknis.

### Pola Inti n8n

```typescript
// Node n8n kustom — AI Content Processor
import { IExecuteFunctions, INodeExecutionData, INodeType, INodeTypeDescription } from 'n8n-workflow';

export class AiContentProcessor implements INodeType {
  description: INodeTypeDescription = {
    displayName: 'AI Content Processor',
    name: 'aiContentProcessor',
    group: ['transform'],
    version: 1,
    inputs: ['main'],
    outputs: ['main'],
    properties: [
      { displayName: 'Prompt Template', name: 'prompt', type: 'string', default: '' },
      { displayName: 'Model', name: 'model', type: 'options', options: [
        { name: 'GPT-4o', value: 'gpt-4o' },
        { name: 'Claude 4 Sonnet', value: 'claude-4-sonnet' },
      ], default: 'gpt-4o' },
    ],
  };

  async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
    const items = this.getInputData();
    const prompt = this.getNodeParameter('prompt', 0) as string;
    // Proses setiap item dengan AI...
    return [items];
  }
}
```