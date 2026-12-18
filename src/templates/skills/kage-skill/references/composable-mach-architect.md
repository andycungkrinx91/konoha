---
name: composable-mach-architect
description: "Expert guide for Composable MACH Architecture (Microservices, API-first, Cloud-native, Headless) — dynamic UI composition, federated API mesh, Backend-for-Frontend patterns, plugin/extension architectures, event-driven composition, and composable AI routing / Panduan ahli Arsitektur MACH Komposabel — komposisi UI dinamis, API mesh federasi, pola Backend-for-Frontend, arsitektur plugin/ekstensi, komposisi event-driven, dan routing AI komposabel."
author: "vibes-plug-swarm"
version: "3.0.0"
---

# Composable MACH Architecture

[English](#english) | [Bahasa Indonesia](#bahasa-indonesia)

---

<a name="english"></a>
## English

### 1. MACH Alliance Principles
MACH architecture emphasizes best-of-breed, composable enterprise ecosystems:
- **Microservices**: Independently deployable, single-responsibility services.
- **API-first**: Every capability exposed via versioned APIs (`REST`/`GraphQL`/`gRPC`).
- **Cloud-native**: SaaS-first with auto-scaling, multi-region deployment, and edge computing.
- **Headless**: Complete separation of presentation frontend and backend business logic.
- **Decision Matrix**: *MACH* (large scale, multi-frontend, best-of-breed), *Modular Monolith* (medium scale, unified team), *Monolith* (small scale, rapid MVP).

### 2. Dynamic UI Composition
Compose runtime dashboards from independent micro-frontends using Module Federation v2 (Webpack/Vite) and Server-Driven UI (SDUI), where the Shell acts as host.

```javascript
// vite.config.js (Host App) & React remote lazy import
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import federation from '@originjs/vite-plugin-federation';

export default defineConfig({
  plugins: [
    react(),
    federation({
      name: 'host-app',
      remotes: {
        inventory_app: 'http://localhost:5001/assets/remoteEntry.js',
        analytics_app: 'http://localhost:5002/assets/remoteEntry.js'
      },
      shared: ['react', 'react-dom']
    })
  ]
});
```

### 3. Federated API Layer
Use Apollo Federation v2 to compose distributed GraphQL subgraphs into a unified supergraph behind API gateways (Kong, Traefik, Cloudflare), pushing composition directives (`@key`, `@shareable`) to subgraphs.

```javascript
import { ApolloServer } from '@apollo/server';
import { buildSubgraphSchema } from '@apollo/subgraph';
import { gql } from 'graphql-tag';

const typeDefs = gql`
  extend schema @link(url: "https://specs.apollo.dev/federation/v2.0", import: ["@key", "@shareable"])
  type User @key(fields: "id") { id: ID! purchaseHistory: [Product] }
  type Product @key(fields: "upc") { upc: String! name: String! @shareable }
`;
const server = new ApolloServer({ schema: buildSubgraphSchema({ typeDefs, resolvers: {} }) });
```

### 4. Backend-for-Frontend (BFF) Pattern
BFFs aggregate and reshape payloads per client (Web, Mobile, Admin) to cut over-fetching, deployed at low latency on Cloudflare Workers or Vercel Edge Middleware.

```javascript
export default {
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname !== '/api/mobile-dashboard') return new Response('Not Found', { status: 404 });
    const [userRes, productsRes] = await Promise.all([
      fetch('https://api.internal.com/users/me', { headers: request.headers }),
      fetch('https://api.internal.com/products/featured')
    ]);
    const [user, products] = await Promise.all([userRes.json(), productsRes.json()]);
    return Response.json({
      greeting: `Hello, ${user.firstName}`,
      quickBuy: products.map((p) => ({ id: p.id, name: p.name, price: p.price }))
    });
  }
};
```

### 5. Headless Commerce & CMS Stack
Pair headless commerce (commercetools, Medusa.js, Saleor) with composable CMS platforms (Sanity, Contentful), synchronized via webhooks, event buses, and Change Data Capture (CDC).

```javascript
async function getProductPageData(productSlug) {
  const cmsQuery = `*[_type == "product" && slug.current == $slug][0]{ title, marketingCopy, gallery }`;
  const [cmsData, commerceData] = await Promise.all([
    sanityClient.fetch(cmsQuery, { slug: productSlug }),
    fetch(`https://api.commerce.com/store/products?handle=${productSlug}`).then((r) => r.json())
  ]);
  const product = commerceData.products[0];
  return { id: product.id, title: cmsData.title || product.title, description: cmsData.marketingCopy, images: cmsData.gallery, price: product.variants[0].prices[0].amount, inStock: product.variants[0].inventory_quantity > 0 };
}
```

### 6. Plugin & Extension Architecture
Manage extensible plugins with a strict `discover → load → initialize → execute → teardown` lifecycle inside sandboxed contexts (iframe or Web Worker) and hook registries.

```typescript
interface Plugin {
  name: string;
  init: (context: { logger: Console; api: Record<string, unknown> }) => Promise<void>;
  execute: (payload: unknown) => Promise<unknown>;
  teardown: () => Promise<void>;
}

class PluginRegistry {
  private plugins = new Map<string, Plugin>();
  async register(plugin: Plugin) {
    if (this.plugins.has(plugin.name)) throw new Error('Plugin exists');
    await plugin.init({ logger: console, api: {} });
    this.plugins.set(plugin.name, plugin);
  }
}
```

### 7. Event-Driven Composition
Decouple services via async streams (`Redis Streams`, `Kafka`) and CDC (`Debezium`), balancing choreography vs orchestration with eventual consistency and saga patterns.

```javascript
import { createClient } from 'redis';
const redis = createClient();
await redis.connect();
await redis.xAdd('events:orders', '*', { eventType: 'OrderCreated', orderId: 'ord-1', payload: '{}' });
```

### 8. Composable AI Routing
Route prompts dynamically by complexity, cost, and latency across fallback chains (`Primary → Secondary → Local SLM`) with feature flags (`use_experimental_model_v2`).

```javascript
async function routePrompt(prompt, context) {
  if (evaluateComplexity(prompt) < 0.3) return callModel('fast-cheap-model', prompt);
  if (context.requiresReasoning) {
    try { return await callModel('advanced-reasoning-model', prompt); }
    catch { return callModel('secondary-fallback-model', prompt); }
  }
  return callModel(featureFlags.get('use_experimental_model_v2') ? 'experimental-model' : 'default-balanced-model', prompt);
}
```

### 9. Orchestration & Integration
Connected skills: `micro-frontend-architect`, `event-driven-architect`, `api-design-expert`, `headless-cms-expert`, `ecommerce-expert`, `saas-architect`, `api-gateway-proxy-expert`, `cloud-hosting-expert`, `brainstorming`, `zero-to-prod-orchestrator`.

---

<a name="bahasa-indonesia"></a>
## Bahasa Indonesia

### 1. Prinsip-prinsip Aliansi MACH
Arsitektur MACH menekankan ekosistem teknologi enterprise yang komposabel dan best-of-breed:
- **Microservices**: Layanan dengan tanggung jawab tunggal yang dapat di-deploy secara independen.
- **API-first**: Setiap kapabilitas diekspos melalui API berversi (`REST`/`GraphQL`/`gRPC`).
- **Cloud-native**: Mengutamakan SaaS, auto-scaling, deployment multi-region, dan komputasi edge.
- **Headless**: Pemisahan total lapisan presentasi frontend dan logika bisnis backend.
- **Matriks Keputusan**: *MACH* (skala besar, multi-frontend, best-of-breed), *Monolit Modular* (skala menengah, tim terpadu), *Monolit* (skala kecil, MVP cepat).

### 2. Komposisi UI Dinamis
Bangun dashboard komposisi runtime dari micro-frontend independen menggunakan Module Federation v2 (Webpack/Vite) dan Server-Driven UI (SDUI), dengan aplikasi Shell sebagai host.

```javascript
// vite.config.js (Host App)
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import federation from '@originjs/vite-plugin-federation';

export default defineConfig({
  plugins: [
    react(),
    federation({
      name: 'host-app',
      remotes: {
        inventory_app: 'http://localhost:5001/assets/remoteEntry.js',
        analytics_app: 'http://localhost:5002/assets/remoteEntry.js'
      },
      shared: ['react', 'react-dom']
    })
  ]
});
```

### 3. Lapisan API Federasi
Gunakan Apollo Federation v2 untuk mengomposisi subgraph GraphQL terdistribusi menjadi satu supergraph terpadu di balik gateway (Kong, Traefik, Cloudflare) dengan direktif subgraph (`@key`, `@shareable`).

```javascript
import { ApolloServer } from '@apollo/server';
import { buildSubgraphSchema } from '@apollo/subgraph';
import { gql } from 'graphql-tag';

const typeDefs = gql`
  extend schema @link(url: "https://specs.apollo.dev/federation/v2.0", import: ["@key", "@shareable"])
  type User @key(fields: "id") { id: ID! purchaseHistory: [Product] }
  type Product @key(fields: "upc") { upc: String! name: String! @shareable }
`;
const server = new ApolloServer({ schema: buildSubgraphSchema({ typeDefs, resolvers: {} }) });
```

### 4. Pola Backend-for-Frontend (BFF)
BFF mengagregasi dan membentuk ulang payload untuk jenis klien tertentu (Web, Mobile, Admin) guna menekan over-fetching, di-deploy di Edge melalui Cloudflare Workers atau Vercel Edge Middleware.

```javascript
export default {
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname !== '/api/mobile-dashboard') return new Response('Not Found', { status: 404 });
    const [userRes, productsRes] = await Promise.all([
      fetch('https://api.internal.com/users/me', { headers: request.headers }),
      fetch('https://api.internal.com/products/featured')
    ]);
    const [user, products] = await Promise.all([userRes.json(), productsRes.json()]);
    return Response.json({
      greeting: `Hello, ${user.firstName}`,
      quickBuy: products.map((p) => ({ id: p.id, name: p.name, price: p.price }))
    });
  }
};
```

### 5. Stack Headless Commerce & CMS
Padukan platform headless commerce (commercetools, Medusa.js, Saleor) dengan CMS komposabel (Sanity, Contentful) yang disinkronkan melalui webhook, event bus, dan Change Data Capture (CDC).

```javascript
async function getProductPageData(productSlug) {
  const cmsQuery = `*[_type == "product" && slug.current == $slug][0]{ title, marketingCopy, gallery }`;
  const [cmsData, commerceData] = await Promise.all([
    sanityClient.fetch(cmsQuery, { slug: productSlug }),
    fetch(`https://api.commerce.com/store/products?handle=${productSlug}`).then((r) => r.json())
  ]);
  const product = commerceData.products[0];
  return { id: product.id, title: cmsData.title || product.title, description: cmsData.marketingCopy, images: cmsData.gallery, price: product.variants[0].prices[0].amount, inStock: product.variants[0].inventory_quantity > 0 };
}
```

### 6. Arsitektur Plugin & Ekstensi
Kelola ekstensi melalui registri plugin dengan siklus hidup `temukan → muat → inisialisasi → eksekusi → teardown` di dalam sandbox (iframe atau Web Worker) dan sistem hook.

```typescript
interface Plugin {
  name: string;
  init: (context: { logger: Console; api: Record<string, unknown> }) => Promise<void>;
  execute: (payload: unknown) => Promise<unknown>;
  teardown: () => Promise<void>;
}

class PluginRegistry {
  private plugins = new Map<string, Plugin>();
  async register(plugin: Plugin) {
    if (this.plugins.has(plugin.name)) throw new Error('Plugin exists');
    await plugin.init({ logger: console, api: {} });
    this.plugins.set(plugin.name, plugin);
  }
}
```

### 7. Komposisi Event-Driven
Capai loose coupling melalui stream asinkron (`Redis Streams`, `Kafka`) dan CDC (`Debezium`), menyeimbangkan koreografi vs orkestrasi dengan eventual consistency dan pola saga.

```javascript
import { createClient } from 'redis';
const redis = createClient();
await redis.connect();
await redis.xAdd('events:orders', '*', { eventType: 'OrderCreated', orderId: 'ord-1', payload: '{}' });
```

### 8. Routing AI Komposabel
Terapkan routing model AI dinamis berdasarkan kompleksitas, biaya, dan latensi di seluruh rantai fallback (`Primer → Sekunder → SLM Lokal`) dengan kontrol feature flag (`use_experimental_model_v2`).

```javascript
async function routePrompt(prompt, context) {
  if (evaluateComplexity(prompt) < 0.3) return callModel('fast-cheap-model', prompt);
  if (context.requiresReasoning) {
    try { return await callModel('advanced-reasoning-model', prompt); }
    catch { return callModel('secondary-fallback-model', prompt); }
  }
  return callModel(featureFlags.get('use_experimental_model_v2') ? 'experimental-model' : 'default-balanced-model', prompt);
}
```

### 9. Orkestrasi & Integrasi
Skill terhubung: `micro-frontend-architect`, `event-driven-architect`, `api-design-expert`, `headless-cms-expert`, `ecommerce-expert`, `saas-architect`, `api-gateway-proxy-expert`, `cloud-hosting-expert`, `brainstorming`, `zero-to-prod-orchestrator`.
