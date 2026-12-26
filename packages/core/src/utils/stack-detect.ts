/**
 * Tech stack detection from file extensions.
 *
 * Analyzes a list of file paths (typically from a diff) to determine
 * which technology stacks are involved. This allows the review engine
 * to inject stack-specific review hints into agent prompts.
 */

import { basename, extname } from 'node:path';

/**
 * Mapping of file extensions to the technology stacks they represent.
 * Some extensions map to multiple stacks (e.g., .tsx → typescript + react).
 */
const EXTENSION_MAP: Record<string, string[]> = {
  '.ts': ['typescript'],
  '.tsx': ['typescript', 'react'],
  '.js': ['javascript'],
  '.jsx': ['javascript', 'react'],
  '.mjs': ['javascript'],
  '.cjs': ['javascript'],
  '.py': ['python'],
  '.java': ['java'],
  '.kt': ['kotlin'],
  '.kts': ['kotlin'],
  '.go': ['go'],
  '.rs': ['rust'],
  '.sql': ['sql'],
  '.cs': ['csharp'],
  '.rb': ['ruby'],
  '.php': ['php'],
  '.swift': ['swift'],
  '.scala': ['scala'],
  '.ex': ['elixir'],
  '.exs': ['elixir'],
};

/**
 * Well-known manifest / config filenames that identify a language or
 * framework even when the diff contains no source files with a mapped
 * extension (for example a lockfile-only or `go.mod` change).
 */
const FILENAME_MAP: Record<string, string[]> = {
  'go.mod': ['go'],
  'go.sum': ['go'],
  'pom.xml': ['java'],
  'build.gradle': ['java'],
  'requirements.txt': ['python'],
  'pyproject.toml': ['python'],
  pipfile: ['python'],
  'cargo.toml': ['rust'],
  gemfile: ['ruby'],
  'composer.json': ['php'],
};

/**
 * Framework markers that can be inferred from a path or from diff text.
 * `requires` keeps a framework attached to its language so a Python PR
 * never inherits a Go/Gin marker from an unrelated comment.
 */
const FRAMEWORK_MARKERS: Array<{
  stack: string;
  requires?: string;
  path?: RegExp;
  text?: RegExp;
}> = [
  {
    stack: 'vite',
    path: /(?:^|\/)vite\.config\.[cm]?[jt]s$/i,
    text: /(?:@vitejs\/|\bvite\.config\b)/i,
  },
  {
    stack: 'gin',
    requires: 'go',
    path: /(?:^|\/)gin-gonic(?:\/|$)/i,
    text: /github\.com\/gin-gonic\/gin|\bgin\.(?:Default|New|Context|Engine)\b/,
  },
  {
    stack: 'spring',
    requires: 'java',
    path: /(?:^|\/)src\/main\/resources\/application\.(?:properties|ya?ml)$/i,
    text: /org\.springframework|springframework|spring-boot|@SpringBootApplication/,
  },
];

function addStacks(target: Set<string>, stacks: readonly string[] | undefined): void {
  if (!stacks) return;
  for (const stack of stacks) {
    target.add(stack);
  }
}

function applyFrameworkPathMarkers(filePath: string, stacks: Set<string>): void {
  const base = basename(filePath);
  if (/^vite\.config\.[cm]?[jt]s$/i.test(base)) {
    stacks.add('vite');
  }

  for (const marker of FRAMEWORK_MARKERS) {
    if (!marker.path?.test(filePath)) continue;
    // Spring config files only count on a Java project path. A Node or
    // Python repo that happens to contain `application.yml` must not
    // inherit java/spring from the filename alone.
    if (marker.stack === 'spring' && marker.requires && !stacks.has(marker.requires)) {
      continue;
    }
    if (marker.requires && !stacks.has(marker.requires)) {
      stacks.add(marker.requires);
    }
    stacks.add(marker.stack);
  }
}

/**
 * Detect technology stacks from a list of file paths.
 *
 * @param fileList - Array of file paths (e.g., ["src/index.ts", "lib/utils.py"])
 * @returns Deduplicated array of stack names (e.g., ["typescript", "python"])
 */
export function detectStacks(fileList: string[]): string[] {
  const stacks = new Set<string>();

  for (const filePath of fileList) {
    const ext = extname(filePath).toLowerCase();
    addStacks(stacks, EXTENSION_MAP[ext]);

    const base = basename(filePath).toLowerCase();
    addStacks(stacks, FILENAME_MAP[base]);
  }

  // Framework markers run after language detection so a Spring config
  // listed before a `.java` file still sees the Java indicator.
  for (const filePath of fileList) {
    applyFrameworkPathMarkers(filePath, stacks);
  }

  return [...stacks];
}

/**
 * Add framework stacks discovered in free-form text (typically the PR diff)
 * to an existing stack list. Language stacks already present stay in place;
 * a framework is added only when its language prerequisite is satisfied or
 * the marker itself is language-specific.
 */
export function refineStacksFromText(stacks: string[], text: string): string[] {
  const next = new Set(stacks);
  if (!text) return [...next];

  for (const marker of FRAMEWORK_MARKERS) {
    if (!marker.text?.test(text)) continue;
    if (marker.requires && !next.has(marker.requires)) {
      // Language-specific import / annotation is itself evidence of the language.
      next.add(marker.requires);
    }
    next.add(marker.stack);
  }

  return [...next];
}
