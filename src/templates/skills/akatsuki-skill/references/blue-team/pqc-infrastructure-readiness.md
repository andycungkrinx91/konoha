---
name: akatsuki-skill/blue-team/pqc-infrastructure-readiness
description: Read-only post-quantum cryptography (PQC) readiness assessment, evidence-backed inventory, HNDL risk prioritization, and phased remediation planning across eight user-managed infrastructure layers. Strictly plan-only; never executes changes, Heal, or Post-Forensic verification.
---

# Post-Quantum Cryptography (PQC) Infrastructure Readiness Assessment

Read-only Blue Mode only. Back every claim with inspected configs, library manifests, or sanitized operator exports; missing evidence stays unknown, and this skill never modifies systems, keys, certificates, configs, or dependencies.

## 1. Platform Boundary: Issue #90 vs Issue #94

Keep Konoha's own platform code strictly separate from a target environment's cryptographic posture.

- **Issue #90 (Konoha platform scope)**: Covers Konoha's own outbound TLS, session, and vault implementation. Specifically, `packages/kernel/src/tls_post_quantum.ts` probes the local Node.js/OpenSSL runtime for `X25519MLKEM768`, `SecP256r1MLKEM768`, and `SecP384r1MLKEM1024`, attaches hybrid `ecdhCurve` preferences to Konoha's outbound requests, and inspects `tls.TLSSocket` state so classical fallback never reports `isPostQuantumProtected: true`.
- **Issue #94 (User infrastructure scope)**: Assesses **user-owned or explicitly authorized** servers, applications, networks, edge proxies, VPNs, databases, brokers, PKI chains, code-signing pipelines, and storage/KMS tiers.

**Hard boundary**: Passing Issue #90 NEVER proves that a user's servers, applications, networks, or services are post-quantum ready. Local runtime self-tests end at Konoha's process wall.

## 2. Scope and Authorized Discovery Across Eight Infrastructure Layers

Lock written authorization, exact asset boundaries, repository commit SHAs, and UTC capture windows before reading anything. Ambiguous ownership stops work immediately.

Walk every layer below independently. Any uninspected layer without local files or sanitized operator exports stays marked `Unknown` (`GAP-*`).

### Layer A: TLS and Network Infrastructure
Public edge termination rarely matches origin config. Keep them split.

- **Assets**: Public and internal TLS endpoints, reverse proxies (nginx, HAProxy, Envoy, Caddy), load balancers, ingress controllers, service meshes, mTLS sidecars, and external termination hops (CDNs, WAFs, cloud LBs).
- **Capture**: TLS versions, negotiated key-exchange groups, cipher suites, cert chains, and signature OIDs.
- **Separation rule**: List externally visible TLS endpoints separately from internal service-to-service links, and NEVER assume backend config equals public TLS negotiation because edge proxies terminate client handshakes on their own settings.

### Layer B: SSH
Inspect both `sshd_config` and client `ssh_config` across bastions, jump hosts, CI deployers, and network gear.

- **KEX and host keys**: Record server and client key-exchange algorithms (classical `curve25519-sha256` or DH vs hybrid `mlkem768x25519-sha256` / `sntrup761x25519-sha512`) alongside host-key algorithms.
- **Auth and fallback**: Track RSA, ECDSA, Ed25519 keys, SSH CA certs, FIDO2 tokens, and fallback order. Flag legacy clients separately.

### Layer C: VPN and Network Security
Cover site-to-site tunnels and remote-access concentrators alongside service-to-service negotiation.

- **Protocols**: Identify IPsec/IKEv2, WireGuard, OpenVPN, or TLS VPN gateways.
- **Crypto and peers**: Record negotiated cryptographic suites, key establishment (classical DH/ECDH vs IKEv2 PPK or hybrid extensions), peer authentication mechanisms, peer compatibility, and hardware or firmware migration constraints.

### Layer D: PKI and Certificates
Trust stores outlive individual compute hosts, so PKI bottlenecks surface years before leaf swaps.

- **Chains and CAs**: Map leaf, intermediate, and root signature algorithms, public-key algorithms with key lengths, and internal or public Certificate Authorities (CAs).
- **Lifecycle and PQ fit**: Audit key lifecycles, automated issuance and renewal (ACME, EST, SCEP, cert-manager, Vault PKI), long-lived trust dependencies (pinned roots, embedded or offline trust stores), and PQ standard compatibility (handshake MTU blowup from larger chains and parser size limits).

### Layer E: Application and API Cryptography
Linked crypto libraries decide what a process can actually negotiate.

- **Libraries**: OpenSSL, BoringSSL, Go `crypto/tls`, Java JCA/BouncyCastle, Rustls, libsodium, and Node `crypto`.
- **Usage**: Trace application dependencies, protocol configs, key establishment, digital signatures (JWT/JWS, OIDC keys, webhook signing, API request auth), authentication dependencies, encryption/integrity mechanisms, and internal service-to-service comms.

### Layer F: Databases and Message Brokers
Data planes lag behind web edges almost everywhere.

- **Engines and brokers**: PostgreSQL, MySQL, MariaDB, MongoDB, Redis, Kafka, RabbitMQ, NATS, and MQTT.
- **Transport and auth**: Check database transport encryption, client/server protocol support, internal cluster or replication encryption, broker TLS, authentication dependencies (mTLS, SCRAM-SHA-256, Kerberos, signed tokens), and exact crypto library versions linked by servers and client drivers.

### Layer G: Code Signing and Artifact Integrity
Offline signatures must stay trustworthy long after a release pipeline turns off.

- **Signing targets**: Package signatures (npm, PyPI, RPM, DEB, OCI/Cosign attestations), release artifacts, firmware/bootloaders, and code-signing chains.
- **Supply chain**: Flag long-lived offline verification windows and upstream software supply-chain dependencies (CI signing workers, KMS keys, transparency logs).

### Layer H: Storage, Backups, and Key Management
At-rest data leans on symmetric encryption, yet wrapping keys and HSM ceilings still control migration timelines.

- **At-rest targets**: Database encryption (TDE, column-level), filesystem encryption (LUKS, FileVault, BitLocker), object storage SSE, backup encryption, and cold archives.
- **KMS, HSM, and TPM**: Inspect key metadata and supported algorithm capabilities strictly through **safe metadata interfaces**.
- **Zero-secret rule**: NEVER collect private keys, raw DEKs/KEKs, secret key material, passphrases, keystores, or `.env*` payloads; record only key aliases, algorithm types, key sizes, wrapping modes, firmware builds, and policy flags.

## 3. Evidence-Based Classification, Inventory Schema, and Negative Guardrails

Tag every inventoried cryptographic surface with one exact state from the seven below.

| # | Mandatory Classification State | Qualification Criteria |
|---|---|---|
| 1 | **Quantum-vulnerable public-key key establishment** | Confirmed classical RSA key transport, FFDHE, or ECDH/X25519 lacking hybrid PQ mixing |
| 2 | **Quantum-vulnerable digital signatures and authentication dependencies** | Confirmed classical RSA, ECDSA, Ed25519, or DSA signing or identity checks across certs, SSH, VPN, JWT/OIDC, or code signing |
| 3 | **Verified post-quantum support** | Live handshake or cryptographic check confirms a pure NIST PQ primitive (`ML-KEM`, `ML-DSA`, `SLH-DSA`) |
| 4 | **Verified hybrid post-quantum support** | Captured peer negotiation confirms a hybrid classical + PQ group (`X25519MLKEM768` over TLS 1.3 or hybrid SSH KEX) |
| 5 | **Classical-only negotiation or fallback** | Config lists hybrid/PQ preferences, yet live traffic negotiates classical-only or falls back silently |
| 6 | **Symmetric encryption, hashing, and MAC usage requiring separate quantum-risk analysis** | AES, ChaCha20-Poly1305, SHA-2/SHA-3, HMAC, or HKDF evaluated under quadratic margins rather than Shor collapse |
| 7 | **Unknown or unobservable cryptographic dependencies** | Missing configs, opaque managed edges, stripped binaries, or absent captures (`GAP-*`) |

### Fourteen Mandatory Inventory Record Fields

Fill all fourteen fields for every record (`PQC-001` onward). Use explicit `Unknown (GAP-XX)` entries whenever proof is missing.

| # | Field | Expected Entry |
|---|---|---|
| 1 | **Asset identifier** | Hostname, URL, service name, repo path, CA DN, or KMS key alias |
| 2 | **Cryptographic use** | Key establishment, auth, digital signature, encryption at rest, transport, or MAC |
| 3 | **Protocol** | Exact protocol and version (`TLS 1.3`, `TLS 1.2`, `SSHv2`, `IKEv2`, `WireGuard`, `JWS`) |
| 4 | **Algorithm and parameters** | Named group, curve, bit size, signature OID, AEAD cipher, or digest |
| 5 | **Provider/library** | Engine or vendor (`OpenSSL`, `BoringSSL`, `Go crypto/tls`, `AWS KMS`, CDN edge, HSM) |
| 6 | **Version** | Exact library, runtime, OS package, driver, or firmware build |
| 7 | **Configuration evidence** | Exact `file:line`, directive key, and literal configured value (`EVD-*`) |
| 8 | **Runtime negotiation evidence** | Captured handshake transcript or negotiated group (`EVD-*`), or `Not observed (GAP-XX)` |
| 9 | **Termination point** | Exact hop terminating crypto (CDN, WAF, cloud LB, ingress, mesh sidecar, origin, DB) |
| 10 | **Client/server compatibility** | Known peer capabilities, legacy client floors, or mixed-fleet fallback notes |
| 11 | **PQ/hybrid status** | One exact state from the 7-state table above |
| 12 | **Confidence** | `High` (config + live match), `Medium` (config/version only), or `Low` (partial signal) |
| 13 | **Timestamp and source reference** | Linked `EVD-*` IDs with SHA-256 digests and UTC capture timestamps |
| 14 | **Coverage limitations** | Explicit blind spots: uninspected hops, internal peers, or opaque vendor layers (`GAP-*`) |

### Reference Inventory Record Pattern (Edge vs Origin Trap)

```yaml
id: PQC-001
asset_identifier: api.example.internal (external edge -> origin-nginx)
cryptographic_use: Public TLS key establishment
protocol: TLS 1.3
algorithm_and_parameters: X25519 (edge negotiated) vs X25519MLKEM768:X25519 (origin config)
provider_library: Managed CDN edge / OpenSSL 3.5.0 origin
version: CDN-edge (opaque) / nginx 1.27.4 + OpenSSL 3.5.0
configuration_evidence: EVD-004 (deploy/nginx/tls.conf:18 ssl_ecdh_curve X25519MLKEM768:X25519)
runtime_negotiation_evidence: EVD-009 (operator edge handshake capture negotiated X25519 only)
termination_point: External CDN edge proxy
client_server_compatibility: Modern browsers offer X25519MLKEM768; edge tier disables hybrid groups
pq_hybrid_status: Classical-only negotiation or fallback
confidence: High
timestamp_and_source_reference: EVD-004 (2026-12-26T08:00:00Z sha256:...), EVD-009 (2026-12-26T08:15:00Z sha256:...)
coverage_limitations: GAP-02 (CDN-to-origin mTLS hop not yet captured at runtime)
```

### Hard Negative Inference Guardrails

Never promote an asset to `Verified post-quantum support` or `Verified hybrid post-quantum support` based on any of these alone:

- **Configured preference alone**: A listed hybrid group proves preference, not peer selection.
- **Package or library version alone**: Shipping OpenSSL 3.5+ or Go 1.24+ in an image does not prove the service links it or negotiates hybrid groups live.
- **Vendor marketing claims**: Blogs, badges, and slides carry zero technical weight.
- **Konoha's own runtime capability**: Passing `packages/kernel/src/tls_post_quantum.ts` probes reflects Konoha's local Node/OpenSSL runtime only.
- **Theoretical protocol capability without verified peer negotiation**: An RFC draft or protocol spec never substitutes for an observed handshake.

## 4. Risk and Harvest-Now-Decrypt-Later (HNDL) Prioritization

Rank priorities (`P0`, `P1`, `P2`) using operational reality rather than uniform urgency. Weigh all of these factors together:

- **Confidentiality lifetime**: Years records must remain private (healthcare, financial ledgers, legal archives, regulated PII, trade secrets).
- **Long-term traffic value**: Whether passively captured ciphertext still matters a decade later.
- **External reachability and vulnerable KEX**: Internet-facing TLS, VPN, and SSH channels negotiating classical RSA, DH, or ECDH face immediate harvest exposure (`P0`), whereas isolated private links rank lower unless bridged across untrusted segments.
- **Long-lived certs, firmware, and code signing**: Pinned trust roots, bootloader keys, and offline release signatures need early lead time.
- **Hard-to-upgrade devices and operational constraints**: Field hardware, HSM firmware cycles, vendor support schedules, partner interoperability, and maintenance windows govern feasible rollout speed across mixed fleets.

### Separate Risk Categories

Do NOT treat all classical algorithms or AES/SHA calls as equally quantum-vulnerable. Keep public-key key-establishment, digital signatures/authentication, and symmetric/hash/MAC analysis strictly separate:

| Risk Domain | Quantum Threat Basis | Triage Focus |
|---|---|---|
| 1. **Key-establishment risk** | Shor breaks RSA, DH, and ECDH exponentially (primary HNDL threat) | Top `P0` urgency for public, long-confidentiality channels |
| 2. **Signature and authentication risk** | Shor enables future forgery once CRQCs arrive, not retroactive decryption of archived traffic | Lead with long-lived roots, firmware signing, code signing, and PKI agility before short-lived session auth |
| 3. **Symmetric encryption risk** | Grover gives at most quadratic search reduction, never exponential collapse | `AES-256` and `ChaCha20-Poly1305` hold strong PQ margin; review `AES-128` for multi-decade data; fix `3DES`/`RC4`/`ECB` as classical flaws first |
| 4. **Hash and MAC considerations** | Bounded quadratic preimage impact; separate from public-key collapse | `SHA-256`/`SHA-384`/`SHA-512`, `SHA-3`, and `HMAC-SHA256+` stay viable; favor `SHA-384`/`SHA-512` for stricter collision policies; retire `MD5`/`SHA-1` on classical merit |

## 5. Conditional, Compatibility-Aware Remediation Planning

Anchor phased remediation plans to finalized NIST standards, crypto-agility, and actual measured support across products, libraries, peers, and hardware:

- **Conditional NIST targets**: Recommend **Hybrid KEX** combining classical ECDHE with **ML-KEM (FIPS 203)** (such as TLS 1.3 `X25519MLKEM768` or SSH `mlkem768x25519-sha256`), **ML-DSA (FIPS 204)** for general signatures, or **SLH-DSA (FIPS 205)** for conservative stateless hash-based roots and offline release artifacts ONLY where the target protocol, library build, vendor product, hardware module, and peer cohort actually support them. Mark unverified support explicitly as a vendor question or prerequisite.
- **Agility and wire behavior**: Plan externalized algorithm lists and configurable key sizes. Identify ClientHello `KeyShare` and certificate chain byte growth risks for firewall deep inspection, TCP/UDP MTU limits, and middlebox drops.
- **Phased sequencing**: Recommend TLS 1.2 to TLS 1.3 upgrades first, automated certificate lifecycle before dual-chain experiments, vendor dependency tracking (CDN, cloud LB, HSM firmware, DB engines, partner APIs), capacity testing criteria, and staged canary cutover windows.

### Two Hard Planning Safety Rules

1. **Never plan to force an algorithm onto an unsupported peer, protocol, HSM, client, or service.** Keep compatibility negotiation explicit across mixed fleets.
2. **Never recommend weakening classical security for nominal PQ compatibility.** Lowering TLS floors, skipping cert validation, enabling weak ciphers, or stripping classical ECDHE to claim a PQ label is strictly forbidden.

### Eleven Mandatory Fields Per Planned Recommendation (`REM-*`)

Populate all eleven fields for every planned recommendation before handing the report to the system owner:

| # | Field | Required Planning Content |
|---|---|---|
| 1 | **Affected asset** | Exact endpoint, proxy, CA, repo file, database, broker, or KMS alias |
| 2 | **Current evidence** | Linked `PQC-*` and `EVD-*` records proving baseline state |
| 3 | **Target capability** | Conditional target (for example TLS 1.3 + `X25519MLKEM768` with classical ECDHE fallback if peers support it) |
| 4 | **Prerequisites** | TLS 1.3 upgrade, library pin, MTU test, or ACME automation needed first |
| 5 | **Required vendor/product upgrade** | Exact OpenSSL, proxy, OS, DB, broker, driver, HSM firmware, or cloud tier upgrade |
| 6 | **Compatibility risks** | Legacy browsers, mobile OS floors, embedded clients, partner APIs, or packet fragmentation |
| 7 | **Expected operational impact** | Handshake CPU/RAM overhead, latency delta, reload drops, or session invalidation |
| 8 | **Proposed validation criteria** | Owner-evaluated criteria (outside this workflow) for checking live negotiation, signatures, compatibility, and error rates |
| 9 | **Proposed rollback criteria** | Owner-evaluated trigger thresholds and revert expectations if compatibility or health degrades |
| 10 | **Owner** | Named human engineer or owning infrastructure team |
| 11 | **Residual risk** | Remaining classical fallback paths, unupgraded peers, or deferred signature scope with review date |

## 6. Real Konoha MCP Tool-Capability and Evidence Map

Map read-only discovery strictly to real tools in `src/mcp_tool_manifest.json`. Never invent remote scanners, change executors, or fake live telemetry.

| Evidence Category | Real Konoha MCP Tools | Practical Boundary |
|---|---|---|
| **Config and dependency inspection** | `find_files_clean`, `file_info`, `get_file_structure`, `read_file_head`, `read_file_range`, `token_efficient_grep`, `code_search`, `code_symbol`, `code_impact`, `akatsuki`, `vault_list`, `web_search` | Read IaC, proxy/SSH/VPN/DB/broker configs, lockfiles, and call graphs locally. `vault_list` inspects policy metadata only (zero secret values). `web_search` checks FIPS 203/204/205 and vendor library matrices. |
| **Report quality and document output** | `anti_slop`, `docs_ai_detector`, `document_create` | Check draft report formatting/prose hygiene and emit structured plan documents when requested |
| **Protocol negotiation inspection** | Authorized brokered read-only `vault_run` OR operator-supplied captures | Call `vault_run` only if the operator already wired an approved read-only broker probe; otherwise inspect sanitized local handshake exports hashed with SHA-256 |
| **Operator-supplied infrastructure output** | Local reads (`read_file_head` / `read_file_range`) on approved export folder | Supplies HSM/KMS metadata, external LB/CDN/WAF termination profiles, VPN peer/SA state, live DB/broker TLS telemetry, CA templates, and firmware signing metadata |
| **Currently unsupported areas** | None built-in (`GAP-*` ledger) | Konoha has no built-in remote TLS/SSH/VPN/DB/HSM/KMS network prober or cloud control-plane collector; unsupplied runtime layers stay State 7 (`Unknown`) |
| **Adapter gaps** | Requires a **separately reviewed adapter** | Automated read-only collection from cloud KMS/HSM APIs, CDN/LB control planes, service meshes, VPN gateways, or live DB/broker handshakes requires an independently audited, least-privilege read-only adapter |

### Operator-Supplied Export Checklist (Sanitized Metadata Only)

When live endpoints sit outside the local repo, request read-only sanitized exports saved into an approved local directory with UTC timestamps and local `rtk sha256sum` digests:

- **Edge and VPN**: CDN/WAF/cloud LB TLS profile dumps, sample public handshake captures, and VPN gateway cipher/SA status (zero PSKs or private keys).
- **Data plane and PKI**: DB/broker live TLS version and cipher metrics, public cert chain exports, CA issuance template metadata, and KMS/HSM/TPM key-algorithm capability listings (metadata only).

## 7. Required Assessment and Planning Report Structure

Deliver a concise **Executive Summary** paired with a **Technical Inventory** across Layers A through H using these eight required report sections:

1. **Executive summary and scope**: Authorized assets, repository revisions, UTC window, top `P0` HNDL exposures, verified vs unverified ratio, and explicit plan-only scope boundary.
2. **Cryptographic inventory and evidence references**: All 14 fields across `PQC-*` records tied to SHA-256 hashed `EVD-*` sources.
3. **Separated findings, risks, unknowns, and coverage gaps**: Keep **verified findings** (config evidence vs runtime negotiation evidence kept distinct), **inferred risks**, **unknowns**, and **coverage gaps** (`GAP-*`) in separate tables so assumptions never blend with observed facts.
4. **HNDL and data-lifetime risk ranking**: Priority tiers (`P0`/`P1`/`P2`) separating key-establishment, signatures/authentication, symmetric encryption, and hash/MAC analysis.
5. **Target capability recommendations**: Conditional FIPS 203/204/205 and hybrid targets tied strictly to verified product, library, peer, and hardware support.
6. **Phased remediation roadmap**: Ordered 11-field `REM-*` plan entries covering prerequisites, vendor dependencies, owners, compatibility, operational impact, proposed validation criteria, and proposed rollback criteria.
7. **Vendor and product support questions**: Open questions for CDN, cloud LB, HSM/KMS, database, broker, OS, appliance, and partner teams (such as hybrid group negotiation, rotatable CA chains, OCSP stapling, cipherlist agility, and MTU handling across middleboxes) blocking safe transition planning.
8. **Residual risk and owner decisions**: Remaining classical fallbacks, deferred layers, compensating controls, review dates, and explicit choices awaiting the system owner outside this workflow.

**Truthfulness gate**: Never claim an asset is PQ-protected unless key-establishment or signature behavior is verified in runtime negotiation or cryptographic verification evidence. Never imply any planned change has been prepared for application, applied, or verified post-change.

## 8. Plan-Only Workflow Boundary (No Execution, Heal, or Post-Forensic)

Issue #93 defines the global six-stage lifecycle (`akatsuki-skill/blue-team/six-stage-blue-team-lifecycle`) for full Blue-Team incident and hardening engagements. **Infrastructure PQC tasks do NOT run all six stages.**

This PQC workflow is **strictly plan-only** and ends immediately after assessment, reporting, and remediation planning:

`Authorized Read-Only Discovery -> Evidence Inventory & Reporting -> Phased Remediation Planning -> Owner Handoff (END)`

| Phase | Included in PQC Plan-Only Workflow? | Boundary |
|---|---|---|
| Discovery and evidence capture | **Yes (read-only)** | Authorized local configs, manifests, and sanitized operator exports hashed with SHA-256 (`EVD-*`) |
| Inventory, risk ranking, and reporting | **Yes (read-only)** | Fourteen-field `PQC-*` table, separate verified/inferred/unknown/`GAP-*` sections, HNDL ranking |
| Phased remediation planning | **Yes (planning only)** | Conditional 11-field `REM-*` roadmap, vendor questions, residual risk, owner decisions, proposed validation and rollback criteria |
| **Heal / remediation execution** | **NO (excluded)** | Never edit configs, keys, certificates, trust stores, protocols, dependencies, proxies, VPNs, CAs, DBs, brokers, KMS, or HSMs |
| **Prepared application diffs / State 2 to State 3 handoff** | **NO (excluded)** | Omit apply-ready mutation workflows, State 2 to State 3 handoffs, and operator confirmation execution records |
| **Post-Forensic / Post-Reporting execution** | **NO (excluded)** | Omit Stage 5 post-change verification checks and Stage 6 closure workflows inside this PQC task |

### Owner Responsibility Outside This Workflow

Any decision to approve, modify, test, roll out, monitor, roll back, or re-verify infrastructure belongs solely to the system owner using their own change-control process **outside this workflow**. Proposed validation and rollback criteria inside `REM-*` exist strictly as planning guidance for the owner to evaluate independently.

Never build, expose, or trigger autonomous remote executors, unattended autoheal loops, autonomous production mutation, unrestricted root/SSH credentials, Docker socket access, or arbitrary remote shells.

## 9. Safety Boundaries and Mode Preservation

- **Authorized assets only**: Inspect strictly user-owned or explicitly authorized infrastructure under written scope; fail closed on any ambiguity.
- **Non-invasive Blue Mode default**: Perform zero exploit execution, zero credential attacks, zero configuration mutations, and zero intrusive or unapproved network scanning.
- **Zero private-key or secret collection**: Never read, copy, or bundle private keys, raw symmetric keys, keystores, passwords, bearer tokens, or `.env*` files. Inspect KMS, HSM, TPM, and PKI solely through safe metadata interfaces.
- **Mode isolation**: Preserve Blue Mode read-only defaults throughout assessment and planning. Any active testing requested separately stays locked behind written Rules of Engagement (`authorized: true`) and isolated local/dev/staging `akatsuki-lab` boundaries.

## 10. Companion Blue-Team References

Load via `konoha.get_skill`:
- `akatsuki-skill/blue-team/six-stage-blue-team-lifecycle` (global Blue-Team reference for Issue #93 engagements; Heal, Post-Forensic, and Post-Reporting stages are NOT invoked for PQC plan-only tasks)
- `akatsuki-skill/blue-team/config-hardening`
- `akatsuki-skill/blue-team/secret-leakage-audit`
- `akatsuki-skill/blue-team/dependency-cve-audit`
- `akatsuki-skill/blue-team/security-final-gate`
