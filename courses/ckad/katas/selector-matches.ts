import type { Kata } from "questie/authoring";

const kata: Kata = {
  id: "selector-matches",
  title: "Does the selector match?",
  difficulty: "easy",
  statement: `Write \`matches(selector, labels)\`: does a label selector, as written in a Deployment, Service-backed workload or NetworkPolicy, select an object with these labels?

\`selector\` may have \`matchLabels\` (a map) and \`matchExpressions\` (a list of \`{ key, operator, values? }\`). Every condition must hold (AND).

- \`matchLabels: { app: "web" }\`: the label \`app\` exists and equals \`"web"\`.
- \`In\`: the key exists and its value is one of \`values\`.
- \`NotIn\`: the key is **missing**, or its value is not in \`values\`.
- \`Exists\`: the key exists (any value). \`DoesNotExist\`: the key is missing.
- An empty selector \`{}\` matches every object.`,
  examples: [
    { input: `matches({ matchLabels: { app: "web" } }, { app: "web", tier: "front" })`, output: "true" },
    { input: `matches({ matchExpressions: [{ key: "env", operator: "NotIn", values: ["prod"] }] }, { app: "web" })`, output: "true", note: "No env label at all" },
    { input: `matches({}, {})`, output: "true" },
  ],
  starter: `type Expr = {
  key: string;
  operator: "In" | "NotIn" | "Exists" | "DoesNotExist";
  values?: string[];
};
type Selector = {
  matchLabels?: Record<string, string>;
  matchExpressions?: Expr[];
};

function matches(selector: Selector, labels: Record<string, string>): boolean {
  // your code
  return false;
}
`,
  solution: `type Expr = {
  key: string;
  operator: "In" | "NotIn" | "Exists" | "DoesNotExist";
  values?: string[];
};
type Selector = {
  matchLabels?: Record<string, string>;
  matchExpressions?: Expr[];
};

function matches(selector: Selector, labels: Record<string, string>): boolean {
  const has = (k: string) => Object.hasOwn(labels, k);
  for (const [k, v] of Object.entries(selector.matchLabels ?? {})) {
    if (!has(k) || labels[k] !== v) return false;
  }
  for (const e of selector.matchExpressions ?? []) {
    const vals = e.values ?? [];
    const ok =
      e.operator === "In" ? has(e.key) && vals.includes(labels[e.key]) :
      e.operator === "NotIn" ? !has(e.key) || !vals.includes(labels[e.key]) :
      e.operator === "Exists" ? has(e.key) :
      !has(e.key);
    if (!ok) return false;
  }
  return true;
}
`,
  complexity: "**O(s · v)** for s conditions with up to v values each; a Set per expression makes it O(s).",
  tests: [
    { name: "matchLabels hit", code: `return eq(matches({ matchLabels: { app: "web" } }, { app: "web", tier: "front" }), true)` },
    { name: "matchLabels wrong value", code: `return eq(matches({ matchLabels: { app: "web" } }, { app: "api" }), false)` },
    { name: "NotIn with missing key", code: `return eq(matches({ matchExpressions: [{ key: "env", operator: "NotIn", values: ["prod"] }] }, { app: "web" }), true)` },
    { name: "Empty selector", code: `return eq(matches({}, {}), true)` },
  ],
  hidden: [
    { name: "In with missing key", code: `return eq(matches({ matchExpressions: [{ key: "env", operator: "In", values: ["dev"] }] }, { app: "web" }), false)` },
    { name: "NotIn with listed value", code: `return eq(matches({ matchExpressions: [{ key: "env", operator: "NotIn", values: ["prod"] }] }, { env: "prod" }), false)` },
    { name: "Exists and DoesNotExist", code: `return eq(matches({ matchExpressions: [{ key: "app", operator: "Exists" }, { key: "canary", operator: "DoesNotExist" }] }, { app: "web" }), true)` },
    { name: "DoesNotExist fails", code: `return eq(matches({ matchExpressions: [{ key: "canary", operator: "DoesNotExist" }] }, { canary: "" }), false)` },
    { name: "Both parts are ANDed", code: `return eq(matches({ matchLabels: { app: "web" }, matchExpressions: [{ key: "track", operator: "In", values: ["stable"] }] }, { app: "web", track: "canary" }), false)` },
  ],
};

export default kata;
