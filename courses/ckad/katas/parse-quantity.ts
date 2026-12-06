import type { Kata } from "questie/authoring";

const kata: Kata = {
  id: "parse-quantity",
  title: "Parse a resource quantity",
  difficulty: "medium",
  statement: `Write \`parseQuantity(q, kind)\` for the \`resources\` values in a pod spec. Return **millicores** when \`kind\` is \`"cpu"\` and **bytes** when it is \`"memory"\`.

Rules:
- A quantity is a number (digits, with an optional \`.\` fraction) followed by an optional suffix. No spaces.
- CPU: no suffix means cores (\`"1.5"\` → 1500); \`m\` means millicores (\`"500m"\` → 500). Any other suffix is an error.
- Memory: no suffix means bytes. Decimal suffixes \`k M G T P E\` are powers of 1000. Binary suffixes \`Ki Mi Gi Ti Pi Ei\` are powers of 1024. \`m\` is milli: \`"400m"\` is 0.4 bytes (a real, easy mistake).
- Suffixes are case-sensitive: \`K\` and \`gi\` are errors.
- On anything else, \`throw\` an \`Error\`.`,
  examples: [
    { input: `parseQuantity("500m", "cpu")`, output: "500" },
    { input: `parseQuantity("1.5", "cpu")`, output: "1500" },
    { input: `parseQuantity("128Mi", "memory")`, output: "134217728" },
    { input: `parseQuantity("1G", "memory")`, output: "1000000000", note: "1Gi would be 1073741824" },
  ],
  starter: `function parseQuantity(q: string, kind: "cpu" | "memory"): number {
  // your code
  return Number(q);
}
`,
  solution: `const BIN: Record<string, number> = {
  Ki: 2 ** 10, Mi: 2 ** 20, Gi: 2 ** 30,
  Ti: 2 ** 40, Pi: 2 ** 50, Ei: 2 ** 60,
};
const DEC: Record<string, number> = {
  "": 1, k: 1e3, M: 1e6, G: 1e9,
  T: 1e12, P: 1e15, E: 1e18,
};

function parseQuantity(q: string, kind: "cpu" | "memory"): number {
  const m = /^(\\d+(?:\\.\\d+)?)([A-Za-z]*)$/.exec(q);
  if (!m) throw new Error("bad quantity: " + q);
  const n = Number(m[1]);
  const suffix = m[2];
  if (suffix === "m") return kind === "cpu" ? n : n / 1000;
  if (kind === "cpu") {
    if (suffix === "") return n * 1000;
    throw new Error("bad cpu suffix: " + suffix);
  }
  const f = BIN[suffix] ?? DEC[suffix];
  if (f === undefined) throw new Error("bad suffix: " + suffix);
  return n * f;
}
`,
  complexity: "**O(n)** in the length of the string. In Go, `resource.MustParse` from `k8s.io/apimachinery` does this, plus exponent forms like `129e6`.",
  tests: [
    { name: "Millicores", code: `return eq(parseQuantity("500m", "cpu"), 500)` },
    { name: "Fractional cores", code: `return eq(parseQuantity("1.5", "cpu"), 1500)` },
    { name: "Binary memory", code: `return eq(parseQuantity("128Mi", "memory"), 134217728)` },
    { name: "Decimal memory", code: `return eq(parseQuantity("1G", "memory"), 1e9)` },
  ],
  hidden: [
    { name: "Gi is not G", code: `return eq(parseQuantity("1Gi", "memory") - parseQuantity("1G", "memory"), 73741824)` },
    { name: "Plain bytes", code: `return eq(parseQuantity("1024", "memory"), 1024)` },
    { name: "Lowercase k only", code: `return eq(parseQuantity("2k", "memory"), 2000)` },
    { name: "Milli-bytes", code: `return eq(parseQuantity("400m", "memory"), 0.4)` },
    { name: "Fractional Gi", code: `return eq(parseQuantity("1.5Gi", "memory"), 1610612736)` },
    { name: "Uppercase K throws", code: `try { parseQuantity("1K", "memory"); return eq("no error", "error") } catch { return eq(true, true) }` },
    { name: "CPU with Mi throws", code: `try { parseQuantity("1Mi", "cpu"); return eq("no error", "error") } catch { return eq(true, true) }` },
    { name: "Garbage throws", code: `try { parseQuantity("1 Gi", "memory"); return eq("no error", "error") } catch { return eq(true, true) }` },
  ],
};

export default kata;
