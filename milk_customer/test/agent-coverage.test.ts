/// <reference types="jest" />
/**
 * Coverage guard (plan F-16): a screen or control added tomorrow must not
 * silently become invisible to Milo. Fails when
 * - an interactive element in app/ or components/ is neither registered
 *   with the agent nor exempted with a written reason,
 * - a route file is missing from src/agent/screen-manifest.json,
 * - two files register the same static agent id,
 * - the server copy of the manifest is out of sync.
 */
import { analyzeSource, analyzeSourceStats, staticAgentIds } from './helpers/agent-coverage';

/* eslint-disable @typescript-eslint/no-require-imports */
const { readdirSync, readFileSync, statSync, existsSync, writeFileSync } = require('fs');
const { join, relative } = require('path');
/* eslint-enable @typescript-eslint/no-require-imports */
declare const __dirname: string;

const root = join(__dirname, '..');

/** Whole files outside the agent's reach, each with its reason. */
const FILE_EXEMPTIONS: Record<string, string> = {
  'components/connected/AuthGate.tsx': 'pre-sign-in forms: the agent only runs signed in',
  'app/index.tsx': 'pre-sign-in onboarding pager',
  'components/connected/AgentActionOverlay.tsx': "Milo's own stop controls (never agent targets)",
  'components/connected/VoiceOverlay.tsx': "Milo's own voice pills",
  'components/connected/MiloOrb.tsx': "Milo's own orb (stop/interrupt)",
  'components/connected/MiloTextEntry.tsx': "Milo's own typed entry",
  'components/connected/MiloTypeButton.tsx': "Milo's own entry button",
  'components/ui/Button.tsx': 'primitive: callers register it (wrapping ref or agentId)',
  'components/ui/Chip.tsx': 'primitive: callers register it',
  'components/ui/QuantityStepper.tsx': 'primitive: callers register its steppers',
  'components/ui/AgentPressable.tsx': 'primitive that registers itself from agentId',
  'components/animations/PressableScale.tsx': 'primitive: callers register it',
  'components/connected/BackButton.tsx': 'primitive: registers via agentId',
};

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name: string) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : path.endsWith('.tsx') ? [path] : [];
  });
}

const files = [...walk(join(root, 'app')), ...walk(join(root, 'components'))].map((path) => relative(root, path) as string);

test('every interactive element is registered with the agent or exempted with a reason', () => {
  const violations = files
    .filter((file) => !FILE_EXEMPTIONS[file])
    .flatMap((file) => analyzeSource(file, readFileSync(join(root, file), 'utf8')));
  expect(violations.map((v) => `${v.file}:${v.line} <${v.tag}>`)).toEqual([]);
});

afterAll(() => {
  // Computed coverage for the re-audit (plan.md §4): every interactive
  // element in app/ + components/, split by registered / exempt-with-reason.
  const perFile = files.map((file) => {
    const stats = analyzeSourceStats(file, readFileSync(join(root, file), 'utf8'));
    return { file, total: stats.total, registered: FILE_EXEMPTIONS[file] ? 0 : stats.registered, exempt: FILE_EXEMPTIONS[file] ? stats.total : stats.exempt, fileExemption: FILE_EXEMPTIONS[file] ?? null, unregistered: FILE_EXEMPTIONS[file] ? 0 : stats.violations.length };
  }).filter((row) => row.total > 0);
  const sum = (key: 'total' | 'registered' | 'exempt' | 'unregistered') => perFile.reduce((acc, row) => acc + row[key], 0);
  writeFileSync(join(root, '../docs/audit-evidence/agent-coverage.json'), `${JSON.stringify({ total: sum('total'), registered: sum('registered'), exempt: sum('exempt'), unregistered: sum('unregistered'), perFile }, null, 2)}\n`);
});

test('the analyzer itself catches an unregistered control (guard self-test)', () => {
  const unregistered = `export function X() { return <View><Pressable onPress={() => go()}><Text>Go</Text></Pressable></View>; }`;
  expect(analyzeSource('fixture.tsx', unregistered)).toHaveLength(1);
  const registered = `const ref = useRef(null); useAgentTarget('x.go', { measure: () => measureNode(ref.current) });
  export function X() { return <View ref={ref}><Button label="Go" onPress={go} /></View>; }`;
  expect(analyzeSource('fixture.tsx', registered)).toHaveLength(0);
  const exempt = `export function X() { return <View>{/* agent-exempt: decorative */}<Pressable onPress={go} /></View>; }`;
  expect(analyzeSource('fixture.tsx', exempt)).toHaveLength(0);
  expect(analyzeSource('fixture.tsx', `export function X() { return <AgentPressable agentId="x.go" onPress={go} />; }`)).toHaveLength(0);
});

test('every route file is in the screen manifest (or exempt) and every manifest route exists', () => {
  const manifest = JSON.parse(readFileSync(join(root, 'src/agent/screen-manifest.json'), 'utf8')) as {
    routes: { route: string; file: string }[]; exemptRoutes: { file: string }[];
  };
  const listed = new Set([...manifest.routes.map((r) => r.file), ...manifest.exemptRoutes.map((r) => r.file)]);
  const routeFiles = walk(join(root, 'app')).map((path) => relative(root, path) as string);
  expect(routeFiles.filter((file) => !listed.has(file))).toEqual([]);
  expect([...listed].filter((file) => !existsSync(join(root, file)))).toEqual([]);
});

test('no static agent id is registered by two different files', () => {
  const owners = new Map<string, string>();
  const clashes: string[] = [];
  for (const file of files) {
    for (const id of new Set(staticAgentIds(readFileSync(join(root, file), 'utf8')))) {
      const owner = owners.get(id);
      if (owner && owner !== file) clashes.push(`${id}: ${owner} + ${file}`);
      owners.set(id, file);
    }
  }
  expect(clashes).toEqual([]);
});

test('server copy of the screen manifest is in sync (run scripts/sync-agent-manifest.mjs)', () => {
  const client = JSON.parse(readFileSync(join(root, 'src/agent/screen-manifest.json'), 'utf8'));
  const generated = readFileSync(join(root, '../server/src/modules/agent/infrastructure/screen-manifest.generated.ts'), 'utf8') as string;
  const json = generated.slice(generated.indexOf('= ') + 2, generated.lastIndexOf(' as const;'));
  expect(JSON.parse(json)).toEqual(client);
});
