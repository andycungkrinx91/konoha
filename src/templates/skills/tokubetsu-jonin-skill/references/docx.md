---
name: docx
description: Professional Word document (.docx/.dotx) creation, editing, styling, and manipulation with executive typography, clean metadata, and varied prose cadence.
tags:
  - docx
  - word
  - office
  - documents
  - technical-writing
---

# Professional DOCX Creation, Editing, & Human-Grade Styling

A `.docx` file is an Open Packaging Conventions (OPC) ZIP archive containing XML documents (`word/document.xml`, `docProps/core.xml`, `word/styles.xml`).

Use this reference whenever generating, editing, or styling Microsoft Word documents.

---

## 1. Zero-AI Human Writing Invariants for Word Documents

- **Strict Light Mode & Zero Black/Dark Invariant**: Under NO circumstances create, generate, or style Word documents with black, dark gray, or dark blue anywhere (text, fills, lines, backgrounds). Strictly forbidden: `#000000`, `#000`, dark navy, dark slate (`#0F172A`, `#1E293B`, `#1E3A8A`), or dark blocks. All document backgrounds must be pure white (`#FFFFFF`) or pearl (`#F8FAFC`), with text strictly in **medium slate `#64748B`**.
- **20 Canonical 4-Base-Color Themes**: When decorative color is applied to cover ribbons, header bands, or footer lines, ALWAYS apply a smooth **4-base-color gradient**, randomly selecting ONE of the 20 canonical themes (T01–T20) per document and keeping it consistent throughout:
  - **T01**: `linear-gradient(90deg,#8A4FD0,#E8453C,#F08A24,#F7C948)`
  - **T02**: `linear-gradient(90deg,#17B3A3,#3A8DDE,#8A4FD0,#E85DA0)`
  - **T03**: `linear-gradient(90deg,#34B38A,#F7C948,#F08A24,#E85DA0)`
  - **T04**: `linear-gradient(90deg,#3A8DDE,#17B3A3,#6FCF7A,#F7C948)`
  - **T05**: `linear-gradient(90deg,#8A4FD0,#D6459E,#E8453C,#F5A04A)`
  - **T06**: `linear-gradient(90deg,#5CC46A,#F7C948,#F08A24,#E8453C)`
  - **T07**: `linear-gradient(90deg,#4F8DF0,#8A4FD0,#E85DA0,#F5A04A)`
  - **T08**: `linear-gradient(90deg,#17B3A3,#6FCF7A,#F7C948,#F2705F)`
  - **T09**: `linear-gradient(90deg,#3AA6C9,#8A4FD0,#E85DA0,#F7C948)`
  - **T10**: `linear-gradient(90deg,#3A8DDE,#52D1BC,#8BCB4A,#F5A623)`
  - **T11**: `linear-gradient(90deg,#8A4FD0,#E85DA0,#F2705F,#F7C948)`
  - **T12**: `linear-gradient(90deg,#17B3A3,#8BCB4A,#F7C948,#E85D75)`
  - **T13**: `linear-gradient(90deg,#4F8DF0,#D6459E,#E85D75,#F5A04A)`
  - **T14**: `linear-gradient(90deg,#8A4FD0,#3A8DDE,#17B3A3,#8BCB4A)`
  - **T15**: `linear-gradient(90deg,#E85DA0,#E8453C,#F08A24,#8BCB4A)`
  - **T16**: `linear-gradient(90deg,#7C5CE0,#3A8DDE,#52D1BC,#6FCF7A)`
  - **T17**: `linear-gradient(90deg,#E8453C,#F08A24,#F7C948,#8BCB4A)`
  - **T18**: `linear-gradient(90deg,#3A8DDE,#8A4FD0,#D6459E,#F2705F)`
  - **T19**: `linear-gradient(90deg,#17B3A3,#8BCB4A,#F7C948,#F08A24)`
  - **T20**: `linear-gradient(90deg,#E85DA0,#F08A24,#F7C948,#17B3A3)`
- **Strict Typography Contract**: Word/reports strictly use **Georgia (headings) + Calibri (body)** with clean point sizing, 1.15 line spacing, generous cell padding (minimum 120 DXA), subtle light borders (`#E2E8F0`), and soft zebra stripes (`#F8FAFC`).
- **Cover Invariant (Native Floating Background Artwork & Native Typography)**: Cover background artwork is 100% text-free geometric diamond PNG artwork floating behind document text (`behindDocument: true, wrap: TextWrappingType.NONE`). All title typography (Georgia 52 bold), category chips, subtitles, 4-cell gradient bars, and metadata grids must be rendered strictly as native Word XML elements (`Paragraph`, `TextRun`, native `Table`) positioned in the lower half of the page over the background image. Never rasterize typography into images.
- **Strict Zero Watermark Invariant**: Under NO circumstances should generated Word documents contain watermarks, diagonal background stamps ("DRAFT", "CONFIDENTIAL", "SAMPLE"), translucent image overlays, or evaluation markings.
- **Metadata Scrubbing**: Always set document core properties (`creator`, `lastModifiedBy`) to the project or author name; remove default library tags (`python-docx`, `docx-js`).
- **Mandatory Kage Review Gate**: Every generated DOCX document must undergo Kage review before completion.

---

## 1.1. Prose Cadence, Cliché Hygiene & Metadata Sanitization Specification (DOCX Invariant)

To keep generated `.docx` deliverables readable, specific, and free of formulaic writing-pattern flags (`NO_PATTERN_FLAGS` and `< 3.0%` `flagged_paragraph_ratio` from local `konoha.docs_ai_detector`, which is a rule-based heuristic and never calls external detectors or proves authorship):

### 1. Sliding-Window Paragraph Burstiness Formula (Rhythm Guideline)
Local cadence checks flag paragraphs with uniform sentence length (mean 10–32 words, CV < 0.22 for 3+ sentences). Vary sentence lengths inside prose paragraphs ($\ge 25$ words) toward $CV \ge 0.50$:
- **Sentence 1 (Punchy Anchor)**: 3–7 words. A direct, factual claim.
  - *Example (EN)*: "Latency dropped immediately."
  - *Example (ID)*: "Hasil audit sangat memuaskan."
- **Sentence 2 (Deep Empirical Context)**: 24–38 words. Compound or complex sentence packed with exact dates, names, architectural components, numbers, or measured units.
  - *Example (EN)*: "On 15 August 2026 at 09:30 UTC, engineering teams completed migrating 48 Redis nodes to cluster-mode topology without dropping a single active customer session or exceeding our 15ms p99 service-level objective."
  - *Example (ID)*: "Pada 17 Agustus 1945 tepat pukul 10:00 WIB di Jalan Pegangsaan Timur 56 Jakarta, naskah proklamasi dibacakan di hadapan para tokoh pergerakan nasional tanpa kendala teknis maupun intervensi pihak luar."
- **Sentence 3 (Targeted Synthesis)**: 11–17 words. Concrete technical observation with active voice.
  - *Example (EN)*: "The gateway sustained 14,200 concurrent requests across four availability zones during peak traffic."
  - *Example (ID)*: "Seluruh delegasi menyepakati rancangan awal konstitusi sebelum sidang pleno ditutup pada sore hari."
- **Rule**: NEVER allow any two consecutive sentences within a paragraph to be within 6 words in length.

### 2. Zero-Tolerance Banned Transition Triggers
The following transition words and filler clichés trigger Konoha's local `CLICHE-01` writing-pattern heuristic and should be avoided:
- **Banned in English**:
  `furthermore`, `moreover`, `in conclusion`, `in summary`, `in addition`, `additionally`, `consequently`, `subsequently`, `notably`, `it is important to note`, `it is worth noting`, `it should be noted`, `it is crucial`, `it is essential`, `plays a pivotal role`, `plays a vital role`, `plays a crucial role`, `testament to`, `rich tapestry`, `delve into`, `beacon of hope`, `dynamic landscape`, `realm`.
- **Banned in Indonesian**:
  `tidak dapat dipungkiri`, `tidak dapat disangkal`, `memainkan peran penting`, `berperan penting`, `memainkan peran krusial`, `di era modern ini`, `di era globalisasi`, `selain itu`, `oleh karena itu`, `dengan demikian`, `pada intinya`, `patut dicatat bahwa`, `dapat disimpulkan bahwa`, `sebagai kesimpulan`, `fondasi kokoh`, `saksi bisu`, `tonggak sejarah`.

### 3. High Perplexity via Concrete Domain Specificity
Replace generic abstract summaries with concrete empirical data:
- Use exact ISO dates, times, and timezone indicators (`2026-09-19 14:00 UTC`).
- Use specific file paths, class names, metric names, or legal references (`ps -ef | grep envoy`, `RFC 8446`, `Pasal 33 ayat 3 UUD 1945`).
- State facts directly without hedging phrases ("could potentially be considered as", "seems to indicate that").

### 4. Metadata Container Sanitization (OPC Archive)
When creating `.docx` files via `python-docx` or Node.js `docx`, automated tags must be scrubbed from the internal ZIP entries:
- In `docProps/app.xml`: Ensure `<Application>Microsoft Office Word</Application>` and `<TotalTime>45</TotalTime>`.
- In `docProps/core.xml`: Ensure `<cp:revision>3</cp:revision>`, `<dc:creator>Enterprise Author</dc:creator>`, and distinct `dcterms:created` vs `dcterms:modified` timestamps.

---

## 2. Choosing Your Toolchain

| Scenario | Recommended Tool | Command / Syntax |
|---|---|---|
| **Create new document from scratch** | JavaScript: `docx` (npm) | `const { Document, Packer, Paragraph, TextRun, Table, TableRow, TableCell } = require('docx');` |
| **Python programmatic generation** | Python: `python-docx` | `from docx import Document; from docx.shared import Inches, Pt, RGBColor` |
| **Edit / patch existing document** | Unzip → Edit XML → Zip | Unpack `word/document.xml`, edit text/styles, repackage OPC container |
| **Extract plain text / markdown** | `pandoc` or `python` | `pandoc -t markdown document.docx -o output.md` |

---

## 3. Creating Documents with JavaScript (`docx` package)

### Essential Gotchas
1. **Page Dimensions**: Defaults to A4. For US Letter, specify:
   ```javascript
   sections: [{
     properties: {
       page: { size: { width: 12240, height: 15840 } } // in DXA (1/20th of a point; 1440 = 1 inch)
     }
   }]
   ```
2. **Dual Table Widths**: Always set widths on BOTH the table `columnWidths` array AND every individual `TableCell` using `WidthType.DXA`. Percentage widths fail in multiple versions of Word.
3. **Paragraph Spacing**: Explicitly define `spacing: { line: 276, before: 120, after: 120 }` (line 276 = 1.15x line spacing; 120 DXA = 6pt).

### Production Example (JavaScript)

```javascript
const fs = require('fs');
const { Document, Packer, Paragraph, TextRun, HeadingLevel, Table, TableRow, TableCell, WidthType, BorderStyle, AlignmentType } = require('docx');

const doc = new Document({
  creator: "Andy Setiyawan | Konoha Engineering",
  title: "Systems Architecture Specification",
  description: "Production technical architecture specification",
  styles: {
    default: {
      document: {
        run: { font: "Aptos", size: 22, color: "1E293B" } // 11pt, slate-800
      }
    }
  },
  sections: [{
    properties: {
      page: {
        margin: { top: 1440, bottom: 1440, left: 1440, right: 1440 } // 1 inch margins
      }
    },
    children: [
      new Paragraph({
        text: "Systems Architecture Specification",
        heading: HeadingLevel.TITLE,
        spacing: { after: 240 }
      }),
      new Paragraph({
        children: [
          new TextRun({ text: "Status: ", bold: true }),
          new TextRun("Approved for Deployment — v2.4.0"),
        ],
        spacing: { after: 360 }
      }),
      new Paragraph({
        text: "Executive Architecture Summary",
        heading: HeadingLevel.HEADING_1,
        spacing: { before: 240, after: 120 }
      }),
      new Paragraph({
        text: "Network latency dropped 84% following the migration to localized edge proxies. The primary bottleneck was unpooled TLS renegotiations on every incoming HTTP payload.",
        spacing: { line: 276, after: 180 }
      }),
      new Table({
        columnWidths: [3500, 3500, 2360],
        rows: [
          new TableRow({
            tableHeader: true,
            children: [
              new TableCell({
                width: { size: 3500, type: WidthType.DXA },
                shading: { fill: "F1F5F9" }, // Crisp light executive header fill (never dark)
                children: [new Paragraph({ text: "Component", style: "TableHeader", alignment: AlignmentType.LEFT })]
              }),
              new TableCell({
                width: { size: 3500, type: WidthType.DXA },
                shading: { fill: "F1F5F9" },
                children: [new Paragraph({ text: "Technology", style: "TableHeader", alignment: AlignmentType.LEFT })]
              }),
              new TableCell({
                width: { size: 2360, type: WidthType.DXA },
                shading: { fill: "F1F5F9" },
                children: [new Paragraph({ text: "p99 Target", style: "TableHeader", alignment: AlignmentType.RIGHT })]
              })
            ]
          }),
          new TableRow({
            children: [
              new TableCell({
                width: { size: 3500, type: WidthType.DXA },
                children: [new Paragraph({ text: "Edge Gateway" })]
              }),
              new TableCell({
                width: { size: 3500, type: WidthType.DXA },
                children: [new Paragraph({ text: "Envoy Proxy + eBPF" })]
              }),
              new TableCell({
                width: { size: 2360, type: WidthType.DXA },
                children: [new Paragraph({ text: "< 12ms", alignment: AlignmentType.RIGHT })]
              })
            ]
          })
        ]
      })
    ]
  }]
});

Packer.toBuffer(doc).then(buffer => {
  fs.writeFileSync("output.docx", buffer);
});
```

---

## 4. Python Implementation (`python-docx`)

```python
from docx import Document
from docx.shared import Inches, Pt, RGBColor
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.enum.table import WD_TABLE_ALIGNMENT

doc = Document()

# Set standard margins (1 inch)
for section in doc.sections:
    section.top_margin = Inches(1)
    section.bottom_margin = Inches(1)
    section.left_margin = Inches(1)
    section.right_margin = Inches(1)

# Scrub metadata & enforce human authorship
core_props = doc.core_properties
core_props.author = "Systems Architecture Group"
core_props.last_modified_by = "Lead Architect"
core_props.comments = "Technical Specification"

# Add Title
title = doc.add_heading("Production Infrastructure Audit", level=0)
title.alignment = WD_ALIGN_PARAGRAPH.LEFT

p = doc.add_paragraph()
run_bold = p.add_run("Date: ")
run_bold.bold = True
p.add_run("2026-09-18 | Revision: 2.4")

# Heading 1
doc.add_heading("1. Assessment Verdict", level=1)
p_body = doc.add_paragraph(
    "All seven microservices passed isolated fuzzing benchmarks. "
    "However, connection pool starvation occurred at 12,000 requests per second under the legacy Redis adapter."
)
p_body.paragraph_format.line_spacing = 1.15
p_body.paragraph_format.space_after = Pt(6)

doc.save("audit_report.docx")
```

---

## 5. Quality & Delivery Gate Check

Before delivering any `.docx` file:
1. Verify document opens cleanly without repair prompts.
2. Confirm typography uses standard enterprise fonts (Aptos, Calibri, Arial, Georgia).
3. Validate tables have header rows with distinct shading and alternating row fills.
4. Verify core properties do NOT contain default automated generator footprints (`python-docx` or `docx-js`).
5. Scan text against the Zero-AI Human Writing checklist: 0 AI transition clichés, sentence lengths dynamically varied.
