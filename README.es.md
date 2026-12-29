<p align="center">
  <img src="assets/logo.svg" alt="GHAGGA Logo" width="180" height="180" />
</p>

<h1 align="center">GHAGGA: code review con IA que corre primero el análisis estático y recuerda tu proyecto</h1>

<p align="center">
  <a href="https://www.npmjs.com/package/ghagga"><img src="https://img.shields.io/npm/v/ghagga?color=blue" alt="npm version" /></a>
  <a href="https://github.com/JNZader/ghagga/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/JNZader/ghagga/ci.yml?branch=main&label=CI" alt="CI status" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-green" alt="License: MIT" /></a>
</p>

<p align="center">
  <a href="https://ghagga.javierzader.com/"><strong>Sitio web</strong></a> ·
  <a href="https://ghagga.javierzader.com/docs/"><strong>Documentación</strong></a> ·
  <a href="https://ghagga.javierzader.com/app/"><strong>Dashboard en vivo</strong></a> ·
  <a href="https://www.npmjs.com/package/ghagga"><strong>npm</strong></a> ·
  <a href="https://github.com/apps/ghagga-review/installations/new"><strong>Instalar GitHub App</strong></a>
</p>

Read this in: [English](README.md) · [Español](README.es.md)

---

## El problema

Revisar a mano cada pull request no escala, y pasarle el diff a un LLM tiene dos problemas que se repiten: el modelo gasta atención en lint, estilo y vulnerabilidades conocidas que las herramientas deterministas ya detectan, y arranca de cero en cada PR porque no recuerda las decisiones, los patrones y los bugs encontrados en reviews anteriores.

## Contexto

GHAGGA es un proyecto personal inspirado en [Gentleman Guardian Angel (GGA)](https://github.com/Gentleman-Programming/gentleman-guardian-angel) y [Engram](https://github.com/Gentleman-Programming/engram), de Gentleman Programming.

El mismo motor de review se entrega de cuatro formas: una **GitHub App** hosteada, una **GitHub Action**, una **CLI** en npm para revisar localmente antes del push y un stack **self-hosted** con Docker.

## Cómo funciona

Cada review pasa por el mismo pipeline, se inicie por donde se inicie:

1. **Leer y preparar el diff.** GHAGGA valida el diff, filtra archivos generados o irrelevantes, detecta los stacks tecnológicos y fija un presupuesto de tokens.
2. **Primero el análisis estático (capa 0).** Un registro de 19 herramientas deterministas corre antes de cualquier llamada al LLM (7 siempre activas, 12 que se activan solas según el stack). Sus hallazgos se agregan al prompt del review, así el modelo se puede concentrar en la lógica y la arquitectura. Los escáneres incluidos de migraciones, resiliencia, performance y CI/CD también corren sobre el diff y no necesitan un binario extra.
3. **Búsqueda en memoria.** Se recuperan de la memoria del proyecto las observaciones relevantes de reviews anteriores (decisiones, patrones, bugfixes, arquitectura) y se suman como contexto.
4. **Agentes de IA.** Corre uno de 6 modos de orquestación, desde una sola pasada (`simple`) hasta fan-out multi-agente con lentes (`fan-out`, `hybrid-4r`). A los modelos se llega por `gateway` ([mcp-llm-bridge](https://github.com/JNZader/mcp-llm-bridge)), `openai-compatible` (cualquier API de chat compatible con OpenAI; `groq` es un alias deprecado), `cli-bridge` (CLIs locales) u `ollama`.
5. **Publicar y aprender.** Los hallazgos se combinan en un solo resultado y se publican en el pull request: comentarios inline solo para hallazgos críticos y altos, más un comentario de resumen que se edita en el lugar. En la GitHub App, GHAGGA además publica un check run `ghagga/security` y sube un reporte SARIF a GitHub code scanning. Los hallazgos significativos se guardan en memoria para el próximo review, después de que un filtro de privacidad saque los secretos.

```mermaid
flowchart LR
  DIFF["diff"] --> PREP["preparar y presupuesto de tokens"]
  PREP --> SA["análisis estático<br/>registro de 19 herramientas"]
  SA --> MEM["búsqueda en memoria"]
  MEM --> AGENTS["agentes de IA<br/>6 modos"]
  AGENTS --> PUB["comentarios en el PR · check de seguridad · SARIF"]
  AGENTS --> SAVE["guardar en memoria<br/>(secretos redactados)"]
```

## Características

### Formas de usar GHAGGA

El mismo motor de review está disponible por cuatro canales:

| Canal | Cómo corre | Qué te da |
| --- | --- | --- |
| **GitHub App** (hosteada) | Revisa los pull requests solo, cuando se abren o se actualizan. También podés volver a disparar un review comentando `ghagga review` en el PR | Comentario de resumen, comentarios inline, `/ghagga explain`, el check run `ghagga/security`, subida de SARIF a code scanning y un dashboard para configurar todo. El análisis estático corre en el runner de GitHub Actions de tu propio repo, con un workflow inline |
| **GitHub Action** | Un paso en tu propio workflow (`JNZader/ghagga@v3`) | Comentario de review en el PR, memoria de reviews cacheada entre corridas con `@actions/cache` y salidas `status` y `findings-count` para los pasos siguientes |
| **CLI** (`npm install -g ghagga`) | Localmente, antes de hacer push | Review de cambios locales o en staging, publicación en PRs de GitHub (`--pr`), MRs de GitLab (`--mr`) o un issue de GitHub (`--issue`), salida SARIF/JSON/Markdown, git hooks, health, audit, grafo de dependencias, memoria, triage, descartes y feedback |
| **Self-hosted** (Docker Compose) | Tu propio server, worker, PostgreSQL y Redis, con tu propia GitHub App | La experiencia de la GitHub App y el dashboard en tu propia infraestructura |

### Modos de review y lentes

Seis modos te dejan elegir entre costo y profundidad:

| Modo | Cómo funciona | Llamadas relativas al LLM | Mejor para |
| --- | --- | :--: | --- |
| `simple` | Una sola pasada del LLM | ~1x | PRs chicos, feedback rápido |
| `consensus` | 3 posturas (abogado / crítico / observador) más un voto algorítmico | ~3x | Decisiones de aprobación que necesitan alta confianza |
| `fan-out` | 5 lentes incluidas (seguridad, performance, manejo de errores, tipado, accesibilidad) en paralelo, combinadas por severidad. Una lente de resiliencia se suma solo cuando el diff toca llamadas de red, colas o workers | ~5x | Cobertura amplia por categoría |
| `workflow` | 5 especialistas en paralelo (alcance, estándares de código, manejo de errores, seguridad, performance) más un paso de síntesis | ~6x | Reviews exhaustivos desde varios ángulos |
| `diagnostic` | De 1 a 5 hipótesis ordenadas sobre posibles bugs, cada una con pasos de verificación y un nivel de confianza | variable | Profundizar en cambios sospechosos |
| `hybrid-4r` | `fan-out` con `pinLensesToFirst` forzado, así todas las lentes usan el primer proveedor de la cadena | ~5x | Mantener todas las lentes en un motor mientras las voces contrarian y refuter usan otros |

- **Lentes propias.** Sumá tus propias lentes con `--lenses` y `--lens-dir` (directorio por defecto `.ghagga/lenses/`).
- **Voces contrarian y refuter (opcionales).** `contrarianCount` suma voces sin lente que revisan todo el diff. `refuterCount` suma voces que intentan refutar los hallazgos críticos; un hallazgo refutado por 2 de K votos queda marcado como refutado y sigue en el comentario dentro de un bloque colapsado, con el motivo.
- **Voto con varios motores.** En la CLI, un `providerChain` en `.ghagga.json` manda cada voz de `consensus` o `fan-out` a un motor distinto a través de mcp-llm-bridge, así los votos vienen de modelos distintos.
- **Ancla de commit.** `--anchor <sha>` hace fallar el review antes de empezar si HEAD no es ese commit, así un review nunca corre sobre la revisión equivocada.

La columna "llamadas relativas al LLM" viene del README anterior. Cuenta llamadas al LLM comparadas con `simple` y no es un gasto medido.

### Análisis estático (capa 0)

Las herramientas deterministas corren antes de cualquier llamada al LLM, y sus hallazgos se agregan al prompt del review. Todas las herramientas son opcionales: si alguna no está instalada, se saltea y el review sigue. `--quick` corre solo el análisis estático, sin LLM.

| Stack | Herramientas | Qué revisan |
| --- | --- | --- |
| Siempre activas (7) | Semgrep | Patrones de seguridad |
| | Trivy | Dependencias vulnerables (SCA) y licencias |
| | Gitleaks | Secretos filtrados |
| | ShellCheck | Scripts de shell |
| | CPD | Código duplicado |
| | markdownlint | Documentación Markdown |
| | Lizard | Complejidad ciclomática |
| Python | Ruff, Bandit | Linting, seguridad en Python |
| Go | golangci-lint | Análisis de código Go |
| JavaScript / TypeScript | Biome | Linting |
| Rust | clippy | Linting |
| Java | PMD | Calidad de código |
| PHP | Psalm | Análisis estático |
| Docker | Hadolint | Dockerfiles |
| GitHub Actions | zizmor | Seguridad de workflows |
| Migraciones PostgreSQL | Squawk | Sentencias riesgosas de migración PostgreSQL |
| GitHub Actions | actionlint | Sintaxis y expresiones de workflows |
| Vía MCP | SonarQube | Issues de SonarQube, solo cuando hay un servidor MCP configurado |

Son 19 herramientas: 7 siempre activas y 12 que se activan solas según el stack. Los escáneres incluidos siguen revisando migraciones, debilitamiento de CI, resiliencia y performance cuando esos binarios opcionales no están. Podés forzar o desactivar herramientas con `--enable-tool` / `--disable-tool`, o con `enabledTools` / `disabledTools` en `.ghagga.json`. También podés sumar tus propias reglas de Semgrep con `customRules`.

### Memoria de proyecto

- **Busca antes, guarda después.** Antes de un review, se agregan al prompt las observaciones relevantes de reviews anteriores. Después, los hallazgos significativos se guardan como una de 7 observaciones tipadas (`decision`, `pattern`, `bugfix`, `learning`, `architecture`, `config`, `discovery`), con deduplicación.
- **Decaimiento.** Las observaciones viejas pierden fuerza, así salen del contexto en vez de quedarse ahí para siempre.
- **Búsqueda semántica (opcional).** Con un proveedor de embeddings (API `openai-compatible` o un modelo `local`), se combinan los candidatos por palabra clave y por vector, así la memoria encuentra observaciones que dicen lo mismo con otras palabras. Sin proveedor, la búsqueda sigue siendo por palabra clave. `ghagga memory backfill` genera los embeddings de las observaciones viejas.
- **Versionado.** Branch, snapshot, merge y rollback sobre la memoria, estilo git, con detección de observaciones contradictorias durante un merge.
- **Backends.** PostgreSQL (`tsvector`) en el server, SQLite (FTS5) en la CLI y la Action, o Engram por HTTP.
- **Gestión desde la CLI o el dashboard.** `ghagga memory list | search | show | delete | stats | clear | backfill`, o la página de Memoria del dashboard (búsqueda, filtros, estadísticas y borrado con confirmación progresiva).
- **Redacción de secretos.** 25 patrones sacan API keys (Anthropic, OpenAI, AWS, Google, SendGrid, Stripe), tokens de GitHub y GitLab, tokens de npm, tokens de Slack, JWTs, claves privadas PEM/SSH, asignaciones de contraseñas y contraseñas dentro de URLs antes de escribir cualquier cosa en memoria.

### Grafo de código, blast radius y contexto

- **`ghagga index`** arma un grafo de dependencias del repo (`.ghagga/graph.json`) con indexadores SCIP. Cubre 8 lenguajes: Go, TypeScript/JavaScript, Rust y Python son estables; Java y Kotlin son pesados porque necesitan un build; C# y PHP son experimentales. Detecta proyectos en subdirectorios.
- **Blast radius.** Cuando existe el grafo, el review acota el alcance a los archivos afectados por el cambio, y los comentarios de review y el dashboard muestran un diagrama Mermaid del blast radius (archivos cambiados, sus dependientes y tests). Se desactiva con `--no-blast-radius`.
- **Vecindario del grafo.** Una sección del prompt lista los importadores directos, los imports y los símbolos exportados de cada archivo cambiado, así el modelo ve cómo se conecta el cambio con el resto del código. Se desactiva con `--no-graph-context`.
- **Scoping por símbolo.** tree-sitter extrae los símbolos cambiados, así el review se concentra en lo que realmente cambió.

### Qué publica el review

- **Comentario de resumen** en el PR con un estado (`PASSED`, `FAILED`, `NEEDS_HUMAN_REVIEW` o `SKIPPED`), un resumen y los hallazgos por severidad. Se edita en el lugar en cada review nuevo y, si hay un review anterior, lista los hallazgos que desaparecieron desde entonces.
- **Comentarios inline solo para hallazgos críticos y altos.** Cada uno incluye una sección colapsada "How to verify" y un prompt colapsado que un agente de IA puede usar para corregir el hallazgo.
- **Hallazgos de seguridad con evidencia.** Un hallazgo de seguridad tiene que incluir fuente, camino, guarda faltante y sink, cada uno con archivo y línea, antes de publicarse como abierto. La lente de seguridad también informa alcanzabilidad (`external`, `internal`, `unreachable`) y explotabilidad (`trivial`, `moderate`, `difficult`, `theoretical`).
- **Check run `ghagga/security`** (GitHub App). Falla cuando hay un hallazgo de seguridad igual o superior a un umbral configurable (crítico por defecto).
- **SARIF.** La GitHub App sube un reporte SARIF a GitHub code scanning, y la CLI puede escribir SARIF con `ghagga review --output sarif`.
- **Pie de costo.** El comentario termina con el costo del review calculado a partir del uso de tokens, con el desglose medido de entrada/salida cuando el proveedor lo informa.
- **Salida concisa.** Cada voz de review recibe una directiva de estilo para hallazgos cortos que empiezan por el veredicto. Se desactiva con `--no-compress-output`.

### Aprender de tu feedback

- **`ghagga dismiss <hash>`** marca un hallazgo para que no aparezca en reviews futuros. Los hallazgos descartados se agregan al prompt como ejemplos de "no sugerir".
- **`ghagga feedback <pr-url> <hash> <accepted|rejected|modified>`** registra qué hiciste con un hallazgo, y `ghagga feedback rules` muestra las reglas de mejora derivadas de ese feedback.

### Salud del proyecto, auditorías y git hooks

- **`ghagga health`** corre localmente las herramientas estáticas siempre activas, sin autenticación, y da un puntaje de 0 a 100 con una nota de la A a la F, la tendencia desde la última corrida y recomendaciones ordenadas por impacto.
- **`ghagga audit`** hace una auditoría de seguridad y calidad de código de todo el proyecto. Puede sumar un informe ejecutivo del LLM, o quedarse solo en lo estático con `--quick`, y puede guardar el resultado en un archivo de historial.
- **Digest nocturno de salud** (server, opcional por repo). Todas las noches a las 03:00 UTC publica o actualiza un issue con los hallazgos del período contados por severidad, la tendencia y los archivos más riesgosos.
- **`ghagga hooks install`** instala los hooks `pre-commit` (revisa los cambios en staging) y `commit-msg` (valida el formato del mensaje de commit, con un chequeo de calidad opcional del LLM).

### Triage de issues

- **CLI: `ghagga triage`.** Triage de issues de GitHub y GitLab que conoce el código: ubica el código relacionado, puede intentar reproducir el issue en la app en vivo con Playwright (`--reproduce`), busca duplicados contra issues ya triageados en memoria y redacta un análisis técnico y una respuesta para el cliente. Los borradores esperan en una cola local que revisás desde la CLI o una UI web local (`ghagga triage serve`). No se publica nada hasta que corrés `approve`.
- **GitHub App: `/ghagga triage`.** Un maintainer (`OWNER`, `MEMBER` o `COLLABORATOR`) lo comenta en un issue común. El borrador se aprueba o se rechaza en la página Issue Triage del dashboard. La documentación marca este camino de la App como bloqueado para release hasta que se despliegue el server y se otorgue el permiso `issues` ([docs/issue-triage.md](docs/issue-triage.md)).

### Explicaciones: `/ghagga explain`

En la GitHub App, un repositorio que lo habilita acepta `/ghagga explain <pregunta>` de un maintainer en un pull request y responde con una explicación, sin hallazgos. No aprueba ni pide cambios, no es un modo de review y no está disponible en GitLab ([docs/pr-explanations.md](docs/pr-explanations.md)).

### Proveedores de LLM

| Proveedor | Cómo llega al modelo | Disponible en |
| --- | --- | --- |
| `gateway` | A través de [mcp-llm-bridge](https://github.com/JNZader/mcp-llm-bridge), que centraliza credenciales y ruteo. `ghagga login` guarda este proveedor | App/dashboard, Action, CLI |
| `openai-compatible` | Cualquier API de chat compatible con OpenAI (Groq, OpenRouter, Together, DeepSeek, LM Studio, vLLM). Necesita una base URL, una API key y un modelo. `groq` es un alias deprecado que usa `https://api.groq.com/openai/v1` y `GROQ_API_KEY` | App/dashboard, Action, CLI |
| `cli-bridge` | CLIs locales como Claude, Codex, Gemini, Copilot u OpenCode | App/dashboard, Action, CLI |
| `ollama` | Un modelo local de Ollama, sin API key | App/dashboard, Action, CLI |

En el server y el dashboard, una **cadena de proveedores** ordenada funciona como fallback: si un proveedor falla, se prueba el siguiente. Las cadenas se pueden definir por repo o globalmente para toda la instalación.

### Dashboard

Una aplicación web con login de GitHub:

- **Reviews:** historial y detalle de reviews, incluido el diagrama de blast radius.
- **Issue Triage:** aprobar, editar o rechazar borradores de triage.
- **Memoria:** navegar, buscar y borrar observaciones.
- **Settings y Global Settings:** cadena de proveedores, modo de review, review con IA activado o no, activación de herramientas de análisis estático, patrones de ignorado, explicaciones de PR, por repo o para toda la instalación.

### Configuración

- **`.ghagga.json`** en la raíz del repo define el modo, el proveedor, el modelo, las herramientas activadas y desactivadas, las reglas propias de Semgrep, los patrones de ignorado, el nivel de review y la cadena de proveedores. Prioridad: flags de la CLI > archivo de configuración > valores por defecto.
- **Niveles de review:** `soft` (solo críticos y altos), `normal` (por defecto) y `strict` (todo, incluidos estilo y nombres).
- **Patrones de ignorado:** los lock files, `*.md`, `*.txt`, `.gitignore` y `LICENSE` quedan fuera del diff por defecto, y podés sumar los tuyos.
- **Configuración confiable:** la configuración, las lentes y el grafo de dependencias se leen solo desde la rama por defecto o una rama protegida, no desde el head del PR, así un fork no puede cambiar cómo se lo revisa.

Listas completas de opciones: [Configuration](https://ghagga.javierzader.com/docs/configuration) · [CLI](https://ghagga.javierzader.com/docs/cli) · [GitHub Action](https://ghagga.javierzader.com/docs/github-action)

### Seguridad

| Control | Implementación |
| --- | --- |
| API keys de proveedores | Cifrado AES-256-GCM en reposo, claves por instalación |
| Webhooks de GitHub | HMAC-SHA256 con comparación en tiempo constante |
| Callbacks de runners | Secrets HMAC derivados por despacho + TTL con timestamp embebido |
| Escrituras en memoria | Redacción de secretos (25 patrones) |
| URLs salientes del gateway | Guardia SSRF: validación de rangos IP + DNS al guardar, revalidada al ejecutar |
| Prompts del LLM | Límite de confianza: el contenido del repo, la memoria, los hallazgos previos y el texto de los issues se encuadran y sanean como entrada no confiable |
| Cola de jobs | Las credenciales nunca entran en los payloads de Redis; los workers vuelven a buscar las claves cifradas en PostgreSQL |
| Workflow inyectado | `permissions: contents: read`, enmascarado de secrets, normalización de salida |
| Suite de tests de seguridad | Detección de manipulación del cifrado, corrección de HMAC, sin loguear secrets, sin eval, chequeos de prototype pollution |

Reportes de vulnerabilidades: ver [SECURITY.md](SECURITY.md).

## Stack, y para qué está cada pieza

| Pieza | Para qué está |
| --- | --- |
| TypeScript (strict), pnpm + Turborepo | Un solo lenguaje y un solo runtime para todo el monorepo (v1 necesitaba tres) |
| `ghagga-core` | El motor de review: registro de análisis estático, agentes, memoria y scoping con tree-sitter. No sabe nada de HTTP ni de terminales |
| `ghagga-forge` | Ports independientes del forge con adapters para GitHub y GitLab, así el core no sabe con qué forge habla |
| `ghagga-db` (PostgreSQL 16 + Drizzle) | Almacenamiento del server: historial de reviews, memoria con búsqueda full-text y cifrado AES-256-GCM de las API keys de los proveedores |
| SQLite (FTS5) | Memoria local para la CLI y la Action, sin necesidad de server |
| Hono + BullMQ + Redis | API del server y jobs de review asincrónicos |
| React 19 + Vite + Tailwind 4 | Dashboard: cadenas de proveedores, historial de reviews, navegador de memoria |
| GitHub Actions (workflow inline) | En modo server, el análisis estático pesado corre en el runner del propio repo objetivo, así el server de la API no necesita herramientas de análisis ni RAM extra |
| Vitest + Stryker | Tests unitarios y de integración, más mutation testing en core, server y Action |

## En números

Medido el 10/12/2026 sobre `main` en `ea88fa8`, que es el release v3.9.0.

| | Valor | Fuente |
| --- | --- | --- |
| Versión publicada | 3.9.0 en npm (`ghagga`, `ghagga-core`, `ghagga-db`, `ghagga-forge`), publicada el 26/11/2026 | [registro de npm](https://registry.npmjs.org/ghagga), [release v3.9.0 en GitHub](https://github.com/JNZader/ghagga/releases/tag/v3.9.0) |
| Tests | 7.830 pasaron, 4 salteados, en 371 archivos de test (Vitest) | `pnpm exec turbo test` corrido localmente sobre `main` |
| Herramientas de análisis estático | 17 (7 siempre activas, 10 autodetectadas por stack) | `packages/core/src/tools/plugins/` |
| Modos de review | 6 (`simple`, `workflow`, `consensus`, `diagnostic`, `fan-out`, `hybrid-4r`) | `ReviewMode` en `packages/core/src/types.ts` |
| Patrones de redacción de secretos | 25, aplicados antes de escribir cualquier cosa en memoria | `packages/core/src/memory/privacy.ts` |
| Monorepo | 9 paquetes de workspace (5 en `packages/`, 4 en `apps/`) | `pnpm-workspace.yaml` |
| Calidad de los reviews (precisión, recall, falsos positivos) | [a medir: no hay una evaluación publicada de la calidad de los reviews] | — |

## Límites

- **No hay benchmark de calidad.** No hay una medición publicada de cuán acertados son los hallazgos de GHAGGA ni de cuántos falsos positivos produce. La suite de tests mide que el código se comporta como está especificado, no que los reviews sean correctos.
- **Depende del modelo y de las herramientas estáticas que tengas.** La calidad del review depende del LLM que configures, y cada herramienta estática se saltea si no está instalada. SonarQube solo corre en modo server, a través de un servidor MCP.
- **Las explicaciones son solo para GitHub y opcionales.** `/ghagga explain <pregunta>` funciona en la GitHub App, en los repositorios donde está habilitado. No se acepta en merge requests de GitLab ([docs/pr-explanations.md](docs/pr-explanations.md)).
- **Las funciones de seguridad de v3.9.0 piden permisos nuevos.** El check run `ghagga/security` y la subida de SARIF necesitan `checks: write` y `security_events: write`, y las instalaciones existentes de la GitHub App tienen que aprobarlos de nuevo.

## Instalación y uso

**GitHub App (hosteada):** instalá la [App](https://github.com/apps/ghagga-review/installations/new), configurá tu cadena de proveedores en el [dashboard](https://ghagga.javierzader.com/app/) y abrí un pull request.

**GitHub Action:**

```yaml
# .github/workflows/ghagga.yml
name: Code Review
on:
  pull_request:
    types: [opened, synchronize, reopened]
permissions:
  pull-requests: write
jobs:
  review:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: JNZader/ghagga@v3
```

`@v3` es el tag mayor móvil y hoy apunta a v3.9.0. Fijá `@v3.9.0` si querés una versión exacta.

**CLI** (requiere Node.js >= 22.22.2):

```bash
npm install -g ghagga
ghagga login                    # Device Flow de GitHub; guarda el provider "gateway"
ghagga review --staged          # revisar cambios en staging
ghagga review --mode consensus  # voto multi-agente
ghagga review --pr 42           # revisar un PR de GitHub y publicar los hallazgos
ghagga review --mr 42           # revisar un merge request de GitLab y publicar los hallazgos
ghagga review --output sarif    # salida SARIF
ghagga health --top 10          # score de salud del proyecto
ghagga hooks install            # hooks de pre-commit + commit-msg
```

**Self-hosted** (server, worker, PostgreSQL y Redis):

```bash
git clone https://github.com/JNZader/ghagga.git
cd ghagga
cp .env.example .env   # completá las variables marcadas [REQUIRED]
docker compose up -d
```

Guías completas de setup: [Quick Start](https://ghagga.javierzader.com/docs/quick-start) · [GitHub Action](https://ghagga.javierzader.com/docs/github-action) · [CLI](https://ghagga.javierzader.com/docs/cli) · [Configuration](https://ghagga.javierzader.com/docs/configuration)

## Referencia

### Arquitectura

Un core reutilizable es dueño del pipeline de review; adapters finos traducen transporte e IO. `ghagga-core` no sabe nada de HTTP, de la autenticación del dashboard ni del renderizado en terminal, y `ghagga-forge` evita que sepa si habla con GitHub o con GitLab.

```mermaid
graph TB
  subgraph Distribution["Capa de distribución"]
    Server["Server<br/>Hono + BullMQ"]
    Action["GitHub Action"]
    CLI["CLI"]
  end

  subgraph Worker["Worker asincrónico"]
    BullMQ["Worker BullMQ<br/>Jobs de review"]
  end

  subgraph Inline["Workflow inline (por repo objetivo)"]
    InlineYml[".github/workflows/ghagga.yml<br/>inyectado por el server"]
    InlineTools["Análisis estático<br/>en el runner del propio repo"]
  end

  subgraph Core["ghagga-core"]
    SA["Análisis estático<br/>registro de 19 herramientas"]
    Agents["Agentes de IA<br/>6 modos de review"]
    Memory["Memoria<br/>Búsqueda / Persistencia / Decaimiento / Versionado"]
    Scope["Scope<br/>Extracción de símbolos con tree-sitter"]
  end

  subgraph Forge["ghagga-forge"]
    Ports["Ports independientes del forge<br/>Adapters GitHub / GitLab"]
  end

  subgraph DB["ghagga-db"]
    PG["PostgreSQL 16<br/>+ FTS con tsvector"]
    Crypto["Cifrado<br/>AES-256-GCM"]
  end

  Server -- encola --> BullMQ
  BullMQ --> Core
  BullMQ -- "inyecta + workflow_dispatch" --> InlineYml
  InlineYml --> InlineTools
  InlineTools -- "callback firmado con HMAC" --> Server
  Action --> Core
  CLI --> Core
  Core --> Forge
  Core --> DB
```

El pipeline degrada con elegancia: herramientas ausentes, memoria inalcanzable o un LLM sin configurar nunca hacen fallar un review de plano.

### Monorepo

```text
ghagga/
├── packages/
│   ├── core/          # Motor de review: agentes, registro de 19 herramientas, memoria, scoping con tree-sitter
│   ├── db/            # Esquema Drizzle, queries PostgreSQL, cifrado AES-256-GCM, migraciones
│   ├── forge/         # Ports independientes del forge. Adapters: GitHub, GitLab
│   ├── triage-engine/ # Triage de issues y reproduce
│   └── types/         # Contratos de API compartidos
├── apps/
│   ├── server/        # API Hono + workers BullMQ + integración con GitHub App
│   ├── action/        # Runtime de la GitHub Action (memoria SQLite vía @actions/cache)
│   ├── cli/           # CLI de npm: review, memory, hooks, health, audit, feedback
│   └── dashboard/     # SPA React 19: cadenas de proveedores, historial de reviews, navegador de memoria
├── templates/         # Plantilla del workflow inline de análisis estático
└── docs/              # Manual Docsify, publicado con la landing por deploy-pages.yml
```

Publicados en npm: [`ghagga`](https://www.npmjs.com/package/ghagga) (CLI), `ghagga-core`, `ghagga-db` y `ghagga-forge` en 3.9.0, y `ghagga-triage-engine` en 0.3.5.

**Proveedores de LLM:** `gateway` (cualquier modelo vía [mcp-llm-bridge](https://github.com/JNZader/mcp-llm-bridge)), `openai-compatible` (cualquier API de chat compatible con OpenAI; `groq` es un alias deprecado que conserva la base URL de Groq y `GROQ_API_KEY`), `cli-bridge` (CLIs locales, incluidas Claude, Codex, Gemini y Copilot) y `ollama`. `ghagga login` guarda `gateway`. Los nombres viejos como `github`, `anthropic` y `openai` son legacy: la configuración guardada se remapea a `gateway`, y pasarlos explícitamente falla.

## Desarrollo

```bash
pnpm install
docker compose up postgres redis -d
cp .env.example .env
pnpm --filter ghagga-db db:push
pnpm exec turbo typecheck build test
```

Los análisis en profundidad están en el [sitio de documentación](https://ghagga.javierzader.com/docs/): [Architecture](https://ghagga.javierzader.com/docs/architecture) · [Memory System](https://ghagga.javierzader.com/docs/memory-system) · [API Reference](https://ghagga.javierzader.com/docs/api-reference) · [Database Schema](https://ghagga.javierzader.com/docs/database-schema)

## Contribuir

Las contribuciones son bienvenidas. Empezá por [CONTRIBUTING.md](CONTRIBUTING.md) y el [Código de Conducta](CODE_OF_CONDUCT.md). Los temas de seguridad van por [SECURITY.md](SECURITY.md), no por issues públicos.

## Créditos

Inspirado en [Gentleman Guardian Angel (GGA)](https://github.com/Gentleman-Programming/gentleman-guardian-angel) y [Engram](https://github.com/Gentleman-Programming/engram) de [Gentleman Programming](https://youtube.com/@GentlemanProgramming).

## Licencia

MIT. Ver [LICENSE](LICENSE).
