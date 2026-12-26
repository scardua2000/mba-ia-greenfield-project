# StreamTube — Plataforma de Compartilhamento de Vídeos

Projeto da disciplina **Desenvolvimento de Aplicações de IA** do MBA de Engenharia de Software com IA da [Full Cycle](https://fullcycle.com.br).

Este é um projeto greenfield desenvolvido para demonstrar como construir uma aplicação do zero utilizando IA de forma adequada no processo de desenvolvimento.

## Professor

<a href="https://github.com/argentinaluiz">
    <img src="https://avatars.githubusercontent.com/u/4926329?v=4?s=100" width="100px;" alt=""/>
    <br />
    <sub>
        <b>Luiz Carlos</b>
    </sub>
</a>

---

## Quadro Branco

- [Quadro Branco](./whiteboard.png)

---

## 🎨 Design System (Figma)

- [FC Tube.fig](./FC%20Tube.fig) — arquivo-fonte do **design system** do projeto no Figma.
- [FC Tube sem padrão.fig](./FC%20Tube%20sem%20padrao.fig) — arquivo-fonte puro, sem tokens, cores, tipografia e espaçamento.

Contém os fundamentos visuais do StreamTube — tokens (cores, tipografia, espaçamento, raios), componentes e as telas da plataforma. É a referência de design para a implementação do frontend: os componentes em `next-frontend/components/ui` (shadcn) e os tokens em `next-frontend/app/globals.css` derivam deste arquivo. Abra-o no Figma (`Arquivo → Importar`) para consultar especificações e estados visuais.

---

## 📋 Pré-requisitos

- Docker e Docker Compose
- Node.js v25+ (para rodar os testes E2E do Playwright no host)
- npm

## 🏗️ Arquitetura

O projeto é um monorepo baseado em containers Docker. Cada subprojeto sobe sua própria stack via `docker compose`.

- **Frontend** (Next.js 16, App Router + React Server Components) — interface da plataforma. Segue o **modelo BFF**: o navegador nunca chama a API NestJS diretamente; todo tráfego passa por Route Handlers same-origin em `app/api/**`, que fazem proxy server-side para a API.
- **API** (NestJS 11) — regras de negócio, autenticação (JWT + refresh token rotation), envio de e-mails, acesso ao banco e assinatura das URLs pré-assinadas de upload, stream e download (os bytes do vídeo nunca passam pela API).
- **Database** (PostgreSQL 17) — usuários, canais, vídeos e tokens de autenticação.
- **Email Service** (Mailpit) — captura os e-mails transacionais (confirmação de conta e recuperação de senha) em uma UI local.
- **Object Storage** (`pgsty/silo`, compatível com S3, bucket `videos`) — arquivos de vídeo e thumbnails. O cliente envia o arquivo em partes direto ao storage (multipart, até 10 GB) por URLs pré-assinadas; o bucket e a regra de CORS são criados pelo serviço `storage-init`.
- **Message Queue** (BullMQ sobre Redis, fila `video-processing`) — fila de processamento de vídeos.
- **Video Worker** (serviço `video-worker`, segundo entrypoint do NestJS em `src/worker/main.ts`, sem porta HTTP) — consome a fila, valida o contêiner MOV/MP4 e extrai duração, metadados e thumbnail com FFmpeg (executado como processo filho), e roda a varredura periódica que expira rascunhos e reenfileira vídeos presos em `processing`.

O diagrama de arquitetura completo (C4) está em `docs/diagrams/software-arch.mermaid`.

## 🚀 Como rodar

Os dois subprojetos têm stacks Docker **separadas**. Suba primeiro o backend, rode as migrations e depois o frontend.

### 1. Backend (NestJS + PostgreSQL + Mailpit + Redis + storage + worker)

```bash
cd nestjs-project

# Cria o .env a partir do exemplo (as chaves STORAGE_* são obrigatórias)
cp .env.example .env

# Sobe os sete serviços do Compose: nestjs-api, db, mailpit, redis, storage, storage-init e video-worker
docker compose up -d

# Instala dependências (apenas na primeira vez)
docker compose exec nestjs-api npm install

# Cria o schema do banco (obrigatório — synchronize está desabilitado)
docker compose exec nestjs-api npm run migration:run

# Sobe o servidor de desenvolvimento em watch mode
docker compose exec -d nestjs-api npm run start:dev
```

`storage-init` é um job de uma execução: ele cria o bucket e a regra de CORS e termina, então `docker compose ps -a` o mostra como `Exited (0)`. O `video-worker` roda em watch mode e leva cerca de 2 minutos para compilar na primeira subida; ele está pronto quando o log mostra `video-worker started; no HTTP port is open`.

Serviços disponíveis:

| Serviço | URL / Porta |
|---------|-------------|
| API NestJS | http://localhost:3000 |
| PostgreSQL | `localhost:5432` (db/user/senha: `streamtube`) |
| Mailpit (UI de e-mails) | http://localhost:8025 |
| Storage S3-compatível (`storage`) | http://localhost:9000 (health check em `/minio/health/live`) |
| Redis (`redis`) | interno ao Compose, sem porta publicada |
| Swagger (opcional) | http://localhost:3000/api/docs — habilite com `SWAGGER_ENABLED=true` |

### 2. Frontend (Next.js)

```bash
cd next-frontend

# Garanta que o .env.local existe (veja .env.example)
# API_URL aponta para o backend; SESSION_PASSWORD protege a sessão (iron-session)

docker compose up -d
docker compose exec next-frontend npm install        # apenas na primeira vez
docker compose exec -d next-frontend npm run dev
```

A aplicação ficará disponível em **http://localhost:3001**.

> As stacks são separadas, então o frontend acessa o backend via `host.docker.internal:3000` (configurado em `next-frontend/.env.local` e no `extra_hosts` do compose).

## 🧪 Testes

### Backend (Jest)

```bash
cd nestjs-project
docker compose exec nestjs-api npm test               # unitários + integração
docker compose exec nestjs-api npm run test:e2e -- --runInBand   # end-to-end (HTTP via supertest); exige o serviço video-worker no ar
docker compose exec nestjs-api npm run test:cov       # cobertura
```

Sufixos: `*.spec.ts` (unitário), `*.integration-spec.ts` (integração com banco real), `*.e2e-spec.ts` (end-to-end). Testes de integração/e2e rodam com `--runInBand`. Os testes usam os serviços reais do Compose (PostgreSQL, Redis, storage, Mailpit e FFmpeg); o `npm test` não precisa do worker, mas o fluxo e2e de vídeo (`test/videos.e2e-spec.ts`) falha logo no início, com a mensagem "start the video-worker service", se ele estiver parado.

O upload grande (600 MiB em 10 partes) é opt-in e o de 10 GB é um script manual; veja `nestjs-project/test/README.md`:

```bash
docker compose exec -e RUN_LARGE_UPLOAD_TEST=true nestjs-api npx jest --config ./test/jest-e2e.json --runInBand test/videos-large-upload.e2e-spec.ts
USER_EMAIL=... USER_PASSWORD=... ./scripts/upload-10gb.sh   # no host, a partir da raiz; a API precisa estar servindo
```

### Frontend (Vitest + Playwright)

```bash
cd next-frontend
docker compose exec next-frontend npm test            # unitários + integração (Vitest + MSW)
npx playwright test                                   # end-to-end (no host, com dev server em MSW_ENABLED=true)
```

Sufixos: `*.test.ts(x)` (unitário), `*.integration.test.ts(x)` (Route Handlers com MSW), `*.e2e-spec.ts` (Playwright). MSW intercepta as chamadas à API NestJS — os testes nunca batem no backend real.

## ✅ Funcionalidades implementadas

**Fase 01 — Configuração base**, **Fase 02 — Autenticação** (backend + frontend) e **Fase 03 — Upload e processamento de vídeos** (backend) estão concluídas. O frontend ainda não tem telas de vídeo.

### Autenticação (Fase 02)

Fluxo completo de **cadastro → confirmação por e-mail → login → recuperação de senha**, com canal criado automaticamente para cada usuário (a partir do prefixo do e-mail).

Endpoints da API (`nestjs-project`):

| Método & Rota | Descrição |
|---------------|-----------|
| `POST /auth/register` | Cadastro de usuário (cria usuário + canal) |
| `GET /auth/confirm-email?token=` | Confirmação de conta via link do e-mail |
| `POST /auth/resend-confirmation` | Reenvio do e-mail de confirmação |
| `POST /auth/login` | Login (retorna access + refresh token) |
| `POST /auth/refresh` | Rotação de refresh token (com family + grace period) |
| `POST /auth/logout` | Revoga os refresh tokens da sessão |
| `POST /auth/forgot-password` | Solicita e-mail de recuperação de senha |
| `POST /auth/reset-password` | Redefine a senha via token |
| `GET /auth/me` | Dados do usuário autenticado (protegido por JWT) |

Telas e Route Handlers BFF (`next-frontend`):

- `/(auth)/signup`, `/(auth)/login`, `/(auth)/forgot-password` — formulários com React Hook Form + Zod e validação inline.
- `app/api/auth/{signup,login,logout,forgot-password}` — proxy same-origin para a API.

Segurança: senhas com **Argon2**, **JWT** com `JwtAuthGuard` global (opt-out via `@Public()`), **rotação de refresh token** com detecção de reuso, **rate limiting** (`ThrottlerGuard`) nos endpoints de auth, e sessão no navegador via **iron-session** (cookies HTTP-only).

### Upload e processamento de vídeos (Fase 03)

O usuário autenticado inicia o upload, envia o arquivo em partes **direto ao storage** (multipart, até **10 GB**, partes de 64 MiB) por URLs pré-assinadas e conclui o upload. O vídeo passa por `draft → processing → ready | error`: a API move `draft → processing` e publica o job na fila; o `video-worker` valida o arquivo (MOV ou MP4) com `ffprobe`, extrai duração, resolução, codec e metadados, gera a thumbnail e marca `ready` ou `error`. Rascunhos abandonados expiram em 24 horas. Qualquer pessoa assiste a um vídeo `ready`: a API devolve uma URL pré-assinada e o player lê o arquivo com `Range` direto do storage.

Endpoints da API (`nestjs-project`; o contrato exportado está em `nestjs-project/openapi.json` e exemplos de requisição em `nestjs-project/api.http`):

| Método & Rota | Autenticação | Descrição |
|---------------|--------------|-----------|
| `POST /videos` | Bearer | Inicia o upload: cria o rascunho e o multipart; devolve `publicId`, `uploadId`, `partSizeBytes` e `totalParts` |
| `GET /videos/:publicId/upload` | Bearer (dono) | Partes já armazenadas, para retomar um upload interrompido |
| `GET /videos/:publicId/upload/parts/:partNumber` | Bearer (dono) | URL pré-assinada (`PUT`) de uma parte |
| `POST /videos/:publicId/upload/complete` | Bearer (dono) | Conclui o multipart e enfileira o processamento (`202`; repetir devolve `200` sem efeito) |
| `GET /videos/:publicId` | Bearer (dono) | Status, detalhes extraídos e URL da thumbnail |
| `GET /videos/:publicId/stream` | Pública | URL pré-assinada para streaming (só vídeo `ready`) |
| `GET /videos/:publicId/download` | Pública | URL pré-assinada para download com o nome original (só vídeo `ready`) |

Um usuário que não é o dono recebe `404 VIDEO_NOT_FOUND` nas rotas do dono. As duas rotas públicas têm limite de 120 requisições por minuto por IP.

## 🛠️ Estrutura do Projeto

```
green-field-ia-project/
├── docs/
│   ├── project-plan.md                  # Planejamento geral do projeto
│   ├── phases/                          # Planos e implementação por fase
│   │   ├── phase-01-configuracao-base/
│   │   ├── phase-02-auth/               # Auth (backend)
│   │   ├── phase-02-auth-frontend/      # Auth (frontend)
│   │   └── phase-03-videos/             # Upload e processamento de vídeos
│   └── diagrams/
│       └── software-arch.mermaid        # Diagrama de arquitetura (C4)
├── nestjs-project/                      # Backend API (NestJS 11)
│   ├── src/
│   │   ├── auth/                        # Cadastro, login, JWT, refresh, reset de senha
│   │   ├── users/                       # Entidade e serviço de usuários
│   │   ├── channels/                    # Canal 1:1 por usuário (nickname do e-mail)
│   │   ├── videos/                      # Rotas de upload/leitura, entidade Video, status e fila
│   │   ├── storage/                     # Cliente S3: multipart e URLs pré-assinadas
│   │   ├── media/                       # ffprobe, validação do contêiner e thumbnail (FFmpeg)
│   │   ├── worker/                      # Entrypoint do video-worker, processador e varredura
│   │   ├── mail/                        # Envio de e-mails (templates Handlebars)
│   │   ├── common/                      # Filtros, pipes e exceptions de domínio
│   │   ├── config/                      # Configs namespaced (Joi)
│   │   └── database/                    # data-source, migrations e seeds
│   ├── test/                            # Testes e2e
│   ├── docker/                          # storage-init.sh (bucket e CORS)
│   ├── compose.yaml                     # Docker Compose (API, PostgreSQL, Mailpit, Redis, storage, storage-init, video-worker)
│   └── Dockerfile.dev                   # Imagem de dev com FFmpeg fixado
├── next-frontend/                       # Frontend (Next.js 16, App Router)
│   ├── app/                             # Rotas, layouts, páginas e Route Handlers BFF
│   ├── components/                      # Componentes de auth, UI (shadcn) e ícones
│   ├── lib/                             # env, api (openapi-fetch), auth/session
│   ├── mocks/                           # MSW (handlers + server)
│   ├── tests/                           # E2E (Playwright)
│   ├── compose.yaml                     # Docker Compose (dev server)
│   └── Dockerfile.dev
├── scripts/                             # sync-openapi.sh e upload-10gb.sh (rodam no host)
├── CLAUDE.md                            # Instruções para IA
├── FC Tube.fig                          # Design system do projeto (Figma)
├── whiteboard.png                       # Quadro branco do projeto
└── README.md
```

## 📚 Fases do Projeto

| Fase | Descrição | Status |
|------|-----------|--------|
| **01** | Configuração Base do Projeto | ✅ Concluída |
| **02** | Cadastro, Login e Gerenciamento de Conta | ✅ Concluída |
| **03** | Upload e Processamento de Vídeos | ✅ Concluída |
| **04** | Gerenciamento de Vídeos e Canal | ⏳ Planejada |
| **05** | Página de Visualização do Vídeo | ⏳ Planejada |
| **06** | Interações Sociais (Likes, Comentários, Inscrições) | ⏳ Planejada |
| **07** | Página Inicial, Busca e Finalização | ⏳ Planejada |

Detalhes completos em `docs/project-plan.md`.

## 📖 Stack Tecnológica

| Camada | Tecnologia |
|--------|------------|
| Frontend | Next.js 16, React 19, TypeScript, Tailwind CSS 4, shadcn/ui, React Hook Form + Zod, iron-session, openapi-fetch |
| Backend | NestJS 11, TypeScript, TypeORM, JWT, Argon2, Mailer (Handlebars), AWS SDK v3 (S3), BullMQ |
| Banco de Dados | PostgreSQL 17 |
| Fila | BullMQ sobre Redis 7 |
| Object Storage | `pgsty/silo` (compatível com S3) |
| Processamento de vídeo | FFmpeg / ffprobe 5.1 (processo filho, no `video-worker`) |
| E-mail (dev) | Mailpit |
| Containerização | Docker, Docker Compose |
| Testes | Jest, Supertest (backend); Vitest, MSW, Playwright (frontend) |
| Qualidade | ESLint, Prettier |
</content>
