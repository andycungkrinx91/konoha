---
name: akatsuki-skill/blue-team/pqc-infrastructure-readiness
description: Evidence-based post-quantum cryptography (PQC) readiness assessment for user-owned or authorized infrastructure across eight layers, covering HNDL prioritization, compatibility-aware migration planning, real Konoha MCP tool mapping, and operator-led remediation inside the six-stage Blue-Team lifecycle.
---

# Post-Quantum Cryptography (PQC) Infrastructure Readiness Assessment

Assess cryptographic readiness strictly inside read-only Blue Mode. Every claim requires direct backing from inspected configs, library manifests, or captured peer transcripts; guesswork fails closed.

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
- **Auth and fallback**: Track user authentication dependencies (RSA, ECDSA, Ed25519 keys, SSH CA certs, FIDO2 tokens), supported protocol config, classical fallback order, and legacy client compatibility.

### Layer C: VPN and Network Security
Cover site-to-site tunnels and remote-access concentrators.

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
| 13 | **Evidence reference** | Linked `EVD-*` IDs with SHA-256 digests and UTC capture times |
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
evidence_reference: EVD-004 (sha256:...), EVD-009 (sha256:...)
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

Rank priorities (`P0`, `P1`, `P2`) using operational reality rather than uniform panic. Weigh all of these factors together:

- **Confidentiality lifetime**: Years records must remain private (healthcare, financial ledgers, legal archives, regulated PII, trade secrets).
- **Long-term traffic value**: Whether passively captured ciphertext still hurts a decade later.
- **External reachability and vulnerable KEX**: Internet-facing TLS, VPN, and SSH channels negotiating classical RSA, DH, or ECDH face immediate harvest exposure (`P0`), whereas isolated private links rank lower unless bridged across untrusted segments.
- **Long-lived certs, firmware, and code signing**: Pinned trust roots, bootloader keys, and offline release signatures need early lead time.
- **Hard-to-upgrade devices and operational constraints**: Field hardware, HSM firmware cycles, vendor support schedules, partner interoperability, and maintenance windows govern feasible rollout speed across mixed fleets.

### Four Strictly Separate Risk Domains

Do NOT label every classical algorithm or every AES/SHA call as equally quantum-vulnerable. Separate all four domains cleanly:

| Risk Domain | Quantum Threat Basis | Triage Focus |
|---|---|---|
| 1. **Key-establishment risk** | Shor breaks RSA, DH, and ECDH exponentially (primary HNDL threat) | Top `P0` urgency for public, long-confidentiality channels |
| 2. **Signature and authentication risk** | Shor enables future forgery once CRQCs arrive, not retroactive decryption of archived traffic | Lead with long-lived roots, firmware signing, code signing, and PKI agility before short-lived session auth |
| 3. **Symmetric encryption risk** | Grover gives at most quadratic search reduction, never exponential collapse | `AES-256` and `ChaCha20-Poly1305` hold strong PQ margin; review `AES-128` for multi-decade data; fix `3DES`/`RC4`/`ECB` as classical flaws first |
| 4. **Hash and MAC considerations** | Bounded quadratic preimage impact; separate from public-key collapse | `SHA-256`/`SHA-384`/`SHA-512`, `SHA-3`, and `HMAC-SHA256+` stay viable; favor `SHA-384`/`SHA-512` for stricter collision policies; retire `MD5`/`SHA-1` on classical merit |

## 5. Compatibility-Aware Post-Quantum Migration Planning

Anchor migration roadmaps to finalized NIST standards, crypto-agility, and staged rollouts:

- **Standards**: Prioritize **Hybrid KEX** combining classical ECDHE with **ML-KEM (FIPS 203)** (such as TLS 1.3 `X25519MLKEM768` or SSH `mlkem768x25519-sha256`). Plan **ML-DSA (FIPS 204)** for general signatures and **SLH-DSA (FIPS 205)** where conservative stateless hash-based signatures fit roots, firmware, and long-lived release artifacts.
- **Agility and wire behavior**: Externalize algorithm lists and remove hardcoded key lengths. Test ClientHello `KeyShare` and certificate chain byte growth against firewall deep inspection, TCP/UDP MTU ceilings, and middlebox drops.
- **Rollout mechanics**: Upgrade TLS 1.2 listeners to TLS 1.3 first, automate certificate issuance before dual-chain staging, track supplier dependencies (CDN, cloud LB, HSM firmware, DB engines, partner APIs), benchmark CPU and handshake latency, deploy via canary slices, and verify rollback triggers before cutover.

### Two Hard Migration Safety Rules

1. **Never force an algorithm onto an unsupported peer, protocol, HSM, client, or service.** Keep compatibility negotiation explicit across mixed fleets.
2. **Never silently weaken classical security for nominal PQ compatibility.** Lowering TLS floors, skipping cert validation, enabling weak ciphers, or stripping classical ECDHE to claim a PQ label is strictly forbidden.

### Eleven Mandatory Fields Per Migration Recommendation

Populate all eleven fields for every `REM-001` onward before Gate 1 approval:

| # | Field | Required Content |
|---|---|---|
| 1 | **Affected asset** | Exact endpoint, proxy, CA, repo file, database, broker, or KMS alias |
| 2 | **Current evidence** | Linked `PQC-*` and `EVD-*` records proving baseline state |
| 3 | **Target capability** | Concrete target (for example TLS 1.3 + `X25519MLKEM768` with classical ECDHE fallback) |
| 4 | **Prerequisites** | TLS 1.3 upgrade, library pin, MTU test, or ACME automation needed first |
| 5 | **Required vendor/product upgrade** | Exact OpenSSL, proxy, OS, DB, broker, driver, HSM firmware, or cloud tier upgrade |
| 6 | **Compatibility risks** | Legacy browsers, mobile OS floors, embedded clients, partner APIs, or packet fragmentation |
| 7 | **Expected operational impact** | Handshake CPU/RAM overhead, latency delta, reload drops, or session invalidation |
| 8 | **Validation tests** | Pre-cutover staging suite plus post-cutover read-only handshake and signature checks |
| 9 | **Rollback procedure** | Tested revert steps restoring the prior known-good config on error spikes |
| 10 | **Owner** | Named human engineer or owning infrastructure team |
| 11 | **Residual risk** | Remaining classical fallback paths, unupgraded peers, or deferred signature scope with review date |

## 6. Real Konoha MCP Tool-Capability and Evidence Map

Map actions strictly to real tools in `src/mcp_tool_manifest.json`. Never invent remote scanners or fake live telemetry.

| Evidence Category | Real Konoha MCP Tools | Practical Boundary |
|---|---|---|
| **Config and dependency inspection** | `find_files_clean`, `file_info`, `get_file_structure`, `read_file_head`, `read_file_range`, `token_efficient_grep`, `code_search`, `code_symbol`, `code_impact`, `akatsuki`, `vault_list`, `web_search` | Read IaC, proxy/SSH/VPN/DB/broker configs, lockfiles, and call graphs locally. `vault_list` inspects policy metadata only (zero secret values). `web_search` checks FIPS 203/204/205 and vendor library matrices. |
| **Report quality and document output** | `anti_slop`, `docs_ai_detector`, `document_create` | Audit draft reports for concise human prose and generate structured report artifacts when requested |
| **Protocol negotiation inspection** | Authorized brokered read-only `vault_run` OR operator-supplied captures | Call `vault_run` only if the operator already wired an approved read-only broker probe; otherwise inspect sanitized local handshake exports hashed with SHA-256 |
| **Operator-supplied infrastructure output** | Local reads (`read_file_head` / `read_file_range`) on approved export folder | Supplies HSM/KMS metadata, external LB/CDN/WAF termination profiles, VPN peer/SA state, live DB/broker TLS telemetry, CA templates, and firmware signing metadata |
| **Currently unsupported areas** | None built-in (`GAP-*` ledger) | Konoha has no built-in remote TLS/SSH/VPN/DB/HSM/KMS network prober or cloud control-plane collector; unsupplied runtime layers stay State 7 (`Unknown`) |
| **Adapter gaps** | Requires a **separately reviewed adapter** | Automated read-only collection from cloud KMS/HSM APIs, CDN/LB control planes, service meshes, VPN gateways, or live DB/broker handshakes requires an independently audited, least-privilege read-only adapter |

### Operator-Supplied Export Checklist (Sanitized Metadata Only)

When live endpoints sit outside the local repo, ask the human operator for read-only sanitized exports saved into an approved local directory with UTC timestamps and local `rtk sha256sum` digests:

- **Edge and VPN**: CDN/WAF/cloud LB TLS profile dumps, sample public handshake captures, and VPN gateway cipher/SA status (zero PSKs or private keys).
- **Data plane and PKI**: DB/broker live TLS version and cipher metrics, public cert chain exports, CA issuance template metadata, and KMS/HSM/TPM key-algorithm capability listings (metadata only).

## 7. Professional Reporting and Epistemic Separation

Deliver an **Executive Summary** (top `P0` HNDL exposure, verified vs unverified ratio, vendor blockers, budget/sequencing) paired with a **Technical Inventory** (all 14 fields across Layers A through H).

Keep these ten buckets strictly separated in every report:

1. **Observed facts**: Verbatim checkable items from inspected files or hashed exports (`EVD-*`).
2. **Configuration evidence**: Exact paths, directive keys, and literal settings (`EVD-*`).
3. **Runtime negotiation evidence**: Observed handshake groups, protocol versions, or signature checks (`EVD-*`).
4. **Inferred risk**: HNDL or forgery impact derived from cited facts plus explicit lifetime and reachability assumptions.
5. **Recommendations**: Ordered 11-field `REM-*` entries.
6. **Prepared changes**: Reviewed local diffs, hardening configs, upgrade specs, and manual runbooks (State 2).
7. **Operator-confirmed applied changes**: Human-attested rollout records with target environment, UTC timestamp, and any deviations (State 3).
8. **Independently verified results**: Fresh post-change `PEVD-*` proof confirming behavior (State 4).
9. **Residual risk**: Remaining classical fallback, unupgraded devices, and compensating controls plus review date.
10. **Coverage gaps**: Complete `GAP-*` inventory for every uninspected layer, hop, or opaque peer.

**Truthfulness gate**: Never claim an asset is PQ-protected unless key-establishment or signature behavior is actually verified in runtime negotiation or cryptographic verification evidence.

## 8. Six-Stage Lifecycle, Operator-Led Heal, and Post-Forensic Verification

Run every PQC assessment strictly through `akatsuki-skill/blue-team/six-stage-blue-team-lifecycle`:

`Forensic -> Reporting -> Plan -> Heal -> Post-Forensic -> Post-Reporting`

| Stage | PQC Readiness Artifact | Fail-Closed Trigger |
|---|---|---|
| 1. **Forensic** | SHA-256 `EVD-*` bundle across Layers A-H + `GAP-*` ledger | Missing authorization, unclear scope, or unredacted secrets in exports |
| 2. **Reporting** | Executive Summary + 14-field Technical Inventory across 7 states | Uncited claims or config preference reported as verified PQ |
| 3. **Plan** | Prioritized 11-field `REM-*` blueprint routed to **Gate 1 (`pending_plan_approval`)** | Missing prerequisites, validation, rollback, owner, or Gate 1 sign-off |
| 4. **Heal** | Prepared local diffs, upgrade guides, and annotated manual runbooks (State 2 -> State 3 via human attestation) | Any prompt requesting autonomous remote execution or live production mutation |
| 5. **Post-Forensic** | Fresh `PEVD-*` hashes captured strictly after operator UTC apply time | Stale pre-change logs or absent post-change handshake proof |
| 6. **Post-Reporting** | Before/after report passed to `runAkatsukiFinalGate` and Gate 2 sign-off | Open `P0` exposure or unverified State 3 claims |

### Strictly Operator-Led Manual Remediation (Zero Autonomous Heal)

Assessment runs read-only by default, and Stage 4 Heal stays **100% manual human execution**. Never build, expose, or trigger:

- Autonomous remote executors or agent-run production commands.
- Unattended autoheal loops or automatic production mutation of proxies, firewalls, VPNs, CAs, KMS policies, databases, or clusters.
- Unrestricted root access, SSH administrator credentials, Docker socket access, or arbitrary remote shell access for any agent.

### Operator Confirmation Record (State 2 to State 3 Handoff)

Before Stage 5 begins, the human operator records explicit execution proof in the local task bundle:

```yaml
rem_id: REM-001
target_environment: staging-edge-eu1
applied_by: "<named-human-operator>"
applied_at_utc: "2026-04-12T14:30:00Z"
applied_artifact_sha256: "<sha256-of-reviewed-diff-or-config>"
deviations_from_plan: "None"
fresh_exports_path: "evidence/post-forensic/PEVD-001-edge-handshake.txt"
```

### Seven Fresh Stage 5 Post-Forensic Verification Checks

Reject every capture timestamped earlier than the operator's UTC apply confirmation. Verify all seven checks on fresh `PEVD-*` evidence before promoting any item to State 4:

1. **Actual protocol negotiation**: Fresh wire or socket captures prove the target hybrid/PQ group and TLS 1.3 or SSH version negotiated live with real peers rather than falling back silently.
2. **Signature and certificate behavior**: Fresh chain checks verify OIDs, trust anchors, and renewal mechanics.
3. **Application compatibility**: Production-representative client cohorts (modern browsers, mobile apps, partner APIs, internal services) complete handshakes cleanly without MTU fragmentation drops, timeout spikes, or middlebox resets.
4. **Service health**: Builds pass, reloads succeed, and error budgets hold.
5. **Logs and telemetry**: Post-change proxy, broker, database, and app logs confirm clean negotiation with zero hidden or swallowed errors, suppressed exceptions, or silent downgrade warnings.
6. **Rollback readiness**: Saved known-good config snapshot and revert runbook stay tested.
7. **Residual quantum-vulnerable dependencies**: Remaining classical fallback paths, legacy peers, and unupgraded appliances stay logged under Residual Risk with a review date.

## 9. Safety Boundaries and Mode Preservation

- **Authorized assets only**: Inspect strictly user-owned or explicitly authorized infrastructure under written scope; fail closed on any ambiguity.
- **Non-invasive Blue Mode default**: Perform zero exploit execution, zero credential attacks, and zero intrusive or unapproved network scanning.
- **Zero private-key or secret collection**: Never read, copy, or bundle private keys, raw symmetric keys, keystores, passwords, bearer tokens, or `.env*` files. Inspect KMS, HSM, TPM, and PKI solely through safe metadata interfaces.
- **Mode isolation**: Preserve Blue Mode read-only defaults throughout assessment. Any active validation requiring Red Mode stays locked behind written Rules of Engagement (`authorized: true`) and isolated local/dev/staging `akatsuki-lab` boundaries.

## 10. Companion Blue-Team References

Load via `konoha.get_skill`:
- `akatsuki-skill/blue-team/six-stage-blue-team-lifecycle`
- `akatsuki-skill/blue-team/config-hardening`
- `akatsuki-skill/blue-team/secret-leakage-audit`
- `akatsuki-skill/blue-team/dependency-cve-audit`
- `akatsuki-skill/blue-team/security-final-gate`
