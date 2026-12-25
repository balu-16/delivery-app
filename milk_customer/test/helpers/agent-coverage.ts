/**
 * Static agent-coverage analyzer (plan F-16). Parses TSX with the
 * TypeScript compiler API and reports every interactive element that the
 * screen agent cannot perceive: no `agentId`, no measured ref (itself or a
 * wrapping ancestor), and no `agent-exempt: <reason>` comment just above it.
 */
import * as ts from 'typescript';

export const INTERACTIVE_TAGS = new Set([
  'Pressable', 'PressableScale', 'TouchableOpacity', 'TouchableHighlight', 'TouchableWithoutFeedback',
  'Button', 'TextInput', 'Switch', 'Chip', 'BackButton', 'QuantityStepper', 'AgentPressable',
]);

export interface CoverageViolation { file: string; line: number; tag: string }

function tagName(node: ts.JsxOpeningLikeElement): string {
  const name = node.tagName;
  if (ts.isIdentifier(name)) return name.text;
  if (ts.isPropertyAccessExpression(name)) return name.name.text;
  return name.getText();
}

function attribute(node: ts.JsxOpeningLikeElement, name: string): ts.JsxAttribute | undefined {
  return node.attributes.properties.find((prop): prop is ts.JsxAttribute => ts.isJsxAttribute(prop) && prop.name.getText() === name);
}

function refNames(node: ts.JsxOpeningLikeElement): { name?: string; text: string }[] {
  // `ref`, plus forwarded ref props such as QuantityStepper's minusRef/plusRef.
  return node.attributes.properties
    .filter((prop): prop is ts.JsxAttribute => ts.isJsxAttribute(prop) && /^(ref|\w+Ref)$/.test(prop.name.getText()))
    .flatMap((prop) => {
      if (!prop.initializer || !ts.isJsxExpression(prop.initializer) || !prop.initializer.expression) return [];
      const expression = prop.initializer.expression;
      return [{ name: ts.isIdentifier(expression) ? expression.text : undefined, text: expression.getText() }];
    });
}

export interface CoverageStats { total: number; registered: number; exempt: number; violations: CoverageViolation[] }

export function analyzeSource(file: string, text: string): CoverageViolation[] {
  return analyzeSourceStats(file, text).violations;
}

export function analyzeSourceStats(file: string, text: string): CoverageStats {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const lines = text.split('\n');
  // Refs that some registration measures: measureNode(fooRef.current) / measureNode(foo.current?.x)
  const measured = new Set<string>();
  for (const match of text.matchAll(/measureNode\(\s*([A-Za-z_$][\w$]*)\.current/g)) measured.add(match[1]!);
  const violations: CoverageViolation[] = [];
  let total = 0;
  let exemptCount = 0;
  const registeredRef = (node: ts.JsxOpeningLikeElement) => refNames(node).some((ref) =>
    (ref.name !== undefined && measured.has(ref.name)) ||
    // Callback refs that store the node for a registration (TabBar pattern).
    (/\.current\.set\(/.test(ref.text) && /measureNode\(/.test(text)));
  const exempt = (node: ts.Node) => {
    const line = source.getLineAndCharacterOfPosition(node.getStart()).line;
    for (let i = line; i >= Math.max(0, line - 3); i -= 1) if (/agent-exempt:\s*\S/.test(lines[i]!)) return true;
    return false;
  };
  const visit = (node: ts.Node, ancestors: ts.JsxOpeningLikeElement[]) => {
    let opening: ts.JsxOpeningLikeElement | undefined;
    if (ts.isJsxSelfClosingElement(node)) opening = node;
    else if (ts.isJsxElement(node)) opening = node.openingElement;
    if (opening) {
      const tag = tagName(opening);
      if (INTERACTIVE_TAGS.has(tag)) {
        total += 1;
        const registered = Boolean(attribute(opening, 'agentId')) || registeredRef(opening) || ancestors.some(registeredRef);
        const isExempt = !registered && exempt(opening);
        if (isExempt) exemptCount += 1;
        const covered = registered || isExempt;
        if (!covered) {
          violations.push({ file, line: source.getLineAndCharacterOfPosition(opening.getStart()).line + 1, tag });
        }
      }
      const next = [...ancestors, opening];
      if (ts.isJsxElement(node)) node.children.forEach((child) => visit(child, next));
      else ts.forEachChild(node, (child) => visit(child, next));
      return;
    }
    ts.forEachChild(node, (child) => visit(child, ancestors));
  };
  visit(source, []);
  return { total, registered: total - exemptCount - violations.length, exempt: exemptCount, violations };
}

/** Static string ids passed to useAgentTarget(s) in a file. */
export function staticAgentIds(text: string): string[] {
  return [...text.matchAll(/useAgentTargets?\(\s*(?:[^,'`]*\?\s*)?'([a-z][a-z0-9.:_-]*)'/g)].map((match) => match[1]!);
}
